/**
 * What will probably be said while each slide of the announcements is up. The model writes it before the service, from the
 * words of the slides alone, so that this computer has more to go by when the model does not answer later. It is kept in the
 * data folder, under a number made of those words, and never shown: `loose.ts` counts its words and nothing else.
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mostItCosts, SpeakerError, type SpeakerUsage } from './claude.ts';
import { SAID } from './rules.ts';
import type { Purse } from './words.ts';

/** Anybody who changes how it is asked for counts this up. */
const EDITION = 1;
/** With another number of texts than of slides it is not known which belongs to which. */
const TIMES = 3;

export interface SaidWriter {
  /** What will probably be said for each slide with these words, in their order. */
  said(slides: readonly string[], signal?: AbortSignal): Promise<{ said: string[]; usage: SpeakerUsage }>;
}

export interface SaidWordsOptions {
  writer: () => Promise<SaidWriter>;
  /** Where it is kept. Made when it is needed. */
  folder: string;
}

export class SaidWords {
  readonly #options: SaidWordsOptions;
  /** What was asked for since the start; null when there is none. */
  readonly #known = new Map<string, Promise<string[] | null>>();

  constructor(options: SaidWordsOptions) {
    this.#options = options;
  }

  /** What there is for a deck with these words, or will be; null for none. Asks nobody. */
  async of(slides: readonly string[]): Promise<string[] | null> {
    const name = nameOf(slides);
    return this.#known.get(name) ?? this.#kept(name, slides.length);
  }

  /** Has it written, unless it is there. True when it was written now; rejects when that failed. */
  async prepare(slides: readonly string[], purse: Purse, signal?: AbortSignal): Promise<boolean> {
    if ((await this.of(slides)) || !slides.some((words) => words !== '')) return false;
    const name = nameOf(slides);
    const writing = this.#write(slides, purse, signal);
    this.#known.set(
      name,
      writing.catch(() => null),
    );
    const said = await writing;
    // It is used all the same when it cannot be kept.
    await this.#keep(name, said).catch(() => undefined);
    return true;
  }

  async #write(slides: readonly string[], purse: Purse, signal?: AbortSignal): Promise<string[]> {
    const writer = await this.#options.writer();
    const sent = slides.map((words) => ({ words, picture: null }));
    const most = mostItCosts({ rules: SAID, slides: sent, lines: [], question: SAID.question });
    for (let time = 0; time < TIMES; time += 1) {
      if (!purse.allows(most)) throw new SpeakerError('the money for this service is spent');
      try {
        const { said, usage } = await writer.said(slides, signal);
        purse.add(usage.costUsd);
        if (said.length === slides.length) return said;
      } catch (error) {
        if (error instanceof SpeakerError) purse.add(error.times * most);
        throw error;
      }
    }
    throw new SpeakerError(`there was not one text for each slide, ${TIMES} times`);
  }

  async #kept(name: string, count: number): Promise<string[] | null> {
    try {
      const { said } = JSON.parse(await readFile(this.#file(name), 'utf8')) as { said?: unknown };
      const right =
        Array.isArray(said) && said.length === count && said.every((text) => typeof text === 'string');
      return right ? said : null;
    } catch {
      return null;
    }
  }

  async #keep(name: string, said: string[]): Promise<void> {
    await mkdir(this.#options.folder, { recursive: true });
    // Whole or not at all, also when the computer goes down now.
    const file = this.#file(name);
    await writeFile(`${file}.new`, JSON.stringify({ said }));
    await rename(`${file}.new`, file);
  }

  #file(name: string): string {
    return join(this.#options.folder, `${name}.json`);
  }
}

const nameOf = (slides: readonly string[]): string =>
  createHash('sha256')
    .update(JSON.stringify([EDITION, slides]))
    .digest('hex');
