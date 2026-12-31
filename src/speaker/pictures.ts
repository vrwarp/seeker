/**
 * The pictures of a deck's slides, small enough to send: from the presenter where it has them, or from a folder that
 * somebody exported them into.
 */

import { spawn } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Deck, Presenter } from '../core/types.ts';

/** For each slide of the deck, in its order, a picture in any format ffmpeg reads; null where there is none. */
export interface PictureSource {
  /** `only`: the places in the deck that are wanted. */
  of(deck: Deck, only?: readonly number[]): Promise<(Buffer | null)[]>;
}

export class PresenterPictures implements PictureSource {
  readonly #presenter: Pick<Presenter, 'driver' | 'slidePictures'>;

  constructor(presenter: Pick<Presenter, 'driver' | 'slidePictures'>) {
    this.#presenter = presenter;
  }

  async of(deck: Deck, only?: readonly number[]): Promise<(Buffer | null)[]> {
    if (!this.#presenter.slidePictures)
      throw new Error(`${this.#presenter.driver} does not give Seeker the pictures of its slides`);
    return this.#presenter.slidePictures(deck.ref, only);
  }
}

/** One picture for each slide, in the order of their names: `Slide1.png`, `Slide2.png`, `Slide10.png`. */
export class FolderPictures implements PictureSource {
  readonly #folder: string;

  constructor(folder: string) {
    this.#folder = folder;
  }

  /** All of them, where there is no deck to compare with. */
  async all(): Promise<Buffer[]> {
    return Promise.all((await this.#names()).map((name) => readFile(join(this.#folder, name))));
  }

  async #names(): Promise<string[]> {
    const names = (await readdir(this.#folder).catch(() => null))?.filter((name) =>
      /^[^.].*\.(jpe?g|png|webp)$/i.test(name),
    );
    if (!names) throw new Error(`the folder ${this.#folder} cannot be read`);
    names.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    return names;
  }

  async of(deck: Deck): Promise<(Buffer | null)[]> {
    const names = await this.#names();
    const shown = deck.slides.filter((slide) => slide.enabled);
    const pictured = [deck.slides, shown].find((slides) => slides.length === names.length);
    // Last week's folder, or a slide added since: every picture after it would belong to another slide.
    if (!pictured)
      throw new Error(
        `the folder ${this.#folder} has ${names.length} pictures and "${deck.title}" ${shown.length} slides`,
      );
    return Promise.all(
      deck.slides.map((slide) => {
        const at = pictured.indexOf(slide);
        return at < 0 ? null : readFile(join(this.#folder, names[at]!));
      }),
    );
  }
}

/** No picture takes longer. */
const SHRINK_MS = 10_000;

/** A small JPEG, at most 640 by 360 as was measured. Rejects when ffmpeg cannot read the picture. */
export function shrink(picture: Buffer, signal?: AbortSignal, height = 360): Promise<Buffer> {
  const width = Math.round((height * 16) / 9 / 2) * 2;
  const size = `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos`;
  const args = ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-vf', `${size},format=yuvj420p`];
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', [...args, '-q:v', '3', '-f', 'mjpeg', 'pipe:1'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: SHRINK_MS,
      ...(signal ? { signal } : {}),
    });
    const out: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stdin.on('error', () => undefined); // it had enough, or is gone: the exit says which
    child.on('error', (error) => reject(new Error(`ffmpeg: ${error.message}`)));
    child.on('close', (code) => {
      if (code === 0 && out.length > 0) resolve(Buffer.concat(out));
      else reject(new Error('ffmpeg could not read the picture'));
    });
    child.stdin.end(picture);
  });
}
