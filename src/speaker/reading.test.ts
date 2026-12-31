import { describe, expect, it } from 'vitest';
import { Reading } from './reading.ts';
import { SermonPlace } from './sermon-place.ts';
import type { SlideKind } from './sermon-rules.ts';

/** Made up, as everything here. */
const SLIDES = [
  'The Patient Gardener',
  'Orchard 3:4-9 / 4 The gardener carried seven baskets down the narrow lane, / and every neighbour brought a lantern because',
  'Orchard 3:6-9 / 6 the river had frozen early that winter. / Nobody complained about walking home.',
  'WHAT WE PLANT / WE ALSO WATER',
  'Orchard 5:21-22 / 21 Morning came with yellow birds above the wall, / and the children counted eleven eggs.',
  'Orchard 5:23-24 / 23 Then the old carpenter repaired the broken gate / using timber from his boat.',
];
const KINDS: SlideKind[] = ['title', 'reading', 'reading', 'headline', 'reading', 'reading'];
const FIRST = 'the gardener carried seven baskets down the narrow lane and every neighbour';

function reader(now: number) {
  const reading = new Reading(SLIDES);
  let at = 0;
  return {
    reading,
    /** Half a second a word. Every slide that came up on the way. */
    say(text: string): number[] {
      const shown: number[] = [];
      for (const word of text.split(' ')) {
        at += 500;
        const to = reading.hear(word, at, now);
        if (to !== null && to !== now) {
          now = to;
          shown.push(to);
        }
      }
      return shown;
    },
    pass: (ms: number) => {
      at += ms;
    },
    runs: () => reading.runs(at),
  };
}

describe('a passage that is read aloud', () => {
  it('comes up with its first words, also when some are misheard', () => {
    expect(reader(1).say('the gardener carried seven')).toEqual([2]);
    expect(reader(1).say('the gardeners carried seventy basket')).toEqual([2]);
  });

  it('is not begun in its middle, nor by a few words', () => {
    expect(reader(1).say('and every neighbour brought a lantern because')).toEqual([]);
    expect(reader(1).say('the gardener went home and the children slept')).toEqual([]);
  });

  it('turns before the last words when the slide stops in mid-sentence', () => {
    const { say } = reader(2);
    expect(say(FIRST)).toEqual([]);
    expect(say('brought')).toEqual([3]);
    expect(say('a lantern because the river had frozen early')).toEqual([]);
  });

  it('waits for the first words of the next slide when the sentence is over', () => {
    const { say } = reader(5);
    expect(say('morning came with yellow birds above the wall and the children counted eleven eggs')).toEqual(
      [],
    );
    expect(say('then the')).toEqual([]);
    expect(say('old')).toEqual([6]);
  });

  it('goes to the next slide and within the passage, and nowhere else', () => {
    expect(reader(1).say('morning came with yellow birds above the wall')).toEqual([]);
    expect(reader(6).say('morning came with yellow birds above the wall')).toEqual([5]);
    expect(reader(6).say(FIRST)).toEqual([]);
  });

  it('knows nothing of slides without a reference', () => {
    expect(reader(3).say('what we plant we also water what we plant we also water')).toEqual([]);
    expect(new Reading(['The Patient Gardener', 'Orchard 3:4']).hear('orchard', 0, 1)).toBeNull();
  });
});

describe('a verse that is named', () => {
  it('shows the next slide when its first verse it is', () => {
    expect(reader(4).say('please look at verse twenty')).toEqual([]);
    expect(reader(4).say('please look at verse twenty one')).toEqual([5]);
    expect(reader(4).say('verses 21')).toEqual([5]);
    expect(reader(4).say('twenty one')).toEqual([]);
    expect(reader(3).say('verse twenty one')).toEqual([]);
  });

  it('is taken to be read for longer than words that were read', () => {
    const named = reader(4);
    expect(named.runs()).toBe(false);
    named.say('verse twenty one');
    named.pass(7900);
    expect(named.runs()).toBe(true);
    named.pass(200);
    expect(named.runs()).toBe(false);
    const read = reader(1);
    read.say(FIRST);
    read.pass(4900);
    expect(read.runs()).toBe(true);
    read.pass(200);
    expect(read.runs()).toBe(false);
  });

  it('is forgotten when somebody moved the slides', () => {
    const { say, reading, runs } = reader(1);
    say('the gardener carried seven');
    expect(runs()).toBe(true);
    reading.forget();
    expect(runs()).toBe(false);
    expect(say('baskets down')).toEqual([]);
  });
});

describe('the place in the sermon', () => {
  const place = () => new SermonPlace(SLIDES, KINDS, 1, 0);

  it('is on the screen again when the reading is over', () => {
    const talk = place();
    talk.hear(FIRST, 10_000, true);
    expect([talk.screen(10_000), talk.screen(14_900), talk.now]).toEqual([2, 2, 1]);
    expect(talk.screen(15_000)).toBe(1);
  });

  it('goes on by the answers meanwhile, which do not touch what is read', () => {
    const talk = place();
    talk.hear(FIRST, 10_000, true);
    for (const at of [11_000, 12_000]) talk.answered(2, at);
    expect([talk.screen(12_000), talk.now]).toEqual([2, 2]);
    for (const at of [12_500, 13_000, 13_500, 14_000]) talk.answered(1, at);
    expect([talk.screen(14_000), talk.now]).toEqual([2, 1]);
  });

  it('does not show what is read while something else is under way, and keeps listening', () => {
    const talk = place();
    talk.hear('the gardener carried seven baskets', 10_000);
    expect(talk.screen(10_000)).toBe(1);
    talk.hear('down', 10_500, true);
    expect(talk.screen(10_500)).toBe(2);
  });

  it('begins afresh where a person went, and does not go back to what they left', () => {
    const talk = place();
    talk.hear(FIRST, 10_000, true);
    talk.is(1, 11_000);
    talk.hear('brought a lantern', 11_500, true);
    expect(talk.screen(11_500)).toBe(1);
    talk.is(1, 12_000, 2);
    talk.hear(FIRST, 12_500, true);
    expect(talk.screen(12_500)).toBe(1);
    talk.is(3, 13_000);
    talk.hear(FIRST, 13_500, true);
    expect(talk.screen(13_500)).toBe(2);
  });
});
