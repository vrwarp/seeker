/**
 * Lyric files: a song's words, for when the presenter's deck is not available and for the lightweight test
 * presenter. One cue per slide, in the order the file gives them.
 *
 * Lyric files come from SongSelect, from lyric and chord sites, from hymnals and from somebody's notes, so the
 * parser reads what those really look like:
 *
 * - **Section headers**, on a line of their own: `[Verse 1]`, `Verse 1:`, `VERSE 1`, `Chorus`, `Pre-Chorus 2`,
 *   `Bridge (x2)`, `(Chorus)`, `Tag`, `Refrain`, `Intro`, `Outro`, `Ending`, `Interlude`, `Instrumental`,
 *   `Turnaround`, in any case, numbered or not. Also `[Verse 1: Sam]` (who sings it), `---[Verse:1]---`
 *   (OpenLP), a header with its first line after a colon (`Refrain: Then sings my soul`), and a hymnal's stanza
 *   numbers (`1 Amazing grace`, `2. 'Twas grace`) when they count up from 1. Any other line that is nothing but
 *   one `[bracket]` is a header too, under the name written in it.
 * - **Slides**: a blank line inside a section starts a new slide of the same section.
 * - **Chords** are dropped, because lyric sheets are often chord charts: inline `[G]Amazing [D/F#]grace`, and
 *   lines that hold only chord symbols and bar marks. So are ChordPro directives (`{title: ...}`, `{key: G}`),
 *   `#` comments, tablature inside `{sot}`...`{eot}`, and the CCLI and copyright lines of a SongSelect export.
 *   ChordPro's own structure is kept: `{soc}`...`{eoc}` is the chorus, `{c: Verse 2}` is a header.
 *
 * The rules that had to be decided:
 *
 * 1. **Words with no header.** In a file that has headers, words before the first one belong to a section named
 *    `""` (it gets cues, but no entry in `sections`). In a file with no header anywhere, every stanza is its own
 *    section, named `Verse 1`, `Verse 2`, ... in order, a lone stanza included.
 * 2. **A section written out again.** Lyric sites write the chorus in full every time it is sung. A header that
 *    comes back with the same words adds no cues: it is the same slides, performed again, and only `sections`
 *    records it. The same goes for a stanza that repeats in a file without headers. A header that comes back with
 *    different words is a different section, so it takes the next free number: a second, different `Chorus`
 *    becomes `Chorus 2`.
 * 3. **`sections`** lists the named sections in the order the file performs them, repeats included: `Bridge (x2)`
 *    is there twice, and a header without words (`Intro`, `Instrumental`, a bare `Chorus` meaning "again") is
 *    there although it has no cue. That is the arrangement the sheet implies.
 *
 * Nothing here throws: a line that is not understood is taken for lyrics.
 */

import type { Cue } from '../core/types.ts';
import { formatSectionName, labelKey, parseSectionName } from './sections.ts';
import { splitLines } from './text.ts';

/** How to read a lyric file. */
export interface LyricsOptions {
  /**
   * Split a stanza longer than this into several slides of even length. Default: no splitting, one slide per
   * stanza. Values below 1 also mean no splitting.
   */
  maxLinesPerSlide?: number;
  /** The song's title. An opening line that only repeats it is a title, not lyrics, and is dropped. */
  title?: string;
}

/** A lyric file, read. */
export interface Lyrics {
  /** One per slide, `verbatim`, indices from 0 with no holes. */
  cues: Cue[];
  /** The named sections in performance order, repeats and wordless sections included. */
  sections: string[];
}

