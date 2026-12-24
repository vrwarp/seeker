/**
 * Cuts a stream of PCM bytes into Seeker's 100 ms frames.
 *
 * A pipe, a decoder or a file read hands over bytes in whatever sizes it likes, and a sample can arrive split in
 * two. The realtime model wants fixed frames on one unbroken timeline, so every source funnels its bytes through a
 * Framer: it is the one place where frame boundaries and `offsetMs` are decided.
 */

import { AUDIO_BYTES_PER_SAMPLE, AUDIO_FRAME_BYTES, AUDIO_FRAME_MS, type AudioFrame } from '../core/types.ts';

/** Turns PCM chunks of any size into complete frames, carrying the remainder to the next chunk. */
export class Framer {
  // Every frame gets a buffer of its own: a frame must stay valid after the caller reuses its read buffer.
  #pending = Buffer.alloc(AUDIO_FRAME_BYTES);
  #filled = 0;
  #emitted = 0;

  /** Adds bytes of internal-format PCM and returns the frames they complete, oldest first. */
  push(chunk: Buffer): AudioFrame[] {
    const frames: AudioFrame[] = [];
    let at = 0;
    while (at < chunk.length) {
      const take = Math.min(AUDIO_FRAME_BYTES - this.#filled, chunk.length - at);
      chunk.copy(this.#pending, this.#filled, at, at + take);
      this.#filled += take;
      at += take;
      if (this.#filled === AUDIO_FRAME_BYTES) frames.push(this.#emit());
    }
    return frames;
  }

  /**
   * Ends the stream: returns the trailing partial frame padded with digital silence, or null when no whole
   * sample is waiting. The next `push()` starts a new frame.
   */
  flush(): AudioFrame | null {
    // Half a sample is not audio: padded with a zero byte it would play as a click.
    const whole = this.#filled - (this.#filled % AUDIO_BYTES_PER_SAMPLE);
    if (whole === 0) {
      this.#filled = 0;
      return null;
    }
    this.#pending.fill(0, whole);
    return this.#emit();
  }

  #emit(): AudioFrame {
    const frame: AudioFrame = { pcm: this.#pending, offsetMs: this.#emitted * AUDIO_FRAME_MS };
    this.#emitted += 1;
    this.#pending = Buffer.alloc(AUDIO_FRAME_BYTES);
    this.#filled = 0;
    return frame;
  }
}
