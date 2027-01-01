/**
 * Asks Claude which slide should be up. The key comes from an environment variable or from a file, is given to the
 * client and to nothing else, and is in no message: what is said about a failure is worded here, not taken from it.
 */

import { readFile } from 'node:fs/promises';
import Anthropic from '@anthropic-ai/sdk';
import { type Clock, systemClock } from '../core/clock.ts';
import { type AskingRules, LOOK_BACK, READING, SAID } from './rules.ts';
import type { SaidWriter } from './said.ts';
import { isExpected, type OrderReader } from '../brain/ears/look-back.ts';
import type { WordReader } from './words.ts';
import { KINDS, SLIDE_KINDS, type SlideKind } from './sermon-rules.ts';

export interface SentSlide {
  words: string;
  picture: Buffer | null;
}

export interface SpeakerQuestion {
  rules: AskingRules;
  /** The slides, with their pictures where there are any: JPEG, or null. The same for every question. */
  slides: readonly SentSlide[];
  /** The same in texts of their own, before the end of the deck. */
  notes?: readonly string[];
  /** What there is to know about them besides. The same for every question. */
  about?: string;
  /** What was said, a line for every `rules.everyMs`. Only ever added to, so that all but the last is a cache read. */
  lines: readonly string[];
  question: string;
}

export interface SpeakerUsage {
  /** Everything that was sent, however it was charged. */
  promptTokens: number;
  cachedTokens: number;
  costUsd: number;
}

export interface SpeakerAnswer {
  /** The slide that should be up, counted from 1; null for an answer that names none. */
  slide: number | null;
  usage: SpeakerUsage;
}

/** What is asked with yes or no: whether the talk is closing, or somebody praying. */
export type YesNo = 'closing' | 'praying';

/**
 * Who is asked. Rejects with a `SpeakerError`.
 *
 * `twice`: whether there is money to send the same question once more beside the first, which is done when no answer has come
 * for a while. Without it that is not done. What the one that was given up may have cost is in the answer's `usage.costUsd`.
 */
export interface SlideReader {
  ask(question: SpeakerQuestion, signal: AbortSignal, twice?: () => boolean): Promise<SpeakerAnswer>;
  /** A question that is answered with yes or no. `what`: the name of the answer. */
  yes(
    rules: AskingRules,
    question: string,
    signal: AbortSignal,
    what: YesNo,
    twice?: () => boolean,
  ): Promise<{ yes: boolean; usage: SpeakerUsage }>;
}

/** Who is asked about a sermon. */
export interface SermonReader extends SlideReader {
  /** What each slide of the deck is there for; null for those it left out. */
  kinds(
    slides: readonly SentSlide[],
    signal: AbortSignal,
  ): Promise<{ kinds: (SlideKind | null)[]; usage: SpeakerUsage }>;
}

/**
 * `for-good`: it is no use to ask again. `charged`: it may have been charged though no answer came, and `times`: how often,
 * where it was sent twice.
 */
export class SpeakerError extends Error {
  override readonly name = 'SpeakerError';
  readonly forGood: boolean;
  readonly charged: boolean;
  readonly times: number;

  constructor(message: string, how: { forGood?: boolean; charged?: boolean; times?: number } = {}) {
    super(message);
    this.forGood = how.forGood ?? false;
    this.charged = how.charged ?? false;
    this.times = this.charged ? (how.times ?? 1) : 0;
  }
}

/** US dollars for a million tokens: claude-haiku-5-5, prompts up to 100,000 tokens, December 2026. */
const PRICE = { input: 0.1, written: 0.125, read: 0.01, output: 0.5 };

/** Tokens a picture of 640 by 360 takes, and the letters of a token, both rather too high a guess than too low. */
const PICTURE_TOKENS = 450;
const LETTERS_A_TOKEN = 3;
/** Too many questions, or it is overloaded: that costs nothing and is often over at once. Asked once more after this. */
const ONCE_MORE_MS = 500;
/** No answer for so long: most take under a second. The question is sent once more beside the first. */
const TWICE_AFTER_MS = 2500;