// One chord symbol: a root, then any run of qualities and extensions, then perhaps a bass note. Roots are capital
// letters only: accepting "am" or "a" would swallow ordinary words.
const CHORD =
  /^[A-G][#b\u266f\u266d]?(?:maj|min|dim|aug|sus|add|m|M|\+|-|\u00b0|\u00f8|\u0394|6\/9|\d{1,2}|[#b\u266f\u266d]\d{1,2}|\((?:[#b+-]?\d{1,2}|maj\d{0,2}|add\d{1,2}|sus\d?|no\d)\))*(?:\/[A-G][#b\u266f\u266d]?)?$/;
// What sits between chords on a chord line: bar lines, beat slashes, repeats, "N.C.".
const FILLER = /^(?:[|/\\%.\u00b7:*~-]+|[xX\u00d7]\d{1,2}|\d{1,2}[xX\u00d7]|[nN]\.?[cC]\.?)$/;
const INLINE_BRACKET = /\[([^[\]]*)\]/g;
const TIMES = '(?:[xX\\u00d7]\\s?(\\d{1,2})|(\\d{1,2})\\s?[xX\\u00d7])';
// "x2", "(2x)", "[x2]" alone: the section is sung that many times. "(Repeat)" alone: twice.
const REPEAT_LINE = new RegExp(`^[(\\[]?\\s*(?:repeat\\s*)?${TIMES}\\s*[)\\]]?$`, 'i');
const REPEAT_WORD = /^[([]?\s*repeat\s*[)\]]?$/i;
// " (x3)" at the end of a line of lyrics: the line is sung again, which adds no words.
const LINE_REPEAT = new RegExp(`(?:\\s+[(\\[]?|[(\\[])\\s*${TIMES}\\s*[)\\]]?\\s*$`);
// A section name with what may hang on it: "Repeat Chorus", "Bridge (x2)", "Chorus 2x", "VERSE 1:".
const SPEC = new RegExp(
  `^(?:repeat\\s+)?(.+?)\\s*(?:[(\\[]?\\s*${TIMES}\\s*[)\\]]?|[(\\[]\\s*repeat\\s*[)\\]])?\\s*:?$`,
  'i',
);
// Rules and emphasis people put around a header: "--- Chorus ---", "**Chorus**", "## Verse 1".
const DECORATION = /^[\s*_=~#-]+|[\s*_=~-]+$/g;
const BRACKET_LINE = /^\[([^[\]]+)\]\s*(.*)$/;
const DIRECTIVE = /^\{\s*([A-Za-z_]+)(?:-[^\s:}]+)?\s*(?::\s*([^}]*?)|\s+label\s*=\s*"([^"]*)")?\s*\}$/;
// A SongSelect export ends with these; whatever follows one in the same stanza is credits too.
const CREDITS = /^(?:ccli\b|\u00a9|\(c\)\s|copyright\b|for use solely with\b|all rights reserved\b)/i;
const NUMBERED = /^(\d{1,2})[.)]?(?:\s+(.+))?$/;
// ChordPro environments that hold no words.
const WORDLESS = new Set(['tab', 'grid', 'abc', 'ly', 'svg', 'textblock']);

interface Header {
  label: string;
  repeat: number;
  /** Lyrics on the header's own line, chords already removed. */
  rest: string;
}

interface Section {
  /** null while the words have no name of their own. */
  label: string | null;
  /** True when the name was only implied by a ChordPro environment (`{soc}` is "Chorus"). */
  implied: boolean;
  /** One entry per slide-to-be: the lines between blank lines. */
  stanzas: string[][];
  repeat: number;
}

/** True when every token is a chord symbol or what sits between chords, and at least one is a chord. */
function isChordLine(text: string): boolean {
  let chords = 0;
  for (const token of text.split(/[\s|,()[\]]+/)) {
    if (!token || FILLER.test(token)) continue;
    // "G-D-Em-C" is four chords; "A-men" is a word.
    const parts = CHORD.test(token) ? [token] : token.split(/[-\u2013>]+/).filter(Boolean);
    if (parts.length === 0 || !parts.every((part) => CHORD.test(part))) return false;
    chords += parts.length;
  }
  return chords > 0;
}

