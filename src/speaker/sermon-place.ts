/**
 * Where a sermon is in its slides: what is done with the answers of the model, and what the words alone say. It knows no
 * clock and asks nobody; `sermon.ts` does that. Slides count from 1, times are in ms.
 *
 * A sermon goes forward, mostly by one slide, and its slides stay for minutes. So an answer has to have a reason in what
 * was just said, a far one has to come several times, and going back takes the most. The title that is shown again at the
 * end is left to questions of its own: its words are rarely said.
 *
 * While a Bible passage is read aloud, `reading.ts` says word by word what is on the screen. That lies on top: the place itself
 * goes on by the words and the model as if there were no such listener, and is on the screen again when the reading is over.
 * The model has to be asked about the place and not about the screen. It agrees with a slide it is told is up, and one that
 * came up for a verse that was only mentioned would then stay for minutes.
 *
 * While the model does not answer there is nobody to ask. Then the slide on the screen is the place, and the words alone
 * take it on to the very next slide: when a passage goes on there, or once most of it was said. It never skips one or goes back.
 */

import { Reading } from './reading.ts';
import type { SlideKind } from './sermon-rules.ts';

/** How many answers alike, one after another, it takes. */
const ALIKE = {
  next: 2,
  /** Two slides on, and further than that. */
  second: 2,
  far: 4,
  /** Back within one passage, or soon after a move, which was probably wrong. */
  back: 4,
  /** Back over a point or a picture. */
  farBack: 8,
};
/** From this many answers alike on, a slide ahead needs no reason in the words any more. */
const ANYWAY = 12;
const SOON_MS = 30_000;

/** Three words in a row that only one slide has: so many different ones, within so long, and the speaker reads it. */
const READ = { times: 3, withinMs: 12_000 };
/** Skipping a slide by that takes more. */
const READ_FAR = { times: 5, withinMs: 20_000 };
const READ_ON = 4;
const READ_BACK = 3;

/** The words of a slide that count as a reason: said within so long, and not said all the time in this talk. */
const REASON_MS = 20_000;
const USUAL = 25;
/** A slide with fewer words than this gives no reason; it is only gone on to, never skipped to. */
const FEW_WORDS = 4;

/** Without the model, the next slide comes up when so much of it was said in order, within so long. */
const SPOKEN = { words: 3, share: 0.7, withinMs: 15_000 };

/** The questions about the closing begin so long after the slide before it, and take so many yeses in a row. */
const CLOSING_AFTER_MS = 90_000;
const CLOSING_TIMES = 3;
const SHORTEST_WITH_CLOSING = 5;