/** How long the prompt is going to be, rather too high than too low. */
export function promptTokens(asked: SpeakerQuestion): number {
  const { rules, slides, about = '', notes = [], lines, question } = asked;
  const letters = [rules.system, about, question, ...notes, ...lines, ...slides.map(({ words }) => words)];
  const texts = letters.reduce((sum, text) => sum + text.length / LETTERS_A_TOKEN + 12, 0);
  const pictures = slides.filter(({ picture }) => picture).length;
  return Math.ceil(texts + pictures * PICTURE_TOKENS * ((rules.pictureHeight ?? 360) / 360) ** 2);
}

/** What a question can cost at most: nothing read from the cache and all the room for the answer used. */
export function mostItCosts(question: SpeakerQuestion): number {
  return (promptTokens(question) * PRICE.written + question.rules.maxTokens * PRICE.output) / 1e6;
}

/** The pictures first, then what was said, then the question: each question's prompt begins as the last one's did. */
export function promptContent(question: SpeakerQuestion): Anthropic.ContentBlockParam[] {
  const { slides, about, notes = [], lines } = question;
  const kept = { cache_control: { type: 'ephemeral' as const } };
  const content = pictured(slides, '(none, a picture)');
  for (const text of notes) content.push({ type: 'text', text });
  const end = `That is the whole deck, ${slides.length} slides. ${about ? `${about} ` : ''}The transcript begins.`;
  content.push({ type: 'text', text: end, ...kept });
  lines.forEach((text, at) => {
    content.push({ type: 'text', text, ...(at === lines.length - 1 ? kept : {}) });
  });
  content.push({ type: 'text', text: question.question });
  return content;
}

function pictured(slides: readonly SentSlide[], wordless: string): Anthropic.ContentBlockParam[] {
  return slides.flatMap(({ words, picture }, at): Anthropic.ContentBlockParam[] => [
    { type: 'text', text: `Slide ${at + 1}. Its words: ${words || wordless}` },
    ...(picture ? [jpeg(picture)] : []),
  ]);
}

const jpeg = (picture: Buffer): Anthropic.ImageBlockParam => ({
  type: 'image',
  source: { type: 'base64', media_type: 'image/jpeg', data: picture.toString('base64') },
});

const ANSWER = {
  type: 'json_schema' as const,
  schema: {
    type: 'object',
    properties: { slide: { type: 'integer' } },
    required: ['slide'],
    additionalProperties: false,
  },
};

const KIND_ANSWER = {
  type: 'json_schema' as const,
  schema: {
    type: 'object',
    properties: {
      slides: {
        type: 'array',
        items: {
          type: 'object',
          properties: { slide: { type: 'integer' }, kind: { type: 'string', enum: [...SLIDE_KINDS] } },
          required: ['slide', 'kind'],
          additionalProperties: false,
        },
      },
    },
    required: ['slides'],
    additionalProperties: false,
  },
};

const yesAnswer = (what: YesNo) => ({
  type: 'json_schema' as const,
  schema: {
    type: 'object',
    properties: { [what]: { type: 'boolean' } },
    required: [what],
    additionalProperties: false,
  },
});

const WORD_ANSWER = {
  type: 'json_schema' as const,
  schema: {
    type: 'object',
    properties: {
      slides: {
        type: 'array',
        items: {
          type: 'object',
          properties: { slide: { type: 'integer' }, words: { type: 'string' } },
          required: ['slide', 'words'],
          additionalProperties: false,
        },
      },
    },
    required: ['slides'],
    additionalProperties: false,
  },
};

const SAID_ANSWER = {
  type: 'json_schema' as const,
  schema: {
    type: 'object',
    properties: {
      slides: {
        type: 'array',
        items: {
          type: 'object',
          properties: { said: { type: 'string' } },
          required: ['said'],
          additionalProperties: false,
        },
      },
    },
    required: ['slides'],
    additionalProperties: false,
  },
};

const LOOK_BACK_ANSWER = {
  type: 'json_schema' as const,
  schema: {
    type: 'object',
    properties: {
      lookback: { type: 'string' },
      hints: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            after: { type: 'array', items: { type: 'integer' } },
            expect: { type: 'integer' },
            sheet_says: { type: 'integer' },
            sure: { type: 'integer' },
            why: { type: 'string' },
          },
          required: ['after', 'expect', 'sheet_says', 'sure', 'why'],
          additionalProperties: false,
        },
      },
      order: { type: 'array', items: { type: 'integer' } },
    },
    required: ['lookback', 'hints', 'order'],
    additionalProperties: false,
  },
};

