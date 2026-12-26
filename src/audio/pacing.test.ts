import { describe, expect, it } from 'vitest';
import { type Clock, ManualClock } from '../core/clock.ts';
import { MAX_BURST_FRAMES, Pacer } from './pacing.ts';

/** Hands frames over as a paced source would and notes the clock time of each. */
function run(pacer: Pacer, clock: Clock, signal: AbortSignal): number[] {
  const times: number[] = [];
  void (async () => {
    while (await pacer.wait(signal)) times.push(clock.now());
  })();
  return times;
}

describe('Pacer', () => {
  it('counts down to the first frame and reports 0 once it is due', async () => {
    const clock = new ManualClock();
    const pacer = new Pacer(clock, 100);
    expect(pacer.delay()).toBe(100);
    await clock.advance(40);
    expect(pacer.delay()).toBe(60);
    await clock.advance(60);
    expect(pacer.delay()).toBe(0);
    await clock.advance(50);
    expect(pacer.delay()).toBe(0);
  });

  it('releases one frame every 100 ms', async () => {
    const clock = new ManualClock();
    const abort = new AbortController();
    const times = run(new Pacer(clock, clock.now() + 100), clock, abort.signal);
    await clock.advance(99);
    expect(times).toEqual([]);
    await clock.advance(1);
    expect(times).toEqual([100]);
    await clock.advance(900);
    expect(times).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);
    abort.abort();
  });

  it('keeps to the schedule when every hand-over is a little late', async () => {
    const clock = new ManualClock();
    const pacer = new Pacer(clock, 100);
    const signal = new AbortController().signal;
    const due: number[] = [];
    for (let frame = 0; frame < 5; frame += 1) {
      const waiting = pacer.wait(signal);
      await clock.advance(pacer.delay());
      await waiting;
      due.push(clock.now());
      // The consumer takes 30 ms over each frame; a pacer that slept "100 ms after each" would drift by it.
      await clock.advance(30);
    }
    expect(due).toEqual([100, 200, 300, 400, 500]);
  });

  it('hands over at most a couple of frames at once after a stall, then goes back to the clock', async () => {
    const clock = new ManualClock();
    const pacer = new Pacer(clock, 100);
    const signal = new AbortController().signal;
    await clock.advance(100);
    expect(await pacer.wait(signal)).toBe(true);

    // The consumer is away for a second: ten frames would be overdue on the original schedule.
    await clock.advance(1000);
    let immediate = 0;
    while (pacer.delay() === 0) {
      pacer.advance();
      immediate += 1;
    }
    expect(immediate).toBe(MAX_BURST_FRAMES);
    expect(MAX_BURST_FRAMES).toBe(2);
    // From here on the schedule is simply later: one frame per 100 ms again, none skipped.
    expect(pacer.delay()).toBe(100);
    pacer.advance();
    expect(pacer.delay()).toBe(200);
  });

  it('does not slip the schedule for lateness within the burst allowance', async () => {
    const clock = new ManualClock();
    const pacer = new Pacer(clock, 100);
    await clock.advance(200);
    // Two frames are due (100 and 200); the third is still on its original time.
    expect(pacer.delay()).toBe(0);
    pacer.advance();
    expect(pacer.delay()).toBe(0);
    pacer.advance();
    expect(pacer.delay()).toBe(100);
  });

  it('resolves false when stopped during the wait, and does not count the frame', async () => {
    const clock = new ManualClock();
    const pacer = new Pacer(clock, 100);
    const abort = new AbortController();
    const waiting = pacer.wait(abort.signal);
    await clock.advance(50);
    abort.abort();
    expect(await waiting).toBe(false);
    expect(pacer.delay()).toBe(50);
  });

  it('resolves false at once when already stopped', async () => {
    const clock = new ManualClock();
    const pacer = new Pacer(clock, 0);
    const abort = new AbortController();
    abort.abort();
    expect(await pacer.wait(abort.signal)).toBe(false);
  });

  it('passes on a failure of the clock that is not a stop', async () => {
    const broken: Clock = {
      now: () => 0,
      wall: () => new Date(0),
      sleep: () => Promise.reject(new Error('clock broke')),
    };
    const pacer = new Pacer(broken, 100);
    await expect(pacer.wait(new AbortController().signal)).rejects.toThrow('clock broke');
  });
});
