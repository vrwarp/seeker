/**
 * Mistakes, made on purpose: what a follower has to live with when the hearing, the planned order or the lyrics
 * are not right. What is said around the singing is put in by `speech.ts`.
 *
 * Everything is decided by the seed, so a result can be had again. Each kind of mistake draws its own chances,
 * one for each word: asking for later words as well does not change which ones are lost, and the words lost at
 * 10% are among those lost at 20%. So two runs differ by what was asked for and not by luck.
 */

import type { ScriptStep } from '../brain/scripted.ts';
import type { Item } from '../core/types.ts';
import type { Passage } from './measure.ts';

/** Words heard at a moment: the only kind of step there is anything to mishear in. */
export type HeardStep = Extract<ScriptStep, { say: string }>;

/** Shares are of the words, 0 to 1. Whatever is left out does not happen. */
export interface Damage {
  /** Sung, and never heard. */
  drop?: number;
  /** Heard as something that is no word of the song. */
  garble?: number;
  /** Heard, and never sung: one more word after this share of them. */
  extra?: number;
  /** Every word this much later than it would have been. */
  delayMs?: number;
  /** Each word up to this much earlier or later than that. Never before the word it follows. */
  jitterMs?: number;
  /** Mistakes in the planned order of the sections: one left out, one too many, or two the wrong way round. */
  planMistakes?: number;
  /** Words of the slides that are not quite what is sung: another form of the word, another small word, or none. */
  lyrics?: number;
  /** Sections that are sung and that nobody put in: on no slide, and not in the planned order. */
  missingSections?: number;
  /** Speech, which `speech.ts` puts in: a prayer about this long before the first line. */
  openingPrayerMs?: number;
  /** And after the last. */
  closingPrayerMs?: number;
  /** After this share of the slides, a few words called out: between two lines, over one, or the coming line's. */
  encouragement?: number;
}

/**
 * What goes wrong, by name. In real services the words and the order Seeker is given are right about nine times
 * in ten, so `clean` is the case that matters most.
 */
export const CASES = {
  clean: {},
  /** Most of the rest: a few words are not quite what is sung. */
  lyrics: { lyrics: 0.03 },
  /** About one song in thirty: a section is skipped, repeated, or changes places with the next. */
  order: { planMistakes: 1 },
  /** About one in fifty, and the worst: a whole stanza is sung that is on no slide. */
  missing: { missingSections: 1 },
  /** Not rare at all: what is said around the singing. */
  'opening-prayer': { openingPrayerMs: 30_000 },
  'closing-prayer': { closingPrayerMs: 30_000 },
  encouragement: { encouragement: 0.3 },
} as const satisfies Record<string, Damage>;
export type CaseName = keyof typeof CASES;

export type Seed = string | number;

/** What people call out between the lines, and what a recognizer makes of a cymbal. */
const STRAY = ['oh', 'yeah', 'hey', 'come', 'on', 'thank', 'you', 'and', 'the', 'so'];

/** What the listener hears instead of `steps`. */
export function damageHearing(steps: readonly HeardStep[], damage: Damage, seed: Seed): HeardStep[] {
  const { drop = 0, garble = 0, extra = 0, delayMs = 0, jitterMs = 0 } = damage;
  const lost = chances(seed, 'drop');
  const garbled = chances(seed, 'garble');
  const nonsense = chances(seed, 'nonsense');
  const added = chances(seed, 'extra');
  const stray = chances(seed, 'stray');
  const shaken = chances(seed, 'jitter');

  const heard: HeardStep[] = [];
  let before = 0;
  for (const step of steps) {
    const words: string[] = [];
    for (const word of step.say.split(/\s+/).filter(Boolean)) {
      const wrong = garbled() < garble;
      if (lost() >= drop) words.push(wrong ? madeUpWord(nonsense) : word);
      if (added() < extra) words.push(STRAY[Math.floor(stray() * STRAY.length)]!);
    }
    const atMs = Math.max(before, step.atMs + delayMs + jitterMs * (2 * shaken() - 1));
    if (words.length === 0) continue;
    before = atMs;
    heard.push({ ...step, atMs, say: words.join(' ') });
  }
  return heard;
}

/**
 * The item as somebody got it wrong: its sections, their order, the words of its slides. `sung` is the order the
 * sections were really sung in, for when the item itself is not given one.
 */
