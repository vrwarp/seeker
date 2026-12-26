/**
 * The journal: a service written down as it happens, one JSON object per line.
 *
 * It is the debugging record ("why did slide 7 come up early?"), the input for scoring Seeker against a human
 * operator, and, with the recorded audio beside it, everything needed to replay a service against another
 * model or prompt. Lines are appended and never rewritten, so a crash leaves at worst one torn last line, which
 * the reader skips.
 */

import { createWriteStream, type WriteStream } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { AudioFrame, AudioSource, SeekerEvent } from '../core/types.ts';

export interface JournalOptions {
  /** Also write every wire frame and audio level. Large: ten lines a second and more. Default false. */
  verbose?: boolean;
}

export class JournalWriter {
  readonly path: string;
  readonly #verbose: boolean;
  #stream: WriteStream | null = null;
  #lines = 0;

  private constructor(path: string, options: JournalOptions) {
    this.path = path;
    this.#verbose = options.verbose ?? false;
  }

  static async open(path: string, options: JournalOptions = {}): Promise<JournalWriter> {
    await mkdir(dirname(path), { recursive: true });
    const writer = new JournalWriter(path, options);
    writer.#stream = createWriteStream(path, { flags: 'a' });
    await new Promise<void>((resolve, reject) => {
      writer.#stream!.once('open', () => resolve());
      writer.#stream!.once('error', reject);
    });
    return writer;
  }

  /** Lines written so far. */
  get lines(): number {
    return this.#lines;
  }

  /** Append one event. Suitable as an engine listener: it never throws. */
  write = (event: SeekerEvent): void => {
    if (!this.#stream) return;
    if (!this.#verbose && (event.type === 'brain.wire' || event.type === 'audio.level')) return;
    this.#stream.write(`${JSON.stringify(event)}\n`);
    this.#lines += 1;
  };

  async close(): Promise<void> {
    const stream = this.#stream;
    this.#stream = null;
    if (!stream) return;
    await new Promise<void>((resolve) => stream.end(() => resolve()));
  }
}

/** Every event of a journal file, in order. A torn or foreign line is skipped, not fatal. */
export async function readJournal(path: string): Promise<SeekerEvent[]> {
  const text = await readFile(path, 'utf8');
  const events: SeekerEvent[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed = JSON.parse(line) as SeekerEvent;
      if (typeof parsed === 'object' && parsed !== null && typeof parsed.type === 'string')
        events.push(parsed);
    } catch {
      // A line cut short by a crash.
    }
  }
  return events;
}

/**
 * Wrap an audio source so that everything it yields is also written to a raw PCM file (16 kHz, 16-bit, mono).
 *
 * Recording a room is a decision for the people in it; nothing calls this unless the operator asked for it.
 */
export function recordAudio(source: AudioSource, path: string): AudioSource {
  let stream: WriteStream | null = null;
  return {
    id: source.id,
    describe: () => `${source.describe()} (recording to ${path})`,
    async *frames(): AsyncIterable<AudioFrame> {
      await mkdir(dirname(path), { recursive: true });
      stream = createWriteStream(path, { flags: 'a' });
      try {
        for await (const frame of source.frames()) {
          stream.write(frame.pcm);
          yield frame;
        }
      } finally {
        const open = stream;
        stream = null;
        await new Promise<void>((resolve) => open.end(() => resolve()));
      }
    },
    stop: () => source.stop(),
  };
}
