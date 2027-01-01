/**
 * Where in their script a speaker is, for the person at the slides.
 *
 * The following itself is in `sync/`, a process like the listener for songs. This class speaks for it to the engine, as a
 * brain that proposes nothing: it hands on the sound, and what comes back is shown on the guide's own page. When the
 * process ends in the middle of a talk it is started again and goes on from the last sure place.
 */

import { RESTART_MS } from '../brain/ears/ears.ts';
import type { EarsProcess } from '../brain/ears/process.ts';
import type { GuideEntry } from '../speaker/claude.ts';
import type { AudioFrame, Brain, BrainEvent, BrainUsage } from '../core/types.ts';

export interface ScriptWord {
  i: number;
  t: string;
  cue: number | null;
  clock: boolean;
}

/** The script as the page shows it: word for word as it was written. */
export interface ShownScript {
  type: 'script';
  title: string;
  blocks: { kind: 'heading' | 'point' | 'sub' | 'text'; words: ScriptWord[] }[];
  marks: {
    first: number;
    last: number;
    text: string;
    /** The verses that are read from the screen there. */
    reading: string | null;
    /** The slides that belong to it, by their place in the deck. */
    slides: number[];
  }[];
}

/** Where the speaker is. Words and marks count from 0; -1 is before the first. */
export interface GuideState {
  type: 'guide';
  at: number;
  mark: number;
  said: number[];
  sure: number;
  firm: number;
  guess: number | null;
  guessSure: number;
  without: number;
  offS: number;
  reading: string | null;
  heard: string;
  quiet: boolean;
  paused: boolean;
  spoken?: string;
  behind?: number;
}

export type GuideAnswer =
  | { type: 'ready'; device: string; loadMs: number }
  | ShownScript
  | GuideState
  | { type: 'error'; message: string };

export type ScriptSource = { path: string } | { name: string; data: string };

export type GuideOrder =
  | ({ type: 'script' } & ScriptSource)
  | { type: 'slides'; words: string[] }
  | { type: 'shorthand'; guide: GuideEntry[] }
  | { type: 'place'; word: number }
  | { type: 'pause'; on: boolean }
  | { type: 'heard'; words: [number, string][] };

/** Reading a long PDF takes a second or two. */
const OPENS_WITHIN_MS = 20_000;

export class ScriptGuide implements Brain {
  readonly id = 'script';
  readonly keepsPlace = true;
  readonly #process: EarsProcess<GuideOrder, GuideAnswer>;
  readonly #listeners = new Set<(event: BrainEvent) => void>();
  readonly #unsubscribe: () => void;
  #script: ShownScript | null = null;
  #source: ScriptSource | null = null;
  #slides: string[] = [];
  #shorthand: GuideEntry[] = [];
  #state: GuideState | null = null;
  /** Somebody waits for the script to be read. */
  #opening: { done: (script: ShownScript) => void; failed: (error: Error) => void } | null = null;
  #said: [number, string][] = [];
  #listening = false;
  #frames = 0;
  #restarts = 0;
  #timer: NodeJS.Timeout | null = null;

  /** `said`: words that were made out before, by the second, for a rehearsal without a model. */
  constructor(process: EarsProcess<GuideOrder, GuideAnswer>, said: [number, string][] = []) {
    this.#process = process;
    this.#said = [...said];
    this.#unsubscribe = process.on((answer) => this.#hear(answer));
  }

  get script(): ShownScript | null {
    return this.#script;
  }

  get state(): GuideState | null {
    return this.#state;
  }

