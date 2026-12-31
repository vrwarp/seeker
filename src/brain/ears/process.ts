/**
 * The listener's own process: `ears/` in this repository, in Python, because that is where the model runs.
 *
 * One process serves the whole run, since loading the model takes seconds. Sound and orders go in on its standard
 * input and answers come back a line at a time; `ears/seeker_ears/serve.py` has the format. The process ends when its
 * input does, so it does not outlive Seeker, however Seeker ends.
 */

import { type ChildProcess, spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import type { ServicePart } from '../../core/types.ts';
import type { ExpectedOrder, PastOfSong } from './look-back.ts';
import type { EarsSong } from './song.ts';

export interface EarsStep {
  type: 'step';
  song: number;
  /** The sound's clock at the end of what was heard, ms. */
  at: number;
  /** How long the step took, ms, and how much sound was waiting meanwhile. */
  took: number;
  behind: number;
  heard: string;
  slide: number;
  word: number;
  sure: number;
  off: number;
  inSong: boolean;
  /** The last slide was sung to its end. */
  over?: boolean;
  /** The length of a measure, ms, once known. */
  measure: number | null;
  due: { at: number; slide: number | null; why: string; after: number | null }[];
}

/** One second of a whole service. */
export interface EarsServiceStep {
  type: 'service';
  at: number;
  took: number;
  behind: number;
  /** The letters of the song that were made out, and the words that were spoken. */
  heard: string;
  spoken: string;
  /** The song that is listened for or sung; null while somebody else has the screen. */
  song: number | null;
  slide: number | null;
  word: number;
  sure: number;
  inSong: boolean;
  measure: number | null;
  due: { at: number; song: number; slide: number | null; why: string }[];
  parts: { at: number; part: ServicePart }[];
}

interface Ready {
  type: 'ready';
  device: string;
  loadMs: number;
}
/** Not from the process: it is gone, and `stop` was not called. */
interface Gone {
  type: 'gone';
  message: string;
}
const isReady = (answer: { type: string }): answer is Ready => answer.type === 'ready';

export type EarsAnswer =
  | Ready
  | { type: 'started'; song: number | null }
  /** A song was sung otherwise than its order says, the last times. Nothing was changed. */
  | { type: 'slips'; title: string; what: string[] }
  /** How a song with `lookBack` went on earlier Sundays. */
  | EarsPast
  /** What became of an `expect`, and what is different from the sheet if it is used. */
  | EarsExpects
  | EarsStep
  | EarsServiceStep
  | { type: 'error'; message: string }
  | Gone;

export type EarsPast = { type: 'past'; song: number } & PastOfSong;
export interface EarsExpects {
  type: 'expects';
  song: number;
  became: 'used' | 'same' | 'unfit' | 'late';
  what: string[];
}

/** For people to read. */
export function slipsIn({ title, what }: { title: string; what: string[] }): string {
  return `"${title}" is probably in the wrong order. The last times, ${what.join('; ')}`;
}

export type EarsServiceSong = { song: number; title: string; lookBack?: true } & EarsSong;

export type EarsOrder =
  | {
      type: 'service';
      songs: EarsServiceSong[];
      before: number;
      communion: boolean;
      announcements: boolean;
      special?: boolean;
      late?: boolean;
      /** The sound's clock, ms: a process that takes over begins in the middle of the service. */
      now: number;
    }
  | { type: 'add'; song: EarsServiceSong }
  | { type: 'part'; part: ServicePart; at?: number }
  | { type: 'leave'; on: boolean }
  | ({ type: 'expect'; song: number } & ExpectedOrder)
  | { type: 'moved' | 'screen'; song: number | null; slide: number }
  | ({ type: 'start'; song: number; title: string; shown: number | null; next: string[] } & EarsSong)
  | { type: 'moved' | 'screen'; slide: number }
  | { type: 'stop' };

export interface EarsCommand {
  command: string;
  args: string[];
}

/** About 20 s of sound. When the process is that far behind, new sound is dropped until it has caught up. */
const MOST_WAITING = 20 * 32_000;

/** `Order` and `Answer`: what another program that speaks the format is told and says, such as the script guide. */
export class EarsProcess<Order = EarsOrder, Answer extends { type: string } = EarsAnswer> {
  readonly #how: EarsCommand;
  readonly #listeners = new Set<(answer: Answer | Gone) => void>();
  #child: ChildProcess | null = null;
  #ready: Promise<{ device: string; loadMs: number }> | null = null;
  #complaints = '';

  constructor(how: EarsCommand) {
    this.#how = how;
  }

  on(listener: (answer: Answer | Gone) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Start it if it is not running, and wait until the model is loaded. Rejects with what the process said. */
  ready(): Promise<{ device: string; loadMs: number }> {
    this.#ready ??= this.#start();
    return this.#ready;
  }

  order(order: Order): void {
    this.#send('J', Buffer.from(JSON.stringify(order)));
  }

  /** `offsetMs`: the sound's clock at the first sample of `pcm`, 16 kHz mono, 16 bits, little-endian. */
  sound(offsetMs: number, pcm: Buffer): void {
    if ((this.#child?.stdin?.writableLength ?? 0) > MOST_WAITING) return; // it notices the hole by the clock
    const at = Buffer.alloc(8);
    at.writeDoubleLE(offsetMs, 0);
    this.#send('A', Buffer.concat([at, pcm]));
  }

  close(): void {
    const child = this.#child;
    this.#child = null;
    this.#ready = null;
    child?.stdin?.end();
  }

  #send(kind: 'J' | 'A', body: Buffer): void {
    const head = Buffer.alloc(5);
    head.write(kind, 0, 'latin1');
    head.writeUInt32LE(body.length, 1);
    this.#child?.stdin?.write(Buffer.concat([head, body]));
  }

  #start(): Promise<{ device: string; loadMs: number }> {
    return new Promise((resolve, reject) => {
      this.#complaints = '';
      const child = spawn(this.#how.command, this.#how.args, { stdio: ['pipe', 'pipe', 'pipe'] });
      this.#child = child;
      child.stdin?.on('error', () => undefined); // the exit says more
      child.stderr?.setEncoding('utf8').on('data', (text: string) => {
        this.#complaints = (this.#complaints + text).slice(-2000);
      });
      let rest = '';
      child.stdout?.setEncoding('utf8').on('data', (text: string) => {
        const lines = (rest + text).split('\n');
        rest = lines.pop() ?? '';
        for (const line of lines) {
          if (line.trim() === '') continue;
          const answer = JSON.parse(line) as Answer;
          if (isReady(answer)) {
            // Somebody waits for the model to load; after that it must not keep Seeker alive on its own.
            child.unref();
            for (const pipe of [child.stdin, child.stdout, child.stderr]) unref(pipe);
            resolve({ device: answer.device, loadMs: answer.loadMs });
          }
          this.#tell(answer);
        }
      });
      const gone = (why: string): void => {
        reject(new Error(why));
        if (this.#child !== child) return; // closed on purpose
        this.#child = null;
        this.#ready = null;
        this.#tell({ type: 'gone', message: why });
      };
      child.on('error', (error) => gone(`could not run ${this.#how.command}: ${error.message}`));
      child.on('close', (code) => gone(lastLine(this.#complaints) || `the listener ended (code ${code})`));
    });
  }

  #tell(answer: Answer | Gone): void {
    for (const listener of [...this.#listeners]) listener(answer);
  }
}

function unref(pipe: Readable | Writable | null): void {
  (pipe as unknown as { unref?: () => void } | null)?.unref?.();
}

function lastLine(text: string): string {
  return text.trim().split('\n').at(-1)?.trim() ?? '';
}
