/**
 * Where a sermon is in its slides: what is done with the answers of the model, and what the words alone say. It knows no
 * clock and asks nobody; `sermon.ts` does that. Slides count from 1, times are in ms.
 *
 * A sermon goes forward, mostly by one slide, and its slides stay for minutes. So an answer has to have a reason in what
 * was just said, a far one has to come several times, and going back takes the most. The title that is shown again at the
 * end is left to questions of its own: its words are rarely said.
 *
 * While a Bible passage is read aloud, `reading.ts` alone says where it is, word by word. What the model answers meanwhile is
 * kept in mind, and moves something only when the reading is over.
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

  /** The slide it is. */
  get now(): number {
    return this.#now;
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
  }

  /** True when another slide is due at once, because it is read. `mayMove`: nothing else is under way. */
  hear(text: string, at: number, mayMove = false): boolean {
    const from = this.#now;
    for (const word of tokensOf(text)) {
      const read = this.#reading.hear(word, at, this.#now);
      if (read !== null && read !== this.#left && mayMove) {
        this.#byModel = false;
        if (read !== this.#now) this.#move(read, at);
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
    return this.#now !== from;
  }

  /** Go where the words alone say: to a slide that is being read. */
  read(now: number): void {
    if (this.#reading.runs(now)) this.#readings = [];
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
    if (this.#closes < CLOSING_TIMES || this.closing === null || this.#reading.runs(at)) return false;
    this.#move(this.closing, at);
    this.#byModel = false;
    return true;
  }

  /** The model named this slide at `at`. */
  answered(named: number, at: number, now = at): void {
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
    if (this.#reading.runs(now)) return; // the next answer that says the same moves it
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

/** As it was measured: 2.5 is 2, and 1.5 is 2. */
const roundHalfEven = (value: number): number =>
  value % 1 === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);