export function damagePlan(item: Item, damage: Damage, seed: Seed, sung = item.arrangement): Item {
  const { planMistakes = 0, lyrics = 0, missingSections = 0 } = damage;
  const damaged = { ...item };
  if (missingSections > 0) {
    const forgotten = forget(item, sung ?? [], missingSections, chances(seed, 'missing section'));
    damaged.cues = damaged.cues.filter((cue) => !forgotten.has(cue.label));
    if (damaged.arrangement)
      damaged.arrangement = damaged.arrangement.filter((label) => !forgotten.has(label));
  }
  if (damaged.arrangement && planMistakes > 0)
    damaged.arrangement = misorder(damaged.arrangement, planMistakes, chances(seed, 'plan'));
  if (lyrics > 0) {
    const wrong = chances(seed, 'lyrics');
    const how = chances(seed, 'misprint');
    damaged.cues = damaged.cues.map((cue) => {
      const text = cue.text.replace(/\S+/g, (word) => {
        const kind = how();
        return wrong() < lyrics ? misprint(word, kind) : word;
      });
      // A slide with no words left is another kind of slide, not a mistake in this one.
      return text.trim() === '' ? cue : { ...cue, text };
    });
  }
  return damaged;
}

/** What was sung, seen from a deck that may lack some of its slides: words of those are on no slide. */
export function sungWithout(sung: readonly Passage[], item: Item): Passage[] {
  const slides = new Set(item.cues.map((cue) => cue.index));
  return sung.map((passage) =>
    passage.slide === null || slides.has(passage.slide) ? passage : { ...passage, slide: null },
  );
}

/**
 * Sections nobody put in. One that is sung, not the one the song is opened on, and of those one that is sung the
 * least often: people forget the last verse, not the chorus.
 */
function forget(item: Item, sung: readonly string[], count: number, chance: () => number): Set<string> {
  const times = new Map<string, number>();
  for (const label of sung) if (label !== item.cues[0]?.label) times.set(label, (times.get(label) ?? 0) + 1);
  const forgotten = new Set<string>();
  while (forgotten.size < count && times.size > 0) {
    const fewest = Math.min(...times.values());
    const candidates = [...times.keys()].filter((label) => times.get(label) === fewest);
    const label = candidates[Math.floor(chance() * candidates.length)]!;
    forgotten.add(label);
    times.delete(label);
  }
  return forgotten;
}

/** The small words that one version of a song has and another has not. */
const SMALL = ['the', 'a', 'my', 'your', 'our', 'and', 'for', 'to', 'this', 'that'];

/** A word as another version of the song has it. */
function misprint(word: string, kind: number): string {
  if (kind < 1 / 3) return '';
  if (kind < 2 / 3) return /s$/i.test(word) ? word.slice(0, -1) : `${word}s`;
  const others = SMALL.filter((small) => small !== word.toLowerCase());
  return others[Math.floor((kind * 3 - 2) * others.length)]!;
}

/** The first section stays: somebody has opened the song there. */
function misorder(order: readonly string[], mistakes: number, chance: () => number): string[] {
  const wrong = [...order];
  for (let made = 0; made < mistakes && wrong.length > 2; made += 1) {
    const at = 1 + Math.floor(chance() * (wrong.length - 1));
    const kind = chance();
    const next = wrong[at + 1];
    if (kind < 1 / 3 && next !== undefined && next !== wrong[at])
      wrong.splice(at, 2, next, wrong[at]!); // the wrong way round
    else if (kind < 2 / 3) wrong.splice(at, 1);
    else wrong.splice(at, 0, wrong[at]!);
  }
  return wrong;
}

function madeUpWord(chance: () => number): string {
  const letter = (of: string) => of[Math.floor(chance() * of.length)]!;
  let word = '';
  for (let left = 1 + Math.floor(chance() * 3); left > 0; left -= 1)
    word += letter('bdfgklmnprstvz') + letter('aeiou');
  return word;
}

/** Even chances from 0 to 1, the same ones for the same seed and purpose (mulberry32 from an FNV-1a hash). */
export function chances(seed: Seed, purpose: string): () => number {
  let state = 2166136261;
  for (const character of `${seed}/${purpose}`)
    state = Math.imul(state ^ character.codePointAt(0)!, 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}
