import { describe, expect, it } from 'vitest';
import type { FollowerReport, Item } from '../core/types.ts';
import { AtSlideEndTimekeeper } from '../timekeeper/at-slide-end.ts';
import { TrackerFollower } from './tracker.ts';

const song: Item = {
  id: 'song',
  kind: 'song',
  title: 'The Harbour Lamp',
  arrangement: ['Verse', 'Chorus'],
  cues: [
    {
      index: 0,
      label: 'Verse',
      text: 'Lanterns drift across the bay\nevery sail is turning',
      match: 'verbatim',
    },
    { index: 1, label: 'Chorus', text: 'Sing it over stone and foam\nsing until morning', match: 'verbatim' },
    {
      index: 2,
      label: 'Bridge',
      text: 'Copper bells beneath the tide\nnobody rings them',
      match: 'verbatim',
    },
  ],
};

function follow(follower: TrackerFollower, words: string): FollowerReport {
  let report: FollowerReport | null = null;
  for (const text of words.split(' ')) report = follower.hear({ text, heardAt: 1000 });
  return report!;
}

const started = () => {
  const follower = new TrackerFollower({ item: song });
  follower.moved(0, null, 0);
  return follower;
};
const timekeeper = (settings = {}) =>
  new AtSlideEndTimekeeper({
    item: song,
    settings: { confidence: 0.9, margin: 0.08, showAhead: true, ...settings },
  });

describe('the tracker as a follower', () => {
  it('gives the slide it is on, and what the plan has next, before it knows the word', () => {
    const report = follow(started(), 'lanterns drift across the');
    expect(report).toMatchObject({ at: 1000, shown: 0 });
    expect(report.places).toHaveLength(1);
    expect(report.places[0]).toMatchObject({
      index: 0,
      word: null,
      words: 9,
      next: [{ index: 1, label: 'Chorus', sure: 1 }],
    });
  });

  it('gives the last word when the slide is over', () => {
    const report = follow(started(), 'lanterns drift across the bay every sail is turning');
    expect(report.places[0]).toMatchObject({ index: 0, word: 8, words: 9, sure: 1, reason: 'slide_end' });
  });

  it('puts another slide first when its opening words are heard, wherever the plan is', () => {
    const report = follow(started(), 'lanterns drift copper bells beneath the tide');
    expect(report.places.map((place) => place.index)).toEqual([2, 0]);
    expect(report.places[0]!.sure).toBeGreaterThan(0.9);
  });

  it('knows a slide that has just been sung, and passes on when', () => {
    const follower = started();
    follow(follower, 'lanterns drift across the bay every sail is');
    const last = follower.hear({ text: 'turning', heardAt: 900, sung: { startAt: 300, endAt: 500 } });
    expect(last.sungAt).toBe(500);
    follower.moved(1, 'tracker', 900);
    expect(follower.shown).toBe(1);
    expect([follower.justSung(0), follower.justSung(2)]).toEqual([true, false]);
  });
});

describe('at the end of a slide', () => {
  const over = () => follow(started(), 'lanterns drift across the bay every sail is turning');
  const elsewhere = () => follow(started(), 'lanterns drift copper bells beneath the tide');

  it('shows the next one at once, unless it may not show ahead or the next is only a guess', () => {
    expect(timekeeper().decide(over(), 1234)).toEqual({
      index: 1,
      at: 1234,
      confidence: 1,
      margin: 1,
      reason: 'slide_end',
      label: 'Chorus',
    });
    expect(timekeeper({ showAhead: false }).decide(over(), 0)).toBeNull();
    const guess = over();
    guess.places[0]!.next[0]!.sure = 0.4;
    expect(timekeeper().decide(guess, 0)).toBeNull();
    guess.places[0]!.next = [];
    expect(timekeeper().decide(guess, 0)).toBeNull();
  });

  it('does nothing while the room is off script, however sure the place', () => {
    expect(timekeeper().decide({ ...over(), state: 'off_script' }, 0)).toBeNull();
    expect(timekeeper().decide({ ...elsewhere(), state: 'off_script' }, 0)).toBeNull();
  });

  it('goes where the words are only when they are sure enough and clear of the rest', () => {
    expect(timekeeper().decide(elsewhere(), 50)).toMatchObject({ index: 2, at: 50 });
    expect(timekeeper({ margin: 0.99 }).decide(elsewhere(), 0)).toBeNull();
    const unsure = elsewhere();
    unsure.places[0]!.sure = 0.89;
    expect(timekeeper().decide(unsure, 0)).toBeNull();
  });
});
