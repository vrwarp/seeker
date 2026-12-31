/** The slides of a deck as they are sent to the model: their words in one line, and a small picture. */

import type { Deck } from '../core/types.ts';
import { type SentSlide, SpeakerError } from './claude.ts';
import type { PictureSource } from './pictures.ts';

export interface SlideSources {
  pictures: PictureSource;
  shrink: (picture: Buffer, signal?: AbortSignal) => Promise<Buffer>;
  /** Take the words alone where there are no pictures. */
  withoutPictures?: boolean;
  /** What else a person could do about missing pictures. */
  instead?: string;
}

/** Those that are shown. Rejects when they are not enough to go by. */
export async function sentSlides(
  deck: Deck,
  { pictures, shrink, withoutPictures, instead }: SlideSources,
  signal?: AbortSignal,
): Promise<SentSlide[]> {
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
    slides.push({ words: inOneLine(slide.text), picture });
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
