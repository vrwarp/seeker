/**
 * Hears when a Bible passage on a slide is read aloud, and how far. Reading is much like singing: the words are on the
 * slides, in that order. So what is said is laid along the text of the slides word by word, here, without asking anybody.
 *
 * It knows only slides that begin with a reference such as "John 3:16" and have a text. What is not read from there is none
 * of its business: `sermon-place.ts` shows its slide while it runs, and its own when it is over. Slides count from 1,
 * times are in ms.
 */

import { ratio } from '../core/similarity.ts';

/** A slide with a passage has its reference in the first characters, and at least so many words. */
const REFERENCE_WITHIN = 45;
const FEWEST_WORDS = 8;

/** What a word adds, when it fits, and takes away when another is there, one is left out, or one is put in. */
const LONG_WORD = 1;
const SHORT_WORD = 0.6;
const ANOTHER = 0.7;
const GAP = 0.45;
/** No more than this is remembered of how well it went, so that it is noticed when the reading stops. */
const MOST = 12;
const ALIKE = 0.75;

/** From here on it is a reading; to begin one takes more, in the first words of a slide, and so many of them. */
const GOES_ON = 3;
const BEGINS = 3.5;
const BEGINS_WITHIN = 8;
const BEGINS_WITH = 3;
/** Coming over from the slide before takes this many words of the next one. */
const OVER_WITH = 3;
/** And it must fit that much better than any other place. */
const BETTER_BY = 1.5;
const OTHER_PLACE = 6;
/** So many words before the end of a slide that stops in mid-sentence, the next one comes up. */
const LAST_WORDS = 4;

/** After the last word that was read it is taken to go on for so long, and longer when a verse was only announced. */
const READING_MS = 5000;
const NAMED_MS = 8000;

interface Place {
  slide: number;
  /** Which word of the slide, from 0, and how many it has. */
  at: number;
  of: number;
}

export class Reading {
  readonly #texts = new Set<number>();
  /** Slides whose text goes on in the next one. */
  readonly #unfinished = new Set<number>();
  /** The first slide of the passage each slide belongs to. */
  readonly #passage = new Map<number, number>();
  /** How the first verse on each slide is called. */
  readonly #verses = new Map<number, string[]>();
  readonly #words: string[] = [];
  readonly #places: Place[] = [];
  readonly #fits = new Map<string, Uint8Array>();

  /** How well what was said fits up to each word, and with which word that began; one more in front, for none. */
  #fit: Float64Array;
  #began: Int32Array;
  #lately: string[] = [];
  #until = Number.NEGATIVE_INFINITY;

