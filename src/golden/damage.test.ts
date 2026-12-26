/**
 * What mistakes do: first the damage itself, then how today's tracker stands up to it.
 *
 * The limits in the second half are what the tracker really does, with some room, and not what is wanted of it.
 * They are there to notice a change that makes it worse. A better follower should be given tighter ones of its own.
 */

import { describe, expect, it } from 'vitest';
import type { Item, SeekerEvent } from '../core/types.ts';
import { CASES, type Damage, damageHearing, damagePlan, type HeardStep, sungWithout } from './damage.ts';
import {
  duringSpeech,
  measureSong,
  missingWords,
  type Passage,
  percentile,
  total,
  type Unscripted,
} from './measure.ts';
import { PERFECT_DELAY_MS, replayScripted, screenOf } from './replay.ts';
import { addSpeech } from './speech.ts';

const steps = (count: number): HeardStep[] =>
  Array.from({ length: count }, (_, at) => ({ atMs: 1000 + 400 * at, say: `word${at}` }));
const words = (heard: readonly HeardStep[]) => heard.map((step) => step.say);

describe('damaged hearing', () => {
  it('is the same every time for one seed, and another for another', () => {
    const damage = { drop: 0.2, garble: 0.2, extra: 0.2, jitterMs: 300 };
    expect(damageHearing(steps(200), damage, 'a')).toEqual(damageHearing(steps(200), damage, 'a'));
    expect(damageHearing(steps(200), damage, 'a')).not.toEqual(damageHearing(steps(200), damage, 'b'));
  });

  it('changes nothing when there is no damage', () => {
    expect(damageHearing(steps(20), {}, 1)).toEqual(steps(20));
  });

  it('loses about the share asked for, and more of the same when more is asked for', () => {
    const some = words(damageHearing(steps(1000), { drop: 0.1 }, 1));
    const more = words(damageHearing(steps(1000), { drop: 0.3 }, 1));
    expect(some.length).toBeGreaterThan(860);
    expect(some.length).toBeLessThan(940);
    expect(more.every((word) => some.includes(word))).toBe(true);
    expect(damageHearing(steps(50), { drop: 1 }, 1)).toEqual([]);
  });

  it('garbles words in their place, and the same ones whatever else goes wrong', () => {
    const alone = words(damageHearing(steps(1000), { garble: 0.1 }, 1));
    expect(alone).toHaveLength(1000);
    const wrong = alone.flatMap((word, at) => (word === `word${at}` ? [] : [at]));
    expect(wrong.length).toBeGreaterThan(60);
    expect(wrong.length).toBeLessThan(140);
    const late = words(damageHearing(steps(1000), { garble: 0.1, jitterMs: 200, delayMs: 50 }, 1));
    expect(late).toEqual(alone);
  });

  it('adds words nobody sang', () => {
    const heard = words(damageHearing(steps(1000), { extra: 0.1 }, 1))
      .join(' ')
      .split(' ');
    expect(heard.length).toBeGreaterThan(1060);
    expect(heard.filter((word) => word.startsWith('word'))).toEqual(words(steps(1000)));
  });

  it('delays every word, and shakes the moments without changing the order', () => {
    expect(damageHearing(steps(3), { delayMs: 600 }, 1).map((step) => step.atMs)).toEqual([1600, 2000, 2400]);
    const at = damageHearing(steps(500), { jitterMs: 1000 }, 1).map((step) => step.atMs);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at.some((ms, i) => ms !== 1000 + 400 * i)).toBe(true);
    expect(at.every((ms, i) => ms >= 400 * i)).toBe(true);
  });

  it('works on single words of a piece that has several, and keeps when it was sung', () => {
    const piece: HeardStep = {
      atMs: 100,
      say: Array.from({ length: 100 }, (_, at) => `word${at}`).join(' '),
      sung: { startMs: 0, endMs: 90 },
    };
    const [heard, ...rest] = damageHearing([piece], { drop: 0.5, delayMs: 50 }, 1);
    expect(rest).toEqual([]);
    expect(heard).toMatchObject({ atMs: 150, sung: { startMs: 0, endMs: 90 } });
    expect(heard!.say.split(' ').length).toBeLessThan(70);
    expect(heard!.say.split(' ').length).toBeGreaterThan(30);
  });
});

