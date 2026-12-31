import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SpeakerError } from './claude.ts';
import { Budget } from './follower.ts';
import { SaidWords } from './said.ts';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'seeker-said-'));
});
afterEach(() => rm(folder, { recursive: true }));

const SLIDES = ['Welcome', 'Picnic / Saturday', ''];
const SAID = ['good morning', 'bring a sandwich', 'and so on'];

/** `answers`: one each, the last again and again. */
function begin(...answers: (string[] | Error)[]) {
  const asked: (readonly string[])[] = [];
  const budget = new Budget(1);
  const writer = {
    said: async (slides: readonly string[]) => {
      asked.push(slides);
      const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
      if (answer instanceof Error) throw answer;
      return { said: answer, usage: { promptTokens: 1, cachedTokens: 0, costUsd: 0.002 } };
    },
  };
  const words = () => new SaidWords({ writer: async () => writer, folder: join(folder, 'kept') });
  return { asked, budget, words };
}

describe('what will probably be said', () => {
  it('is asked for once, also after a restart, and costs what it costs', async () => {
    const { asked, budget, words } = begin(SAID);
    const first = words();
    expect(await first.of(SLIDES)).toBeNull();
    expect(await first.prepare(SLIDES, budget)).toBe(true);
    expect(await first.prepare(SLIDES, budget)).toBe(false);
    expect(await first.of(SLIDES)).toEqual(SAID);
    const later = words();
    expect(await later.prepare(SLIDES, budget)).toBe(false);
    expect(await later.of(SLIDES)).toEqual(SAID);
    expect(asked).toEqual([SLIDES]);
    expect(budget.spentUsd).toBeCloseTo(0.002, 9);
    expect(await later.of(['Welcome', 'Picnic / Sunday', ''])).toBeNull();
  });

  it('is there for whoever asks while it is being written', async () => {
    const { budget, words } = begin(SAID);
    const said = words();
    const writing = said.prepare(SLIDES, budget);
    while ((await said.of(SLIDES)) === null) await new Promise((resolve) => setImmediate(resolve));
    await writing;
    expect(await said.of(SLIDES)).toEqual(SAID);
  });

  it('is asked for again when there is not one text for each slide, three times in all', async () => {
    const bad = begin(SAID.slice(1));
    const said = bad.words();
    await expect(said.prepare(SLIDES, bad.budget)).rejects.toThrow('not one text for each slide, 3 times');
    expect(bad.asked).toHaveLength(3);
    expect(bad.budget.spentUsd).toBeCloseTo(0.006, 9);
    expect(await said.of(SLIDES)).toBeNull();
    expect(await readdir(folder)).toEqual([]);
    const good = begin(SAID.slice(1), [...SAID, 'more'], SAID);
    expect(await good.words().prepare(SLIDES, good.budget)).toBe(true);
    expect(good.asked).toHaveLength(3);
  });

  it('is not asked for again when there was no answer, and what may have been charged counts', async () => {
    const { asked, budget, words } = begin(new SpeakerError('no answer', { charged: true }));
    const said = words();
    await expect(said.prepare(SLIDES, budget)).rejects.toThrow('no answer');
    expect(asked).toHaveLength(1);
    expect(budget.spentUsd).toBeGreaterThan(0.008);
    expect(await said.of(SLIDES)).toBeNull();
  });

  it('is not asked for without money, or for slides without words', async () => {
    const { asked, budget, words } = begin(SAID);
    await expect(words().prepare(SLIDES, new Budget(0.001))).rejects.toThrow('is spent');
    expect(await words().prepare(['', ''], budget)).toBe(false);
    expect(asked).toEqual([]);
  });

  it('is written anew when what was kept is broken', async () => {
    const { asked, budget, words } = begin(SAID);
    await words().prepare(SLIDES, budget);
    const kept = join(folder, 'kept');
    for (const file of await readdir(kept)) await writeFile(join(kept, file), '{"said":["one"]}');
    expect(await words().prepare(SLIDES, budget)).toBe(true);
    expect(asked).toHaveLength(2);
  });
});
