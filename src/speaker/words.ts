/**
 * The words of slides that are only a picture, as every page of a PDF is in ordo. Following somebody who speaks needs them,
 * so the model reads them off the pictures, once: what it read stays on this computer, under a number made of the picture,
 * and is asked for again only when the picture is another.
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mostItCosts, SpeakerError, type SpeakerUsage } from './claude.ts';
import { READING } from './rules.ts';

/** Anybody who changes how the words are read counts this up: what was read before is then read anew. */
const EDITION = 1;
/** So many slides in one question. */
const AT_ONCE = 12;

export interface WordReader {
  /** The words on each of these pictures, in their order. */
  words(pictures: readonly Buffer[], signal?: AbortSignal): Promise<{ words: string[]; usage: SpeakerUsage }>;
}

/** What may be spent on it, and what was. */
export interface Purse {
  allows(usd: number): boolean;
  add(usd: number): void;
}

export interface PictureWordsOptions {
  reader: () => Promise<WordReader>;
  shrink: (picture: Buffer, signal?: AbortSignal) => Promise<Buffer>;
  /** Where what was read is kept. Made when it is needed. */
  folder: string;
}

export class PictureWords {
  readonly #options: PictureWordsOptions;
  /** What was read, or is being read right now, so that nothing is asked twice. */
  readonly #known = new Map<string, Promise<string>>();

  constructor(options: PictureWordsOptions) {
    this.#options = options;
  }

  /** The words on each of these pictures. Rejects when some could not be read; what could be is kept. */
  async of(pictures: readonly Buffer[], purse: Purse, signal?: AbortSignal): Promise<string[]> {
    const names = pictures.map(nameOf);
    const missing = new Map<string, Buffer>();
    for (const [at, name] of names.entries()) {
      if (this.#known.has(name) || missing.has(name)) continue;
      const kept = await this.#kept(name);
      if (kept === null) missing.set(name, pictures[at]!);
      else this.#known.set(name, Promise.resolve(kept));
    }
    // Somebody else may have begun to read some of them in the meantime.
    const wanted = [...missing].filter(([name]) => !this.#known.has(name));
    for (let from = 0; from < wanted.length; from += AT_ONCE)
      this.#read(wanted.slice(from, from + AT_ONCE), purse, signal);
    return Promise.all(names.map((name) => this.#known.get(name)!));
  }

  #read(wanted: [string, Buffer][], purse: Purse, signal?: AbortSignal): void {
    const reading = this.#ask(
      wanted.map(([, picture]) => picture),
      purse,
      signal,
    );
    for (const [at, [name]] of wanted.entries()) {
      const words = reading.then(async (all) => {
        // It is used all the same when it cannot be kept.
        await this.#keep(name, all[at]!).catch(() => undefined);
        return all[at]!;
      });
      this.#known.set(name, words);
      words.catch(() => this.#known.delete(name));
    }
  }

  async #ask(pictures: Buffer[], purse: Purse, signal?: AbortSignal): Promise<string[]> {
    const reader = await this.#options.reader();
    const small = await Promise.all(pictures.map((picture) => this.#options.shrink(picture, signal)));
    const slides = small.map((picture) => ({ words: '', picture }));
    const most = mostItCosts({ rules: READING, slides, lines: [], question: READING.question });
    if (!purse.allows(most)) throw new SpeakerError('the money for this service is spent');
    try {
      const { words, usage } = await reader.words(small, signal);
      purse.add(usage.costUsd);
      return words;
    } catch (error) {
      if (error instanceof SpeakerError && error.charged) purse.add(most);
      throw error;
    }
  }

  async #kept(name: string): Promise<string | null> {
    try {
      const { words } = JSON.parse(await readFile(this.#file(name), 'utf8')) as { words?: unknown };
      return typeof words === 'string' ? words : null;
    } catch {
      return null;
    }
  }

  async #keep(name: string, words: string): Promise<void> {
    await mkdir(this.#options.folder, { recursive: true });
    // Whole or not at all, also when the computer goes down now.
    const file = this.#file(name);
    await writeFile(`${file}.new`, JSON.stringify({ words }));
    await rename(`${file}.new`, file);
  }

  #file(name: string): string {
    return join(this.#options.folder, `${name}.json`);
  }
}

/** Under which what was read off a picture is kept. */
export const nameOf = (picture: Buffer): string =>
  createHash('sha256').update(`${EDITION}\n`).update(picture).digest('hex');