  on(listener: (event: BrainEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Read a script and follow it from its beginning. Rejects with what is wrong with it; the one before stays then. */
  async open(source: ScriptSource): Promise<ShownScript> {
    await this.#process.ready();
    if (this.#opening) throw new Error('Another script is just being opened.');
    try {
      const script = await new Promise<ShownScript>((done, failed) => {
        const late = setTimeout(
          () => failed(new Error('The script could not be read in time.')),
          OPENS_WITHIN_MS,
        );
        const over =
          <T>(tell: (value: T) => void) =>
          (value: T) => {
            clearTimeout(late);
            tell(value);
          };
        this.#opening = { done: over(done), failed: over(failed) };
        this.#process.order({ type: 'script', ...source });
      });
      this.#source = source;
      this.#shorthand = [];
      return script;
    } finally {
      this.#opening = null;
    }
  }

  /** The words of the sermon's slides, in the order of the deck. */
  slides(words: string[]): void {
    this.#slides = words;
    this.#process.order({ type: 'slides', words });
  }

  /** What the shorthand of the script that is open stands for. */
  shorthand(guide: GuideEntry[]): void {
    this.#shorthand = guide;
    this.#process.order({ type: 'shorthand', guide });
  }

  /** A person says that the speaker is at this word; -1 is before the first. */
  put(word: number): void {
    const words = this.#script?.blocks.reduce((sum, block) => sum + block.words.length, 0) ?? 0;
    if (!Number.isInteger(word) || word < -1 || word >= words) throw new Error('There is no such word.');
    this.#process.order({ type: 'place', word });
  }

  pause(on: boolean): void {
    this.#process.order({ type: 'pause', on });
  }

  // As the engine's brain -------------------------------------------------------------------------------

  async start(): Promise<void> {
    this.#emit({ type: 'status', status: 'connecting' });
    await this.#process.ready();
    this.#listening = true;
    this.#emit({ type: 'status', status: 'listening', detail: 'on this computer' });
  }

  pushAudio(frame: AudioFrame): void {
    this.#frames += 1;
    if (!this.#listening) return;
    this.#process.sound(frame.offsetMs, frame.pcm);
    const due = this.#said.findIndex(([at]) => 1000 * at > frame.offsetMs);
    const words = this.#said.splice(0, due < 0 ? this.#said.length : due);
    if (words.length > 0) this.#process.order({ type: 'heard', words });
  }

  /** It proposes no slides, and what is on the screen does not move the speaker. */
  resolve(): void {}
  notifyPosition(): void {}

  async stop(): Promise<BrainUsage> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#listening = false;
    this.#emit({ type: 'status', status: 'closed' });
    return {
      audioSeconds: Math.floor(this.#frames / 10),
      audioVideoSeconds: 0,
      thinkingInputTokens: 0,
      thinkingOutputTokens: 0,
      estimatedCostUsd: 0,
    };
  }

  /** Lets the process write down what it learned, and end. */
  close(): void {
    this.#unsubscribe();
    this.#process.close();
  }

  #hear(answer: GuideAnswer | { type: 'gone'; message: string }): void {
    switch (answer.type) {
      case 'script':
        this.#script = answer;
        this.#opening?.done(answer);
        this.#emit({ type: 'wire', direction: 'in', event: { type: 'script' } });
        return;
      case 'guide':
        this.#restarts = 0;
        this.#step(answer);
        return;
      case 'error':
        if (this.#opening) this.#opening.failed(new Error(answer.message.replace(/^\w+Error: /, '')));
        else this.#emit({ type: 'error', message: answer.message, fatal: false });
        return;
      case 'gone':
        this.#opening?.failed(new Error(answer.message));
        if (this.#listening) this.#again(answer.message);
        return;
      default:
        return;
    }
  }

  #step(state: GuideState): void {
    this.#state = state;
    // The page's own stream has it all; the journal gets the words and the place, as from any listener.
    this.#emit({ type: 'wire', direction: 'in', event: { ...state } });
    if (state.spoken)
      this.#emit({ type: 'transcript', source: 'room', text: state.spoken, final: true, streamId: 'script' });
    if (state.at >= 0)
      this.#emit({
        type: 'place',
        index: Math.max(0, state.mark),
        word: state.at,
        sure: state.sure,
        inSong: state.offS === 0,
      });
  }

  #again(why: string): void {
    this.#listening = false;
    this.#emit({ type: 'error', message: `The script guide stopped: ${why}`, fatal: false });
    this.#emit({ type: 'status', status: 'reconnecting', detail: why });
    const wait = RESTART_MS[Math.min(this.#restarts, RESTART_MS.length - 1)]!;
    this.#restarts += 1;
    const place = this.#state ? Math.max(this.#state.firm, -1) : -1;
    const paused = this.#state?.paused ?? false;
    this.#timer = setTimeout(async () => {
      try {
        await this.start();
        if (!this.#source) return;
        const known = this.#shorthand;
        await this.open(this.#source);
        if (known.length > 0) this.shorthand(known);
        if (this.#slides.length > 0) this.slides(this.#slides);
        if (place >= 0) this.put(place);
        if (paused) this.pause(true);
      } catch (error) {
        this.#again((error as Error).message);
      }
    }, wait);
  }

  #emit(event: BrainEvent): void {
    for (const listener of [...this.#listeners]) listener(event);
  }
}
