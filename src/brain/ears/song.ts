/** What the on-Mac listener has to know of a song before it starts: the words, the order, its sections, and the breaks. */

import { expandArrangement } from '../../core/tracker.ts';
import type { Item } from '../../core/types.ts';
import { writtenBars } from '../../plan/arrangement.ts';

export interface EarsSong {
  /** The words of each slide, by its number in the deck. */
  slides: Record<string, string>;
  /** The slides in the order planned, repeats included. */
  order: number[];
  /**
   * `false`: nobody planned it, `order` is the deck's, with every section once. The listener then goes by the order of the
   * last time, if it can.
   */
  planned: boolean;
  /** Between a slide and the one planned next: how many times four measures nobody sings. A half is two measures. */
  breaks: [from: number, to: number, times: number][];
  /** Where in `order` each section begins: bands leave the plan at the end of one. Empty when the deck does not say. */
  sections: number[];
  /** What each of `sections` is called, for the check after the service. */
  names: string[];
}

/** Parts of a song with no words, as set lists name them. The words come off the screen for these. */
const BREAK =
  /^(turn\s*around|instrumental|interlude|intro|re-?intro|solo|music(al)? (break|interlude)|break)\b/i;

/** The measures of a break that says nothing of its length, as the listener has them too. */
const BREAK_BARS = 4;

/**
 * Lay an item out for the listener. Without an arrangement, or with one that names no slide, the order is the deck's,
 * and its empty slides are the breaks. A break before the first slide or after the last needs
 * nothing: no slide is waiting for it to end.
 */
export function earsSong(item: Item): EarsSong {
  const slides: Record<string, string> = {};
  for (const cue of item.cues) slides[cue.index] = cue.text;
  const order: number[] = [];
  const breaks: EarsSong['breaks'] = [];
  const sections: number[] = [];
  const names: string[] = [];
  let times = 0;
  for (const part of expandArrangement(item.cues, item.arrangement ?? null)) {
    const [first] = part.indices;
    if (first === undefined) {
      // Bars that are written out count as written. A break that is only named is taken for four.
      const bars = writtenBars(part.entry);
      if (bars !== null) times += bars / BREAK_BARS;
      else if (BREAK.test(part.entry)) times += 1;
      continue;
    }
    const before = order.at(-1);
    if (times > 0 && before !== undefined) breaks.push([before, first, times]);
    times = 0;
    sections.push(order.length);
    names.push(part.entry);
    order.push(...part.indices);
  }
  if (order.length > 0) return { slides, order, planned: true, breaks, sections, names };
  return { slides, ...deckOrder(item) };
}

/**
 * The deck as it stands. Singing stops at an empty slide between two different sections. Between two rounds of the same
 * section the band goes straight on, and a blank would hide the first words.
 */
function deckOrder(item: Item): Omit<EarsSong, 'slides'> {
  // A slide called "Blank" is one, whatever small print is on it.
  const blank = (cue: Item['cues'][number]) => /^blank$/i.test(cue.label.trim());
  const sung = item.cues.filter((cue) => !blank(cue));
  if (sung.length === 0)
    return { order: item.cues.map((cue) => cue.index), planned: false, breaks: [], sections: [], names: [] };
  const empty = [...(item.empty ?? []), ...item.cues.filter(blank).map((cue) => cue.index)];
  const breaks: EarsSong['breaks'] = [];
  for (const [at, to] of sung.entries()) {
    const from = sung[at - 1];
    if (!from || (to.label !== '' && to.label === from.label)) continue;
    if (empty.some((index) => index > from.index && index < to.index)) breaks.push([from.index, to.index, 1]);
  }
  const sections = deckSections(sung);
  const names = sections.map((at) => sung[at]?.label ?? '');
  const planned = laidOut(sections.map((at) => sung[at]!));
  return { order: sung.map((cue) => cue.index), planned, breaks, sections, names };
}

/**
 * Whether the deck is in the order of the service, as ordo hands a song over that has an arrangement: a section that is sung
 * again after another one is there again. The same slides twice in a row say nothing: they may be how the deck was made.
 * `sections`: the first slide of each.
 */
function laidOut(sections: Item['cues']): boolean {
  const begins = sections.map(({ label, text }) => `${label}\n${text}`);
  return begins.some((begin, at) => begin !== begins[at - 1] && begins.indexOf(begin) < at);
}

/**
 * A section goes on as long as the label stays the same. When the words it began with come again, it is the next round
 * of it. A deck with no labels, or one for everything, does not say where its sections are.
 */
function deckSections(cues: Item['cues']): number[] {
  if (new Set(cues.map((cue) => cue.label)).size < 2) return [];
  const starts: number[] = [];
  let first: Item['cues'][number] | undefined;
  for (const [at, cue] of cues.entries()) {
    if (first && cue.label === first.label && cue.text !== first.text) continue;
    first = cue;
    starts.push(at);
  }
  return starts;
}
