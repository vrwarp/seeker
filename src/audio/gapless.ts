/**
 * Keeps audio flowing when a live source stalls.
 *
 * A realtime model's session only lives while audio keeps arriving. Duplex 1 stops reasoning the moment its
 * input stops and ends the session when the pause reaches its idle timeout (60 seconds), and Google's guide
 * tells clients to send all-zero PCM whenever they have nothing else to send. Capture does stall: a USB
 * interface is unplugged, the sound server restarts, a network stream buffers. Losing the session in the middle
 * of a service means losing the model's place in it, so `withKeepalive` fills every such hole with digital
 * silence at the rhythm of real audio, and the timeline the model hears never breaks.
 *
 * Silence is only ever added. When the source comes back, everything it delivers is passed on, including audio
 * that turns out to have been late and not lost: a pause in the middle of a sentence costs the model nothing,
 * dropped words would.
 */

import { type Clock, systemClock } from '../core/clock.ts';
import { AUDIO_FRAME_BYTES, AUDIO_FRAME_MS, type AudioFrame, type AudioSource } from '../core/types.ts';
import { Pacer } from './pacing.ts';

/** How `withKeepalive` decides that a source has stalled, and whom it tells. */
export interface KeepaliveOptions {
  clock?: Clock;
  /**
   * How long the source may deliver nothing before silence takes over. Default 200 ms. It has to be more than
   * the 100 ms that pass between the frames of a healthy source.
   */
  maxGapMs?: number;
  /**
   * Called once per stall with the amount of silence that was put in its place: when the source resumes, or
   * when the stream ends or is stopped while the stall still lasts.
   */
  onGap?: (missingMs: number) => void;
}

/** Twice the time between two frames: a frame may be 100 ms late before silence is sent in its place. */
export const DEFAULT_MAX_GAP_MS = 200;

/**
 * Wraps a live source so that its output never stalls. Whenever the source has produced nothing for
 * `maxGapMs`, zero-filled frames go out in real time until it resumes; `offsetMs` stays continuous across real
 * and silent frames. The wrapper ends when the source ends, and stopping it stops the source.
 */
export function withKeepalive(source: AudioSource, options: KeepaliveOptions = {}): AudioSource {
  return new KeepaliveSource(source, options);
}

/** What one request to the wrapped source came to. */
type Outcome = { frame: AudioFrame } | { done: true } | { error: unknown };

/** One request to the wrapped source for its next frame, with the schedule of the silence that covers for it. */
class Pull {
  /** Null until the source has answered. */
  outcome: Outcome | null = null;
  /** True when a silent frame was already due at the moment the real one came in. */
  fillerFirst = false;
  /** Called, when set, the moment the source answers. */
  onArrival: (() => void) | null = null;
  readonly filler: Pacer;

  constructor(iterator: AsyncIterator<AudioFrame>, clock: Clock, maxGapMs: number) {
    this.filler = new Pacer(clock, clock.now() + maxGapMs);
    iterator.next().then(
      (result) => {
        this.outcome = result.done ? { done: true } : { frame: result.value };
        this.fillerFirst = !result.done && this.filler.delay() === 0;
        this.onArrival?.();
      },
      (error: unknown) => {
        this.outcome = { error };
        this.onArrival?.();
      },
    );
  }
}

class KeepaliveSource implements AudioSource {
  readonly id: string;
  readonly #source: AudioSource;
  readonly #clock: Clock;
  readonly #maxGapMs: number;
  readonly #onGap: ((missingMs: number) => void) | undefined;
  #consumed = false;
  #stopped = false;
  #timer: AbortController | null = null;
  #sourceStopped: Promise<void> | null = null;
  // Silent frames sent since the last real one: the stall that is still open.
  #gapFrames = 0;

  constructor(source: AudioSource, options: KeepaliveOptions) {
    const maxGapMs = options.maxGapMs ?? DEFAULT_MAX_GAP_MS;
    if (!(maxGapMs > AUDIO_FRAME_MS)) {
      throw new RangeError(
        `maxGapMs must be more than ${AUDIO_FRAME_MS} ms, the normal wait between two frames; got ${maxGapMs}`,
      );
    }
    this.id = source.id;
    this.#source = source;
    this.#clock = options.clock ?? systemClock;
    this.#maxGapMs = maxGapMs;
    this.#onGap = options.onGap;
  }

  describe(): string {
    return `${this.#source.describe()}, silence while it stalls`;
  }

  frames(): AsyncIterable<AudioFrame> {
    if (this.#consumed) throw new Error('withKeepalive: frames() can only be consumed once');
    this.#consumed = true;
    return this.#run();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#timer?.abort();
    this.#reportGap();
    await this.#stopSource();
  }

  async *#run(): AsyncGenerator<AudioFrame, void, undefined> {
    if (this.#stopped) return;
    const iterator = this.#source.frames()[Symbol.asyncIterator]();
    let emitted = 0;
    let pull: Pull | null = null;
    try {
      for (;;) {
        if (this.#stopped) return;
        // The source is asked only when the consumer asks: time the consumer spends elsewhere is not a stall.
        pull ??= new Pull(iterator, this.#clock, this.#maxGapMs);
        const outcome = pull.outcome;
        if (outcome && !pull.fillerFirst) {
          if ('error' in outcome) throw outcome.error;
          if ('done' in outcome) return;
          pull = null;
          this.#reportGap();
          yield { pcm: outcome.frame.pcm, offsetMs: emitted * AUDIO_FRAME_MS };
          emitted += 1;
          continue;
        }
        if (outcome) {
          // The frame came in at the very moment a silent one was due. The silent one goes first, so that a
          // source which lost a second of audio gets exactly a second of silence whichever of the two the
          // event loop happened to run first; the real frame follows on the next pull.
          pull.fillerFirst = false;
        } else {
          const delay = pull.filler.delay();
          if (delay > 0) {
            await this.#idle(pull, delay);
            continue;
          }
        }
        pull.filler.advance();
        this.#gapFrames += 1;
        yield { pcm: Buffer.alloc(AUDIO_FRAME_BYTES), offsetMs: emitted * AUDIO_FRAME_MS };
        emitted += 1;
      }
    } finally {
      this.#reportGap();
      await this.#stopSource();
      // A source that only cleans up when its iterator is closed gets that too; nothing waits for it, because
      // a source whose pending read never settles would hold the consumer up for ever.
      iterator.return?.().catch(() => {});
    }
  }

  /** Waits until the source answers, the next silent frame is due or `stop()` is called, whichever is first. */
  async #idle(pull: Pull, delay: number): Promise<void> {
    const timer = new AbortController();
    this.#timer = timer;
    try {
      // Not Promise.race: racing the same unanswered pull ten times a second through an outage that lasts an
      // hour would pile up that many reactions on its promise.
      await new Promise<void>((resolve, reject) => {
        pull.onArrival = resolve;
        this.#clock.sleep(delay, timer.signal).then(resolve, (error: unknown) => {
          if (timer.signal.aborted) resolve();
          else reject(error);
        });
      });
    } finally {
      pull.onArrival = null;
      this.#timer = null;
      timer.abort();
    }
  }

  #reportGap(): void {
    if (this.#gapFrames === 0) return;
    const missingMs = this.#gapFrames * AUDIO_FRAME_MS;
    this.#gapFrames = 0;
    this.#onGap?.(missingMs);
  }

  #stopSource(): Promise<void> {
    this.#sourceStopped ??= this.#source.stop();
    return this.#sourceStopped;
  }
}
