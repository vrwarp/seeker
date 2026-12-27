/** What the on-Mac listener has to know of a song before it starts: the words, the order, and the breaks. */

import { expandArrangement } from '../../core/tracker.ts';
import type { Item } from '../../core/types.ts';

export interface EarsSong {
  /** The words of each slide, by its number in the deck. */
  slides: Record<string, string>;
  /** The slides in the order planned, repeats included. */
  order: number[];
  /** Between a slide and the one planned next: how many times four measures nobody sings. */
  breaks: [from: number, to: number, times: number][];
}

/** Parts of a song with no words, as set lists name them. The words come off the screen for these. */
const BREAK =
  /^(turn\s*around|instrumental|interlude|intro|re-?intro|solo|music(al)? (break|interlude)|break)\b/i;

/**
 * Lay an item out for the listener. Without an arrangement, or with one that names no slide, the order is the deck's.
 * A break before the first slide or after the last needs nothing: no slide is waiting for it to end.
 */
export function earsSong(item: Item): EarsSong {
  const slides: Record<string, string> = {};
  for (const cue of item.cues) slides[cue.index] = cue.text;
  const order: number[] = [];
  const breaks: EarsSong['breaks'] = [];
  let times = 0;
  for (const part of expandArrangement(item.cues, item.arrangement ?? null)) {
    const [first] = part.indices;
    if (first === undefined) {
      if (BREAK.test(part.entry)) times += 1;
      continue;
    }
    const before = order.at(-1);
    if (times > 0 && before !== undefined) breaks.push([before, first, times]);
    times = 0;
    order.push(...part.indices);
  }
  return order.length > 0
    ? { slides, order, breaks }
    : { slides, order: item.cues.map((cue) => cue.index), breaks: [] };
}
