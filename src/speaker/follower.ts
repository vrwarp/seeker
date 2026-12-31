/**
 * Follows the slides of somebody who speaks freely: every two seconds a language model gets the pictures of the deck and
 * what was said so far, and names the slide that should be up. `rules.ts` says what is asked and what is done with the
 * answers, `claude.ts` does the asking.
 *
 * It only wishes for slides. The engine puts them up, through the same guards as everything else, and says what is
 * really on the screen. Whatever goes wrong here, the slide stays as it is and a person moves it: no key, no pictures,
 * no answer in time, the money spent.
 */

import type { Deck, ServicePart, SpeakerContext, SpeakerFollower, SpeakerRun } from '../core/types.ts';
import {
  mostItCosts,
  promptTokens,
  type SlideReader,
  type SpeakerAnswer,
  SpeakerError,
  type SpeakerQuestion,
} from './claude.ts';
import type { PictureSource } from './pictures.ts';
import { SPEAKER_RULES, type SpeakerRules, Votes } from './rules.ts';

/** Never send more, whatever it costs. */
export const MOST_TOKENS = 60_000;
/**
 * One failure costs nothing but its own answer: the next question is asked when it would have been. After more in a row
 * it waits, twice as long each time, up to this.
 */
const LONGEST_WAIT_MS = 30_000;
/** A wish that was not granted is not made again before this. */
const WISH_AGAIN_MS = 10_000;

/** What may be spent in one service, and what was. */
export class Budget {
  readonly mostUsd: number;
  #spentUsd = 0;

  constructor(mostUsd: number) {
    this.mostUsd = mostUsd;
  }

  get spentUsd(): number {
    return this.#spentUsd;
  }

  /** What was spent on this service before Seeker went down. */
  resume(spentUsd: number): void {
    this.#spentUsd = Math.max(this.#spentUsd, spentUsd);
  }

  allows(usd: number): boolean {
    return this.#spentUsd + usd <= this.mostUsd;
  }

  add(usd: number): void {
    this.#spentUsd += usd;
  }
}

export interface SpeakerSlidesOptions {
  /** The parts of the service whose slides are followed. */
  parts: readonly ServicePart[];
  /** Makes what is asked; rejects when there is no key. Called for each deck. */
  reader: () => Promise<SlideReader>;
  pictures: PictureSource;
  /** The same for the sermon's first slides. Default: `pictures`. */
  sermonPictures?: PictureSource;
  shrink: (picture: Buffer, signal?: AbortSignal) => Promise<Buffer>;
  budget: Budget;
  /** Follow by the words of the slides where there are no pictures. Not measured. */
  withoutPictures?: boolean;
  /** For tests. */
  rules?: Partial<Record<ServicePart, SpeakerRules>>;
}

type Slides = SpeakerQuestion['slides'];

/** What the questions about a deck have in common. */
interface Asked {
  reader: SlideReader;
  slides: Slides;
  about?: string;
}

export class SpeakerSlides implements SpeakerFollower {
  readonly #options: SpeakerSlidesOptions;

  constructor(options: SpeakerSlidesOptions) {
    this.#options = options;
  }

  get budget(): Budget {
    return this.#options.budget;
  }

  follows(part: ServicePart): boolean {
    return this.#options.parts.includes(part) && this.#rules(part) !== undefined;
  }

  async check(deck: Deck, sermon?: Deck): Promise<string> {
    await this.#options.reader();
    const slides = await this.slides(deck);
    const pictured = slides.filter(({ picture }) => picture).length;
    const has = `${slides.length} slides, ${pictured} with a picture`;
    const rules = this.#rules('announcements')?.sermon;
    if (!sermon || !rules) return has;
    try {
      const first = await this.#firstOf(sermon, rules.slides);
      return `${has}, and the first ${first.length} of "${sermon.title}", to notice when it begins`;
    } catch (error) {
      return `${has}. ${noSermon(error as Error)}`;
    }
  }

