import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { SpeakerError } from '../speaker/claude.ts';
import { Budget } from '../speaker/follower.ts';
import type { ShownScript } from './guide.ts';
import { ShorthandGuides, written } from './shorthand.ts';

const script: ShownScript = {
  type: 'script',
  title: 'A talk',
  blocks: [
    {
      kind: 'point',
      words: [
        { i: 0, t: 'All', cue: 0, clock: false },
        { i: 1, t: 'ppl', cue: null, clock: false },
        { i: 2, t: '10:15', cue: null, clock: true },
      ],
    },
  ],
  marks: [],
};
const guide = [{ short: 'ppl', means: ['people'] }];
const usage = { promptTokens: 10, cachedTokens: 0, costUsd: 0.003 };

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'seeker-shorthand-'));
});

it('writes the script with its marks and without its times', () => {
  expect(written(script)).toBe('The whole script:\nLine 1 (point): <All> ppl');
});

it('asks once for a script and keeps the answer, also for the next time it runs', async () => {
  const shorthand = vi.fn(async () => ({ guide, usage }));
  const purse = new Budget(1);
  expect(await new ShorthandGuides(async () => ({ shorthand }), dir).of(script, purse)).toEqual(guide);
  expect(await new ShorthandGuides(async () => ({ shorthand }), dir).of(script, purse)).toEqual(guide);
  expect(shorthand).toHaveBeenCalledTimes(1);
  expect(purse.spentUsd).toBeCloseTo(0.003);
});

it('asks nothing when there is no money for it', async () => {
  const shorthand = vi.fn(async () => ({ guide, usage }));
  const guides = new ShorthandGuides(async () => ({ shorthand }), dir);
  await expect(guides.of(script, new Budget(0.0001))).rejects.toThrow('the money');
  expect(shorthand).not.toHaveBeenCalled();
});

it('counts what an answer that did not come may have cost', async () => {
  const purse = new Budget(1);
  const shorthand = async () => {
    throw new SpeakerError('no guide was answered', { charged: true });
  };
  const guides = new ShorthandGuides(async () => ({ shorthand }), dir);
  await expect(guides.of(script, purse)).rejects.toThrow('no guide');
  expect(purse.spentUsd).toBeGreaterThan(0);
});