// A made-up song. Two lines to a slide; the verses open alike, as verses do.
const SLIDES: [string, string][] = [
  ['Verse 1', 'Lanterns drift across the bay\nevery sail is turning home'],
  ['Verse 1', 'Father counts the boats by name\nmother sets the kettle on'],
  ['Chorus', 'Sing it over stone and foam\nmorning has a friend in you'],
  ['Chorus', 'Nothing sleeps beneath the hill\nbut it wakes to hear the tune'],
  ['Verse 2', 'Lanterns drift along the shore\ncopper bells begin to ring'],
  ['Verse 2', 'Seven gulls upon the wall\nargue over yesterday'],
  ['Bridge', 'Higher than the water climbs\nlower than the anchor lies'],
  ['Bridge', 'Someone kept a window bright\nsomeone left the gate undone'],
];
const PLAN = ['Verse 1', 'Chorus', 'Verse 2', 'Chorus', 'Bridge', 'Bridge', 'Chorus'];
const song: Item = {
  id: 'lamp',
  kind: 'song',
  title: 'The Harbour Lamp',
  deck: { driver: 'memory', id: 'lamp' },
  arrangement: PLAN,
  cues: SLIDES.map(([label, text], index) => ({ index, label, text, match: 'verbatim' })),
};

/** The song sung as planned: a word every 400 ms, and 1.2 s of breath after each slide. */
function sing(): { sung: Passage[]; steps: HeardStep[]; lengthMs: number } {
  const sung: Passage[] = [];
  const heard: HeardStep[] = [];
  let t = 2000;
  for (const section of PLAN) {
    for (const cue of song.cues.filter((candidate) => candidate.label === section)) {
      const startMs = t;
      for (const say of cue.text.split(/\s+/)) {
        heard.push({ atMs: t + 350 + PERFECT_DELAY_MS, say });
        t += 400;
      }
      sung.push({ slide: cue.index, startMs, lastWordMs: t - 400, endMs: t - 50 });
      t += 1200;
    }
  }
  return { sung, steps: heard, lengthMs: t + 3000 };
}

describe('damaged plans', () => {
  it('gets the order wrong as often as asked, but not where the song starts', () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const once = damagePlan(song, { planMistakes: 1 }, seed);
      expect(once.arrangement).not.toEqual(PLAN);
      expect(once.arrangement![0]).toBe('Verse 1');
      expect(Math.abs(once.arrangement!.length - PLAN.length)).toBeLessThanOrEqual(1);
      expect(once.cues).toEqual(song.cues);
    }
    expect(song.arrangement).toBe(PLAN);
    expect(
      damagePlan({ ...song, arrangement: undefined }, { planMistakes: 2 }, 1).arrangement,
    ).toBeUndefined();
  });

  it('gets words of the lyrics wrong, and leaves no slide without any', () => {
    const wrong = damagePlan(song, { lyrics: 0.2 }, 1);
    expect(wrong.arrangement).toEqual(PLAN);
    const changed = wrong.cues.filter((cue, at) => cue.text !== song.cues[at]!.text);
    expect(changed.length).toBeGreaterThan(3);
    expect(damagePlan(song, { lyrics: 1 }, 1).cues.every((cue) => cue.text.trim() !== '')).toBe(true);
    expect(damagePlan(song, {}, 1)).toEqual(song);
  });

  it('leaves out a whole section that is sung, from the slides and the order, but not from the singing', () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const short = damagePlan(song, CASES.missing, seed);
      // Verse 2 is the only one sung just once, besides the one the song is opened on.
      expect(short.arrangement).toEqual(PLAN.filter((label) => label !== 'Verse 2'));
      expect(short.cues.map((cue) => cue.index)).toEqual([0, 1, 2, 3, 6, 7]);
      const { sung } = sing();
      expect(sungWithout(sung, short).map((passage) => passage.slide)).toEqual(
        sung.map(({ slide }) => (slide === 4 || slide === 5 ? null : slide)),
      );
    }
    // Without a planned order to go by, it has to be told what was sung.
    const { arrangement: _none, ...unplanned } = song;
    expect(damagePlan(unplanned, CASES.missing, 1, PLAN).cues).toHaveLength(6);
  });
});