  begin(part: ServicePart, context: SpeakerContext): SpeakerRun {
    const rules = this.#rules(part);
    if (!rules) throw new Error(`The slides of this part cannot be followed: ${part}`);
    const prepare = async (signal: AbortSignal): Promise<Asked> => {
      const reader = await this.#options.reader();
      const slides = await this.slides(context.deck, signal);
      if (!context.sermon || !rules.sermon) return { reader, slides };
      try {
        const first = await this.#firstOf(context.sermon.deck, rules.sermon.slides, signal);
        const about = rules.sermon.about(slides.length + 1, slides.length + first.length);
        return { reader, slides: [...slides, ...first], about };
      } catch (error) {
        if (!signal.aborted) context.note(noSermon(error as Error));
        return { reader, slides };
      }
    };
    return new Run(rules, this.#options.budget, context, prepare);
  }

  /** The slides that are shown, as they are sent. Rejects when they are not enough to go by. */
  async slides(deck: Deck, signal?: AbortSignal): Promise<Slides> {
    const { pictures, shrink, withoutPictures } = this.#options;
    const instead = 'follow by the words alone with `withoutPictures: words`, which was not tested';
    let raw: (Buffer | null)[] = [];
    try {
      raw = await pictures.of(deck);
      if (raw.length !== deck.slides.length) throw new Error('the deck has just been changed');
    } catch (error) {
      if (!withoutPictures)
        throw new SpeakerError(`no pictures of "${deck.title}": ${(error as Error).message}. Or ${instead}`);
      raw = [];
    }
    const slides: { words: string; picture: Buffer | null }[] = [];
    const missing: number[] = [];
    let why = '';
    for (const [at, slide] of deck.slides.entries()) {
      if (!slide.enabled) continue;
      const large = raw[at];
      const picture = large
        ? await shrink(large, signal).catch((error: Error) => {
            why = `: ${error.message}`;
            return null;
          })
        : null;
      if (signal?.aborted) throw new SpeakerError('stopped');
      if (!picture) missing.push(slide.index + 1);
      slides.push({ words: inOneLine(slide.text), picture });
    }
    if (missing.length > 0 && !withoutPictures)
      throw new SpeakerError(
        `"${deck.title}" has no picture for ${missing.length} of ${slides.length} slides (${missing.slice(0, 8).join(', ')}` +
          `${missing.length > 8 ? ', …' : ''})${why}. Export its slides into a folder and name it with \`pictures\`, or ${instead}`,
      );
    if (!slides.some(({ words, picture }) => words || picture))
      throw new SpeakerError(`"${deck.title}" has neither pictures nor words`);
    return slides;
  }

  /** The first slides of the sermon. Only with their pictures: by the words alone its beginning was never looked for. */
  async #firstOf(deck: Deck, count: number, signal?: AbortSignal): Promise<Slides> {
    const { pictures, sermonPictures, shrink } = this.#options;
    const places = [...deck.slides.keys()].filter((at) => deck.slides[at]!.enabled).slice(0, count);
    const raw = await (sermonPictures ?? pictures).of(deck, places);
    if (places.length === 0 || raw.length !== deck.slides.length || places.some((at) => !raw[at]))
      throw new Error(`there is no picture of the first slides of "${deck.title}"`);
    return Promise.all(
      places.map(async (at) => ({
        words: inOneLine(deck.slides[at]!.text),
        picture: await shrink(raw[at]!, signal),
      })),
    );
  }

  #rules(part: ServicePart): SpeakerRules | undefined {
    return (this.#options.rules ?? SPEAKER_RULES)[part];
  }
}

class Run implements SpeakerRun {
  readonly #rules: SpeakerRules;
  readonly #budget: Budget;
  readonly #context: SpeakerContext;
  readonly #abort = new AbortController();
  /** The index in the deck of each slide that is shown: position 1 is the first of them. */
  readonly #shown: number[];
  readonly #votes: Votes;
  readonly #startedAt: number;
  #asked: Asked | null = null;
  /** Whether the sermon would be noticed now. */
  #listening = false;

  readonly #lines: string[] = [];
  #words: string[] = [];
  readonly #lately: { at: number; text: string }[] = [];
  /** Something was said since the last question. */
  #news = false;

