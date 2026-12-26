/**
 * Real-time pacing for sources that have no clock of their own: files, generated audio, the keepalive's filler.
 *
 * A microphone hands over each 100 ms of sound when it has been captured, and the realtime model advances on
 * that rhythm. A source that reads from disk has to imitate it, and must do so against one fixed schedule:
 * sleeping "100 ms after each frame" adds every late wake-up to the next one, and an hour-long replay ends up
 * seconds behind.
 */

import type { Clock } from '../core/clock.ts';
import { AUDIO_FRAME_MS } from '../core/types.ts';

/** How fast a source hands over its frames: on the clock like a live input, or as fast as they are pulled. */
export type Pace = 'realtime' | 'fast';

/**
 * How many frames a paced source may hand over back to back when its consumer comes back from a stall. Beyond
 * that the schedule slips instead: a backlog dumped at once would reach the model as audio running faster than
 * time.
 */
export const MAX_BURST_FRAMES = 2;

/** Says when each frame of a real-time stream is due, one frame every 100 ms from a fixed start. */
export class Pacer {
  readonly #clock: Clock;
  #firstDueAt: number;
  #handedOver = 0;

  /** `firstDueAt` is the clock time at which the first frame is due. */
  constructor(clock: Clock, firstDueAt: number) {
    this.#clock = clock;
    this.#firstDueAt = firstDueAt;
  }

  /** Milliseconds until the next frame is due; 0 when it is due or overdue. */
  delay(): number {
    const now = this.#clock.now();
    const due = this.#firstDueAt + this.#handedOver * AUDIO_FRAME_MS;
    const earliest = now - (MAX_BURST_FRAMES - 1) * AUDIO_FRAME_MS;
    if (due < earliest) {
      // Too far behind to catch up politely: move the whole schedule, so nothing is skipped and nothing bursts.
      this.#firstDueAt += earliest - due;
      return 0;
    }
    return Math.max(0, due - now);
  }

  /** Records that the frame that was due has been handed over. */
  advance(): void {
    this.#handedOver += 1;
  }

  /**
   * Waits until the next frame is due and counts it as handed over. Resolves false, without counting it, when
   * `signal` is aborted first: the source was stopped while it slept.
   */
  async wait(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    const delay = this.delay();
    if (delay > 0) {
      try {
        await this.#clock.sleep(delay, signal);
      } catch (error) {
        if (signal.aborted) return false;
        throw error;
      }
    }
    this.advance();
    return true;
  }
}
