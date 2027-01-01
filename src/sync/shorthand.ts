/**
 * A guide to the shorthand of a script, written by the model once and kept: what is learned from sermons that were
 * followed is not there yet for a speaker who is new. This is the one place where a script leaves the computer, and only
 * when the configuration asks for it.
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type GuideEntry, mostItCosts, SpeakerError, type SpeakerUsage } from '../speaker/claude.ts';
import type { AskingRules } from '../speaker/rules.ts';
import type { Purse } from '../speaker/words.ts';
import type { ShownScript } from './guide.ts';

/** Anybody who changes how the guide is asked for counts this up: it is then asked for anew. */
const EDITION = 1;

/** Measured on past sermons, see sync/README.md. Whoever changes a word here has something that was not. */
export const SHORTHAND: AskingRules & { question: string } = {
  model: 'claude-haiku-5-5',
  effort: 'low',
  maxTokens: 20_000,
  answerWithinMs: 180_000,
  system: `You help a program that follows a speaker through a sermon script. The program hears single words through a speech recogniser and has to find each of them in the script. The script is written in the speaker's own shorthand: letters are left out, words are cut short, signs and single letters stand for names and words. You are given the whole script. Words in <angle brackets> are where a new slide comes up. The rest of the script shows what the shorthand means.

Write the guide to this speaker's shorthand: every piece of the script that is not said just as it is written, once, with what it stands for. Pieces are what stands between spaces, dashes and slashes, as written, without punctuation. "means": the spoken words it stands for in this script, the most frequent first, up to four, in the form in which it is most often said, other forms of the word after it. Lower case, numbers in words. Leave out what is said as it is written, Bible references and what nothing explains.`,
  question: 'Write the guide.',
};

export interface ShorthandReader {
  shorthand(
    rules: AskingRules & { question: string },
    script: string,
    signal?: AbortSignal,
  ): Promise<{ guide: GuideEntry[]; usage: SpeakerUsage }>;
}

export class ShorthandGuides {
  readonly #reader: () => Promise<ShorthandReader>;
  readonly #folder: string;

  constructor(reader: () => Promise<ShorthandReader>, folder: string) {
    this.#reader = reader;
    this.#folder = folder;
  }

  /** The guide to this script. It is asked for only once. */
  async of(script: ShownScript, purse: Purse, signal?: AbortSignal): Promise<GuideEntry[]> {
    const text = written(script);
    const file = join(this.#folder, `${nameOf(text)}.json`);
    const kept = await readFile(file, 'utf8')
      .then((found) => (JSON.parse(found) as { guide?: GuideEntry[] }).guide)
      .catch(() => null);
    if (Array.isArray(kept)) return kept;
    const most = mostItCosts({ rules: SHORTHAND, slides: [], lines: [text], question: SHORTHAND.question });
    if (!purse.allows(most)) throw new SpeakerError('the money for it is spent');
    try {
      const { guide, usage } = await (await this.#reader()).shorthand(SHORTHAND, text, signal);
      purse.add(usage.costUsd);
      // It is used all the same when it cannot be kept.
      await keep(this.#folder, file, guide).catch(() => undefined);
      return guide;
    } catch (error) {
      if (error instanceof SpeakerError && error.charged) purse.add(most);
      throw error;
    }
  }
}

/** The script as the model gets it: a line for every paragraph, the marks in angle brackets, no times. */
export function written(script: ShownScript): string {
  const lines = script.blocks.map(({ kind, words }, at) => {
    const said = words.filter(({ clock }) => !clock).map(({ t, cue }) => (cue === null ? t : `<${t}>`));
    return `Line ${at + 1} (${kind}): ${said.join(' ')}`;
  });
  return `The whole script:\n${lines.join('\n')}`;
}

const nameOf = (text: string): string =>
  createHash('sha256').update(`${EDITION}\n`).update(text).digest('hex');

async function keep(folder: string, file: string, guide: GuideEntry[]): Promise<void> {
  await mkdir(folder, { recursive: true });
  // Whole or not at all, also when the computer goes down now.
  await writeFile(`${file}.new`, JSON.stringify({ guide }));
  await rename(`${file}.new`, file);
}
