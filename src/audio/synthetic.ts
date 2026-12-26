/**
 * Audio made up on the spot: silence, a steady tone or noise.
 *
 * Tests need a source whose every sample is known in advance, and the engine needs something to feed the
 * realtime model while the real input is being restarted. Both get it here, with no device and no file involved.
 */

import { type Clock, systemClock } from '../core/clock.ts';
import {
  AUDIO_BYTES_PER_SAMPLE,
  AUDIO_FRAME_BYTES,
  AUDIO_FRAME_MS,
  AUDIO_SAMPLE_RATE,
  type AudioFrame,
  type AudioSource,
} from '../core/types.ts';
import { type Pace, Pacer } from './pacing.ts';

/** The kinds of signal a `SyntheticSource` generates. */
export type SyntheticWave = 'silence' | 'sine' | 'noise';

/** What a `SyntheticSource` generates, for how long and how fast. */
export interface SyntheticSourceOptions {
  wave: SyntheticWave;
  /** How much audio to generate. Leave out for a stream that only ends with `stop()`. */
  durationMs?: number;
  /** `realtime` (the default) hands over one frame every 100 ms; `fast` as quickly as they are pulled. */
  pace?: Pace;
  clock?: Clock;
  /** Sine only: the tone in Hz, below 8000. Default 440. */
  frequency?: number;
  /** Peak level of the tone or the noise, 0 to 1 of full scale. Default 0.5. */
  amplitude?: number;
  /** Noise only: the same seed always gives the same noise. Default 1. */
  seed?: number;
}

const SAMPLES_PER_FRAME = AUDIO_FRAME_BYTES / AUDIO_BYTES_PER_SAMPLE;
// In fast mode nothing ever waits, so an endless stream would run on promise jobs alone and starve timers,
// input and Ctrl-C. Every so many frames (ten seconds of audio) the event loop gets a turn.
const FRAMES_PER_BREATH = 100;
// One short of 32768 so that a full-scale tone cannot overflow on its positive peaks.
const MAX_SAMPLE = 32767;

/** Generated audio in the internal format. The same options always produce the same samples. */
export class SyntheticSource implements AudioSource {
  readonly id = 'synthetic';
  readonly #wave: SyntheticWave;
  readonly #totalSamples: number;
  readonly #pace: Pace;
  readonly #clock: Clock;
  readonly #frequency: number;
  readonly #amplitude: number;
  readonly #random: () => number;
  readonly #abort = new AbortController();
  #consumed = false;

  constructor(options: SyntheticSourceOptions) {
    const { durationMs, frequency = 440, amplitude = 0.5, seed = 1 } = options;
    if (durationMs !== undefined && !(durationMs >= 0)) {
      throw new RangeError(`durationMs must be zero or more, got ${durationMs}`);
    }
    if (!(frequency > 0 && frequency < AUDIO_SAMPLE_RATE / 2)) {
      throw new RangeError(`frequency must be between 0 and ${AUDIO_SAMPLE_RATE / 2} Hz, got ${frequency}`);
    }
    if (!(amplitude >= 0 && amplitude <= 1)) {
      throw new RangeError(`amplitude must be between 0 and 1, got ${amplitude}`);
    }
    this.#wave = options.wave;
    this.#totalSamples =
      durationMs === undefined
        ? Number.POSITIVE_INFINITY
        : Math.round((durationMs * AUDIO_SAMPLE_RATE) / 1000);
    this.#pace = options.pace ?? 'realtime';
    this.#clock = options.clock ?? systemClock;
    this.#frequency = frequency;
    this.#amplitude = amplitude;
    this.#random = mulberry32(seed);
  }

  describe(): string {
    const what = this.#wave === 'sine' ? `${this.#frequency} Hz sine` : this.#wave;
    const length = Number.isFinite(this.#totalSamples)
      ? `${(this.#totalSamples / AUDIO_SAMPLE_RATE).toFixed(1)} s`
      : 'endless';
    return `synthetic ${what}, ${length} (${this.#pace})`;
  }

  frames(): AsyncIterable<AudioFrame> {
    if (this.#consumed) throw new Error('SyntheticSource.frames() can only be consumed once');
    this.#consumed = true;
    return this.#run();
  }

  async stop(): Promise<void> {
    this.#abort.abort();
  }

  async *#run(): AsyncGenerator<AudioFrame, void, undefined> {
    const signal = this.#abort.signal;
    const pacer =
      this.#pace === 'realtime' ? new Pacer(this.#clock, this.#clock.now() + AUDIO_FRAME_MS) : null;
    for (let index = 0; index * SAMPLES_PER_FRAME < this.#totalSamples; index += 1) {
      if (signal.aborted) return;
      const frame = this.#frame(index);
      if (pacer) {
        if (!(await pacer.wait(signal))) return;
      } else if (index % FRAMES_PER_BREATH === FRAMES_PER_BREATH - 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (signal.aborted) return;
      }
      yield frame;
    }
  }

  /** Frame `index` of the stream. Samples past the requested duration stay zero, like a padded last frame. */
  #frame(index: number): AudioFrame {
    const pcm = Buffer.alloc(AUDIO_FRAME_BYTES);
    const first = index * SAMPLES_PER_FRAME;
    const count = Math.min(SAMPLES_PER_FRAME, this.#totalSamples - first);
    if (this.#wave !== 'silence') {
      for (let i = 0; i < count; i += 1) {
        pcm.writeInt16LE(this.#sample(first + i), i * AUDIO_BYTES_PER_SAMPLE);
      }
    }
    return { pcm, offsetMs: index * AUDIO_FRAME_MS };
  }

  #sample(position: number): number {
    if (this.#wave === 'noise') {
      return Math.round((this.#random() * 2 - 1) * this.#amplitude * MAX_SAMPLE);
    }
    // The phase comes from the sample's position in the stream, not from the previous sample, so a stream that
    // runs for hours stays exactly in tune and frame boundaries leave no trace.
    const cycle = ((position * this.#frequency) % AUDIO_SAMPLE_RATE) / AUDIO_SAMPLE_RATE;
    return Math.round(Math.sin(2 * Math.PI * cycle) * this.#amplitude * MAX_SAMPLE);
  }
}

/** Mulberry32: a tiny seeded generator of numbers in [0, 1). `Math.random` cannot be seeded. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}
