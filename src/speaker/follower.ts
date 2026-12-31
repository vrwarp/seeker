/**
 * Follows the slides of somebody who speaks freely: every two seconds a language model gets the pictures of the deck and
 * what was said so far, and names the slide that should be up. `rules.ts` says what is asked and what is done with the
 * answers, `claude.ts` does the asking.
 *
 * Beside it, `loose.ts` follows on this computer. With the text that was given to whoever speaks, that is what moves the
 * slides, and the model's answers are part of its evidence. Without the text it only steps in while the model is silent.
 *
 * It only wishes for slides. The engine puts them up, through the same guards as everything else, and says what is
 * really on the screen. Whatever goes wrong here, the slide stays as it is and a person moves it: no key, no pictures,
 * no answer in time, the money spent.
 */

import type { Deck, ServicePart, SpeakerContext, SpeakerFollower, SpeakerRun } from '../core/types.ts';
import {
  mostItCosts,
  promptTokens,
  type SentSlide,
  type SlideReader,
  type SpeakerAnswer,
  SpeakerError,
  type SpeakerQuestion,
} from './claude.ts';
import { LOOSE, LoosePlace } from './loose.ts';
import type { PictureSource } from './pictures.ts';
import { type PrayingRules, SPEAKER_RULES, type SpeakerRules, Votes } from './rules.ts';
import type { SaidWords } from './said.ts';
import { inOneLine, type Note, readAhead, sentSlides, toRead, wordlessOf, wordsOf } from './slides.ts';
import type { PictureWords } from './words.ts';

/** Never send more, whatever it costs. */
export const MOST_TOKENS = 60_000;
/**
 * One failure costs nothing but its own answer: the next question is asked when it would have been. After more in a row
 * it waits, twice as long each time, up to this.
 */
const LONGEST_WAIT_MS = 30_000;
/** A wish that was not granted is not made again before this. */
const WISH_AGAIN_MS = 10_000;
/** So long the follower on this computer waits for words that are still being read off the pictures. */
const LOOSE_WAITS_MS = 5000;
/** Still on the slide a person went to after this, it agrees with them. */
const AGREED_MS = 30_000;

/** What may be spent in one service, and what was. */
export class Budget {
  readonly mostUsd: number;
  #spentUsd = 0;
  /** What the questions that are on their way can cost at most. */
  #openUsd = 0;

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

