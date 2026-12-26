/**
 * A brain that follows a script instead of listening: for demos, tests and rehearsing the rest of Seeker without
 * a model or a key. The script is a timeline against the audio's own clock, so it stays in step with a replayed
 * recording however fast the replay runs.
 */

import type {
  AudioFrame,
  Brain,
  BrainContext,
  BrainEvent,
  BrainUsage,
  Decision,
  ProposalSource,
  SoundSpan,
} from '../core/types.ts';

export type ScriptStep =
  /** At `atMs` of audio, propose slide `index` (a deck index), as a model's function call would. */
  | { atMs: number; propose: number; reason?: string }
  /** At `atMs` of audio, these words are heard in the room (or said by the model); `sung`: when they were sung. */
  | { atMs: number; say: string; source?: 'room' | 'model'; sung?: SoundSpan };

export class ScriptedBrain implements Brain {
  readonly id = 'scripted';
  readonly typicalDelayMs?: number;
  readonly #steps: ScriptStep[];
  readonly #listeners = new Set<(event: BrainEvent) => void>();
  /** Every decision the engine sent back, for assertions. */
  readonly resolved: { callId: string; decision: Decision }[] = [];
  readonly positions: { index: number | null; cause: ProposalSource }[] = [];
  #next = 0;
  #calls = 0;
  #frames = 0;
  #started = false;

  /** `typicalDelayMs`: how long after the singing the script's words come, for a script that imitates a listener. */
  constructor(steps: readonly ScriptStep[], options: { typicalDelayMs?: number } = {}) {
    if (options.typicalDelayMs !== undefined) this.typicalDelayMs = options.typicalDelayMs;
    this.#steps = [...steps].sort((a, b) => a.atMs - b.atMs);
  }

  on(listener: (event: BrainEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async start(_context: BrainContext): Promise<void> {
    this.#started = true;
    this.#emit({ type: 'status', status: 'connecting' });
    this.#emit({ type: 'status', status: 'listening' });
  }

  pushAudio(frame: AudioFrame): void {
    if (!this.#started) return;
    this.#frames += 1;
    while (this.#next < this.#steps.length && this.#steps[this.#next]!.atMs <= frame.offsetMs) {
      const step = this.#steps[this.#next]!;
      this.#next += 1;
      if ('propose' in step) {
        this.#calls += 1;
        this.#emit({
          type: 'proposal',
          index: step.propose,
          callId: `script:${this.#calls}`,
          reason: step.reason,
        });
      } else {
        this.#emit({
          type: 'transcript',
          source: step.source ?? 'room',
          text: step.say,
          final: true,
          streamId: `script:${this.#next}`,
          ...(step.sung ? { sung: step.sung } : {}),
        });
      }
    }
  }

  resolve(callId: string, decision: Decision): void {
    this.resolved.push({ callId, decision });
  }

  notifyPosition(currentIndex: number | null, cause: ProposalSource): void {
    this.positions.push({ index: currentIndex, cause });
  }

  async stop(): Promise<BrainUsage> {
    this.#started = false;
    this.#emit({ type: 'status', status: 'closed' });
    return {
      audioSeconds: Math.floor(this.#frames / 10),
      audioVideoSeconds: 0,
      thinkingInputTokens: 0,
      thinkingOutputTokens: 0,
      estimatedCostUsd: 0,
    };
  }

  #emit(event: BrainEvent): void {
    for (const listener of [...this.#listeners]) listener(event);
  }
}
