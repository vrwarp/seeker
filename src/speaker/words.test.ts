import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SpeakerError } from './claude.ts';
import { Budget } from './follower.ts';
import { PictureWords } from './words.ts';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'seeker-words-'));
});
afterEach(() => rm(folder, { recursive: true }));

const picture = (name: string) => Buffer.from(name);

function begin(answer: (names: string[]) => string[] = (names) => names.map((name) => `${name} read`)) {
  const asked: string[][] = [];
  const budget = new Budget(1);
  const reader = {
    words: async (pictures: readonly Buffer[]) => {
      const names = pictures.map((each) => each.toString());
      asked.push(names);
      return { words: answer(names), usage: { promptTokens: 1, cachedTokens: 0, costUsd: 0.003 } };
    },
  };
  const words = () =>
    new PictureWords({
      reader: async () => reader,
      shrink: async (each) => each,
      folder: join(folder, 'kept'),
    });
  return { asked, budget, words };
}

describe('the words of slides that are only a picture', () => {
  it('are asked for once, also after a restart, and cost what they cost', async () => {
    const { asked, budget, words } = begin();
    const pictures = [picture('one'), picture('two'), picture('one')];
    const first = words();
    const both = await Promise.all([first.of(pictures, budget), first.of(pictures, budget)]);
    expect(both).toEqual([
      ['one read', 'two read', 'one read'],
      ['one read', 'two read', 'one read'],
    ]);
    expect(await words().of(pictures, budget)).toEqual(both[0]);
    expect(asked).toEqual([['one', 'two']]);
    expect(budget.spentUsd).toBeCloseTo(0.003, 9);
    expect((await words().of([picture('three'), picture('two')], budget))[0]).toBe('three read');
    expect(asked[1]).toEqual(['three']);
  });

  it('are remembered when there are none', async () => {
    const { asked, budget, words } = begin((names) => names.map(() => ''));
    expect(await words().of([picture('a photo')], budget)).toEqual(['']);
    expect(await words().of([picture('a photo')], budget)).toEqual(['']);
    expect(asked).toHaveLength(1);
  });

  it('are asked for a dozen at a time', async () => {
    const { asked, budget, words } = begin();
    const pictures = Array.from({ length: 30 }, (_, at) => picture(`${at}`));
    expect((await words().of(pictures, budget))[29]).toBe('29 read');
    expect(asked.map((names) => names.length)).toEqual([12, 12, 6]);
  });

  it('can be asked for again when it failed, and what may have been charged counts', async () => {
    let fails = true;
    const { asked, budget, words } = begin((names) => {
      if (fails) throw new SpeakerError('no answer', { charged: true });
      return names;
    });
    const one = words();
    await expect(one.of([picture('one')], budget)).rejects.toThrow('no answer');
    expect(budget.spentUsd).toBeGreaterThan(0);
    fails = false;
    expect(await one.of([picture('one')], budget)).toEqual(['one']);
    expect(asked).toHaveLength(2);
  });

  it('are not asked for when the money is spent', async () => {
    const { asked, words } = begin();
    await expect(words().of([picture('one')], new Budget(0.0001))).rejects.toThrow('is spent');
    expect(asked).toEqual([]);
  });

  it('are read anew when what was kept is broken', async () => {
    const { asked, budget, words } = begin();
    await words().of([picture('one')], budget);
    const [file] = await readdir(join(folder, 'kept'));
    expect(file).toMatch(/^[0-9a-f]{64}\.json$/);
    await writeFile(join(folder, 'kept', file!), '{"wor');
    expect(await words().of([picture('one')], budget)).toEqual(['one read']);
    expect(asked).toHaveLength(2);
  });

  it('are used also when they cannot be kept', async () => {
    const { budget, words } = begin();
    await writeFile(join(folder, 'kept'), 'a file where the folder should be');
    expect(await words().of([picture('one')], budget)).toEqual(['one read']);
  });
});
