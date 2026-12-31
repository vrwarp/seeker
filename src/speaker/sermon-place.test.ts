import { describe, expect, it } from 'vitest';
import { SermonPlace } from './sermon-place.ts';
import type { SlideKind } from './sermon-rules.ts';

/** A made-up talk about gardens. */
const WORDS = [
  'Gardens in Winter',
  'the gardener went out early and covered every rose with straw before the frost',
  'then the frost came by night and nothing under the straw was harmed at all',
  'Patience grows quietly beneath frozen ground',
  '',
  'Neighbours share their spades and seeds',
  'Harvest belongs to everybody together',
  'Gardens in Winter',
];
const KINDS: SlideKind[] = [
  'title',
  'reading',
  'reading',
  'headline',
  'picture',
  'headline',
  'headline',
  'title',
];

function talk(at = 1, words = WORDS, kinds = KINDS) {
  const place = new SermonPlace(words, kinds, at, 0);
  let now = 0;
  /** Four seconds of the talk, and the model's answer to them. */
  const step = (said: string, answer?: number) => {
    now += 4000;
    if (said) place.hear(said, now - 1000);
    place.read(now);
    if (answer !== undefined) place.answered(answer, now);
    return place.now;
  };
  const steps = (times: number, said: string, answer: number) =>
    Array.from({ length: times }, () => step(said, answer));
  return { place, step, steps, now: () => now };
}

describe('the slides that are read aloud', () => {
  it('come up by the words alone', () => {
    const { step } = talk();
    expect(step('let us read')).toBe(1);
    expect(step('the gardener went')).toBe(1); // three words in a row are too few
    expect(step('the gardener went out early and covered')).toBe(2);
    expect(step('then the frost came by night and')).toBe(3);
  });

  it('are skipped to only when more of them was read', () => {
    const { step } = talk();
    expect(step('then the frost came by')).toBe(1);
    expect(step('night and nothing under the straw')).toBe(3);
  });

  it('are gone back to within a passage only when it was the model that left', () => {
    const model = talk(2);
    expect(model.steps(2, 'the frost came and nothing was harmed', 3)).toEqual([2, 3]);
    expect(model.step('and covered every rose with straw')).toBe(2);
    const read = talk(2);
    expect(read.step('then the frost came by night')).toBe(3);
    expect(read.step('and covered every rose with straw')).toBe(3);
  });
});

describe('the answers of the model', () => {
  it('take two alike for the next slide, with a reason in the words', () => {
    const { steps } = talk(3);
    expect(steps(2, 'patience grows beneath the ground', 4)).toEqual([3, 4]);
  });

  it('have no effect without a reason, until there were twelve alike', () => {
    const { steps } = talk(3);
    expect(steps(12, 'he told a story about a train', 4)).toEqual([...Array(11).fill(3), 4]);
  });

  it('go to the slide on the way that there is a reason for', () => {
    const { steps } = talk(3);
    expect(steps(2, 'patience grows beneath the ground', 6)).toEqual([3, 4]);
  });

  it('take four alike to go three slides on', () => {
    const { steps } = talk(3);
    expect(steps(4, 'neighbours share their spades and seeds', 6)).toEqual([3, 3, 3, 6]);
  });

  it('need no reason for a picture that is next, and do not skip to one', () => {
    expect(talk(4).steps(2, 'look at this', 5)).toEqual([4, 5]);
    expect(talk(3).steps(4, 'look at this', 5)).toEqual([3, 3, 3, 3]);
  });

  it('take eight alike to go back over a point, and four within a passage or soon after a move', () => {
    const point = talk(6);
    point.steps(9, 'he told a story', 6);
    expect(point.steps(8, 'as I said', 4)).toEqual([...Array(7).fill(6), 4]);
    const passage = talk(3);
    passage.steps(9, 'he told a story', 3);
    expect(passage.steps(4, 'as I said', 2)).toEqual([3, 3, 3, 2]);
    expect(talk(6).steps(4, 'as I said', 4)).toEqual([6, 6, 6, 4]);
  });

  it('count from the start again when another one comes between', () => {
    const { step } = talk(3);
    const said = 'patience grows beneath the ground';
    expect([step(said, 4), step(said, 3), step(said, 4), step(said, 4)]).toEqual([3, 3, 3, 4]);
  });

  it('find no reason in words that are said all the time', () => {
    const { steps, place } = talk(3);
    for (let i = 0; i < 26; i += 1) place.hear('ground frozen beneath quietly grows patience', 0);
    // Nothing on the slide tells anything by now, so it is not held back either.
    expect(steps(2, 'hello', 4)).toEqual([3, 4]);
  });
});

describe('the title that is shown again at the end', () => {
  it('is never put up by the ordinary answers', () => {
    const { steps } = talk(7);
    expect(new Set(steps(20, 'gardens in winter', 8))).toEqual(new Set([7]));
  });

  it('is asked for once the slide before it has been up for a while, every other time', () => {
    const { place } = talk(7);
    expect([1, 2, 3, 4].map((i) => place.asksForClosing(80_000 + i))).toEqual([false, false, false, false]);
    expect([5, 6, 7, 8].map((i) => place.asksForClosing(90_000 + i))).toEqual([false, true, false, true]);
    expect([1, 2].map(() => talk(6).place.asksForClosing(900_000))).toEqual([false, false]);
  });

  it('comes up after three yeses in a row', () => {
    const { place } = talk(7);
    const said = [true, true, false, true, true, true].map((yes, i) => place.closes(yes, 100_000 + i));
    expect(said).toEqual([false, false, false, false, false, true]);
    expect(place.now).toBe(8);
  });

  it('is there only when the deck ends with a title, and is more than a few slides', () => {
    expect(talk().place.closing).toBe(8);
    expect(talk(1, WORDS.slice(0, 7), KINDS.slice(0, 7)).place.closing).toBeNull();
    expect(talk(1, WORDS.slice(4), KINDS.slice(4)).place.closing).toBeNull();
  });
});

describe('where a person went', () => {
  it('is where it goes on from, and what was counted before is forgotten', () => {
    const { step, place, now } = talk(3);
    step('patience grows beneath the ground', 4);
    place.is(6, now());
    expect(place.now).toBe(6);
    expect(step('patience grows beneath the ground', 4)).toBe(6);
  });
});
