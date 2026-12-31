/** Small stand-ins shared by tests: audio fed by hand, and a way to let pending work finish. */

import {
  AUDIO_FRAME_BYTES,
  type AudioFrame,
  type AudioSource,
  type BrainUsage,
  type Guide,
  type GuideEvent,
  type ServicePart,
} from '../core/types.ts';

/** Audio a test feeds itself, one 100 ms frame per `push`. */
export class TestAudio implements AudioSource {
  readonly id = 'test';
  #queue: AudioFrame[] = [];
  #wake: (() => void) | null = null;
  #ended = false;
  #offset = 0;
  stopped = false;

  describe(): string {
    return 'test audio';
  }

  push(frames = 1, fill = 1): void {
    for (let i = 0; i < frames; i += 1) {
      this.#queue.push({ pcm: Buffer.alloc(AUDIO_FRAME_BYTES, fill), offsetMs: this.#offset });
      this.#offset += 100;
    }
    this.#wake?.();
  }

  end(): void {
    this.#ended = true;
    this.#wake?.();
  }

  async *frames(): AsyncIterable<AudioFrame> {
    for (;;) {
      const next = this.#queue.shift();
      if (next) {
        yield next;
        continue;
      }
      if (this.#ended) return;
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
      this.#wake = null;
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.end();
  }
}

/** Let promise chains and immediate callbacks run to rest. */
export async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** Poll until `condition` holds, failing after `timeoutMs`. */
export async function until(condition: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** A listener for whole services that says what it is told to say. */
export class TestGuide implements Guide {
  readonly id = 'test';
  say: (event: GuideEvent) => void = () => undefined;
  async start(): Promise<void> {}
  pushAudio(): void {}
  moved(): void {}
  readonly told: string[] = [];
  opened(part: ServicePart): void {
    this.told.push(part);
  }
  leaveSermon(on: boolean): void {
    this.told.push(on ? 'leave the sermon' : 'listen for the sermon');
  }
  screenIs(): void {}
  async stop(): Promise<BrainUsage> {
    const none = { audioSeconds: 0, audioVideoSeconds: 0, thinkingInputTokens: 0, thinkingOutputTokens: 0 };
    return { ...none, estimatedCostUsd: 0 };
  }
  on(listener: (event: GuideEvent) => void): () => void {
    this.say = listener;
    return () => undefined;
  }
}
