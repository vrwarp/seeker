/**
 * Arrangements: the order a song's sections will be performed in.
 *
 * A worship leader's arrangement arrives as a line on a planning sheet ("V1, C, V2, C x2, B, C") or a numbered
 * list, written in shorthand and with notes for the band. `parseArrangement` turns that into section names;
 * `resolveArrangement` maps the names onto the labels the deck really uses, and says which it could not place.
 *
 * An arrangement is a plan, never a guarantee: the tracker treats it as a prior, so an entry that matches no slide
 * costs nothing. That is why nothing here throws.
 *
 * Ported from the Python daemon's `_expand_arrangement_abbrev`, whose abbreviation table it keeps. Two things the
 * Python got wrong are fixed: a full name keeps its number ("Chorus 2" used to collapse to "Chorus"), and "x2"
 * repeats the entry instead of vanishing.
 */

import type { Cue } from '../core/types.ts';
import { formatSectionName, isTimingGap, labelKey, parseSectionName, type SectionName } from './sections.ts';

// Planning tools paste zero-width characters between lines; they are never part of a name.
const INVISIBLE = /\u200b|\u200c|\u200d|\u2060|\ufeff/g;
// Entries on one line: commas, semicolons, pipes and arrows ("V1 > C > V2", "V1 -> C", "V1 → C").
const SEPARATOR = /\s*(?:->|=>|[,;|>\u2192\u21d2\u2794\u279c\u00bb])\s*/;
// "3. Chorus", "3) Chorus", "- Chorus".
const NUMBERING = /^\s*(?:[-*\u2022]\s+)?(?:\d{1,3}[.):]\s*)?/;
// A performance note: "V2 - Susanna", "Chorus – a cappella". A hyphen needs a space after it, or "Pre-Chorus"
// would lose its second half.
const NOTE = /\s*(?:-\s+|[\u2013\u2014]\s*)/;
const BRACKETED = /[([]([^)\]]*)[)\]]/g;
const REPEAT_ONLY = /^(?:[x\u00d7]\s?(\d{1,2})|(\d{1,2})\s?[x\u00d7])$/i;
const REPEAT = /(?:^|\s)(?:[x\u00d7]\s?(\d{1,2})|(\d{1,2})\s?[x\u00d7])(?=\s|$)/i;
// "Cx2", "V1x2": only a repeat when what is left is a section name, so "Sax2" stays a saxophone part.
const GLUED_REPEAT = /^(.*[A-Za-z\d])[xX\u00d7](\d{1,2})$/;

/**
 * Read an arrangement into section names, one per time the section is performed.
 *
 * - Entries are one per line, or separated by commas, semicolons, pipes or arrows.
 * - List numbering ("3.") and bullets are dropped, and so are notes for the band: anything after " - " and
 *   anything in brackets.
 * - "x2", "2x" and "(x2)" repeat the entry.
 * - Shorthand is written out: `V1` is "Verse 1", `C` "Chorus", `C2` "Chorus 2", `PC` "Pre-Chorus", `B` "Bridge",
 *   `B2a` "Bridge 2a", `T` "Tag", `I` "Intro", `O` "Outro", `E` "Ending", `Inst` "Instrumental", `TA`
 *   "Turnaround". `C1A` and `C1B` are both "Chorus 1", as the Python had it.
 * - A line made only of shorthand needs no commas: "V1 C V2 C B".
 * - Bars the band plays alone are kept as written, one entry per time: "D/// | 2x" is "D///" twice. `writtenBars`
 *   counts them.
 * - Anything else ("Sing a Little Louder") is kept as written.
 */
export function parseArrangement(text: string): string[] {
  const entries: string[] = [];
  for (const line of text.replace(INVISIBLE, '').split(/\r\n|\r|\n/)) {
    let bars: string[] = [];
    for (const piece of withoutBrackets(line).split(SEPARATOR)) {
      // "D/// | - 2x": the repeat stands behind the bar line, and is of the bars before it.
      const times = bars.length > 0 ? repeatCount(piece.replace(/^[\s-]+|\s+$/g, '')) : null;
      if (times !== null) {
        for (let i = 1; i < times; i += 1) entries.push(...bars);
        bars = [];
        continue;
      }
      const found = expandPiece(piece);
      entries.push(...found);
      bars =
        found.length > 0 && found.every((entry) => writtenBars(entry) !== null) ? [...bars, ...found] : [];
    }
  }
  return entries;
}

