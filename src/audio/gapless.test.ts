import { describe, expect, it, vi } from 'vitest';
import type { Clock } from '../core/clock.ts';
import { AUDIO_FRAME_BYTES, type AudioFrame, type AudioSource } from '../core/types.ts';
import { DEFAULT_MAX_GAP_MS, withKeepalive } from './gapless.ts';
import { isSilence } from './level.ts';
import { SyntheticSource } from './synthetic.ts';
import { drain, hasContinuousOffsets, TestClock, watch } from './test-helpers.ts';

/** A frame of "real" audio: every byte non-zero, so it cannot be mistaken for filler. */
function realFrame(index: number): AudioFrame {
  return { pcm: Buffer.alloc(AUDIO_FRAME_BYTES, (index % 255) + 1), offsetMs: index * 100 };
}

const isFiller = (frame: AudioFrame) => frame.pcm.length === AUDIO_FRAME_BYTES && isSilence(frame.pcm, 0);

/** A source the test drives by hand: it yields each frame the moment `push()` supplies it. */
class HandDrivenSource implements AudioSource {
  readonly id = 'hand-driven';
  stops = 0;
  #queue: (AudioFrame | Error | null)[] = [];
  #wake: (() => void) | null = null;
  #pushed = 0;

  describe(): string {
    return 'a source driven by the test';
  }

  /** Supplies `count` frames at once and waits until whoever is listening has dealt with them. */
  async push(count = 1): Promise<void> {
    for (let i = 0; i < count; i += 1) this.#supply(realFrame(this.#pushed++));
    await drain();
  }

  async end(): Promise<void> {
    this.#supply(null);
    await drain();
  }

  async fail(error: Error): Promise<void> {
    this.#supply(error);
    await drain();
  }

  async *frames(): AsyncGenerator<AudioFrame, void, undefined> {
    for (;;) {
      while (this.#queue.length === 0) {
        await new Promise<void>((resolve) => {
          this.#wake = resolve;
        });
      }
      const next = this.#queue.shift();
      if (next === null || next === undefined) return;
      if (next instanceof Error) throw next;
      yield next;
    }
  }

  async stop(): Promise<void> {
    this.stops += 1;
    this.#supply(null);
  }

  #supply(item: AudioFrame | Error | null): void {
    this.#queue.push(item);
    this.#wake?.();
    this.#wake = null;
  }
}

/** A source that delivers a frame at each of the given clock times, like a device with its own rhythm. */
class TimedSource implements AudioSource {
  readonly id = 'timed';
  stops = 0;
  readonly #clock: Clock;
  readonly #arrivals: number[];
  readonly #abort = new AbortController();

  constructor(clock: Clock, arrivals: number[]) {
    this.#clock = clock;
    this.#arrivals = arrivals;
  }

  describe(): string {
    return 'a source on a timetable';
  }

  async *frames(): AsyncGenerator<AudioFrame, void, undefined> {
    for (const [index, at] of this.#arrivals.entries()) {
      const wait = at - this.#clock.now();
      try {
        if (wait > 0) await this.#clock.sleep(wait, this.#abort.signal);
      } catch {
        return;
      }
      yield realFrame(index);
    }
  }

  async stop(): Promise<void> {
    this.stops += 1;
    this.#abort.abort();
  }
}

/** What a consumer saw: every frame with the clock time at which it came out. */
interface Listening {
  frames: AudioFrame[];
  times: number[];
  done: boolean;
  error: unknown;
  finished: Promise<void>;
}

function listen(source: AudioSource, clock: Clock): Listening {
  const listening: Listening = {
    frames: [],
    times: [],
    done: false,
    error: undefined,
    finished: Promise.resolve(),
  };
  listening.finished = (async () => {
    try {
      for await (const frame of source.frames()) {
        listening.frames.push(frame);
        listening.times.push(clock.now());
      }
    } catch (error) {
      listening.error = error;
    } finally {
      listening.done = true;
    }
  })();
  return listening;
}

const range = (from: number, to: number, step = 100) =>
  Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, index) => from + index * step);

