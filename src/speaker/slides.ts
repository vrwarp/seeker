/** The slides of a deck as they are sent to the model: their words in one line, and a small picture. */

import type { Deck } from '../core/types.ts';
import { type SentSlide, SpeakerError } from './claude.ts';
import type { PictureSource } from './pictures.ts';
import type { PictureWords, Purse } from './words.ts';

export interface SlideSources {
  pictures: PictureSource;
  shrink: (picture: Buffer, signal?: AbortSignal) => Promise<Buffer>;
  /** Take the words alone where there are no pictures. */
  withoutPictures?: boolean;
  /** What else a person could do about missing pictures. */
  instead?: string;
  /** Reads the words of slides that have none of their own. Without it they stay without. */
  words?: PictureWords;
  budget: Purse;
}

/** Says something to people; used where the work goes on. */
export type Note = (text: string) => void;

/**
 * The words of each slide of the deck, as it has them or as they are on its picture. `raw`: its pictures. Never rejects:
 * what cannot be read stays empty, and is said.
 */
export async function wordsOf(
  deck: Deck,
  raw: readonly (Buffer | null)[],
  { words, budget }: Pick<SlideSources, 'words' | 'budget'>,
  note: Note = () => undefined,
  signal?: AbortSignal,
): Promise<string[]> {
  const own = deck.slides.map((slide) => slide.text);
  const wordless = wordlessOf(deck).filter((at) => raw[at]);
  if (!words || wordless.length === 0) return own;
  try {
    const read = await words.of(
      wordless.map((at) => raw[at]!),
      budget,
      signal,
    );
    for (const [i, at] of wordless.entries()) own[at] = read[i]!;
  } catch (error) {
    if (!signal?.aborted)
      note(
        `The words of ${wordless.length} slides of "${deck.title}" could not be read off their pictures: ` +
          `${(error as Error).message}. They are followed without, which is less good`,
      );
  }
  return own;
}

/** The places of the slides that are shown and have no words of their own. */
export const wordlessOf = (deck: Deck): number[] =>
  [...deck.slides.keys()].filter((at) => deck.slides[at]!.enabled && inOneLine(deck.slides[at]!.text) === '');

/** Those that are shown. Rejects when they are not enough to go by. */
export async function sentSlides(
  deck: Deck,
  sources: SlideSources,
  note?: Note,
  signal?: AbortSignal,
): Promise<SentSlide[]> {
  const { pictures, shrink, withoutPictures, instead } = sources;
  const or = instead ? `, or ${instead}` : '';
  let raw: (Buffer | null)[] = [];
  try {
    raw = await pictures.of(deck);
    if (raw.length !== deck.slides.length) throw new Error('the deck has just been changed');
  } catch (error) {
    if (!withoutPictures)
      throw new SpeakerError(
        `no pictures of "${deck.title}": ${(error as Error).message}${instead ? `. Or ${instead}` : ''}`,
      );
    raw = [];
  }
  const words = await wordsOf(deck, raw, sources, note, signal);
  if (signal?.aborted) throw new SpeakerError('stopped');
  const slides: SentSlide[] = [];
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
    slides.push({ words: inOneLine(words[at]!), picture });
  }
  if (missing.length > 0 && !withoutPictures)
    throw new SpeakerError(
      `"${deck.title}" has no picture for ${missing.length} of ${slides.length} slides (${missing.slice(0, 8).join(', ')}` +
        `${missing.length > 8 ? ', …' : ''})${why}. Export its slides into a folder and name it with \`pictures\`${or}`,
    );
  if (!slides.some(({ words, picture }) => words || picture))
    throw new SpeakerError(`"${deck.title}" has neither pictures nor words`);
  return slides;
}

export const inOneLine = (text: string): string =>
  text
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '')
    .join(' / ');

/** For people: how many slides have their words only on the picture. */
export const toRead = (deck: Deck): string => {
  const count = wordlessOf(deck).length;
  return count > 0
    ? `, ${count} of them with no words but those on the picture, which Claude reads once`
    : '';
};

/** Has the words of the deck read before they are needed. Those of each slide; null when its pictures cannot be had. */
export async function readAhead(
  deck: Deck,
  sources: SlideSources,
  note: Note,
  signal: AbortSignal,
): Promise<string[] | null> {
  if (!sources.words || wordlessOf(deck).length === 0) return deck.slides.map((slide) => slide.text);
  const raw = await sources.pictures.of(deck).catch(() => null); // said when the deck is up
  return raw?.length === deck.slides.length ? wordsOf(deck, raw, sources, note, signal) : null;
}
