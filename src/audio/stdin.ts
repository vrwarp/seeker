/**
 * Audio piped in from another program, for example
 *
 *   arecord -q -t raw -f S16_LE -r 16000 -c 1 | seeker ...
 *
 * This is the way in for every input Seeker has no driver for: whatever can write 16 kHz, 16-bit little-endian,
 * mono PCM to a pipe (sox, arecord, ffmpeg, a network receiver) can be heard. The other program owns the pace;
 * a capture tool writes in real time, so that is how the frames come out.
 */

import type { Readable } from 'node:stream';
import type { AudioFrame, AudioSource } from '../core/types.ts';
import { Framer } from './framer.ts';

/** Raw internal-format PCM read from a stream, standard input unless another one is given. */
export class StdinSource implements AudioSource {
  readonly id = 'stdin';
  readonly #stream: Readable;
  #consumed = false;
  #stopped = false;

  constructor(stream: Readable = process.stdin) {
    this.#stream = stream;
  }

  describe(): string {
    return this.#stream === process.stdin ? 'raw PCM on standard input' : 'raw PCM from a stream';
  }

  frames(): AsyncIterable<AudioFrame> {
    if (this.#consumed) throw new Error('StdinSource.frames() can only be consumed once');
    this.#consumed = true;
    return this.#run();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    // The writer may never send another byte; destroying the stream is what wakes a read that waits for one.
    this.#stream.destroy();
  }

  async *#run(): AsyncGenerator<AudioFrame, void, undefined> {
    if (this.#stopped) return;
    if ('isTTY' in this.#stream && this.#stream.isTTY) {
      throw new Error(
        'Standard input is a terminal, so there is no audio to read. Pipe raw PCM into it (16 kHz, 16-bit ' +
          'little-endian, mono), for example: ffmpeg -i talk.mp3 -ac 1 -ar 16000 -f s16le - | seeker ...',
      );
    }
    const framer = new Framer();
    try {
      for await (const chunk of this.#stream) {
        if (!Buffer.isBuffer(chunk)) {
          throw new TypeError('StdinSource needs a binary stream, but this one has a text encoding set');
        }
        for (const frame of framer.push(chunk)) {
          if (this.#stopped) return;
          yield frame;
        }
      }
    } catch (error) {
      // stop() cuts the stream off in the middle of a read, which the stream reports as an error.
      if (this.#stopped) return;
      throw error;
    }
    if (this.#stopped) return;
    const last = framer.flush();
    if (last) yield last;
  }
}