/** A line of lyrics without its chords: "A[G]mazing [D/F#]grace (x2)" is "Amazing grace". */
function lyricText(line: string): string {
  return line
    .replace(INLINE_BRACKET, (whole, inner: string) =>
      inner.startsWith('*') || isChordLine(inner) ? '' : whole,
    )
    .replace(LINE_REPEAT, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function times(match: RegExpExecArray, first: number): number {
  const count = match[first] ?? match[first + 1];
  return count === undefined ? 1 : Math.max(1, Number(count));
}

/** A known section name with an optional repeat mark, or null. Abbreviations do not count: "C" is a chord here. */
function sectionSpec(text: string): { label: string; repeat: number } | null {
  const match = SPEC.exec(text.trim());
  if (!match?.[1]) return null;
  const name = parseSectionName(match[1]);
  return name ? { label: formatSectionName(name), repeat: times(match, 2) } : null;
}

/** What follows a header on its line: a repeat mark, chords to drop, or the first line of lyrics. */
function headerTail(text: string): { repeat: number; rest: string } {
  const repeat = REPEAT_LINE.exec(text);
  if (repeat) return { repeat: times(repeat, 1), rest: '' };
  return { repeat: 1, rest: !text || isChordLine(text) ? '' : lyricText(text) };
}

/** The header a line is, or null when it is not one. */
function parseHeader(line: string): Header | null {
  const text = line.replace(DECORATION, '');
  if (!text) return null;

  const bracket = BRACKET_LINE.exec(text);
  if (bracket) {
    const inner = (bracket[1] ?? '').trim();
    if (inner.startsWith('*') || isChordLine(inner) || REPEAT_LINE.test(inner) || REPEAT_WORD.test(inner))
      return null;
    const tail = headerTail((bracket[2] ?? '').trim());
    // "Verse:1" is OpenLP's spelling; in "Verse 1: Sam" the colon introduces who sings it.
    const openLp = /^([A-Za-z][A-Za-z -]*?)\s*:\s*(\d{1,2}[A-Za-z]?)$/.exec(inner);
    const spec = sectionSpec(openLp ? `${openLp[1]} ${openLp[2]}` : (inner.split(':')[0] ?? inner));
    if (spec) return { label: spec.label, repeat: spec.repeat * tail.repeat, rest: tail.rest };
    // A bracket alone on its line is a section marker whatever it says: "[Guitar Solo]", "[Hook]".
    return tail.rest ? null : { label: inner.replace(/\s+/g, ' '), repeat: tail.repeat, rest: '' };
  }

  const parenthesized = /^\((.+)\)$/.exec(text);
  const whole = sectionSpec(parenthesized?.[1] ?? text);
  if (whole) return { ...whole, rest: '' };
  if (parenthesized) return null;

  const colon = /^([^:]{1,40}):\s*(.+)$/.exec(text);
  const named = colon?.[1] ? sectionSpec(colon[1]) : null;
  if (named) {
    const tail = headerTail((colon?.[2] ?? '').trim());
    return { label: named.label, repeat: named.repeat * tail.repeat, rest: tail.rest };
  }

  // "Intro  G  D  Em  C": a header with its chords beside it.
  const words = text.split(/\s+/);
  for (let count = Math.min(4, words.length - 1); count >= 1; count -= 1) {
    const spec = sectionSpec(words.slice(0, count).join(' '));
    if (spec && isChordLine(words.slice(count).join(' '))) return { ...spec, rest: '' };
  }
  return null;
}

// ChordPro's short directives: {soc} starts the chorus, {sot} a block of tablature.
const ENVIRONMENTS: Readonly<Record<string, string>> = {
  c: 'chorus',
  v: 'verse',
  b: 'bridge',
  t: 'tab',
  g: 'grid',
};

/** The name a ChordPro environment implies for what it holds: `chorus` is "Chorus", `pre_chorus` "Pre-Chorus". */
function environmentLabel(kind: string): string {
  const words = kind.replace(/_/g, ' ').replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
  return sectionSpec(words)?.label ?? words;
}

/** Group the file's lines into sections and stanzas, dropping everything that is not sung. */
function readSections(text: string): Section[] {
  const sections: Section[] = [];
  let current: Section = { label: null, implied: false, stanzas: [], repeat: 1 };
  let stanza: string[] | null = null;
  let skipping = false;
  let credits = false;
  let stanzaStart = true;
  let nextVerse = 1;

  const open = (label: string | null, implied: boolean, repeat = 1): void => {
    sections.push(current);
    current = { label, implied, stanzas: [], repeat };
    stanza = null;
  };
  const add = (line: string): void => {
    if (!line) return;
    if (!stanza) {
      stanza = [];
      current.stanzas.push(stanza);
    }
    stanza.push(line);
    stanzaStart = false;
  };
  const openHeader = (header: Header): void => {
    open(header.label, false, header.repeat);
    add(header.rest);
    stanzaStart = false;
  };

  for (const raw of splitLines(text)) {
    const line = raw.replace(/\u00a0/g, ' ').trim();
    if (!line) {
      stanza = null;
      credits = false;
      stanzaStart = true;
      continue;
    }

    const directive = DIRECTIVE.exec(line);
    if (directive) {
      const name = (directive[1] ?? '').toLowerCase();
      const value = (directive[2] ?? directive[3] ?? '').trim();
      const environment = /^(?:so([cvbtg])|start_of_(\w+))$/.exec(name);
      if (environment) {
        const kind = environment[2] ?? ENVIRONMENTS[environment[1] ?? ''] ?? '';
        if (WORDLESS.has(kind)) skipping = true;
        else if (value) openHeader({ label: sectionSpec(value)?.label ?? value, repeat: 1, rest: '' });
        // An unnamed verse environment is just words; any other environment names what it holds.
        else if (kind === 'verse') open(null, false);
        else open(environmentLabel(kind), true);
      } else if (/^(?:eo[cvbtg]|end_of_\w+)$/.test(name)) {
        skipping = false;
        open(null, false);
      } else if (!skipping && /^(?:c|ci|cb|comment|comment_italic|comment_box)$/.test(name)) {
        const header = parseHeader(value);
        if (header) openHeader(header);
      } else if (!skipping && name === 'chorus') {
        // A recall: "the chorus again, here". It holds no words of its own.
        open((value && sectionSpec(value)?.label) || 'Chorus', true);
        open(null, false);
      }
      continue;
    }
    if (skipping || credits) continue;
    if (CREDITS.test(line)) {
      credits = true;
      continue;
    }

    const header = parseHeader(line);
    if (header) {
      openHeader(header);
      continue;
    }
    // What is left of a "#" line is a ChordPro comment, or the title of a file written as Markdown.
    if (line.startsWith('#')) continue;

    const repeat = REPEAT_LINE.exec(line);
    if (repeat || REPEAT_WORD.test(line)) {
      if (current.label !== null) current.repeat = repeat ? times(repeat, 1) : 2;
      continue;
    }
    if (isChordLine(line)) continue;

    // A hymnal numbers its stanzas. Only a number that continues the count is one, so "40 days" stays a lyric.
    const numbered = stanzaStart ? NUMBERED.exec(line) : null;
    if (numbered && Number(numbered[1]) === nextVerse) {
      openHeader({ label: `Verse ${nextVerse}`, repeat: 1, rest: lyricText(numbered[2] ?? '') });
      nextVerse += 1;
      continue;
    }
    add(lyricText(line));
  }
  sections.push(current);
  return sections;
}

/** The lines of one stanza as slides: all of them, or pieces of even length no longer than `max`. */
function slides(lines: string[], max: number | undefined): string[][] {
  const limit = max === undefined || !Number.isFinite(max) ? 0 : Math.floor(max);
  if (limit < 1 || lines.length <= limit) return [lines];
  const count = Math.ceil(lines.length / limit);
  const base = Math.floor(lines.length / count);
  const longer = lines.length % count;
  const out: string[][] = [];
  let at = 0;
  for (let slide = 0; slide < count; slide += 1) {
    const size = base + (slide < longer ? 1 : 0);
    out.push(lines.slice(at, at + size));
    at += size;
  }
  return out;
}

/** A name for a section whose own name is taken by different words: the next free number, or "(2)". */
function freeLabel(label: string, taken: ReadonlySet<string>): string {
  const name = parseSectionName(label);
  for (let n = 2; ; n += 1) {
    const candidate = name
      ? formatSectionName({ family: name.family, number: (name.number ?? 1) + n - 1 })
      : `${label} (${n})`;
    if (!taken.has(labelKey(candidate))) return candidate;
  }
}

/** Read a lyric file into cues and the order its sections are performed in. See the rules at the top. */
export function parseLyrics(text: string, options: LyricsOptions = {}): Lyrics {
  const read = readSections(text);

  const [opening] = read;
  const [first] = opening?.stanzas ?? [];
  if (
    options.title &&
    opening?.label === null &&
    first?.length === 1 &&
    labelKey(first[0] ?? '') === labelKey(options.title)
  ) {
    opening.stanzas.shift();
  }

  const cues: Cue[] = [];
  const order: string[] = [];
  // Every section that has cues: the name it was written under, the name it got, and its words.
  const known: { written: string; label: string; words: string }[] = [];
  const taken = new Set(read.flatMap((section) => (section.label === null ? [] : [labelKey(section.label)])));
  const explicit = read.some((section) => section.label !== null && !section.implied);

  const emit = (label: string, stanzas: string[][]): void => {
    for (const stanza of stanzas) {
      for (const lines of slides(stanza, options.maxLinesPerSlide)) {
        cues.push({ index: cues.length, label, text: lines.join('\n'), match: 'verbatim' });
      }
    }
  };
  const perform = (label: string, repeat: number): void => {
    for (let i = 0; i < repeat; i += 1) order.push(label);
  };
  const wordsOf = (stanzas: string[][]): string => labelKey(stanzas.flat().join(' '));

  let verses = 0;
  for (const section of read) {
    if (section.label === null) {
      if (explicit) {
        emit('', section.stanzas);
        continue;
      }
      // No header anywhere: each stanza is a verse of its own, unless it is one already sung.
      for (const stanza of section.stanzas) {
        const words = wordsOf([stanza]);
        const sung = known.find((entry) => entry.written === '' && entry.words === words);
        if (sung) {
          order.push(sung.label);
          continue;
        }
        let label: string;
        do {
          verses += 1;
          label = `Verse ${verses}`;
        } while (taken.has(labelKey(label)));
        taken.add(labelKey(label));
        known.push({ written: '', label, words });
        emit(label, [stanza]);
        order.push(label);
      }
      continue;
    }

    const written = labelKey(section.label);
    const namesakes = known.filter((entry) => entry.written === written);
    if (section.stanzas.length === 0) {
      perform(namesakes[0]?.label ?? section.label, section.repeat);
      continue;
    }
    const words = wordsOf(section.stanzas);
    const sung = namesakes.find((entry) => entry.words === words);
    if (sung) {
      perform(sung.label, section.repeat);
      continue;
    }
    const label = namesakes.length === 0 ? section.label : freeLabel(section.label, taken);
    taken.add(labelKey(label));
    known.push({ written, label, words });
    emit(label, section.stanzas);
    perform(label, section.repeat);
  }
  return { cues, sections: order };
}
