/**
 * What the live runs share: the recorded voices, audio played at the pace of the clock, and the small things
 * their reports are made of.
 */

import { readFile } from 'node:fs/promises';
import { type Clock, systemClock } from '../../src/core/clock.ts';
import { AUDIO_FRAME_BYTES, type AudioFrame, type AudioSource } from '../../src/core/types.ts';
import type { Speech, SpokenLine } from './speech.ts';

/** 16 kHz, 16-bit, mono. */
export const BYTES_PER_MS = 32;
/** A session is given this much silence after the voice, as a room would give it, before it is closed. */
export const TAIL_MS = 8000;

export const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/** A clock that can be told how far it may go. It waits there, and the time it waited is not made up for. */
export interface PlayingClock extends Clock {
  upTo?(ms: number): void;
}

/**
 * A clock that runs `speed` times faster than life. Given to everything in a run (the audio, the engine, the
 * model's session), it plays the whole run through in a fraction of the time with nothing else changed. Only
 * for a stand-in, which keeps time by the audio it is sent: the real API expects audio at the pace it was
 * spoken.
 *
 * The audio tells it how far it may go: up to the frame that is due next. Otherwise a moment in which this process
 * was held up for 50 ms would be a second for everybody in the run, and nobody would have heard anything in it.
 */
export function fastClock(speed: number): PlayingClock {
  if (speed <= 1) return systemClock;
  let at = 0;
  let seen = performance.now();
  let limit = Number.POSITIVE_INFINITY;
  const now = () => {
    const real = performance.now();
    at = Math.max(at, Math.min(limit, at + (real - seen) * speed));
    seen = real;
    return at;
  };
  return {
    now,
    wall: () => new Date(),
    sleep: async (ms, signal) => {
      const until = now() + ms;
      do await systemClock.sleep(Math.max(0, until - now()) / speed, signal);
      while (now() < until);
    },
    upTo: (ms) => {
      now();
      limit = ms;
    },
  };
}

/**
 * A voice recorded by `fixtures/make.ts`: `<name>.wav` and, in `<name>.json`, when it says each line. Null when
 * the files are not there.
 */
export async function loadFixture(name: string): Promise<Speech | null> {
  try {
    const wav = await readFile(new URL(`./fixtures/${name}.wav`, import.meta.url));
    const { lines } = JSON.parse(
      await readFile(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'),
    ) as { lines: SpokenLine[] };
    // A canonical 44-byte header, then the samples: the file is written that way.
    return { pcm: wav.subarray(44), lines };
  } catch {
    return null;
  }
}

/** The lines of a recording cut out and put together again: in `order`, with `pauseMs` of silence after each. */
export function regap(speech: Speech, order: readonly number[], pauseMs: number, leadMs = 1000): Speech {
  const gap = Buffer.alloc(Math.round(pauseMs) * BYTES_PER_MS);
  const parts: Buffer[] = [Buffer.alloc(leadMs * BYTES_PER_MS)];
  const lines: SpokenLine[] = [];
  let at = leadMs;
  for (const which of order) {
    const line = speech.lines[which];
    if (!line) continue;
    const length = line.endMs - line.startMs;
    parts.push(speech.pcm.subarray(line.startMs * BYTES_PER_MS, line.endMs * BYTES_PER_MS), gap);
    lines.push({ ...line, startMs: at, endMs: at + length });
    at += length + pauseMs;
  }
  return { pcm: Buffer.concat(parts), lines };
}

export interface PlayedOptions {
  /** What the report calls this audio. */
  label: string;
  /** Samples to play, */
  pcm?: Buffer;
  /** or a source that paces itself, such as a file. */
  inner?: AudioSource;
  /** Silence after the voice. Default `TAIL_MS`. */
  tailMs?: number;
  /** The clock the audio is paced by. Default: the real one. */
  clock?: PlayingClock;
  /**
   * How many frames were answered so far, by a stand-in that answers every one. The audio, and with it a clock
   * that waits, then goes no more than a frame ahead of the answers.
   */
  answered?: () => number;
}

/**
 * Audio played once at the pace of the clock, then silence, then the end. `now()` is the position in the audio,
 * which every report uses as its time: it means the same whatever the speed.
 */
export class Played implements AudioSource {
  readonly id = 'played';
  readonly #options: PlayedOptions;
  readonly #clock: Clock;
  #began: number | null = null;
  #sent = 0;
  #stopped = false;

  constructor(options: PlayedOptions) {
    this.#options = options;
    this.#clock = options.clock ?? systemClock;
  }

  describe(): string {
    return this.#options.label;
  }

  /**
   * Milliseconds of audio played so far: the time since it began, and never past the frame that is due next.
   * So a moment in which nothing ran (this process held up, on a clock many times faster than life) does not
   * count as time in which audio was heard.
   */
  now(): number {
    if (this.#began === null) return 0;
    return Math.round(Math.min(this.#clock.now() - this.#began, (this.#sent + 1) * 100));
  }

  async *frames(): AsyncIterable<AudioFrame> {
    const began = this.#clock.now();
    this.#began = began;
    this.#sent = 0;
    const { pcm, inner, clock, answered } = this.#options;
    const due = async () => {
      const at = began + this.#sent * 100;
      // A clock that waits stands still at this very moment: a sleep that ends a hair after it would never end.
      if (clock?.upTo) while (clock.now() < at) await systemClock.sleep(1);
      else await this.#clock.sleep(Math.max(0, at - this.#clock.now()));
      while (answered && !this.#stopped && answered() < this.#sent - 1) await systemClock.sleep(1);
      clock?.upTo?.(began + (this.#sent + 1) * 100);
    };
    try {
      if (pcm) {
        clock?.upTo?.(began + 100);
        for (let at = 0; at + AUDIO_FRAME_BYTES <= pcm.length && !this.#stopped; at += AUDIO_FRAME_BYTES) {
          await due();
          yield { pcm: pcm.subarray(at, at + AUDIO_FRAME_BYTES), offsetMs: this.#sent * 100 };
          this.#sent += 1;
        }
      } else if (inner) {
        for await (const frame of inner.frames()) {
          if (this.#stopped) break;
          yield frame;
          this.#sent += 1;
        }
      }
      const tail = Math.round((this.#options.tailMs ?? TAIL_MS) / 100);
      for (let i = 0; i < tail && !this.#stopped; i += 1) {
        await due();
        yield { pcm: Buffer.alloc(AUDIO_FRAME_BYTES), offsetMs: this.#sent * 100 };
        this.#sent += 1;
      }
    } finally {
      clock?.upTo?.(Number.POSITIVE_INFINITY);
    }
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    await this.#options.inner?.stop();
  }
}

/** "a 3, b 1": how many of each kind, in alphabetical order. */
export function countsOf(kinds: Record<string, number>): string {
  const listed = Object.entries(kinds)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([kind, count]) => `${kind} ${count}`);
  return listed.join(', ') || '(none)';
}

/** "1.4 Amazing | 1.7 grace": pieces of a transcript with when each arrived, so a pasted report can be replayed. */
export function timed(pieces: readonly { atMs: number; text: string }[]): string {
  return (
    pieces.map((piece) => `${(piece.atMs / 1000).toFixed(1)} ${piece.text.trim()}`).join(' | ') || '(nothing)'
  );
}
