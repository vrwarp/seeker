/**
 * A brain that listens on this computer: no key, no cost, and no sound leaves the building.
 *
 * It does not guess words. It asks how well each instant of sound fits every letter of the song's slides, keeps the
 * place, follows the beat, and says when each slide is due, a little before its first word. All of that happens in
 * the process behind `EarsProcess`; this class speaks for it.
 */

import type {
  AudioFrame,
  Brain,
  BrainContext,
  BrainEvent,
  BrainUsage,
  Decision,
  ProposalSource,
} from '../../core/types.ts';
import { slipsIn, type EarsAnswer, type EarsProcess, type EarsStep } from './process.ts';
import { earsSong } from './song.ts';

/** A step comes every second. When it takes longer than this, the slides are going to be late. */
export const SLOW_MS = 900;
export const RESTART_MS = [500, 2000, 10_000];

export const REASONS: Record<string, string> = {
  again: 'as long as last time',
  end: 'the last word was sung',
  measures: 'on the measure',
  pace: 'near the last word',
  talk: 'somebody is talking',
  break: 'break',
  heard: 'its words are sung',
  waited: 'the slide before is over',
  plain: 'plainly being sung',
  unheard: 'by the band, while no words are made out',
  watched: 'fits better than the slide shown, by many signs together',
  back: 'back to where the song is',
  doubted: 'probably wrong, and nobody is singing',
  sung: 'they sing again',
  opening: 'ready before it is sung',
  over: 'the song is over',
  unsung: 'nobody has sung it',
};

let songs = 0;

export class EarsBrain implements Brain {
  readonly id = 'ears';
  readonly keepsPlace = true;
  readonly #process: EarsProcess;
  readonly #wire: boolean;
  readonly #listeners = new Set<(event: BrainEvent) => void>();
  #unsubscribe: (() => void) | null = null;
  #context: BrainContext | null = null;
  #song = 0;
  #listening = false;
  #shown: number | null = null;
  #frames = 0;
  #slow = 0;
  #restarts = 0;
  #timer: NodeJS.Timeout | null = null;

  /** `wire`: also emit every answer of the process as it came, for the journal. */
  constructor(process: EarsProcess, options: { wire?: boolean } = {}) {
    this.#process = process;
    this.#wire = options.wire ?? false;
  }

  on(listener: (event: BrainEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async start(context: BrainContext): Promise<void> {
    this.#context = context;
    this.#shown = context.currentIndex;
    if (context.item.kind === 'sermon') {
      // It knows words by their letters, one after another. A sermon is not spoken off its slides.
      this.#emit({
        type: 'status',
        status: 'listening',
        detail: 'only songs are followed; this is a sermon',
      });
      return;
    }
    this.#emit({ type: 'status', status: 'connecting' });
    this.#unsubscribe = this.#process.on((answer) => this.#hear(answer));
    try {
      await this.#begin();
    } catch (error) {
      this.#unsubscribe();
      this.#unsubscribe = null;
      this.#emit({ type: 'status', status: 'failed', detail: (error as Error).message });
      throw error;
    }
  }

  pushAudio(frame: AudioFrame): void {
    this.#frames += 1;
    if (this.#listening) this.#process.sound(frame.offsetMs, frame.pcm);
  }

  /** It is told of slides by `notifyPosition` and `screenIs`; it proposes none by number. */
  resolve(_callId: string, _decision: Decision): void {}

  notifyPosition(currentIndex: number | null, cause: ProposalSource): void {
    this.#shown = currentIndex;
    if (currentIndex === null || cause === 'tracker' || !this.#listening) return;
    this.#process.order({ type: 'moved', slide: currentIndex });
  }

  screenIs(currentIndex: number): void {
    this.#shown = currentIndex;
    if (this.#listening) this.#process.order({ type: 'screen', slide: currentIndex });
  }

  async stop(): Promise<BrainUsage> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    if (this.#listening) this.#process.order({ type: 'stop' });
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

  async #begin(): Promise<void> {
    const { device } = await this.#process.ready();
    if (!this.#unsubscribe || !this.#context) return; // stopped while the model was loading
    songs += 1;
    this.#song = songs;
    this.#process.order({
      type: 'start',
      song: this.#song,
      title: this.#context.item.title,
      shown: this.#shown,
      next: (this.#context.next?.cues ?? []).map((cue) => cue.text),
      ...earsSong(this.#context.item),
    });
    this.#listening = true;
    this.#emit({ type: 'status', status: 'listening', detail: `on this computer (${device})` });
  }

  #hear(answer: EarsAnswer): void {
    switch (answer.type) {
      case 'step':
        if (answer.song === this.#song) this.#step(answer);
        return;
      case 'slips':
        this.#emit({ type: 'status', status: 'listening', detail: slipsIn(answer) });
        return;
      case 'error':
        this.#emit({ type: 'error', message: answer.message, fatal: false });
        return;
      case 'gone':
        this.#again(answer.message);
        return;
      default:
        return;
    }
  }

  #step(step: EarsStep): void {
    this.#restarts = 0;
    if (this.#wire) this.#emit({ type: 'wire', direction: 'in', event: { ...step } });
    if (step.heard !== '') {
      this.#emit({
        type: 'transcript',
        source: 'room',
        text: step.heard,
        final: true,
        streamId: `ears:${this.#song}`,
        sung: { startMs: step.at - 1200, endMs: step.at - 200 },
      });
    }
    this.#emit({ type: 'place', index: step.slide, word: step.word, sure: step.sure, inSong: step.inSong });
    for (const due of step.due) {
      this.#emit({
        type: 'due',
        index: due.slide,
        atMs: due.at,
        reason: REASONS[due.why] ?? due.why,
        sure: step.sure,
      });
    }
    if (step.over) this.#emit({ type: 'over' });
    this.#slow = step.took > SLOW_MS || step.behind > 0 ? this.#slow + 1 : 0;
    if (this.#slow === 5) {
      const message = `This computer is not keeping up: listening to one second takes ${step.took} ms. Slides will be late.`;
      this.#emit({ type: 'error', message, fatal: false });
    }
  }

  /** The process died in the middle of a song: start it again and pick the song up at the slide on screen. */
  #again(why: string): void {
    if (!this.#listening) return; // it never started: `start` rejects with the reason
    this.#listening = false;
    this.#emit({ type: 'error', message: `The listener stopped: ${why}`, fatal: false });
    const wait = RESTART_MS[Math.min(this.#restarts, RESTART_MS.length - 1)]!;
    this.#restarts += 1;
    this.#emit({ type: 'status', status: 'reconnecting', detail: why });
    this.#timer = setTimeout(() => {
      this.#begin().catch((error: Error) => {
        this.#listening = true; // so that the next try is made too
        this.#again(error.message);
      });
    }, wait);
  }

  #emit(event: BrainEvent): void {
    for (const listener of [...this.#listeners]) listener(event);
  }
}
