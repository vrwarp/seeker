/**
 * Before the service somebody looks back at each song that was sung before: how it was planned, how it was sung, and
 * where Seeker was behind. The model says in which order to expect it today. The listener knows the past and judges the
 * answer (`ears/seeker_ears/look_back.py`); here it is asked for, once for each song and Sunday, and kept.
 *
 * The slides and their order in the presenter are never changed. Without an answer the song is followed by its sheet.
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** A song on one earlier Sunday. The slides by their numbers in `PastOfSong.slides`, from 1; 0 is none of them. */
export interface EarlierDay {
  /** The order planned then; null where it was not kept. */
  sheet: number[] | null;
  /** The slide, the seconds nobody sang after it, and what was on the screen instead; null where there is nothing to say. */
  sung: [slide: number, pauseS: number | null, shown: number | null][];
}

export interface PastOfSong {
  /** The words of its slides, each once. */
  slides: string[];
  sheet: number[];
  /** The newest first. */
  days: EarlierDay[];
}

/** A place where the band goes on otherwise than the sheet has it. */
export interface Habit {
  after: number[];
  expect: number;
  sheet_says: number;
}

export interface ExpectedOrder {
  order: number[];
  hints: Habit[];
}

export interface OrderReader {
  /** Rejects when there is no answer. */
  expected(past: string, signal?: AbortSignal): Promise<{ expected: ExpectedOrder; costUsd: number }>;
}

/** Anybody who changes how it is asked for counts this up. */
const EDITION = 1;
const WHEN = ['The last time', 'The time before', 'Two times before that', 'Three times before that'];

/** What is told of a song. No title and no date. */
export function pastInWords({ slides, sheet, days }: PastOfSong): string {
  const lines = ['The slides of the song:', ...slides.map((words, at) => `${at + 1}: ${words}`)];
  for (const [at, day] of days.entries()) {
    const planned = day.sheet ? day.sheet.join(' ') : 'not known';
    lines.push(
      `\n${WHEN[at] ?? 'Before that'} it was sung. Sheet of that day: ${planned}`,
      'Really sung (slide, pause after it if over 5 s, and what the program did, where that is known):',
      day.sung
        .map(([slide, pause, shown]) => {
          const waited = pause === null ? '' : ` (pause ${pause} s)`;
          const wrong = shown === null ? '' : ` (program showed ${shown === 0 ? 'nothing' : shown})`;
          return `${slide}${waited}${wrong}`;
        })
        .join(', '),
    );
  }
  lines.push(`\nSheet of the coming Sunday: ${sheet.join(' ')}`);
  return lines.join('\n');
}

export interface LookBackOptions {
  reader: () => Promise<OrderReader>;
  /** Where the answers are kept. Made when it is needed. */
  folder: string;
  /** The most to spend in one service, US dollars, and what one question can cost. */
  maxUsd: number;
  mostEachUsd: (past: string) => number;
  /** A person wrote down the order of this song (by the id of its item): nobody is asked. */
  byHand?: (itemId: string) => boolean;
}

export class LookBack {
  readonly #options: LookBackOptions;
  #spentUsd = 0;

  constructor(options: LookBackOptions) {
    this.#options = options;
  }

  wants(itemId: string): boolean {
    return !this.#options.byHand?.(itemId);
  }

  /** What to expect. Rejects when that cannot be known. */
  async at(song: PastOfSong, signal: AbortSignal): Promise<ExpectedOrder> {
    const past = pastInWords(song);
    const name = createHash('sha256')
      .update(JSON.stringify([EDITION, past]))
      .digest('hex');
    const kept = await this.#kept(name);
    if (kept) return kept;
    const most = this.#options.mostEachUsd(past);
    if (this.#spentUsd + most > this.#options.maxUsd) throw new Error('the money for this service is spent');
    const reader = await this.#options.reader();
    this.#spentUsd += most; // unless it is known better: an answer that never came may be charged
    const { expected, costUsd } = await reader.expected(past, signal);
    this.#spentUsd += costUsd - most;
    // It is used all the same when it cannot be kept.
    await this.#keep(name, expected).catch(() => undefined);
    return expected;
  }

  async #kept(name: string): Promise<ExpectedOrder | null> {
    try {
      const kept: unknown = JSON.parse(await readFile(join(this.#options.folder, `${name}.json`), 'utf8'));
      return isExpected(kept) ? kept : null;
    } catch {
      return null;
    }
  }

  async #keep(name: string, expected: ExpectedOrder): Promise<void> {
    await mkdir(this.#options.folder, { recursive: true });
    // Whole or not at all, also when the computer goes down now.
    const file = join(this.#options.folder, `${name}.json`);
    await writeFile(`${file}.new`, JSON.stringify(expected));
    await rename(`${file}.new`, file);
  }
}

export function isExpected(told: unknown): told is ExpectedOrder {
  const { order, hints } = (told ?? {}) as Partial<ExpectedOrder>;
  return Array.isArray(order) && order.every((slide) => Number.isInteger(slide)) && Array.isArray(hints);
}
