/**
 * Follows the slides of a sermon: every four seconds the model gets the deck and what was said so far, and names the slide
 * that should be up. `sermon-place.ts` decides what is done with that, `sermon-rules.ts` has what is asked.
 *
 * An experiment: it was less often right than was asked for, and is off unless somebody turns it on. As with the
 * announcements it only wishes for slides. While the model is silent, the words that this computer hears move them on, but
 * only by one or within a passage that is read. Whatever else goes wrong, the slide stays and a person moves it. The model is
 * given the slides and what is said, and nothing else: the preacher's notes are never sent.
 */

import type { Deck, ServicePart, SpeakerContext, SpeakerFollower, SpeakerRun } from '../core/types.ts';
import {
  mostItCosts,
  promptTokens,
  type SentSlide,
  type SermonReader,
  SpeakerError,
  type SpeakerQuestion,
  type SpeakerUsage,
} from './claude.ts';
import { type Budget, MOST_TOKENS } from './follower.ts';
import { SermonPlace } from './sermon-place.ts';
import { aboutDeck, CLOSING, closingQuestion, KINDS, SERMON, type SlideKind } from './sermon-rules.ts';
import { inOneLine, type Note, readAhead, type SlideSources, sentSlides, toRead } from './slides.ts';

/** After more than one failure in a row it waits, twice as long each time, up to this. */
const LONGEST_WAIT_MS = 30_000;
/** A wish that was not granted is not made again before this. */
const WISH_AGAIN_MS = 10_000;
/** So many failures in a row, and the model is silent. */
const SILENT = 2;
/** So often it is then looked whether the next slide was said. */
const LOOK_MS = 2000;
/** For the questions about the closing. */
const KEPT_MS = 180_000;
const LATELY_MS = 30_000;
/** So often the model is asked for the kinds of the slides before it goes on without: while it does not answer at all, */
const KINDS_TIMES = 5;
/** and when it answers, but not for every slide. */
const KINDS_ANSWERS = 3;

export interface SermonSlidesOptions extends Omit<SlideSources, 'withoutPictures' | 'instead'> {
  /** Makes what is asked; rejects when there is no key. Called for each deck. */
  reader: () => Promise<SermonReader>;
  budget: Budget;
}

export class SermonSlides implements SpeakerFollower {
  readonly #options: SermonSlidesOptions;

  constructor(options: SermonSlidesOptions) {
    this.#options = options;
  }

  get budget(): Budget {
    return this.#options.budget;
  }

  follows(part: ServicePart): boolean {
    return part === 'sermon';
  }

  async check(deck: Deck): Promise<string> {
    await this.#options.reader();
    const { words: _, ...sources } = this.#options; // nothing is asked here
    const slides = await sentSlides(deck, sources);
    return `${slides.length} slides, all with a picture${toRead(deck)}`;
  }