  /** The position on the screen; null while something else is. */
  #at: number | null = null;
  #since: number;
  #before: number | null = null;
  /** The slide a person went away from. It is not gone back to until the model agrees with where they went. */
  #left: number | null = null;
  /** Counts what happened on the screen: an answer to a question from before is of no use. */
  #turn = 0;

  #asking = false;
  #failures = 0;
  #notBefore = 0;
  #wish: { move: string; at: number } | null = null;

  constructor(
    rules: SpeakerRules,
    budget: Budget,
    context: SpeakerContext,
    prepare: (signal: AbortSignal) => Promise<Asked>,
  ) {
    this.#rules = rules;
    this.#budget = budget;
    this.#context = context;
    this.#shown = context.deck.slides.filter((slide) => slide.enabled).map((slide) => slide.index);
    this.#votes = new Votes((move) =>
      this.#ofSermon(move.to) ? (rules.sermon?.alike ?? Infinity) : rules.alike(move),
    );
    this.#startedAt = context.clock.now();
    this.#since = this.#startedAt;
    this.screen(context.deck.currentIndex, false);
    prepare(this.#abort.signal).then(
      (asked) => {
        this.#asked = asked;
      },
      (error: Error) => this.#giveUp(error.message),
    );
    void this.#listen();
  }

  hear(text: string): void {
    const said = inOneLine(text);
    if (said === '' || this.#abort.signal.aborted) return;
    this.#words.push(said);
    this.#lately.push({ at: this.#context.clock.now(), text: said });
  }

  screen(index: number | null, byPerson: boolean): void {
    const at = index === null ? -1 : this.#shown.indexOf(index);
    const position = at < 0 ? null : at + 1;
    if (position === this.#at) return;
    this.#left = byPerson ? this.#at : null;
    if (this.#at !== null) this.#before = this.#at;
    this.#at = position;
    this.#since = this.#context.clock.now();
    this.#turn += 1;
    this.#votes.clear();
    this.#wish = null;
    if (position === null) this.#listens(false);
  }

  stop(): void {
    this.#abort.abort();
    this.#listens(false);
  }

  #ofSermon(position: number): boolean {
    return position > this.#shown.length;
  }

  #listens(on: boolean): void {
    if (on === this.#listening) return;
    this.#listening = on;
    this.#context.sermon?.listening(on);
  }

  async #listen(): Promise<void> {
    const { signal } = this.#abort;
    while (!signal.aborted) {
      try {
        await this.#context.clock.sleep(this.#rules.everyMs, signal);
      } catch {
        return;
      }
      this.#write();
      const now = this.#context.clock.now();
      if (!this.#news || this.#asking || now < this.#notBefore || this.#context.yielding()) continue;
      if (this.#asked && this.#at !== null) void this.#ask(this.#asked, this.#at);
    }
  }

  /** A line of the transcript, also when nothing was said: how long somebody is silent tells something too. */
  #write(): void {
    const now = this.#context.clock.now();
    const seconds = Math.floor((now - this.#startedAt) / 1000);
    const said = this.#words.join(' ');
    this.#words = [];
    if (said !== '') this.#news = true;
    this.#lines.push(
      `[${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}] ${said || '(silence)'}`,
    );
    while (this.#lately[0] && this.#lately[0].at <= now - this.#rules.repeatMs) this.#lately.shift();
  }

  async #ask({ reader, slides, about }: Asked, at: number): Promise<void> {
    const { clock } = this.#context;
    const { signal } = this.#abort;
    const up = Math.floor((clock.now() - this.#since) / 1000);
    const question: SpeakerQuestion = {
      rules: this.#rules,
      slides,
      ...(about ? { about } : {}),
      lines: [...this.#lines],
      question:
        `On the screen: slide ${at}, for ${Math.floor(up / 60)} min ${up % 60} s. The last ${this.#rules.repeatMs / 1000} seconds: ` +
        `"${this.#lately.map(({ text }) => text).join(' ')}". Which slide should be up now?`,
    };
    if (promptTokens(question) > MOST_TOKENS) {
      this.#giveUp('there is too much to send by now');
      return;
    }
    const most = mostItCosts(question);
    if (!this.#budget.allows(most)) {
      this.#giveUp(`the $${this.#budget.mostUsd.toFixed(2)} for this service are spent`);
      return;
    }
    const turn = this.#turn;
    const started = clock.now();
    this.#asking = true;
    this.#news = false;
    try {
      const answer = await reader.ask(question, signal);
      this.#budget.add(answer.usage.costUsd);
      const late = signal.aborted || turn !== this.#turn;
      this.#report(answer, at, clock.now() - started, late);
      if (signal.aborted) return;
      if (this.#failures > 1) this.#context.note('Anthropic answers again: the slides are followed');
      this.#failures = 0;
      if (about && !late) this.#listens(true);
      if (answer.usage.promptTokens > MOST_TOKENS) this.#giveUp('there is too much to send by now');
      else if (!late && answer.slide !== null) await this.#answered(at, answer.slide);
    } catch (error) {
      const failed = error instanceof SpeakerError ? error : new SpeakerError('something went wrong');
      // Whether it was charged is not known then. Better to stop too early than to spend too much.
      const costUsd = failed.charged ? most : 0;
      this.#budget.add(costUsd);
      if (signal.aborted) return;
      this.#context.answered({
        ...{ index: null, shown: this.#shown[at - 1]!, failed: failed.message },
        ...{ tookMs: Math.round(clock.now() - started), promptTokens: 0, cachedTokens: 0 },
        ...{ costUsd, spentUsd: this.#budget.spentUsd },
      });
      this.#failed(failed, started);
    } finally {
      this.#asking = false;
    }
  }

  async #answered(at: number, to: number): Promise<void> {
    const { clock } = this.#context;
    const now = clock.now();
    if (to === at) this.#left = null;
    const enough = this.#votes.count({ from: at, to, upMs: now - this.#since, before: this.#before });
    if (!enough || to === this.#left) return;
    const move = `${at}>${to}`;
    if (this.#wish?.move === move && now - this.#wish.at < WISH_AGAIN_MS) return;
    this.#wish = { move, at: now };
    const turn = this.#turn;
    const stale = () => this.#abort.signal.aborted || turn !== this.#turn;
    if (this.#ofSermon(to)) await this.#context.sermon?.begins(stale);
    else await this.#context.show(this.#shown[to - 1]!, stale);
  }

  #report({ slide, usage }: SpeakerAnswer, at: number, tookMs: number, late: boolean): void {
    this.#context.answered({
      index: slide === null ? null : (this.#shown[slide - 1] ?? null),
      ...(slide !== null && this.#ofSermon(slide) ? { sermon: true as const } : {}),
      shown: this.#shown[at - 1]!,
      ...(late ? { late: true as const } : {}),
      tookMs: Math.round(tookMs),
      ...usage,
      spentUsd: this.#budget.spentUsd,
    });
  }

  #failed(error: SpeakerError, askedAt: number): void {
    if (error.forGood) {
      this.#giveUp(error.message);
      return;
    }
    this.#failures += 1;
    this.#news = true; // what was said has not been answered
    const { everyMs } = this.#rules;
    const wait = Math.min(LONGEST_WAIT_MS, everyMs * 2 ** (this.#failures - 1));
    // From when it was asked, and a little less: the next time to ask must not be missed by a hair.
    this.#notBefore = askedAt + wait - everyMs / 2;
    // One that is made up for two seconds later is in the journal only.
    if (this.#failures !== 2) return;
    this.#listens(false);
    this.#context.fault(`${error.message}. The slides stay as they are until it does; a person moves them`);
  }

  #giveUp(why: string): void {
    if (this.#abort.signal.aborted) return;
    this.stop();
    this.#context.fault(`Seeker leaves these slides alone, and a person moves them: ${why}`);
  }
}

const noSermon = (error: Error): string =>
  `The beginning of the sermon is found by the prayer before it, not by what is said: ${error.message}`;

const inOneLine = (text: string): string =>
  text
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '')
    .join(' / ');