// "2 bars", "4 measures of G".
const COUNTED_BARS = /(?:^|\s)(\d{1,2})\s*(?:bars?|measures?)\b/i;
// A chord and its strokes, a stroke a beat: "D///" is four beats, the chord being the first, and so is "D ////".
const CHORD_BEATS =
  /(?:^|\s)[A-G][#b\u266f\u266d]?[\w#+]*(?:\/[A-G][#b\u266f\u266d]?)?(\s*)(\/{2,})(?=\s|$)/g;

/** How many bars an entry says the band plays alone, when it says so: "D///" is one, "2 bars G" two. Else null. */
export function writtenBars(entry: string): number | null {
  const counted = COUNTED_BARS.exec(entry);
  if (counted) return Number(counted[1]);
  let beats = 0;
  for (const [, space, strokes = ''] of entry.matchAll(CHORD_BEATS))
    beats += strokes.length + (space ? 0 : 1);
  return beats > 0 ? Math.max(1, Math.round(beats / 4)) : null;
}

/**
 * A bracket holds a repeat ("(x2)") or a note for the band ("(soft, then build)"): keep the first, drop the second.
 * This comes before the line is split, or a comma in a note would break the entry in two.
 */
function withoutBrackets(line: string): string {
  return line.replace(BRACKETED, (_whole, inner: string) => {
    const parts = inner.split(SEPARATOR).map((part) => part.trim());
    return ` ${parts.find((part) => REPEAT_ONLY.test(part)) ?? ''} `;
  });
}

function expandPiece(piece: string): string[] {
  const [beforeNote = ''] = piece.replace(NUMBERING, '').split(NOTE);
  const text = beforeNote.replace(/\s+/g, ' ').replace(/^[\s,:]+|[\s,:]+$/g, '');
  if (!text) return [];

  const words = text.split(' ');
  if (words.length > 1 && !isRepeat(words[0]) && words.every((word) => isRepeat(word) || isShorthand(word))) {
    const entries: string[] = [];
    let last: string | undefined;
    for (const word of words) {
      const times = repeatCount(word);
      if (times === null) {
        last = expandName(word);
        entries.push(last);
      } else if (last !== undefined) {
        // The entry is already there once.
        for (let i = 1; i < times; i += 1) entries.push(last);
      }
    }
    return entries;
  }

  let times = 1;
  let name = text
    .replace(REPEAT, (_whole, after?: string, before?: string) => {
      times = Math.max(1, Number(after ?? before));
      return ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();
  const glued = times === 1 ? GLUED_REPEAT.exec(name) : null;
  if (glued?.[1] && parseSectionName(glued[1], { abbreviations: true })) {
    name = glued[1];
    times = Math.max(1, Number(glued[2]));
  }
  if (!name) return [];
  return Array.from({ length: times }, () => expandName(name));
}

function isRepeat(word: string | undefined): boolean {
  return word !== undefined && REPEAT_ONLY.test(word);
}

function repeatCount(word: string): number | null {
  const match = REPEAT_ONLY.exec(word);
  return match ? Math.max(1, Number(match[1] ?? match[2])) : null;
}

function isShorthand(word: string): boolean {
  return parseSectionName(word, { abbreviations: true })?.abbreviated === true;
}

/** A section name in Seeker's spelling; anything that is not a section name, unchanged. */
function expandName(text: string): string {
  const name = parseSectionName(text, { abbreviations: true });
  if (!name) return text;
  // Arrangement sheets split a chorus into C1A and C1B; the deck has one "Chorus 1". The Python dropped the letter
  // for the chorus shorthand and kept it everywhere else ("B2a" is "Bridge 2a"), and so does this.
  if (name.abbreviated && name.family === 'chorus')
    return formatSectionName({ family: name.family, number: name.number });
  return formatSectionName(name);
}

interface DeckLabel {
  label: string;
  key: string;
  name: SectionName | null;
}

/**
 * Map each arrangement entry onto the label the deck really uses. Deterministic, in this order:
 *
 * 1. The same label, whatever its case, spacing and punctuation ("pre chorus" is "Pre-Chorus"); or the same
 *    section in another spelling ("Verse 1" is a deck's "V1").
 * 2. The only label of its family: "Chorus" is a deck's "Chorus 1" when that is the deck's one chorus, and
 *    "Chorus 1" is its "Chorus". With "Chorus 1" and "Chorus 2" in the deck, a bare "Chorus" is ambiguous and is
 *    not guessed.
 * 3. A part that is played, not sung, and has no slide (Intro, Instrumental, Interlude, Turnaround, Outro,
 *    Ending), or bars written out ("D///"), is kept as written: it is a timing gap, and nothing to fix.
 * 4. Anything else is kept as written and listed in `unmatched`, once, for a person or a language model to fix.
 *
 * Running it again on its own result changes nothing and reports the same `unmatched`.
 */
export function resolveArrangement(
  entries: string[],
  deckLabels: string[],
): { arrangement: string[]; unmatched: string[] } {
  const labels: DeckLabel[] = [];
  for (const label of deckLabels) {
    const key = labelKey(label);
    if (!key || labels.some((known) => known.key === key)) continue;
    labels.push({ label, key, name: parseSectionName(label, { abbreviations: true }) });
  }

  const arrangement: string[] = [];
  const unmatched: string[] = [];
  for (const entry of entries) {
    const resolved = resolveEntry(entry, labels);
    arrangement.push(resolved ?? entry);
    if (resolved === null && !unmatched.includes(entry)) unmatched.push(entry);
  }
  return { arrangement, unmatched };
}

/** The deck's label for the entry; the entry itself when it is a timing gap; null when it cannot be placed. */
function resolveEntry(entry: string, labels: readonly DeckLabel[]): string | null {
  const key = labelKey(entry);
  const exact = labels.find((known) => known.key === key);
  if (exact) return exact.label;

  const name = parseSectionName(entry, { abbreviations: true });
  if (!name) return writtenBars(entry) === null ? null : entry;
  const family = labels.filter((known) => known.name?.family === name.family);
  const same = family.find(
    (known) =>
      known.name?.number === name.number && known.name?.suffix?.toLowerCase() === name.suffix?.toLowerCase(),
  );
  if (same) return same.label;

  const [only] = family;
  if (only && family.length === 1) {
    const bare = name.number === undefined;
    const first = name.number === 1 && name.suffix === undefined && only.name?.number === undefined;
    if (bare || first) return only.label;
  }
  return isTimingGap(name.family) ? entry : null;
}

/**
 * The arrangement to assume when nobody wrote one: the deck's sections in deck order, each once. Slides without a
 * label are skipped, but they still separate two runs of the same label, as in the Python daemon this comes from.
 */
export function defaultArrangement(cues: Cue[]): string[] {
  const labels: string[] = [];
  for (const cue of cues) {
    if (labels[labels.length - 1] !== cue.label) labels.push(cue.label);
  }
  return labels.filter((label) => label !== '');
}