  /**
   * Asks a question that costs `most` at most. `twice` says whether it may be sent once more beside itself: only if there is
   * enough for everything that is on its way. What it did cost is for the caller to add.
   */
  async during<T>(most: number, ask: (twice: () => boolean) => Promise<T>): Promise<T> {
    let mine = most;
    this.#openUsd += most;
    try {
      return await ask(() => {
        if (!this.allows(this.#openUsd + most)) return false;
        mine += most;
        this.#openUsd += most;
        return true;
      });
    } finally {
      this.#openUsd -= mine;
    }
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
  /** Reads the words of slides that are only a picture. Without it they have none. */
  words?: PictureWords;
  /** Follow by the words of the slides where there are no pictures. Not measured. */
  withoutPictures?: boolean;
  /**
   * Follow on this computer as well. `text`: the paragraphs that were given to whoever speaks, null if there are none;
   * rejects with what is wrong with them. They are not sent to the model.
   */
  onThisComputer?: { text: () => Promise<string[] | null> };
  /** Has written before the service what will probably be said, for following on this computer without such a text. */
  said?: SaidWords;
  /** For tests. */
  rules?: Partial<Record<ServicePart, SpeakerRules>>;
}

type Slides = SpeakerQuestion['slides'];

interface Loose {
  place: LoosePlace;
  /** It has the text, so that it is better than the model alone. */
  leads: boolean;
}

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
    // Nothing is asked here, so what is only on the pictures is not known.
    const slides = await this.#slides(deck, undefined, undefined, false);
    const pictured = slides.filter(({ picture }) => picture).length;
    const text = await this.#options.onThisComputer?.text();
    const and = text ? `, and a text of ${text.length} paragraphs that stays on this computer` : '';
    const has = `${slides.length} slides, ${pictured} with a picture${toRead(deck)}${and}`;
    const rules = this.#rules('announcements')?.sermon;
    if (!sermon || !rules) return has;
    try {
      const first = await this.#firstOf(sermon, rules.slides, undefined, undefined, false);
      return `${has}, and the first ${first.length} of "${sermon.title}", to notice when it begins`;
    } catch (error) {
      return `${has}. ${noSermon(error as Error)}`;
    }
  }

  async prepare(decks: ReadonlyMap<ServicePart, Deck>, note: Note, signal: AbortSignal): Promise<void> {
    // That takes long, and the first slides of the sermon need not wait for it.
    const writing: Promise<void>[] = [];
    for (const [part, deck] of decks) {
      const count = part === 'sermon' ? this.#rules('announcements')?.sermon?.slides : undefined;
      if (this.follows(part)) {
        const words = await readAhead(deck, this.#options, note, signal);
        if (words) writing.push(this.#sayAhead(deck, words, note, signal));
      } else if (count && this.follows('announcements') && decks.has('announcements'))
        await this.#firstOf(deck, count, note, signal).catch(() => undefined); // said when it is needed
    }
    await Promise.all(writing);
  }

  /** Has written what will probably be said. Not where a text is given, also when that cannot be used. */
  async #sayAhead(deck: Deck, words: readonly string[], note: Note, signal: AbortSignal): Promise<void> {
    const { said, onThisComputer, budget } = this.#options;
    if (!said || !onThisComputer) return;
    const text = await onThisComputer.text().catch(() => undefined); // said when the deck is up
    if (text !== null || signal.aborted) return;
    try {
      if (await said.prepare(shownOf(deck, words), budget, signal))
        note(`Prepared what will probably be said for "${deck.title}", for when Anthropic does not answer`);
    } catch (error) {
      if (!signal.aborted)
        note(
          `What will probably be said for "${deck.title}" could not be prepared: ${(error as Error).message}. ` +
            'When Anthropic does not answer, the words of the slides have to do',
        );
    }
  }

  begin(part: ServicePart, context: SpeakerContext): SpeakerRun {
    const rules = this.#rules(part);
    if (!rules) throw new Error(`The slides of this part cannot be followed: ${part}`);
    const prepare = async (signal: AbortSignal): Promise<Asked> => {
      const reader = await this.#options.reader();
      const slides = await this.#slides(context.deck, context.note, signal);
      if (!context.sermon || !rules.sermon) return { reader, slides };
      try {
        const { note } = context;
        const first = await this.#firstOf(context.sermon.deck, rules.sermon.slides, note, signal);
        const about = rules.sermon.about(slides.length + 1, slides.length + first.length);
        return { reader, slides: [...slides, ...first], about };
      } catch (error) {
        if (!signal.aborted) context.note(noSermon(error as Error));
        return { reader, slides };
      }
    };
    return new Run(rules, this.#options.budget, context, (signal) => this.#loose(context, signal), prepare);
  }

  async #loose({ deck, note, clock }: SpeakerContext, signal: AbortSignal): Promise<Loose | null> {
    if (!this.#options.onThisComputer) return null;
    const text = await this.#options.onThisComputer.text().catch((error: Error) => {
      note(`The slides are followed without it: ${error.message}`);
      return undefined;
    });
    // Mostly they were read before the service. Without pictures, or without an answer, it is the slides' own words.
    const { pictures } = this.#options;
    const raw = wordlessOf(deck).length > 0 ? await pictures.of(deck).catch(() => []) : [];
    const words = await Promise.race([
      wordsOf(deck, raw, this.#options, undefined, signal),
      clock.sleep(LOOSE_WAITS_MS, signal).then(
        () => deck.slides.map((slide) => slide.text),
        () => [],
      ),
    ]);
    const slides = words.filter((_, at) => deck.slides[at]!.enabled);
    const place = new LoosePlace(slides, text ?? []);
    if (place.useful) {
      // Mostly it is there already. When it comes later, it counts from then on.
      if (text === null)
        void this.#options.said?.of(shownOf(deck, words)).then((said) => said && place.expect(said));
      return { place, leads: Boolean(text) };
    }
    note(`Too few slides of "${deck.title}" have words to follow them on this computer`);
    return null;
  }

  /** The slides that are shown, as they are sent. Rejects when they are not enough to go by. */
  #slides(deck: Deck, note?: Note, signal?: AbortSignal, read = true): Promise<SentSlide[]> {
    const instead = 'follow by the words alone with `withoutPictures: words`, which was not tested';
    const { words, ...rest } = this.#options;
    return sentSlides(deck, { ...rest, ...(read && words ? { words } : {}), instead }, note, signal);
  }

  /** The first slides of the sermon. Only with their pictures: by the words alone its beginning was never looked for. */
  async #firstOf(deck: Deck, count: number, note?: Note, signal?: AbortSignal, read = true): Promise<Slides> {
    const { pictures, sermonPictures, shrink, words: reader, budget } = this.#options;
    const places = [...deck.slides.keys()].filter((at) => deck.slides[at]!.enabled).slice(0, count);
    const raw = await (sermonPictures ?? pictures).of(deck, places);
    if (places.length === 0 || raw.length !== deck.slides.length || places.some((at) => !raw[at]))
      throw new Error(`there is no picture of the first slides of "${deck.title}"`);
    const only = raw.map((picture, at) => (places.includes(at) ? picture : null));
    const words = await wordsOf(
      deck,
      only,
      { ...(read && reader ? { words: reader } : {}), budget },
      note,
      signal,
    );
    return Promise.all(
      places.map(async (at) => ({
        words: inOneLine(words[at]!),
        picture: await shrink(raw[at]!, signal),
      })),
    );
  }