describe('speech put in', () => {
  const lyrics = new Set(SLIDES.flatMap(([, text]) => text.toLowerCase().split(/\s+/)));
  const saidIn = (spoken: ReturnType<typeof addSpeech>, at: number) => {
    const { startMs, endMs } = spoken.speech[at]!;
    return words(spoken.steps.filter((step) => step.atMs > startMs + 400 && step.atMs <= endMs + 400));
  };

  it('is the same every time, and nothing at all when none is asked for', () => {
    expect(addSpeech(sing(), song, CASES.encouragement, 3)).toEqual(
      addSpeech(sing(), song, CASES.encouragement, 3),
    );
    expect(addSpeech(sing(), song, {}, 1)).toEqual({ ...sing(), speech: [] });
  });

  it('comes before the first line as a prayer that uses some of the song’s own words', () => {
    const plain = sing();
    const spoken = addSpeech(plain, song, CASES['opening-prayer'], 1);
    expect(spoken.speech).toHaveLength(1);
    const { kind, startMs, endMs } = spoken.speech[0]!;
    expect(kind).toBe('opening-prayer');
    expect(startMs).toBeGreaterThan(0); // somebody opened the song first
    expect(endMs - startMs).toBeGreaterThan(25_000);
    // The song is as it was, only later.
    const later = spoken.sung[0]!.startMs - plain.sung[0]!.startMs;
    expect(spoken.sung[0]!.startMs).toBeGreaterThan(endMs);
    expect(spoken.sung.map((passage) => passage.startMs - later)).toEqual(
      plain.sung.map((passage) => passage.startMs),
    );
    expect(spoken.steps.slice(-plain.steps.length).map((step) => step.atMs - later)).toEqual(
      plain.steps.map((step) => step.atMs),
    );
    expect(spoken.lengthMs).toBe(plain.lengthMs + later);
    const shared = saidIn(spoken, 0).filter((word) => lyrics.has(word) && word.length > 3);
    expect(shared.length).toBeGreaterThan(3);
  });

  it('comes after the last line without moving the song', () => {
    const plain = sing();
    const spoken = addSpeech(plain, song, CASES['closing-prayer'], 1);
    expect(spoken.sung).toEqual(plain.sung);
    expect(spoken.speech[0]!.startMs).toBeGreaterThan(plain.sung.at(-1)!.endMs);
    expect(spoken.lengthMs).toBeGreaterThan(spoken.speech[0]!.endMs);
    expect(saidIn(spoken, 0).length).toBeGreaterThan(50);
  });

  it('comes between and over the lines, sometimes as the words of the line to come', () => {
    const kinds = new Map<string, string>();
    const plain = sing();
    for (let seed = 1; seed <= 10; seed += 1) {
      const spoken = addSpeech(plain, song, CASES.encouragement, seed);
      expect(spoken.sung).toEqual(plain.sung);
      expect(spoken.steps.map((step) => step.atMs)).toEqual(
        spoken.steps.map((step) => step.atMs).sort((a, b) => a - b),
      );
      spoken.speech.forEach((speech, at) => {
        kinds.set(speech.kind, saidIn(spoken, at).join(' '));
        const next = plain.sung.find((passage) => passage.startMs >= speech.endMs);
        if (speech.kind === 'line-ahead') {
          const text = song.cues[next!.slide!]!.text.replace('\n', ' ');
          expect(saidIn(spoken, at).join(' ')).toContain(text.split(' ').slice(0, 3).join(' '));
        }
      });
    }
    expect([...kinds.keys()].sort()).toEqual(['between-lines', 'line-ahead', 'over-a-line']);
  });
});

