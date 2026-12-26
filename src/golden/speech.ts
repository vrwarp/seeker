/**
 * What is said around the singing: a prayer before the first line, another after the last, and words of
 * encouragement between and over the lines.
 *
 * Unlike the mistakes in `damage.ts` this is no accident. It happens in every service, and the words are often the
 * song's own: people pray about what they are about to sing, and a leader says the coming line to bring the room
 * in. So the sentences here, which are made up, borrow words from the slides of the song they are put into.
 */

import type { Item } from '../core/types.ts';
import { chances, type Damage, type HeardStep, type Seed } from './damage.ts';
import type { Passage } from './measure.ts';

/** A song being sung: what is heard of it, what is really sung, and how long the sound is. */
export interface Singing {
  steps: readonly HeardStep[];
  sung: readonly Passage[];
  lengthMs: number;
}

export interface Speech {
  kind: 'opening-prayer' | 'closing-prayer' | 'between-lines' | 'line-ahead' | 'over-a-line';
  startMs: number;
  endMs: number;
}

/** How long after a spoken word is over it is heard: what the perfect listener takes for a sung one. */
const HEARD_AFTER_MS = 400;
const PRAYED_WORD_MS = 330;
/** Called out over the music, faster. */
const CALLED_WORD_MS = 250;
/** Between two sentences of a prayer, and between a prayer and the song. */
const BREATH_MS = 700;
const HUSH_MS = 1500;
/** Somebody opens the song, and then the prayer begins. */
const OPENING_MS = 1000;

/** `_` is a word of the song. */
const PRAYERS = [
  'Lord we thank you for this day and for the _ that brought us here',
  'we come before you with open hands and we bring you our _ and our _',
  'some of us are tired this morning and some of us are full of joy',
  'would you meet us in the _ and quiet every other voice',
  'we praise your holy name because you are good to us',
  'teach our hearts to sing about _ the way that you see it',
  'be with those who are not able to be here with us today',
  'help us to remember the _ when the week is long',
  'let your grace and your light fill this room and every home',
  'the glory is yours tonight and so is every bit of our love',
  'as we stand together now let _ and _ be on our lips',
  'you are worthy of everything that we could ever say',
];
const CALLS = [
  'come on church',
  'sing it out',
  'yes Lord',
  'lift up your voice',
  'everybody now',
  'we believe it',
  'with all your heart',
  'thank you Jesus',
  'one more time',
];

/** The same singing with speech put into it. A prayer before it moves the whole song later. */
export function addSpeech(
  { steps, sung, lengthMs }: Singing,
  item: Item,
  damage: Damage,
  seed: Seed,
): { steps: HeardStep[]; sung: Passage[]; lengthMs: number; speech: Speech[] } {
  const { openingPrayerMs = 0, closingPrayerMs = 0, encouragement = 0 } = damage;
  const speech: Speech[] = [];
  const said: HeardStep[] = [];
  const say = (kind: Speech['kind'], startMs: number, words: readonly string[], wordMs: number) => {
    words.forEach((word, at) => {
      said.push({ atMs: startMs + wordMs * (at + 1) + HEARD_AFTER_MS, say: word });
    });
    speech.push({ kind, startMs, endMs: startMs + wordMs * words.length });
  };
  const pray = (kind: Speech['kind'], startMs: number, forMs: number) => {
    const chance = chances(seed, kind);
    const own = item.cues.flatMap((cue) => cue.text.split(/[^\p{L}']+/u)).filter((word) => word.length > 3);
    let t = startMs;
    for (let left = [...PRAYERS]; t < startMs + forMs; ) {
      if (left.length === 0) left = [...PRAYERS];
      const [sentence] = left.splice(Math.floor(chance() * left.length), 1);
      for (const word of sentence!.split(' ')) {
        t += PRAYED_WORD_MS;
        const spoken = word === '_' ? (own[Math.floor(chance() * own.length)] ?? 'song') : word;
        said.push({ atMs: t + HEARD_AFTER_MS, say: spoken });
      }
      t += BREATH_MS;
    }
    speech.push({ kind, startMs, endMs: t - BREATH_MS });
  };

  let later = 0;
  if (openingPrayerMs > 0) {
    pray('opening-prayer', OPENING_MS, openingPrayerMs);
    later = speech[0]!.endMs + HUSH_MS;
  }
  const song = sung.map((passage) => ({
    ...passage,
    startMs: passage.startMs + later,
    lastWordMs: passage.lastWordMs + later,
    endMs: passage.endMs + later,
  }));
  const heard = steps.map((step) => ({
    ...step,
    atMs: step.atMs + later,
    ...(step.sung ? { sung: { startMs: step.sung.startMs + later, endMs: step.sung.endMs + later } } : {}),
  }));

  if (encouragement > 0) {
    const often = chances(seed, 'encouragement');
    const which = chances(seed, 'encouragement kind');
    const what = chances(seed, 'encouragement words');
    song.forEach((next, at) => {
      const before = song[at - 1];
      if (!before) return;
      const kind = which();
      const words = what();
      if (often() >= encouragement) return;
      const call = CALLS[Math.floor(words * CALLS.length)]!.split(' ');
      const coming = item.cues.find((cue) => cue.index === next.slide)?.text.split(/\s+/) ?? [];
      if (kind < 1 / 3 && coming.length > 0) {
        // The first words of the coming line, over by the time it is sung if there is room for that.
        const line = coming.slice(0, words < 0.5 ? 3 : 4);
        const startMs = Math.max(before.endMs, next.startMs - CALLED_WORD_MS * line.length);
        say('line-ahead', startMs, line, CALLED_WORD_MS);
      } else if (kind < 2 / 3) say('between-lines', before.endMs, call, CALLED_WORD_MS);
      else {
        const into = 0.3 * (before.lastWordMs - before.startMs);
        say('over-a-line', before.startMs + into, call, CALLED_WORD_MS);
      }
    });
  }

  let endMs = lengthMs + later;
  if (closingPrayerMs > 0) {
    const over = song.reduce((last, passage) => Math.max(last, passage.endMs), 0);
    pray('closing-prayer', over + HUSH_MS, closingPrayerMs);
    endMs = Math.max(endMs, speech.at(-1)!.endMs + HUSH_MS);
  }
  return {
    steps: [...heard, ...said].sort((a, b) => a.atMs - b.atMs),
    sung: song,
    lengthMs: endMs,
    speech: speech.sort((a, b) => a.startMs - b.startMs),
  };
}
