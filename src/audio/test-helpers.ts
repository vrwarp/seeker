/**
 * Shared by the audio tests. Fixtures are built in memory and written to a temporary directory when a test
 * needs a real file; no binary file is ever committed.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll } from 'vitest';
import { ManualClock } from '../core/clock.ts';
import { AUDIO_FRAME_BYTES, AUDIO_SAMPLE_RATE, type AudioFrame, type AudioSource } from '../core/types.ts';

/** A scratch directory for one test file, removed when its tests are done. */
export function useTempDir(): { path(name: string): string } {
  let dir = '';
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'seeker-audio-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return { path: (name) => join(dir, name) };
}

/** Interleaved 16-bit PCM of a sine tone; `amplitudes` gives each channel its own level (0 to 1). */
export function tonePcm(options: {
  frequency: number;
  durationMs: number;
  sampleRate?: number;
  amplitudes?: number[];
}): Buffer {
  const { frequency, durationMs, sampleRate = AUDIO_SAMPLE_RATE, amplitudes = [0.5] } = options;
  const frames = Math.round((durationMs * sampleRate) / 1000);
  const pcm = Buffer.alloc(frames * amplitudes.length * 2);
  for (let frame = 0; frame < frames; frame += 1) {
    const value = Math.sin((2 * Math.PI * frequency * frame) / sampleRate);
    amplitudes.forEach((amplitude, channel) => {
      pcm.writeInt16LE(Math.round(value * amplitude * 32767), (frame * amplitudes.length + channel) * 2);
    });
  }
  return pcm;
}

/** 16-bit PCM whose samples count up from `first`, so that any byte out of place shows. */
export function rampPcm(samples: number, first = 1): Buffer {
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) pcm.writeInt16LE(((first + i) % 65536) - 32768, i * 2);
  return pcm;
}

/** How the bytes of a test WAV file are put together; everything but the samples has a sensible default. */
export interface WavFixture {
  sampleRate?: number;
  channels?: number;
  bitsPerSample?: number;
  /** The format tag in the header: 1 is PCM (the default), 3 IEEE float, 0xfffe extensible. */
  formatTag?: number;
  /** For an extensible header: the format tag inside its sub-format GUID. Default 1, PCM. */
  subFormatTag?: number;
  /** Chunks between `fmt ` and `data`, as [id, body] pairs. */
  before?: [string, Buffer][];
  /** Chunks after `data`. */
  after?: [string, Buffer][];
  /** The length the `data` chunk claims, when it should differ from the truth. */
  declaredDataBytes?: number;
}

/** The bytes of a WAV file around `data`, built by hand so that odd layouts can be produced on purpose. */
export function wavFile(data: Buffer, fixture: WavFixture = {}): Buffer {
  const { sampleRate = AUDIO_SAMPLE_RATE, channels = 1, bitsPerSample = 16, formatTag = 1 } = fixture;
  const blockAlign = (channels * bitsPerSample) / 8;
  const fmt = Buffer.alloc(formatTag === 0xfffe ? 40 : 16);
  fmt.writeUInt16LE(formatTag, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(sampleRate, 4);
  fmt.writeUInt32LE(sampleRate * blockAlign, 8);
  fmt.writeUInt16LE(blockAlign, 12);
  fmt.writeUInt16LE(bitsPerSample, 14);
  if (formatTag === 0xfffe) {
    fmt.writeUInt16LE(22, 16);
    fmt.writeUInt16LE(bitsPerSample, 18);
    fmt.writeUInt32LE(channels === 2 ? 0x3 : 0x4, 20);
    fmt.writeUInt16LE(fixture.subFormatTag ?? 1, 24);
    Buffer.from('000000001000800000aa00389b71', 'hex').copy(fmt, 26);
  }
  const dataChunk = riffChunk('data', data);
  if (fixture.declaredDataBytes !== undefined) dataChunk.writeUInt32LE(fixture.declaredDataBytes, 4);
  const body = Buffer.concat([
    Buffer.from('WAVE', 'latin1'),
    riffChunk('fmt ', fmt),
    ...(fixture.before ?? []).map(([id, chunk]) => riffChunk(id, chunk)),
    dataChunk,
    ...(fixture.after ?? []).map(([id, chunk]) => riffChunk(id, chunk)),
  ]);
  return Buffer.concat([riffHeader('RIFF', body.length), body]);
}

/** One RIFF chunk: id, length, body, and the pad byte an odd-sized body needs. */
export function riffChunk(id: string, body: Buffer): Buffer {
  const header = riffHeader(id, body.length);
  return Buffer.concat([header, body, Buffer.alloc(body.length % 2)]);
}

function riffHeader(id: string, length: number): Buffer {
  const header = Buffer.alloc(8);
  header.write(id, 0, 4, 'latin1');
  header.writeUInt32LE(length, 4);
  return header;
}

/** Everything a source yields, or its first `limit` frames (the source is then stopped). */
export async function collect(source: AudioSource, limit = Number.POSITIVE_INFINITY): Promise<AudioFrame[]> {
  const frames: AudioFrame[] = [];
  if (limit <= 0) return frames;
  for await (const frame of source.frames()) {
    frames.push(frame);
    if (frames.length >= limit) break;
  }
  if (frames.length >= limit) await source.stop();
  return frames;
}

/** The audio of some frames as one buffer. */
export function joinFrames(frames: AudioFrame[]): Buffer {
  return Buffer.concat(frames.map((frame) => frame.pcm));
}

/** Checks the shape every source promises: full frames whose offsets count up in steps of 100 ms from 0. */
export function hasContinuousOffsets(frames: AudioFrame[]): boolean {
  return frames.every(
    (frame, index) => frame.pcm.length === AUDIO_FRAME_BYTES && frame.offsetMs === index * 100,
  );
}

/** How often the signal rises through zero: once per cycle of a tone, so a count over a second is its pitch. */
export function risingZeroCrossings(pcm: Buffer): number {
  let crossings = 0;
  let previous = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const sample = pcm.readInt16LE(i);
    if (previous < 0 && sample >= 0) crossings += 1;
    previous = sample;
  }
  return crossings;
}

