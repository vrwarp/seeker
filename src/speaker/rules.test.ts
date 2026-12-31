import { describe, expect, it } from 'vitest';
import { SPEAKER_RULES, Votes } from './rules.ts';

const votes = () => new Votes(SPEAKER_RULES.announcements!.alike);
const move = (from: number, to: number) => ({ from, to, upMs: 10_000, before: null });

describe('how many answers alike move a slide of the announcements', () => {
  it('takes one for the next slide', () => {
    expect(votes().count(move(2, 3))).toBe(true);
  });

  it('takes two, one after another, to jump further on', () => {
    const v = votes();
    expect(v.count(move(2, 5))).toBe(false);
    expect(v.count(move(2, 5))).toBe(true);
  });

  it('takes three to go back', () => {
    const v = votes();
    expect([1, 2, 3].map(() => v.count(move(4, 3)))).toEqual([false, false, true]);
  });

  it('begins to count again after another answer, and after one for the slide that is up', () => {
    const v = votes();
    v.count(move(2, 5));
    v.count(move(2, 6));
    expect(v.count(move(2, 5))).toBe(false);
    v.count(move(2, 2));
    expect(v.count(move(2, 5))).toBe(false);
    expect(v.count(move(2, 5))).toBe(true);
  });
});

it('knows no rules for a sermon: what was tried was not good enough', () => {
  expect(Object.keys(SPEAKER_RULES)).toEqual(['announcements']);
});

it('names one slide of a sermon that has only one', () => {
  const { about } = SPEAKER_RULES.announcements!.sermon!;
  expect(about(6, 7)).toMatch(
    /^Slides 6 and 7 are not announcements: they are the first slides of the sermon/,
  );
  expect(about(6, 6)).toMatch(/^Slide 6 is not an announcement: it is the first slide of the sermon/);
});
