/**
 * Asks Claude which slide should be up. The key comes from an environment variable or from a file, is given to the
 * client and to nothing else, and is in no message: what is said about a failure is worded here, not taken from it.
 */

import { readFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import Anthropic from '@anthropic-ai/sdk';
import type { SpeakerRules } from './rules.ts';

export interface SpeakerQuestion {
  rules: SpeakerRules;
  /** The slides, with their pictures where there are any: JPEG, or null. The same for every question. */
  slides: readonly { words: string; picture: Buffer | null }[];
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

/** Who is asked. Rejects with a `SpeakerError`. */
export interface SlideReader {
  ask(question: SpeakerQuestion, signal: AbortSignal): Promise<SpeakerAnswer>;
}

/** `for-good`: it is no use to ask again. `charged`: it may have been charged though no answer came. */
export class SpeakerError extends Error {
  override readonly name = 'SpeakerError';
  readonly forGood: boolean;
  readonly charged: boolean;

  constructor(message: string, how: { forGood?: boolean; charged?: boolean } = {}) {
    super(message);
    this.forGood = how.forGood ?? false;
    this.charged = how.charged ?? false;
  }
}

/** US dollars for a million tokens: claude-haiku-5-5, prompts up to 100,000 tokens, December 2026. */
const PRICE = { input: 0.1, written: 0.125, read: 0.01, output: 0.5 };

/** Tokens a picture of 640 by 360 takes, and the letters of a token, both rather too high a guess than too low. */
const PICTURE_TOKENS = 450;
const LETTERS_A_TOKEN = 3;
/** Too many questions, or it is overloaded: that costs nothing and is often over at once. Asked once more after this. */
const ONCE_MORE_MS = 500;

/** How long the prompt is going to be, rather too high than too low. */
export function promptTokens({ rules, slides, about = '', lines, question }: SpeakerQuestion): number {
  const letters = [rules.system, about, question, ...lines, ...slides.map(({ words }) => words)];
  const texts = letters.reduce((sum, text) => sum + text.length / LETTERS_A_TOKEN + 12, 0);
  const pictures = slides.filter(({ picture }) => picture).length;
  return Math.ceil(texts + pictures * PICTURE_TOKENS);
}

/** What a question can cost at most: nothing read from the cache and all the room for the answer used. */
export function mostItCosts(question: SpeakerQuestion): number {
  return (promptTokens(question) * PRICE.written + question.rules.maxTokens * PRICE.output) / 1e6;
}

/** The pictures first, then what was said, then the question: each question's prompt begins as the last one's did. */
export function promptContent(question: SpeakerQuestion): Anthropic.ContentBlockParam[] {
  const { slides, about, lines } = question;
  const kept = { cache_control: { type: 'ephemeral' as const } };
  const content: Anthropic.ContentBlockParam[] = [];
  slides.forEach(({ words, picture }, at) => {
    content.push({ type: 'text', text: `Slide ${at + 1}. Its words: ${words || '(none, a picture)'}` });
    if (picture)
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: 'image/jpeg', data: picture.toString('base64') },
      });
  });
  const end = `That is the whole deck, ${slides.length} slides. ${about ? `${about} ` : ''}The transcript begins.`;
  content.push({ type: 'text', text: end, ...kept });
  lines.forEach((text, at) => {
    content.push({ type: 'text', text, ...(at === lines.length - 1 ? kept : {}) });
  });
  content.push({ type: 'text', text: question.question });
  return content;
}

const ANSWER = {
  type: 'json_schema' as const,
  schema: {
    type: 'object',
    properties: { slide: { type: 'integer' } },
    required: ['slide'],
    additionalProperties: false,
  },
};

export class ClaudeReader implements SlideReader {
  readonly #client: Anthropic;

  /** `baseURL`: for tests. */
  constructor(apiKey: string, options: { baseURL?: string } = {}) {
    this.#client = new Anthropic({
      apiKey,
      authToken: null,
      baseURL: options.baseURL ?? 'https://api.anthropic.com',
      // `ask` sends a question again only when it was turned away: two seconds later there is a newer one.
      maxRetries: 0,
      // Its log can hold what was sent.
      logLevel: 'off',
    });
  }

  async ask(question: SpeakerQuestion, signal: AbortSignal): Promise<SpeakerAnswer> {
    const { rules, slides } = question;
    let message: Anthropic.Message;
    const send = (timeout: number) =>
      this.#client.messages.create(
        {
          model: rules.model,
          max_tokens: rules.maxTokens,
          system: rules.system,
          messages: [{ role: 'user', content: promptContent(question) }],
          output_config: { effort: rules.effort, format: ANSWER },
        },
        { signal, timeout },
      );
    try {
      message = await send(rules.answerWithinMs).catch(async (error: unknown) => {
        const turnedAway =
          error instanceof Anthropic.APIError && (error.status === 429 || error.status === 529);
        if (!turnedAway) throw error;
        await wait(ONCE_MORE_MS, undefined, { signal }).catch(() => {
          throw new Anthropic.APIUserAbortError();
        });
        return send(rules.answerWithinMs - ONCE_MORE_MS);
      });
    } catch (error) {
      throw worded(error, rules);
    }
    const { usage } = message;
    const written = usage.cache_creation_input_tokens ?? 0;
    const read = usage.cache_read_input_tokens ?? 0;
    const cost =
      usage.input_tokens * PRICE.input +
      written * PRICE.written +
      read * PRICE.read +
      usage.output_tokens * PRICE.output;
    return {
      slide: slideIn(message, slides.length),
      usage: {
        promptTokens: usage.input_tokens + written + read,
        cachedTokens: read,
        costUsd: cost / 1e6,
      },
    };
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

function slideIn(message: Anthropic.Message, slides: number): number | null {
  if (message.stop_reason !== 'end_turn') return null;
  const text = message.content.find((block) => block.type === 'text')?.text ?? '';
  try {
    const { slide } = JSON.parse(text) as { slide?: unknown };
    return typeof slide === 'number' && Number.isInteger(slide) && slide >= 1 && slide <= slides
      ? slide
      : null;
  } catch {
    return null;
  }
}

function worded(error: unknown, { answerWithinMs }: Pick<SpeakerRules, 'answerWithinMs'>): SpeakerError {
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