/** The amplitude (0 to 1) of the component of `pcm` at `frequency`: one bin of a Fourier transform. */
export function toneAmplitude(pcm: Buffer, frequency: number, sampleRate = AUDIO_SAMPLE_RATE): number {
  const samples = Math.floor(pcm.length / 2);
  let real = 0;
  let imaginary = 0;
  for (let i = 0; i < samples; i += 1) {
    const angle = (2 * Math.PI * frequency * i) / sampleRate;
    const sample = pcm.readInt16LE(i * 2) / 32768;
    real += sample * Math.cos(angle);
    imaginary -= sample * Math.sin(angle);
  }
  return (2 * Math.hypot(real, imaginary)) / samples;
}

/**
 * Lets every promise job that is ready run to its end, by waiting for the next turn of the event loop. Tests
 * call it after handing something to the code under test and before moving the clock, so that the hand-over
 * is dealt with at the time it happened.
 */
export function drain(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

/** Watches a promise: `settled` turns true once it has been answered, with a value or an error. */
export function watch(promise: Promise<unknown>): { settled: boolean } {
  const watched = { settled: false };
  const mark = () => {
    watched.settled = true;
  };
  promise.then(mark, mark);
  return watched;
}

/**
 * A manual clock that knows whether the code under test is parked in `sleep()`.
 *
 * `ManualClock.advance()` only waits for promise jobs. A source that reads a real file between two sleeps needs
 * the event loop as well, so tests move time with `elapse()`, which waits for the source to be asleep again
 * before every step.
 */
export class TestClock extends ManualClock {
  /** Sleeps that have neither finished nor been aborted. */
  sleeping = 0;
  readonly #parked: number;

  /**
   * `parked` is the number of pending sleeps that means all the code under test is waiting for the clock: one
   * for a single source, two for a paced source inside a keepalive wrapper, which keeps a timer of its own.
   */
  constructor(parked = 1) {
    super();
    this.#parked = parked;
  }

  override sleep(ms: number, signal?: AbortSignal): Promise<void> {
    this.sleeping += 1;
    const promise = super.sleep(ms, signal);
    const woke = () => {
      this.sleeping -= 1;
    };
    promise.then(woke, woke);
    return promise;
  }

  /**
   * Resolves once the code under test can go no further without the clock: it is asleep, or `idle()` says
   * that it has finished or is waiting for the test.
   */
  async settled(idle: () => boolean = () => false): Promise<void> {
    const deadline = performance.now() + 10_000;
    for (let turn = 0; this.sleeping < this.#parked && !idle(); turn += 1) {
      if (performance.now() > deadline) {
        throw new Error('the code under test neither went to sleep nor finished within ten seconds');
      }
      // A file read is usually back within a few turns of the event loop. On a busy machine it is not, and
      // then a timer is kinder than spinning.
      if (turn < 200) await drain();
      else await new Promise<void>((resolve) => setTimeout(resolve, 1));
    }
  }

  /**
   * Moves time forward by `ms` in small steps. Before each step real I/O is given time to settle; after each
   * one every promise job runs to its end, however long the chain that a woken sleeper sets off.
   */
  async elapse(ms: number, idle?: () => boolean, stepMs = 50): Promise<void> {
    for (let done = 0; done < ms; done += stepMs) {
      await this.settled(idle);
      await this.advance(Math.min(stepMs, ms - done));
      await drain();
    }
    await this.settled(idle);
  }
}

/** A consumer running in the background, for tests that watch frames arrive as the clock moves. */
export interface Playback {
  frames: AudioFrame[];
  /** True once the iteration has ended, normally or with an error. */
  done: boolean;
  error: unknown;
  /** Resolves when the iteration has ended; never rejects. */
  finished: Promise<void>;
}

/** Starts pulling frames from `source` as fast as it hands them over. */
export function play(source: AudioSource): Playback {
  const playback: Playback = { frames: [], done: false, error: undefined, finished: Promise.resolve() };
  playback.finished = (async () => {
    try {
      for await (const frame of source.frames()) playback.frames.push(frame);
    } catch (error) {
      playback.error = error;
    } finally {
      playback.done = true;
    }
  })();
  return playback;
}