  constructor(slides: readonly string[]) {
    let before: string | null = null;
    slides.forEach((text, index) => {
      const slide = index + 1;
      const words = wordsRead(text);
      if (words.length < FEWEST_WORDS || !/\d+:\d+/.test(text.slice(0, REFERENCE_WITHIN))) return;
      const chapter = chapterOf(text);
      const goesOn = this.#texts.has(slide - 1) && chapter === before;
      this.#passage.set(slide, goesOn ? this.#passage.get(slide - 1)! : slide);
      before = chapter;
      this.#texts.add(slide);
      if (!/[.?!]["”’')\]]*\s*$/.test(text.replace(/[ |/]+$/, ''))) this.#unfinished.add(slide);
      this.#verses.set(slide, namesOf(firstVerse(text)));
      words.forEach((word, at) => {
        this.#words.push(word);
        this.#places.push({ slide, at, of: words.length });
      });
    });
    this.#fit = new Float64Array(this.#words.length + 1);
    this.#began = new Int32Array(this.#words.length + 1);
  }

  /** Whether somebody is reading: until then nothing else says where the sermon is. */
  runs(at: number): boolean {
    return at < this.#until;
  }

  /** Whether this slide has a passage that would be recognized when it is read. */
  knows(slide: number): boolean {
    return this.#texts.has(slide);
  }

  /** Begin afresh: somebody moved the slides, and what was said before is about another one. */
  forget(): void {
    this.#fit.fill(0);
    this.#began.fill(0);
    this.#lately = [];
    this.#until = Number.NEGATIVE_INFINITY;
  }

  /** A word was said while `now` is up. The slide it is read from, or that comes up for it; null when it is not read. */
  hear(word: string, at: number, now: number): number | null {
    if (this.#words.length === 0) return null;
    this.#lately = [...this.#lately.slice(-2), word];
    let to: number | null = null;
    const read = this.#read(word);
    if (read !== null && this.#goesTo(read, now)) {
      to = read;
      this.#until = at + READING_MS;
    }
    const next = (to ?? now) + 1;
    if (this.#isNamed(next)) {
      to = next;
      this.#until = at + NAMED_MS;
    }
    return to;
  }

  /** Only on by one, or within the passage that is read. */
  #goesTo(slide: number, now: number): boolean {
    if (slide === now || slide === now + 1) return true;
    const passage = this.#passage.get(now);
    return passage !== undefined && this.#passage.get(slide) === passage;
  }

  #isNamed(slide: number): boolean {
    const said = this.#lately.join(' ');
    return (this.#verses.get(slide) ?? []).some((name) => new RegExp(`\\bverses? ${name}$`).test(said));
  }

  #read(word: string): number | null {
    const best = this.#align(word);
    const fit = this.#fit[best]!;
    const began = this.#began[best]!;
    if (fit < GOES_ON || began === 0) return null;
    const { slide, at, of } = this.#places[best - 1]!;
    const from = this.#places[began - 1]!;
    if (from.slide < slide) {
      if (at < OVER_WITH - 1) return null;
    } else if (fit < BEGINS || from.at > BEGINS_WITHIN || best - began + 1 < BEGINS_WITH) return null;
    const elsewhere = this.#places.reduce(
      (most, other, index) =>
        other.slide !== slide && Math.abs(index + 1 - best) > OTHER_PLACE
          ? Math.max(most, this.#fit[index + 1]!)
          : most,
      0,
    );
    if (fit - elsewhere < BETTER_BY) return null;
    const turns = this.#unfinished.has(slide) && at >= of - LAST_WORDS && this.#texts.has(slide + 1);
    return turns ? slide + 1 : slide;
  }

  /** Lay one more word along the text. The place where it fits best now, counted from 1. */
  #align(word: string): number {
    const before = this.#fit;
    const begun = this.#began;
    const fit = new Float64Array(before.length);
    const began = new Int32Array(before.length);
    const fits = this.#fitsOf(word);
    let best = 0;
    for (let i = 1; i < fit.length; i += 1) {
      const worth = this.#words[i - 1]!.length > 3 ? LONG_WORD : SHORT_WORD;
      const on = before[i - 1]! + (fits[i - 1] ? worth : -ANOTHER);
      const putIn = before[i]! - GAP;
      const most = Math.max(on, putIn, fit[i - 1]! - GAP, 0);
      fit[i] = Math.min(most, MOST);
      if (most > 0) {
        if (most === on) began[i] = (before[i - 1]! > 0 && begun[i - 1]) || i;
        else began[i] = most === putIn ? begun[i]! : began[i - 1]!;
      }
      if (fit[i]! > fit[best]!) best = i;
    }
    this.#fit = fit;
    this.#began = began;
    return best;
  }

  #fitsOf(word: string): Uint8Array {
    let fits = this.#fits.get(word);
    if (!fits) {
      const known = new Map<string, boolean>();
      fits = Uint8Array.from(this.#words, (theirs) => {
        if (!known.has(theirs)) known.set(theirs, sameWord(word, theirs));
        return known.get(theirs) ? 1 : 0;
      });
      this.#fits.set(word, fits);
    }
    return fits;
  }
}

/** The recognizer mishears: the same beginning, or most of the letters. */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length <= 3 || b.length <= 3) return false;
  if (a.slice(0, 5) === b.slice(0, 5)) return true;
  const atMost = (2 * Math.min(a.length, b.length)) / (a.length + b.length);
  return atMost >= ALIKE && ratio(a, b) >= ALIKE;
}

/** What is read aloud: not the line with the reference, and no numbers of verses. */
function wordsRead(text: string): string[] {
  return text
    .split(/\||\n| \/ /)
    .map((line) => line.trim())
    .filter((line) => !/^[1-3]?\s?[A-Za-z]+\.?\s+\d+(:\d+)?([-\u2013]\d+)?(\s*\(.*\))?$/.test(line))
    .flatMap(
      (line) =>
        line
          .toLowerCase()
          .replace(/[\u2019']/g, '')
          .match(/[a-z]+/g) ?? [],
    );
}

/** The book and the chapter. */
function chapterOf(text: string): string {
  const found = /([1-3]?\s?[A-Za-z]+)\s+(\d+):/.exec(text.slice(0, REFERENCE_WITHIN));
  return found ? `${found[1]!.trim().toLowerCase().slice(-5)} ${found[2]}` : '';
}

/** The first number in the text, or else the verse in the reference. */
function firstVerse(text: string): number {
  const reference = /(\d+):(\d+)/.exec(text.slice(0, REFERENCE_WITHIN))!;
  const inText = /(?:\||\s)(\d{1,3}) ?(?=["A-Z\u201c\u2018])/.exec(
    text.slice(reference.index + reference[0].length),
  );
  return Number(inText?.[1] ?? reference[2]);
}

const ONES =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty'];

/** "16" and "sixteen". */
function namesOf(verse: number): string[] {
  if (verse === 0 || verse >= 70) return [String(verse)];
  const ones = verse % 10;
  const said = verse < 20 ? ONES[verse]! : `${TENS[Math.floor(verse / 10)]}${ones ? ` ${ONES[ones]}` : ''}`;
  return [String(verse), said];
}