/** A piece of a speaker's shorthand, and what it stands for, the likeliest first. */
export interface GuideEntry {
  short: string;
  means: string[];
}

const GUIDE_ANSWER = {
  type: 'json_schema' as const,
  schema: {
    type: 'object',
    properties: {
      guide: {
        type: 'array',
        items: {
          type: 'object',
          properties: { short: { type: 'string' }, means: { type: 'array', items: { type: 'string' } } },
          required: ['short', 'means'],
          additionalProperties: false,
        },
      },
    },
    required: ['guide'],
    additionalProperties: false,
  },
};

type Form =
  | typeof GUIDE_ANSWER
  | typeof LOOK_BACK_ANSWER
  | typeof SAID_ANSWER
  | typeof WORD_ANSWER
  | typeof ANSWER
  | typeof KIND_ANSWER
  | ReturnType<typeof yesAnswer>;

export class ClaudeReader implements SermonReader, WordReader, SaidWriter, OrderReader {
  readonly #client: Anthropic;
  readonly #clock: Clock;

  /** The options are for tests. */
  constructor(apiKey: string, options: { baseURL?: string; clock?: Clock } = {}) {
    this.#clock = options.clock ?? systemClock;
    this.#client = new Anthropic({
      apiKey,
      authToken: null,
      baseURL: options.baseURL ?? 'https://api.anthropic.com',
      // `#answer` decides when a question is sent again.
      maxRetries: 0,
      // Its log can hold what was sent.
      logLevel: 'off',
    });
  }

  async ask(question: SpeakerQuestion, signal: AbortSignal, twice?: () => boolean): Promise<SpeakerAnswer> {
    const { rules, slides } = question;
    const again = twice && { allowed: twice, mostUsd: mostItCosts(question) };
    const { message, usage } = await this.#send(rules, promptContent(question), ANSWER, signal, again);
    return { slide: slideIn(message, slides.length), usage };
  }

  async kinds(slides: readonly SentSlide[], signal: AbortSignal) {
    const content: Anthropic.ContentBlockParam[] = [...pictured(slides, '(none)')];
    content.push({ type: 'text', text: KINDS.question });
    const { message, usage } = await this.#send(KINDS, content, KIND_ANSWER, signal);
    const told =
      (answerIn(message) as { slides?: { slide: number; kind: SlideKind }[] } | null)?.slides ?? [];
    // By their numbers: one entry too many or too few must not give a slide the kind of another.
    const kinds = slides.map((_, at) => {
      const found = new Set(told.filter(({ slide }) => slide === at + 1).map(({ kind }) => kind));
      return found.size === 1 ? [...found][0]! : null;
    });
    return { kinds, usage };
  }

  async words(pictures: readonly Buffer[], signal = new AbortController().signal) {
    const content = pictures.flatMap((picture, at): Anthropic.ContentBlockParam[] => [
      { type: 'text', text: `Slide ${at + 1}.` },
      jpeg(picture),
    ]);
    content.push({ type: 'text', text: READING.question });
    const { message, usage } = await this.#send(READING, content, WORD_ANSWER, signal);
    const read = (answerIn(message) as { slides?: { slide: number; words: string }[] } | null)?.slides ?? [];
    // By their numbers: one entry too many or too few must not give a slide the words of another.
    const words = pictures.map((_, at) => read.filter(({ slide }) => slide === at + 1));
    if (read.length !== pictures.length || words.some((found) => found.length !== 1))
      throw new SpeakerError('the words on the slides were not answered', { charged: true });
    return { words: words.map(([found]) => found!.words.replace(/\s+/g, ' ').trim()), usage };
  }

  async said(slides: readonly string[], signal = new AbortController().signal) {
    const content = pictured(
      slides.map((words) => ({ words, picture: null })),
      '(none)',
    );
    content.push({ type: 'text', text: `${SAID.question} Exactly ${slides.length} entries.` });
    const { message, usage } = await this.#send(SAID, content, SAID_ANSWER, signal);
    const told = (answerIn(message) as { slides?: { said: string }[] } | null)?.slides ?? [];
    return { said: told.map(({ said }) => said), usage };
  }

  async expected(past: string, signal = new AbortController().signal) {
    const text = `${past}\n\n${LOOK_BACK.question}`;
    const { message, usage } = await this.#send(
      LOOK_BACK,
      [{ type: 'text', text }],
      LOOK_BACK_ANSWER,
      signal,
    );
    const told = answerIn(message);
    if (!isExpected(told)) throw new SpeakerError('the answer was cut short', { charged: true });
    // Without what it thought of it: that may have words of the song.
    const hints = told.hints.map(({ after, expect, sheet_says }) => ({ after, expect, sheet_says }));
    return { expected: { order: told.order, hints }, costUsd: usage.costUsd };
  }

  /** A guide to the shorthand of a script, see `sync/shorthand.ts`. */
  async shorthand(
    rules: AskingRules & { question: string },
    script: string,
    signal = new AbortController().signal,
  ) {
    const content: Anthropic.ContentBlockParam[] = [
      { type: 'text', text: script },
      { type: 'text', text: rules.question },
    ];
    const { message, usage } = await this.#send(rules, content, GUIDE_ANSWER, signal);
    const guide = (answerIn(message) as { guide?: GuideEntry[] } | null)?.guide;
    if (!guide?.length) throw new SpeakerError('no guide was answered', { charged: true });
    return { guide, usage };
  }

  async yes(rules: AskingRules, question: string, signal: AbortSignal, what: YesNo, twice?: () => boolean) {
    const { message, usage } = await this.#send(
      rules,
      [{ type: 'text', text: question }],
      yesAnswer(what),
      signal,
      twice && { allowed: twice, mostUsd: mostItCosts({ rules, slides: [], lines: [], question }) },
    );
    return { yes: (answerIn(message) as Partial<Record<YesNo, unknown>> | null)?.[what] === true, usage };
  }

  async #send(
    rules: AskingRules,
    content: Anthropic.ContentBlockParam[],
    format: Form,
    signal: AbortSignal,
    again?: Again,
  ): Promise<{ message: Anthropic.Message; usage: SpeakerUsage }> {
    const send = (within: AbortSignal) =>
      this.#client.messages.create(
        {
          model: rules.model,
          max_tokens: rules.maxTokens,
          ...(rules.system ? { system: rules.system } : {}),
          messages: [{ role: 'user', content }],
          output_config: { effort: rules.effort, format },
        },
        // The client's own time limit ends when an answer begins, not when it is there: `#answer` has one for all of it.
        { signal: within, timeout: rules.answerWithinMs },
      );
    const { message, lost } = await this.#answer(rules, send, signal, again);
    const { usage } = message;
    const written = usage.cache_creation_input_tokens ?? 0;
    const read = usage.cache_read_input_tokens ?? 0;
    const cost =
      usage.input_tokens * PRICE.input +
      written * PRICE.written +
      read * PRICE.read +
      usage.output_tokens * PRICE.output;
    return {
      message,
      usage: {
        promptTokens: usage.input_tokens + written + read,
        cachedTokens: read,
        costUsd: cost / 1e6 + lost * (again?.mostUsd ?? 0),
      },
    };
  }

  /**
   * The first answer to a question. It is sent at most twice: again after it was turned away, or, where `again` is given and
   * allows it, beside the first when that hangs. The time limit is for both together. `lost`: how many others may have been
   * charged.
   */
  async #answer(
    rules: AskingRules,
    send: (within: AbortSignal) => Promise<Anthropic.Message>,
    signal: AbortSignal,
    again?: Again,
  ): Promise<{ message: Anthropic.Message; lost: number }> {
    const over = new AbortController();
    const within = AbortSignal.any([signal, over.signal]);
    let late = false;
    const after = (ms: number, then: () => void) => void this.#clock.sleep(ms, within).then(then, () => {});
    after(rules.answerWithinMs, () => {
      late = true;
      over.abort();
    });
    try {
      return await new Promise((resolve, reject) => {
        let open = 1;
        let turnedAway = false;
        const lost: SpeakerError[] = [];
        const charged = () => lost.filter((error) => error.charged).length;
        const answered = (message: Anthropic.Message) => resolve({ message, lost: open - 1 + charged() });
        const failed = (error: unknown) => {
          const timedOut = late && error instanceof Anthropic.APIUserAbortError;
          lost.push(worded(timedOut ? new Anthropic.APIConnectionTimeoutError() : error, rules));
          open -= 1;
          if (open > 0) return;
          const { message, forGood } = lost.find((each) => each.forGood) ?? lost.at(-1)!;
          reject(new SpeakerError(message, { forGood, charged: charged() > 0, times: charged() }));
        };
        send(within)
          .catch(async (error: unknown) => {
            // With another one on its way it is not sent a third time.
            if (!isTurnedAway(error) || open > 1) throw error;
            turnedAway = true;
            await this.#clock.sleep(ONCE_MORE_MS, within).catch(() => {
              throw new Anthropic.APIUserAbortError();
            });
            return send(within);
          })
          .then(answered, failed);
        if (again)
          after(TWICE_AFTER_MS, () => {
            // Whoever is turned away has too many questions already.
            if (turnedAway || open === 0 || !again.allowed()) return;
            open += 1;
            send(within).then(answered, failed);
          });
      });
    } finally {
      over.abort();
    }
  }

  /** Whether the key is accepted and the model offered to it. Free. */
  async check(model: string): Promise<void> {
    try {
      await this.#client.models.retrieve(model, {}, { timeout: 10_000 });
    } catch (error) {
      throw worded(error, { answerWithinMs: 10_000 });
    }
  }
}

