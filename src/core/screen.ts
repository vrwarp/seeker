/**
 * Does a slide number mean what Seeker thinks it means?
 *
 * Seeker knows a deck as a numbered list of slides and asks the presenter for slides by number. If the presenter
 * numbers them differently from the list it handed over (ProPresenter with an arrangement selected, a presenter
 * that skips hidden slides when it counts), every command lands on the wrong slide and nothing in the numbers
 * shows it. The words do: a presenter that can say what is on screen lets Seeker compare them with the slide it
 * believes is showing.
 *
 * The comparison is deliberately slow to accuse. `mismatch` is returned only when the words on screen clearly
 * belong to another slide of the list and clearly not to the expected one; anything less certain is `unknown`,
 * which changes nothing.
 */

import { tokens } from './similarity.ts';
import type { Cue } from './types.ts';

export type ScreenVerdict =
  /** The words on screen are the expected slide's. */
  | { verdict: 'match' }
  /** The words on screen are another slide's: `shows` is that slide's index in the list. */
  | { verdict: 'mismatch'; shows: number }
  /** Too little to go on: no words, a slide outside the list, wording that fits nothing well. */
  | { verdict: 'unknown' };

/** Fewer words than this cannot tell one slide from another ("Amen", a title). */
const MIN_WORDS = 4;
/** At least this share of the shorter text in common: the same slide. */
const SAME = 0.75;
/** At least this share in common with another slide, */
const ELSEWHERE = 0.9;
/** and less than this with the expected one, before the numbering is called wrong. */
const DOUBT = 0.5;

/** The share of the shorter text's words that the other text also has, counting repeats. 0 to 1. */
export function wordOverlap(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const left = new Map<string, number>();
  for (const word of b) left.set(word, (left.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of a) {
    const count = left.get(word) ?? 0;
    if (count === 0) continue;
    shared += 1;
    left.set(word, count - 1);
  }
  return shared / Math.min(a.length, b.length);
}

/** What a cue's slide may read: the words shown, and the words heard when the two differ. */
function wordings(cue: Cue): string[][] {
  return [cue.display ?? '', cue.text].map((text) => tokens(text)).filter((words) => words.length > 0);
}

function best(shown: readonly string[], cue: Cue, minWords = 1): number {
  let top = 0;
  for (const words of wordings(cue)) {
    if (words.length >= minWords) top = Math.max(top, wordOverlap(shown, words));
  }
  return top;
}

/**
 * Compare the words on screen with the slide the presenter says is showing.
 *
 * @param cues the item's slides
 * @param index the slide the presenter reports
 * @param screenText the words the presenter says are on screen
 */
export function checkScreen(cues: readonly Cue[], index: number, screenText: string): ScreenVerdict {
  const shown = tokens(screenText);
  if (shown.length < MIN_WORDS) return { verdict: 'unknown' };

  const expected = cues.find((cue) => cue.index === index);
  const own = expected ? best(shown, expected) : 0;
  if (own >= SAME) return { verdict: 'match' };

  let other: { index: number; overlap: number } | null = null;
  for (const cue of cues) {
    if (cue.index === index) continue;
    // A slide of a few words is found inside many others, so it proves nothing here.
    const overlap = best(shown, cue, MIN_WORDS);
    if (other === null || overlap > other.overlap) other = { index: cue.index, overlap };
  }
  if (other !== null && other.overlap >= ELSEWHERE && own < DOUBT) {
    return { verdict: 'mismatch', shows: other.index };
  }
  return { verdict: 'unknown' };
}