  async prepare(decks: ReadonlyMap<ServicePart, Deck>, note: Note, signal: AbortSignal): Promise<void> {
    const deck = decks.get('sermon');
    if (deck) await readAhead(deck, this.#options, note, signal);
  }

  begin(_part: ServicePart, context: SpeakerContext): SpeakerRun {
    return new SermonRun(this.#options, context);
  }
}

interface Ready {
  reader: SermonReader;
  slides: SentSlide[];
  place: SermonPlace;
  notes: string[];
}

class SermonRun implements SpeakerRun {
  readonly #options: SermonSlidesOptions;
  readonly #context: SpeakerContext;
  readonly #abort = new AbortController();
  /** The index in the deck of each slide that is shown: position 1 is the first of them. */
  readonly #shown: number[];
  readonly #startedAt: number;
  #ready: Ready | null = null;

  readonly #lines: string[] = [];
  #words: string[] = [];
  #kept: { at: number; text: string }[] = [];
  /** Something was said since the last question. */
  #news = false;

  /** The position on the screen; null while something else is. */
  #at: number | null = null;
  #since: number;
  /** The slide a person went away from. It is not gone back to until the model agrees with where they went. */
  #left: number | null = null;
  /** Counts what happened on the screen that was not asked for here. */
  #turn = 0;

  /** Spent on questions that are in no report of their own: it is in the next one. */
  #besidesUsd = 0;
  #asking = false;
  #failures = 0;
  #lookedAt = Number.NEGATIVE_INFINITY;
  #notBefore = 0;
  #wish: { move: string; at: number } | null = null;
  /** The slide that is on its way. */
  #moving: number | null = null;

  constructor(options: SermonSlidesOptions, context: SpeakerContext) {
    this.#options = options;
    this.#context = context;
    this.#shown = context.deck.slides.filter((slide) => slide.enabled).map((slide) => slide.index);
    this.#startedAt = context.clock.now();
    this.#since = this.#startedAt;
    this.screen(context.deck.currentIndex, false);
    void this.#prepare().catch((error: Error) => this.#giveUp(error.message));
    void this.#listen();
  }

  async #prepare(): Promise<void> {
    const { signal } = this.#abort;
    const reader = await this.#options.reader();
    const slides = await sentSlides(this.#context.deck, this.#options, this.#context.note, signal);
    const kinds = await this.#kinds(reader, slides);
    if (!kinds) return;
    const words = slides.map((slide) => slide.words);
    const place = new SermonPlace(words, kinds, this.#at ?? 1, this.#since);
    for (const { at, text } of this.#kept) place.hear(text, at);
    this.#ready = { reader, slides, place, notes: aboutDeck(place.closing) };
  }

  async #kinds(reader: SermonReader, slides: SentSlide[]): Promise<SlideKind[] | null> {
    const { clock } = this.#context;
    const { signal } = this.#abort;
    const most = mostItCosts({ rules: KINDS, slides, lines: [], question: KINDS.question });
    let known: (SlideKind | null)[] = slides.map(() => null);
    let answers = 0;
    for (let time = 1; time <= KINDS_TIMES && answers < KINDS_ANSWERS; time += 1) {
      if (signal.aborted) return null;
      if (!this.#affords(most)) return null;
      try {
        const { kinds, usage } = await reader.kinds(slides, signal);
        this.#besides(usage.costUsd);
        answers += 1;
        known = known.map((kind, at) => kind ?? kinds[at] ?? null);
        if (!known.includes(null)) break;
      } catch (error) {
        const failed = asSpeakerError(error);
        if (failed.charged) this.#besides(most);
        if (signal.aborted) return null;
        if (failed.forGood) throw failed;
        if (time < KINDS_TIMES) await clock.sleep(1000 * 2 ** time, signal).catch(() => undefined);
      }
    }
    if (signal.aborted) return null;
    const missing = known.filter((kind) => kind === null).length;
    if (missing > 0)
      this.#context.note(
        `What ${missing} of the ${slides.length} slides are there for was not answered: they are followed without that`,
      );
    // The kinds that change least: no closing is waited for, and only a slide without words counts as a picture.
    return known.map((kind, at) => kind ?? (slides[at]!.words ? 'headline' : 'picture'));
  }

  hear(text: string): void {
    const said = inOneLine(text);
    if (said === '' || this.#abort.signal.aborted) return;
    const at = this.#context.clock.now();
    this.#words.push(said);
    this.#kept.push({ at, text: said });
    const place = this.#ready?.place;
    if (!place) return;
    const mayRead = this.#at !== null && this.#moving === null && !this.#context.yielding();
    const alone = this.#failures >= SILENT;
    if (mayRead && alone) place.alone(at);
    place.hear(said, at, mayRead, alone);
    if (mayRead && alone && at - this.#lookedAt >= LOOK_MS) {
      this.#lookedAt = at;
      place.spoken(at);
    }
    if (mayRead) void this.#wishFor(place);
  }

  screen(index: number | null, byPerson: boolean): void {
    const at = index === null ? -1 : this.#shown.indexOf(index);
    const position = at < 0 ? null : at + 1;
    if (position === this.#at) return;
    this.#left = byPerson ? this.#at : null;
    this.#at = position;
    this.#since = this.#context.clock.now();
    this.#wish = null;
    // What was asked for here is known already.
    if (!byPerson && position !== null && position === this.#moving) return;
    this.#turn += 1;
    if (position !== null) this.#ready?.place.is(position, this.#since, this.#left);
  }

  stop(): void {
    this.#abort.abort();
  }

  async #listen(): Promise<void> {
    const { clock, yielding } = this.#context;
    const { signal } = this.#abort;
    while (!signal.aborted) {
      try {
        await clock.sleep(SERMON.everyMs, signal);
      } catch {
        return;
      }
      this.#write();
      const ready = this.#ready;
      if (!ready || this.#at === null || yielding()) continue;
      // Without the model there are no moves by a few words of a slide further on.
      if (this.#failures < SILENT && this.#moving === null) {
        ready.place.read();
        await this.#wishFor(ready.place);
      }
      if (signal.aborted) return;
      if (this.#news && !this.#asking && clock.now() >= this.#notBefore) void this.#ask(ready);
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
    this.#kept = this.#kept.filter(({ at }) => at > now - KEPT_MS);
  }

  #said(from: number, to: number): string {
    return this.#kept
      .filter(({ at }) => at > from && at <= to)
      .map(({ text }) => text)
      .join(' ');
  }

  async #ask(ready: Ready): Promise<void> {
    const { reader, slides, place, notes } = ready;
    const { clock } = this.#context;
    const { signal } = this.#abort;
    const started = clock.now();
    const up = Math.floor((started - place.since) / 1000);
    const from = place.now;
    const question: SpeakerQuestion = {
      rules: SERMON,
      slides,
      notes,
      lines: [...this.#lines],
      question:
        `On the screen: slide ${from}, for ${Math.floor(up / 60)} min ${up % 60} s. The last ${SERMON.repeatMs / 1000} seconds: ` +
        `"${this.#said(started - SERMON.repeatMs, started)}". Which slide should be up now?`,
    };
    if (promptTokens(question) > MOST_TOKENS) {
      this.#giveUp('there is too much to send by now');
      return;
    }
    const most = mostItCosts(question);
    if (!this.#affords(3 * most)) return;
    const turn = this.#turn;
    const late = () => signal.aborted || turn !== this.#turn || place.now !== from;
    this.#asking = true;
    this.#news = false;
    try {
      const { budget } = this.#options;
      const answer = await budget.during(most, (twice) => reader.ask(question, signal, twice));
      budget.add(answer.usage.costUsd);
      let { slide } = answer;
      if (slide !== null && slide !== from && !late()) {
        // It is asked twice more at once, and moves something only if it says the same each time.
        const again = await Promise.all([0, 1].map(() => this.#again(reader, question, most)));
        if (again.some((each) => each !== slide)) slide = from;
      }
      this.#report(slide, from, clock.now() - started, answer.usage, late());
      if (signal.aborted) return;
      if (this.#failures > 1) this.#context.note('Anthropic answers again: the slides are followed');
      this.#failures = 0;
      if (answer.usage.promptTokens > MOST_TOKENS) this.#giveUp('there is too much to send by now');
      else if (!late()) await this.#decide(ready, slide, started, late);
    } catch (error) {
      const failed = asSpeakerError(error);
      // Whether it was charged is not known then. Better to stop too early than to spend too much.
      const costUsd = failed.times * most;
      this.#options.budget.add(costUsd);
      if (signal.aborted) return;
      this.#context.answered({
        ...{ index: null, shown: this.#shown[from - 1]!, failed: failed.message },
        ...{ tookMs: Math.round(clock.now() - started), promptTokens: 0, cachedTokens: 0 },
        ...{ costUsd, spentUsd: this.#options.budget.spentUsd },
      });
      this.#failed(failed, started);
    } finally {
      this.#asking = false;
    }
  }

  /** What it says to the same question once more; null when it says nothing. */
  async #again(reader: SermonReader, question: SpeakerQuestion, most: number) {
    try {
      const answer = await this.#options.budget.during(most, (twice) =>
        reader.ask(question, this.#abort.signal, twice),
      );
      this.#besides(answer.usage.costUsd);
      return answer.slide;
    } catch (error) {
      this.#besides(asSpeakerError(error).times * most);
      return null;
    }
  }

  async #decide(ready: Ready, slide: number | null, at: number, late: () => boolean): Promise<void> {
    const { place } = ready;
    if (slide === place.now) this.#left = null;
    if (place.asksForClosing(at)) {
      const yes = await this.#closing(ready, at);
      if (late()) return;
      if (place.closes(yes, at)) {
        await this.#wishFor(place);
        return;
      }
    }
    if (slide === null) return;
    place.answered(slide, at);
    await this.#wishFor(place);
  }

  /** Whether the speaker has turned to the closing of the whole talk: yes to both questions. */
  async #closing({ reader, slides, place }: Ready, at: number): Promise<boolean> {
    const words = slides.map((slide) => slide.words);
    const question = closingQuestion({
      title: words.at(-1)!,
      points: words.filter((_, slide) => place.kinds[slide] === 'headline'),
      talkedMs: at - this.#startedAt,
      slide: words[place.now - 1]!,
      upMs: at - place.since,
      before: this.#said(at - KEPT_MS, at - LATELY_MS),
      lately: this.#said(at - LATELY_MS, at),
    });
    const answers = await Promise.all(
      CLOSING.map(async (rules) => {
        const most = mostItCosts({ rules, slides: [], lines: [], question });
        if (!this.#options.budget.allows(most)) return false;
        try {
          const answer = await this.#options.budget.during(most, (twice) =>
            reader.yes(rules, question, this.#abort.signal, 'closing', twice),
          );
          this.#besides(answer.usage.costUsd);
          return answer.yes;
        } catch (error) {
          this.#besides(asSpeakerError(error).times * most);
          return false;
        }
      }),
    );
    return answers.every((yes) => yes);
  }

  #besides(usd: number): void {
    this.#options.budget.add(usd);
    this.#besidesUsd += usd;
  }

  /** Ask for the slide the place has come to. If it does not come up, the place is where the screen is. */
  async #wishFor(place: SermonPlace): Promise<void> {
    if (this.#moving !== null) return; // looked at again with the next word or question
    const at = this.#at;
    const to = place.screen(this.#context.clock.now());
    if (at === null || to === at) return;
    const now = this.#context.clock.now();
    const move = `${at}>${to}`;
    const turn = this.#turn;
    const lately = this.#wish?.move === move && now - this.#wish.at < WISH_AGAIN_MS;
    if (to !== this.#left && !lately) {
      this.#wish = { move, at: now };
      this.#moving = to;
      await this.#context.show(this.#shown[to - 1]!, () => this.#abort.signal.aborted || turn !== this.#turn);
      this.#moving = null;
    }
    if (turn === this.#turn && this.#at !== null && this.#at !== to) place.is(this.#at, this.#since);
  }

  #affords(usd: number): boolean {
    const { budget } = this.#options;
    if (budget.allows(usd)) return true;
    this.#giveUp(`the $${budget.mostUsd.toFixed(2)} for this service are spent`);
    return false;
  }

  #report(slide: number | null, from: number, tookMs: number, usage: SpeakerUsage, late: boolean): void {
    this.#context.answered({
      index: slide === null ? null : (this.#shown[slide - 1] ?? null),
      shown: this.#shown[from - 1]!,
      ...(late ? { late: true as const } : {}),
      tookMs: Math.round(tookMs),
      ...usage,
      costUsd: usage.costUsd + this.#besidesUsd,
      spentUsd: this.#options.budget.spentUsd,
    });
    this.#besidesUsd = 0;
  }

  #failed(error: SpeakerError, askedAt: number): void {
    if (error.forGood) {
      this.#giveUp(error.message);
      return;
    }
    this.#failures += 1;
    this.#news = true; // what was said has not been answered
    const wait = Math.min(LONGEST_WAIT_MS, SERMON.everyMs * 2 ** (this.#failures - 1));
    // From when it was asked, and a little less: the next time to ask must not be missed by a hair.
    this.#notBefore = askedAt + wait - SERMON.everyMs / 2;
    // One that is made up for four seconds later is in the journal only.
    if (this.#failures === SILENT)
      this.#context.fault(
        `${error.message}. Until it does, a slide only comes up when this computer hears its words, one after the other; ` +
          'a person moves the rest',
      );
  }

  #giveUp(why: string): void {
    if (this.#abort.signal.aborted) return;
    this.stop();
    this.#context.fault(`Seeker leaves these slides alone, and a person moves them: ${why}`);
  }
}

const asSpeakerError = (error: unknown): SpeakerError =>
  error instanceof SpeakerError ? error : new SpeakerError('something went wrong');