/** Leave to send a question once more, and what it can cost at most. */
interface Again {
  allowed: () => boolean;
  mostUsd: number;
}

const isTurnedAway = (error: unknown) =>
  error instanceof Anthropic.APIError && (error.status === 429 || error.status === 529);

function answerIn(message: Anthropic.Message): unknown {
  if (message.stop_reason !== 'end_turn') return null;
  try {
    return JSON.parse(message.content.find((block) => block.type === 'text')?.text ?? '');
  } catch {
    return null;
  }
}

function slideIn(message: Anthropic.Message, slides: number): number | null {
  const slide = (answerIn(message) as { slide?: unknown } | null)?.slide;
  return typeof slide === 'number' && Number.isInteger(slide) && slide >= 1 && slide <= slides ? slide : null;
}

function worded(error: unknown, { answerWithinMs }: Pick<AskingRules, 'answerWithinMs'>): SpeakerError {
  if (error instanceof Anthropic.APIUserAbortError)
    return new SpeakerError('the question was withdrawn', { charged: true });
  if (error instanceof Anthropic.APIConnectionTimeoutError)
    return new SpeakerError(`Anthropic did not answer within ${answerWithinMs / 1000} s`, { charged: true });
  if (error instanceof Anthropic.APIConnectionError)
    return new SpeakerError('Anthropic cannot be reached', { charged: true });
  if (error instanceof Anthropic.APIError && typeof error.status === 'number') {
    const { status } = error;
    const why: Record<number, string> = {
      401: 'the key is not accepted',
      402: 'there is no credit left',
      403: 'the key may not do this',
      404: 'the model is not offered to this key',
      429: 'too many questions for this key',
      529: 'it is overloaded',
    };
    const forGood = status < 500 && status !== 408 && status !== 409 && status !== 429;
    return new SpeakerError(`Anthropic answered ${status}${why[status] ? `: ${why[status]}` : ''}`, {
      forGood,
    });
  }
  return new SpeakerError('the question could not be asked', { charged: true });
}

/** Where the key is: the name of an environment variable, or a file that has it and nothing else. */
export interface KeyPlace {
  env: string;
  file?: string;
}

/** The key, or a `SpeakerError` that says where it was looked for. */
export async function readKey(
  { env, file }: KeyPlace,
  environment: Record<string, string | undefined> = process.env,
): Promise<string> {
  const where = file ? `the file ${file}` : `the environment variable ${env}`;
  const found = file ? await readFile(file, 'utf8').catch(() => '') : (environment[env] ?? '');
  const key = found.trim();
  if (key === '') throw new SpeakerError(`there is no key in ${where}`, { forGood: true });
  // Anything else cannot be sent in a header, and the error that says so would quote it.
  if (!/^[\x21-\x7e]+$/.test(key)) throw new SpeakerError(`what is in ${where} is no key`, { forGood: true });
  return key;
}