const tokensOf = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[\u2019']/g, '')
    .match(/[a-z0-9]+/g) ?? [];

export class SermonPlace {
  readonly kinds: readonly SlideKind[];
  /** The title that is shown again at the end, if the deck has it there. */
  readonly closing: number | null;
  readonly #tokens: string[][];
  /** Which slides have these three words in a row. */
  readonly #threes = new Map<string, Set<number>>();
  /** Slides that are gone on to without a reason in the words. */
  readonly #wordless: Set<number>;
  readonly #reading: Reading;
  /** The slide that is read from. */
  #aloud: number | null = null;

  #now: number;
  #since: number;

  /** The slide a person went away from. Its words do not bring it back until something else has moved. */
  #left: number | null = null;

  #heard: { at: number; word: string }[] = [];
  /** How often each word was said. */
  readonly #said = new Map<string, number>();
  /** The latest words of a slide that were read, and what they say. */
  #read: { at: number; slide: number; three: string }[] = [];
  #readings: { at: number; slide: number; often: number }[] = [];
  /** The last move was the model's: the words alone may take it back. */
  #byModel = false;

  #wanted: number | null = null;
  #times = 0;
  #last: number | null = null;
  #running = 0;
  #questions = 0;
  #closes = 0;

  constructor(words: readonly string[], kinds: readonly SlideKind[], now: number, at: number) {
    this.kinds = kinds;
    this.closing = kinds.at(-1) === 'title' && kinds.length >= SHORTEST_WITH_CLOSING ? kinds.length : null;
    this.#tokens = words.map(tokensOf);
    this.#tokens.forEach((tokens, slide) => {
      for (let i = 2; i < tokens.length; i += 1) {
        const three = tokens.slice(i - 2, i + 1).join(' ');
        this.#threes.set(three, (this.#threes.get(three) ?? new Set()).add(slide + 1));
      }
    });
    this.#wordless = new Set(kinds.flatMap((kind, slide) => (kind === 'picture' ? [slide + 1] : [])));
    this.#reading = new Reading(words);
    this.#now = now;
    this.#since = at;
  }

  /** The slide it is, whatever is read meanwhile. */
  get now(): number {
    return this.#now;
  }

  /** The slide that should be on the screen. */
  screen(at: number): number {
    if (!this.#reading.runs(at)) this.#aloud = null;
    return this.#aloud ?? this.#now;
  }

  get since(): number {
    return this.#since;
  }

  /** This slide it is, whatever was thought. `left`: the one a person went away from. */
  is(slide: number, at: number, left: number | null = null): void {
    this.#move(slide, at);
    this.#left = left;
    this.#byModel = false;
    this.#closes = 0;
    this.#last = null;
    this.#running = 0;
    this.#readings = [];
    this.#reading.forget();
    this.#aloud = null;
  }

  /** `mayRead`: a slide that is read may come up now. `alone`: while the model is silent, and then it stays. */
  hear(text: string, at: number, mayRead = false, alone = false): void {
    for (const word of tokensOf(text)) {
      const up = this.screen(at);
      const read = this.#reading.hear(word, at, up);
      // Alone only on by one: nobody would call it back from a verse that is just read again.
      if (read !== null && read !== this.#left && mayRead && (!alone || read === this.#now + 1)) {
        if (alone) this.#moveAlone(read, at);
        else this.#aloud = read;
        if (read !== up) this.#left = null;
      }
      this.#heard.push({ at, word });
      this.#said.set(word, (this.#said.get(word) ?? 0) + 1);
      if (this.#heard.length < 3) continue;
      const three = this.#heard
        .slice(-3)
        .map((each) => each.word)
        .join(' ');
      const slides = this.#threes.get(three);
      if (slides?.size !== 1) continue;
      const slide = [...slides][0]!;
      this.#read = [...this.#read.slice(-39), { at, slide, three }];
      const often = (withinMs: number) =>
        new Set(
          this.#read
            .filter((each) => each.slide === slide && each.at > at - withinMs)
            .map((each) => each.three),
        ).size;
      if (often(READ.withinMs) >= READ.times)
        this.#readings.push({ at, slide, often: often(READ_FAR.withinMs) });
    }
    while (this.#heard.length > 3 && this.#heard[0]!.at <= at - REASON_MS) this.#heard.shift();
  }

  /** The model is silent: from now on the slide on the screen is the place. */
  alone(at: number): void {
    if (this.#aloud !== null && this.#aloud !== this.#now) this.#moveAlone(this.#aloud, at);
    this.#aloud = null;
  }

  /** While the model is silent: on to the very next slide when most of its words were said. */
  spoken(at: number): void {
    const next = this.#now + 1;
    const words = this.#tokens[next - 1];
    if (!words || words.length < SPOKEN.words || next === this.#left || this.#reading.knows(next)) return;
    const said = this.#heard.filter((each) => each.at > at - SPOKEN.withinMs).map((each) => each.word);
    if (inOrder(said, words) >= SPOKEN.share * words.length) this.#moveAlone(next, at);
  }

  #moveAlone(slide: number, at: number): void {
    this.#move(slide, at);
    this.#byModel = false;
  }

  /** Go where the words alone say: to a slide that is being read. */
  read(): void {
    for (const { at, slide, often } of this.#readings) {
      if (slide === this.#left) continue;
      const on = slide > this.#now && slide <= this.#now + READ_ON;
      const back =
        this.#byModel && slide >= this.#now - READ_BACK && slide < this.#now && this.#onePassage(slide);
      if ((on && (slide === this.#now + 1 || often >= READ_FAR.times)) || back) this.#move(slide, at);
      if (slide === this.#now) this.#byModel = false;
    }
    this.#readings = [];
  }

  /** A question was answered. Whether it is time to ask about the closing as well, before `answered`. */
  asksForClosing(at: number): boolean {
    this.#questions += 1;
    if (this.closing === null || this.#now !== this.closing - 1) {
      this.#closes = 0;
      return false;
    }
    return at - this.#since >= CLOSING_AFTER_MS && this.#questions % 2 === 0;
  }

  /** The answer to that. True when the closing title is up now: the other answer is then of no use. */
  closes(yes: boolean, at: number): boolean {
    this.#closes = yes ? this.#closes + 1 : 0;
    if (this.#closes < CLOSING_TIMES || this.closing === null) return false;
    this.#move(this.closing, at);
    this.#byModel = false;
    return true;
  }

  /** The model named this slide at `at`. */
  answered(named: number, at: number): void {
    const answer = named === this.closing ? this.#now : named;
    this.#running = answer === this.#last ? this.#running + 1 : 1;
    this.#last = answer;
    const anyway = this.#running >= ANYWAY && answer > this.#now;
    const slide = answer > this.#now && !anyway ? this.#withReason(answer, at) : answer;
    if (slide === this.#now) {
      this.#wanted = null;
      return;
    }
    this.#times = slide === this.#wanted ? this.#times + 1 : 1;
    this.#wanted = slide;
    if (!anyway && this.#times < this.#alike(slide, at)) return;
    this.#move(slide, at);
    this.#byModel = true;
  }

  #move(slide: number, at: number): void {
    this.#now = slide;
    this.#since = at;
    this.#left = null;
    this.#wanted = null;
    this.#times = 0;
  }

  #alike(slide: number, at: number): number {
    if (slide === this.#now + 1) return ALIKE.next;
    if (slide > this.#now) return slide >= this.#now + 3 ? ALIKE.far : ALIKE.second;
    return at - this.#since > SOON_MS && !this.#onePassage(slide) ? ALIKE.farBack : ALIKE.back;
  }

  /** From a slide before this one up to this one, everything is read aloud. */
  #onePassage(slide: number): boolean {
    return this.kinds.slice(slide - 1, this.#now).every((kind) => kind === 'reading');
  }

  /** The furthest slide up to `slide` that what was said lately speaks for; this one if there is none. */
  #withReason(slide: number, at: number): number {
    for (let to = slide; to > this.#now; to -= 1) {
      const next = to === this.#now + 1;
      if (
        this.#wordless.has(to)
          ? next
          : (next || this.#tokens[to - 1]!.length >= FEW_WORDS) && this.#reason(to, at)
      )
        return to;
    }
    return this.#now;
  }

  #reason(slide: number, at: number): boolean {
    const tokens = this.#tokens[slide - 1]!;
    if (tokens.length < FEW_WORDS) return true;
    const telling = new Set(
      tokens.filter((word) => word.length > 3 && !/^\d+$/.test(word) && (this.#said.get(word) ?? 0) <= USUAL),
    );
    if (telling.size === 0) return true;
    const heard = new Set(
      this.#heard
        .filter((each) => each.at > at - REASON_MS && telling.has(each.word))
        .map((each) => each.word),
    );
    return heard.size >= Math.min(3, Math.max(1, roundHalfEven(telling.size / 2)));
  }
}

/** How many words of `text` were said in its order, whatever was said between them. */
function inOrder(said: readonly string[], text: readonly string[]): number {
  let row = new Array<number>(text.length + 1).fill(0);
  for (const word of said) {
    const next = [0];
    text.forEach((theirs, at) => {
      next.push(word === theirs ? row[at]! + 1 : Math.max(row[at + 1]!, next[at]!));
    });
    row = next;
  }
  return row[text.length]!;
}

/** As it was measured: 2.5 is 2, and 1.5 is 2. */
const roundHalfEven = (value: number): number =>
  value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);