  #rules(part: ServicePart): SpeakerRules | undefined {
    return (this.#options.rules ?? SPEAKER_RULES)[part];
  }
}

/** The words of the slides that are shown, as they are sent. */
const shownOf = (deck: Deck, words: readonly string[]): string[] =>
  words.filter((_, at) => deck.slides[at]!.enabled).map(inOneLine);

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
  #loose: Loose | null = null;
  /** The model is not asked any more. */
  #alone = false;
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
  /**
   * The slide the questions name as the one on the screen. Where this computer decides, it is the one the model itself
   * would show: its answers were measured that way, and stay evidence of their own.
   */
  #named: { at: number; since: number } | null = null;
  /** Counts how often that was set anew from the screen: an answer to a question from before is of no use. */
  #namedAnew = 0;

  #asking = false;
  #failures = 0;
  #notBefore = 0;
  #wish: { move: string; at: number } | null = null;
  /** What was said since this began, while the first slide is up for the first time; then null. */
  #welcome: { said: string; refusedAt: number | null } | null = null;
  /** The sermon is to be opened, and waits for the end of a prayer. */
  #opening = false;
  /** This run gave up by itself. A sermon that waits is opened then. */
  #gaveUp = false;
  /** Spent on other questions since the last report. */
  #besidesUsd = 0;

  constructor(
    rules: SpeakerRules,
    budget: Budget,
    context: SpeakerContext,
    loose: (signal: AbortSignal) => Promise<Loose | null>,
    prepare: (signal: AbortSignal) => Promise<Asked>,
  ) {
    this.#rules = rules;
    this.#budget = budget;
    this.#context = context;
    this.#shown = context.deck.slides.filter((slide) => slide.enabled).map((slide) => slide.index);
    this.#votes = new Votes((move) =>
      this.#ofSermon(move.to) ? (rules.sermon?.alike ?? Infinity) : rules.alike(move),
    );
    if (rules.welcome) this.#welcome = { said: '', refusedAt: null };
    this.#startedAt = context.clock.now();
    this.#since = this.#startedAt;
    this.screen(context.deck.currentIndex, false);
    void this.#prepare(loose, prepare);
    void this.#listen();
  }

  async #prepare(
    loose: (signal: AbortSignal) => Promise<Loose | null>,
    prepare: (signal: AbortSignal) => Promise<Asked>,
  ): Promise<void> {
    const { signal } = this.#abort;
    try {
      this.#loose = await loose(signal);
      if (this.#loose) {
        if (this.#at !== null) this.#loose.place.is(this.#at);
        void this.#follow(this.#loose);
      }
      this.#asked = await prepare(signal);
    } catch (error) {
      this.#giveUp((error as Error).message);
    }
  }

  hear(text: string): void {
    const said = inOneLine(text);
    if (said === '' || this.#abort.signal.aborted) return;
    this.#loose?.place.hear(said);
    this.#words.push(said);
    if (this.#welcome) this.#welcome.said += ` ${said}`;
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
    this.#wish = null;
    if (position !== null && position !== 1) this.#welcome = null;
    // A slide this computer decided on changes nothing for the model; a person's does.
    if (!this.#loose?.leads || byPerson || position === null || this.#named === null) {
      this.#named = position === null ? null : { at: position, since: this.#since };
      this.#namedAnew += 1;
      this.#votes.clear();
    }
    if (byPerson && position !== null) this.#loose?.place.is(position);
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
      if (this.#asked && !this.#alone && this.#named) void this.#ask(this.#asked, this.#named);
    }
  }

  /** Once a second, on this computer. */
  async #follow({ place, leads }: Loose): Promise<void> {
    const { clock, yielding } = this.#context;
    const { signal } = this.#abort;
    while (!signal.aborted) {
      try {
        await clock.sleep(1000, signal);
      } catch {
        return;
      }
      const { position, sure } = place.second();
      const silent = this.#alone || this.#failures > 1;
      if (this.#at === null || yielding() || !(leads || silent)) continue;
      if (position === this.#at) {
        // Where a person went it begins at once, so that this says something only after a while.
        if (clock.now() - this.#since > AGREED_MS) this.#left = null;
      } else if (sure >= (silent ? LOOSE.sureAlone : LOOSE.sure)) void this.#wishFor(this.#at, position);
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
    const keptMs = Math.max(this.#rules.repeatMs, this.#rules.sermon?.praying.lastMs ?? 0);
    while (this.#lately[0] && this.#lately[0].at <= now - keptMs) this.#lately.shift();
  }

  #said(lastMs: number): string {
    const since = this.#context.clock.now() - lastMs;
    return this.#lately
      .filter(({ at }) => at > since)
      .map(({ text }) => text)
      .join(' ');
  }

  async #ask({ reader, slides, about }: Asked, named: { at: number; since: number }): Promise<void> {
    const { at } = named;
    const { clock } = this.#context;
    const { signal } = this.#abort;
    const up = Math.floor((clock.now() - named.since) / 1000);
    const question: SpeakerQuestion = {
      rules: this.#rules,
      slides,
      ...(about ? { about } : {}),
      lines: [...this.#lines],
      question:
        `On the screen: slide ${at}, for ${Math.floor(up / 60)} min ${up % 60} s. The last ${this.#rules.repeatMs / 1000} seconds: ` +
        `"${this.#said(this.#rules.repeatMs)}". Which slide should be up now?`,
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
    const namedAnew = this.#namedAnew;
    const started = clock.now();
    this.#asking = true;
    this.#news = false;
    try {
      const answer = await this.#budget.during(most, (twice) => reader.ask(question, signal, twice));
      this.#budget.add(answer.usage.costUsd);
      const late = signal.aborted || namedAnew !== this.#namedAnew;
      this.#report(answer, at, clock.now() - started, late);
      if (signal.aborted) return;
      if (this.#failures > 1) this.#context.note('Anthropic answers again: the slides are followed');
      this.#failures = 0;
      if (about && !late) this.#listens(true);
      if (answer.usage.promptTokens > MOST_TOKENS) this.#giveUp('there is too much to send by now');
      else if (!late && answer.slide !== null) await this.#answered(named, answer.slide);
    } catch (error) {
      const failed = error instanceof SpeakerError ? error : new SpeakerError('something went wrong');
      // Whether it was charged is not known then. Better to stop too early than to spend too much.
      const costUsd = failed.times * most;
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

  async #answered({ at, since }: { at: number; since: number }, to: number): Promise<void> {
    const now = this.#context.clock.now();
    if (to === this.#at) this.#left = null;
    const enough = this.#votes.count({ from: at, to, upMs: now - since, before: this.#before });
    if (!this.#ofSermon(to)) {
      this.#loose?.place.answer(to);
      if (this.#loose?.leads) {
        if (!enough) return;
        this.#named = { at: to, since: now };
        this.#votes.clear();
        return;
      }
    }
    if (!enough || this.#at === null || (!this.#ofSermon(to) && this.#stillWelcomes())) return;
    await this.#wishFor(this.#at, to);
  }

  /** Whether the first slide has to stay for now: no item was opened yet. Only the model's answers wait for this. */
  #stillWelcomes(): boolean {
    const rule = this.#rules.welcome;
    if (!this.#welcome || !rule) return false;
    const now = this.#context.clock.now();
    this.#welcome.refusedAt ??= now;
    if (!rule.opens.test(this.#welcome.said) && now - this.#welcome.refusedAt < rule.mostMs) return true;
    this.#welcome = null;
    return false;
  }

  async #wishFor(at: number, to: number): Promise<void> {
    if (to === this.#left) return;
    const now = this.#context.clock.now();
    const move = `${at}>${to}`;
    if (this.#wish?.move === move && now - this.#wish.at < WISH_AGAIN_MS) return;
    this.#wish = { move, at: now };
    const turn = this.#turn;
    // Not waited for: the announcements are followed on while a prayer lasts.
    if (this.#ofSermon(to)) void this.#openSermon(turn);
    else
      await this.#context.show(this.#shown[to - 1]!, () => this.#abort.signal.aborted || turn !== this.#turn);
  }

  /** Open the sermon, but not into a prayer. Whatever else notices that it begins does not wait for this. */
  async #openSermon(turn: number): Promise<void> {
    if (this.#opening) return;
    this.#opening = true;
    const { clock, note, sermon } = this.#context;
    const { praying } = this.#rules.sermon!;
    const { signal } = this.#abort;
    const stale = () => (signal.aborted && !this.#gaveUp) || turn !== this.#turn;
    let waited = false;
    while (!stale() && (await this.#prays(praying))) {
      if (!waited && !stale())
        note('The announcements are over, but somebody prays: the sermon waits for that');
      waited = true;
      await clock.sleep(praying.againMs, signal).catch(() => undefined);
    }
    this.#opening = false;
    if (!stale()) await sermon?.begins(stale);
  }

  /** Whether somebody is praying now. No when that is not known: nothing may be held up by a missing answer. */
  async #prays(rules: PrayingRules): Promise<boolean> {
    const { signal } = this.#abort;
    const said = this.#said(rules.lastMs);
    if (!this.#asked || this.#alone || signal.aborted || said === '') return false;
    const question = `"${said}"`;
    const most = mostItCosts({ rules, slides: [], lines: [], question });
    if (!this.#budget.allows(most)) return false;
    try {
      const { reader } = this.#asked;
      const { yes, usage } = await this.#budget.during(most, (twice) =>
        reader.yes(rules, question, signal, 'praying', twice),
      );
      this.#besides(usage.costUsd);
      return yes;
    } catch (error) {
      this.#besides(error instanceof SpeakerError ? error.times * most : most);
      return false;
    }
  }

  #besides(usd: number): void {
    this.#budget.add(usd);
    this.#besidesUsd += usd;
  }

  #report({ slide, usage }: SpeakerAnswer, at: number, tookMs: number, late: boolean): void {
    this.#context.answered({
      index: slide === null ? null : (this.#shown[slide - 1] ?? null),
      ...(slide !== null && this.#ofSermon(slide) ? { sermon: true as const } : {}),
      shown: this.#shown[at - 1]!,
      ...(late ? { late: true as const } : {}),
      tookMs: Math.round(tookMs),
      ...usage,
      costUsd: usage.costUsd + this.#besidesUsd,
      spentUsd: this.#budget.spentUsd,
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
    const { everyMs } = this.#rules;
    const wait = Math.min(LONGEST_WAIT_MS, everyMs * 2 ** (this.#failures - 1));
    // From when it was asked, and a little less: the next time to ask must not be missed by a hair.
    this.#notBefore = askedAt + wait - everyMs / 2;
    // One that is made up for two seconds later is in the journal only.
    if (this.#failures !== 2) return;
    this.#listens(false);
    const until = this.#loose
      ? 'Until it does, the slides are followed on this computer alone'
      : 'The slides stay as they are until it does; a person moves them';
    this.#context.fault(`${error.message}. ${until}`);
  }

  #giveUp(why: string): void {
    if (this.#abort.signal.aborted) return;
    if (this.#loose) {
      this.#alone = true;
      this.#listens(false);
      this.#context.fault(`The slides are followed on this computer alone: ${why}`);
      return;
    }
    this.#gaveUp = true;
    this.stop();
    this.#context.fault(`Seeker leaves these slides alone, and a person moves them: ${why}`);
  }
}

const noSermon = (error: Error): string =>
  `Only the listener on this computer notices when the sermon begins: ${error.message}`;