/** Pulls one frame and lets `ms` of clock time pass, or less if the frame comes sooner. */
async function pullOver(
  iterator: AsyncIterator<AudioFrame>,
  clock: TestClock,
  ms: number,
): Promise<{ answered: boolean; pull: Promise<IteratorResult<AudioFrame>> }> {
  const pull = iterator.next();
  const state = watch(pull);
  await clock.elapse(ms, () => state.settled);
  return { answered: state.settled, pull };
}

describe('withKeepalive', () => {
  it('passes a source that is on time through untouched', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    const inner = new TimedSource(clock, range(100, 1000));
    const heard = listen(withKeepalive(inner, { clock, onGap }), clock);
    await clock.elapse(1000, () => heard.done);
    await heard.finished;
    expect(heard.error).toBeUndefined();
    expect(heard.times).toEqual(range(100, 1000));
    expect(heard.frames.some(isFiller)).toBe(false);
    expect(hasContinuousOffsets(heard.frames)).toBe(true);
    expect(heard.frames.map((frame) => frame.pcm[0])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(onGap).not.toHaveBeenCalled();
  });

  it('fills a one-second stall with ten silent frames, in real time, and reports the gap', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    // Frames at 100, 200 and 300 ms; then a second of audio is lost and the source carries on at 1400 ms.
    const inner = new TimedSource(clock, [100, 200, 300, 1400, 1500]);
    const heard = listen(withKeepalive(inner, { clock, onGap }), clock);

    await clock.elapse(1300, () => heard.done);
    // In the middle of the stall: silence is flowing, and the gap is not reported before it is over.
    expect(heard.frames).toHaveLength(12);
    expect(onGap).not.toHaveBeenCalled();

    await clock.elapse(200, () => heard.done);
    await heard.finished;
    expect(heard.error).toBeUndefined();
    expect(heard.frames.map(isFiller)).toEqual([
      ...[false, false, false],
      ...Array.from({ length: 10 }, () => true),
      ...[false, false],
    ]);
    expect(hasContinuousOffsets(heard.frames)).toBe(true);
    expect(heard.frames.at(-1)!.offsetMs).toBe(1400);
    // The first silent frame goes out when nothing has come for 200 ms, the rest follow every 100 ms.
    expect(heard.times).toEqual([100, 200, 300, ...range(500, 1400), 1400, 1500]);
    // The real audio is passed on as it is, only its place on the timeline is new.
    expect(heard.frames[13]!.pcm.every((byte) => byte === 4)).toBe(true);
    expect(onGap).toHaveBeenCalledTimes(1);
    expect(onGap).toHaveBeenCalledWith(1000);
  });

  it('fills the same stall the same way when the timer fires before the source delivers', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    const inner = new HandDrivenSource();
    const heard = listen(withKeepalive(inner, { clock, onGap }), clock);
    for (let frame = 0; frame < 3; frame += 1) {
      await clock.elapse(100);
      await inner.push();
    }
    // Nothing for the next 1100 ms. The silent frame due at 1400 ms is out before the real one is pushed.
    await clock.elapse(1100);
    expect(heard.frames.filter(isFiller)).toHaveLength(10);
    expect(onGap).not.toHaveBeenCalled();
    await inner.push();
    expect(heard.frames.filter(isFiller)).toHaveLength(10);
    expect(heard.frames).toHaveLength(14);
    expect(heard.frames.at(-1)!.pcm[0]).toBe(4);
    expect(hasContinuousOffsets(heard.frames)).toBe(true);
    expect(onGap).toHaveBeenCalledTimes(1);
    expect(onGap).toHaveBeenCalledWith(1000);
  });

  it('sends silence that is a full frame of zeros', async () => {
    const clock = new TestClock();
    const heard = listen(withKeepalive(new HandDrivenSource(), { clock }), clock);
    await clock.elapse(300);
    expect(heard.frames).toHaveLength(2);
    for (const frame of heard.frames) {
      expect(frame.pcm).toHaveLength(AUDIO_FRAME_BYTES);
      expect(frame.pcm.every((byte) => byte === 0)).toBe(true);
    }
    // Each silent frame has a buffer of its own: a consumer that scribbles on one does not spoil the next.
    expect(heard.frames[0]!.pcm).not.toBe(heard.frames[1]!.pcm);
  });

  it('leaves a pause shorter than maxGapMs alone', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    const inner = new HandDrivenSource();
    const heard = listen(withKeepalive(inner, { clock, onGap }), clock);
    await clock.elapse(100);
    await inner.push();
    // 190 ms without a frame: late, but within the 200 ms allowed by default.
    await clock.elapse(190, undefined, 10);
    await inner.push();
    expect(heard.frames.map(isFiller)).toEqual([false, false]);
    expect(heard.times).toEqual([100, 290]);
    expect(onGap).not.toHaveBeenCalled();
    expect(DEFAULT_MAX_GAP_MS).toBe(200);
  });

  it('covers for a source that is slow to start', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    // A device that takes a second to open. The frames due at 100 to 900 ms are the ones missing.
    const inner = new TimedSource(clock, [1000, 1100]);
    const heard = listen(withKeepalive(inner, { clock, onGap }), clock);
    await clock.elapse(1100, () => heard.done);
    await heard.finished;
    expect(heard.frames.map(isFiller)).toEqual([...Array.from({ length: 9 }, () => true), false, false]);
    expect(heard.times).toEqual([...range(200, 1000), 1000, 1100]);
    expect(onGap).toHaveBeenCalledExactlyOnceWith(900);
  });

  it('keeps the silence going through a long outage', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    const inner = new HandDrivenSource();
    const keepalive = withKeepalive(inner, { clock, onGap });
    const heard = listen(keepalive, clock);
    await clock.elapse(60_000, undefined, 100);
    // One frame per 100 ms from 200 ms on: the output is never more than 200 ms without a frame.
    expect(heard.times).toEqual(range(200, 60_000));
    expect(heard.frames.every(isFiller)).toBe(true);
    expect(hasContinuousOffsets(heard.frames)).toBe(true);
    await keepalive.stop();
    await heard.finished;
    expect(onGap).toHaveBeenCalledExactlyOnceWith(59_900);
  });

  it('reports every stall separately', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    const inner = new TimedSource(clock, [100, 600, 700, 1500, 1600]);
    const heard = listen(withKeepalive(inner, { clock, onGap }), clock);
    await clock.elapse(1600, () => heard.done);
    await heard.finished;
    expect(onGap.mock.calls).toEqual([[400], [700]]);
    expect(heard.frames).toHaveLength(16);
    expect(hasContinuousOffsets(heard.frames)).toBe(true);
  });

  it('passes on everything a source delivers after a stall, late audio included', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    const inner = new HandDrivenSource();
    const heard = listen(withKeepalive(inner, { clock, onGap }), clock);
    await clock.elapse(100);
    await inner.push();
    await clock.elapse(650);
    expect(heard.frames.filter(isFiller)).toHaveLength(5);
    // The audio was only held up: five frames arrive in one go.
    await inner.push(5);
    expect(heard.frames.map((frame) => frame.pcm[0])).toEqual([1, 0, 0, 0, 0, 0, 2, 3, 4, 5, 6]);
    expect(hasContinuousOffsets(heard.frames)).toBe(true);
    expect(onGap).toHaveBeenCalledExactlyOnceWith(500);
  });

  it('does not take the time its consumer spends elsewhere for a stall', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    const inner = new HandDrivenSource();
    const iterator = withKeepalive(inner, { clock, onGap }).frames()[Symbol.asyncIterator]();
    await inner.push();
    expect((await iterator.next()).value?.pcm[0]).toBe(1);
    // The consumer is busy for a second while the source keeps delivering.
    await inner.push(10);
    await clock.advance(1000);
    for (let frame = 2; frame <= 11; frame += 1) {
      expect((await iterator.next()).value?.pcm[0]).toBe(frame);
    }
    expect(onGap).not.toHaveBeenCalled();
    // And a consumer that comes back to an empty source waits the full 200 ms before silence starts.
    const { answered, pull } = await pullOver(iterator, clock, 199);
    expect(answered).toBe(false);
    await clock.advance(1);
    expect(isFiller((await pull).value!)).toBe(true);
    await iterator.return?.();
  });

  it('does not burst silence at a consumer that was away during a stall', async () => {
    const clock = new TestClock();
    const inner = new HandDrivenSource();
    const iterator = withKeepalive(inner, { clock }).frames()[Symbol.asyncIterator]();
    const first = await pullOver(iterator, clock, 200);
    expect(isFiller((await first.pull).value!)).toBe(true);

    // Twenty silent frames would be due by now; the consumer gets two at once and the rest on the clock.
    await clock.advance(2000);
    expect(isFiller((await iterator.next()).value!)).toBe(true);
    expect(isFiller((await iterator.next()).value!)).toBe(true);
    const { answered, pull } = await pullOver(iterator, clock, 99);
    expect(answered).toBe(false);
    await clock.advance(1);
    expect((await pull).value?.offsetMs).toBe(300);
    await iterator.return?.();
  });

  it('puts at most one silent frame in front of audio that came while the consumer was away', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    const inner = new HandDrivenSource();
    const iterator = withKeepalive(inner, { clock, onGap }).frames()[Symbol.asyncIterator]();
    const first = await pullOver(iterator, clock, 200);
    expect(isFiller((await first.pull).value!)).toBe(true);
    const second = await pullOver(iterator, clock, 100);
    expect(isFiller((await second.pull).value!)).toBe(true);

    // The source resumes while nobody is pulling.
    await clock.advance(400);
    await inner.push();
    await clock.advance(1000);
    expect(isFiller((await iterator.next()).value!)).toBe(true);
    expect((await iterator.next()).value?.pcm[0]).toBe(1);
    expect(onGap).toHaveBeenCalledExactlyOnceWith(300);
    await iterator.return?.();
  });

  it('honours a custom maxGapMs', async () => {
    const clock = new TestClock();
    const inner = new HandDrivenSource();
    const heard = listen(withKeepalive(inner, { clock, maxGapMs: 500 }), clock);
    await clock.elapse(1000);
    expect(heard.times).toEqual(range(500, 1000));
  });

  it('refuses a maxGapMs that a healthy source could not meet', () => {
    const inner = new HandDrivenSource();
    for (const maxGapMs of [100, 50, 0, -1, Number.NaN]) {
      expect(() => withKeepalive(inner, { maxGapMs })).toThrow(RangeError);
    }
    expect(() => withKeepalive(inner, { maxGapMs: 101 })).not.toThrow();
  });

  it('ends when the source ends', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    const inner = new TimedSource(clock, [100, 200, 300]);
    const heard = listen(withKeepalive(inner, { clock, onGap }), clock);
    await clock.elapse(300, () => heard.done);
    await heard.finished;
    expect(heard.frames).toHaveLength(3);
    expect(heard.error).toBeUndefined();
    expect(onGap).not.toHaveBeenCalled();
    // No timer is left behind to keep the process alive or to wake up later.
    expect(clock.sleeping).toBe(0);
  });

  it('ends when the source ends in the middle of a stall, and reports that stall', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    const inner = new HandDrivenSource();
    const heard = listen(withKeepalive(inner, { clock, onGap }), clock);
    await clock.elapse(100);
    await inner.push();
    await clock.elapse(450);
    await inner.end();
    await heard.finished;
    expect(heard.frames.map(isFiller)).toEqual([false, true, true, true]);
    expect(heard.error).toBeUndefined();
    expect(onGap).toHaveBeenCalledExactlyOnceWith(300);
  });

  it('passes on the failure of the source, after reporting the stall that led to it', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    const inner = new HandDrivenSource();
    const heard = listen(withKeepalive(inner, { clock, onGap }), clock);
    await clock.elapse(100);
    await inner.push();
    await clock.elapse(300);
    await inner.fail(new Error('the device was unplugged'));
    await heard.finished;
    expect(heard.error).toEqual(new Error('the device was unplugged'));
    expect(heard.frames.map(isFiller)).toEqual([false, true, true]);
    expect(onGap).toHaveBeenCalledExactlyOnceWith(200);
    expect(inner.stops).toBe(1);
  });

  it('ends promptly when stopped during a stall, stops the source and reports the stall', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    const inner = new HandDrivenSource();
    const keepalive = withKeepalive(inner, { clock, onGap });
    const heard = listen(keepalive, clock);
    await clock.elapse(450);
    expect(heard.frames).toHaveLength(3);
    await keepalive.stop();
    await heard.finished;
    expect(heard.error).toBeUndefined();
    expect(heard.frames).toHaveLength(3);
    expect(onGap).toHaveBeenCalledExactlyOnceWith(300);
    expect(inner.stops).toBe(1);
    expect(clock.sleeping).toBe(0);
    // Stopping again changes nothing.
    await keepalive.stop();
    expect(onGap).toHaveBeenCalledTimes(1);
    expect(inner.stops).toBe(1);
  });

  it('ends promptly when stopped while the source is on time', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    const inner = new TimedSource(clock, range(100, 5000));
    const keepalive = withKeepalive(inner, { clock, onGap });
    const heard = listen(keepalive, clock);
    await clock.elapse(250, () => heard.done);
    await keepalive.stop();
    await heard.finished;
    expect(heard.frames).toHaveLength(2);
    expect(onGap).not.toHaveBeenCalled();
    expect(inner.stops).toBe(1);
  });

  it('yields nothing when stopped before it starts, and still stops the source', async () => {
    const clock = new TestClock();
    const inner = new HandDrivenSource();
    const keepalive = withKeepalive(inner, { clock });
    await keepalive.stop();
    const heard = listen(keepalive, clock);
    await heard.finished;
    expect(heard.frames).toEqual([]);
    expect(inner.stops).toBe(1);
  });

  it('stops the source when its consumer walks away', async () => {
    const clock = new TestClock();
    const inner = new HandDrivenSource();
    const keepalive = withKeepalive(inner, { clock });
    await inner.push(3);
    for await (const frame of keepalive.frames()) {
      if (frame.offsetMs === 100) break;
    }
    expect(inner.stops).toBe(1);
  });

  it('wraps a real-time source without adding a single frame', async () => {
    const clock = new TestClock();
    const onGap = vi.fn();
    const inner = new SyntheticSource({ wave: 'noise', durationMs: 3000, clock });
    const heard = listen(withKeepalive(inner, { clock, onGap }), clock);
    await clock.elapse(3000, () => heard.done);
    await heard.finished;
    expect(heard.times).toEqual(range(100, 3000));
    expect(heard.frames.some(isFiller)).toBe(false);
    expect(onGap).not.toHaveBeenCalled();
  });

  it('works on the system clock by default', async () => {
    const inner = new HandDrivenSource();
    const keepalive = withKeepalive(inner, { maxGapMs: 120 });
    const started = performance.now();
    const iterator = keepalive.frames()[Symbol.asyncIterator]();
    const filler = (await iterator.next()).value!;
    expect(isFiller(filler)).toBe(true);
    // Timers may fire a touch early, never 20 ms early.
    expect(performance.now() - started).toBeGreaterThan(100);
    await inner.push();
    expect((await iterator.next()).value?.pcm[0]).toBe(1);
    await keepalive.stop();
  });

  it('keeps the identity of the source it wraps and says what it adds', () => {
    const inner = new HandDrivenSource();
    const keepalive = withKeepalive(inner);
    expect(keepalive.id).toBe('hand-driven');
    expect(keepalive.describe()).toBe('a source driven by the test, silence while it stalls');
  });

  it('can be consumed only once', async () => {
    const keepalive = withKeepalive(new HandDrivenSource(), { clock: new TestClock() });
    keepalive.frames();
    expect(() => keepalive.frames()).toThrow(/only be consumed once/);
  });
});