describe('today’s tracker and mistakes', () => {
  const SINGINGS = 10;

  async function measured(damage: Damage, given: Item) {
    const songs = [];
    const missing: Unscripted[] = [];
    const spoken: Unscripted[] = [];
    for (let seed = 1; seed <= SINGINGS; seed += 1) {
      const events: SeekerEvent[] = [];
      const { sung, steps: heard, lengthMs, speech } = addSpeech(sing(), song, damage, seed);
      const item = damagePlan(given, damage, seed, PLAN);
      await replayScripted(damageHearing(heard, damage, seed), lengthMs, {
        item,
        policy: {},
        onEvent: (event) => events.push(event),
      });
      const truth = sungWithout(sung, item);
      songs.push(measureSong(truth, screenOf(events), { given: true }));
      missing.push(...missingWords(truth, screenOf(events)));
      spoken.push(...duringSpeech(truth, screenOf(events), speech));
    }
    return { totals: total(songs), missing, spoken };
  }
  const { arrangement: _none, ...unplanned } = song;
  // Limits: the share of slides late or never up, wrong slides a song, the recovery nine in ten are within,
  // and how many losses in ten songs are never recovered.
  const limits: [string, Damage, Item, { missed: number; wrong: number; within: number; lost: number }][] = [
    ['nothing wrong', {}, song, { missed: 0, wrong: 0, within: 0, lost: 0 }],
    ['words up to 0.3 s early or late', { jitterMs: 300 }, song, { missed: 0, wrong: 0, within: 0, lost: 0 }],
    ['words 0.6 s later', { delayMs: 600 }, song, { missed: 0, wrong: 0, within: 0, lost: 0 }],
    ['one word in ten garbled', { garble: 0.1 }, song, { missed: 0.3, wrong: 0.3, within: 6000, lost: 1 }],
    [
      'one word in ten that nobody sang',
      { extra: 0.1 },
      song,
      { missed: 0.25, wrong: 0.3, within: 9000, lost: 2 },
    ],
    // Known to be weak: more than half the slides are late.
    [
      'one word in ten lost and one in ten garbled',
      { drop: 0.1, garble: 0.1, jitterMs: 150 },
      song,
      { missed: 0.7, wrong: 0.4, within: 14000, lost: 4 },
    ],
    ['a few words not quite right', CASES.lyrics, song, { missed: 0.08, wrong: 0.2, within: 3000, lost: 1 }],
    [
      'one mistake in the planned order',
      CASES.order,
      song,
      { missed: 0.32, wrong: 1.8, within: 2500, lost: 0 },
    ],
    [
      'two mistakes in the planned order',
      { planMistakes: 2 },
      song,
      { missed: 0.4, wrong: 2.2, within: 2500, lost: 0 },
    ],
    [
      'one word in ten wrong on the slides',
      { lyrics: 0.1 },
      song,
      { missed: 0.25, wrong: 0.3, within: 6000, lost: 2 },
    ],
    ['no planned order at all', {}, unplanned, { missed: 0.4, wrong: 1.5, within: 2500, lost: 0 }],
  ];

  it.each(limits)('%s', async (_name, damage, given, limit) => {
    const { totals } = await measured(damage, given);
    const got = {
      missed: (totals.late + totals.never) / totals.changes,
      wrong: totals.wrongSlides / totals.songs,
      within: totals.worstTenthRecoveryMs ?? 0,
      lost: totals.neverRecovered,
    };
    expect(totals.changes).toBe(13 * SINGINGS); // every slide but the one the song was opened on
    for (const [what, most] of Object.entries(limit))
      expect(got[what as keyof typeof got], what).toBeLessThanOrEqual(most);
  });

  it.each([
    ['with a planned order', song, { changes: 0, backMs: 0 }],
    // The next slide of the deck is up by then, so the chorus has to be heard before it is shown.
    ['without one', unplanned, { changes: 1, backMs: 2500 }],
  ])('a stanza that is on no slide, %s', async (_name, given, limit) => {
    const { totals, missing } = await measured(CASES.missing, given);
    expect(totals.changes).toBe(11 * SINGINGS); // the two slides of the stanza are not asked for
    expect(missing).toHaveLength(SINGINGS);
    for (const { changes, backMs } of missing) {
      expect(changes).toBeLessThanOrEqual(limit.changes);
      expect(backMs).not.toBeNull();
      expect(backMs).toBeLessThanOrEqual(limit.backMs);
    }
  });

  it.each(['opening-prayer', 'closing-prayer'] as const)('an %s moves nothing', async (name) => {
    for (const given of [song, unplanned]) {
      const { spoken } = await measured(CASES[name], given);
      expect(spoken).toHaveLength(SINGINGS);
      expect(spoken.filter(({ changes }) => changes > 0)).toEqual([]);
    }
  });

  it.each([
    ['with a planned order', song, { astray: 0.05, missed: 0.08, within: 2500 }],
    // Words between two lines get in the way of hearing where the song went, when only the words can say.
    ['without one', unplanned, { astray: 0.15, missed: 0.42, within: 7000 }],
  ])('words of encouragement, %s', async (_name, given, limit) => {
    const { totals, spoken } = await measured(CASES.encouragement, given);
    expect(spoken.length).toBeGreaterThan(30);
    const astray = spoken.reduce((sum, speech) => sum + speech.astray, 0) / spoken.length;
    expect(astray).toBeLessThanOrEqual(limit.astray);
    expect((totals.late + totals.never) / totals.changes).toBeLessThanOrEqual(limit.missed);
    expect(spoken.filter((speech) => speech.returns && speech.backMs === null)).toEqual([]);
    expect(
      percentile(
        spoken.map((speech) => speech.backMs ?? 0),
        0.9,
      ),
    ).toBeLessThanOrEqual(limit.within);
  });
});
