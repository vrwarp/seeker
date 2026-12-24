import { describe, expect, it } from 'vitest';
import { AUDIO_FRAME_BYTES } from '../core/types.ts';
import { isSilence, measureLevel } from './level.ts';
import { SyntheticSource } from './synthetic.ts';
import {
  collect,
  hasContinuousOffsets,
  joinFrames,
  play,
  risingZeroCrossings,
  TestClock,
  toneAmplitude,
  tonePcm,
} from './test-helpers.ts';

describe('SyntheticSource in fast mode', () => {
  it('generates digital silence for the requested duration', async () => {
    const frames = await collect(new SyntheticSource({ wave: 'silence', durationMs: 500, pace: 'fast' }));
    expect(frames).toHaveLength(5);
    expect(hasContinuousOffsets(frames)).toBe(true);
    expect(joinFrames(frames).every((byte) => byte === 0)).toBe(true);
  });

  it('generates a 440 Hz sine at half scale by default', async () => {
    const frames = await collect(new SyntheticSource({ wave: 'sine', durationMs: 1000, pace: 'fast' }));
    const pcm = joinFrames(frames);
    expect(frames).toHaveLength(10);
    expect(Math.abs(risingZeroCrossings(pcm) - 440)).toBeLessThanOrEqual(1);
    expect(toneAmplitude(pcm, 440)).toBeCloseTo(0.5, 3);
    expect(measureLevel(pcm).peak).toBeCloseTo(0.5, 3);
  });

  it('generates the requested frequency and amplitude', async () => {
    const source = new SyntheticSource({
      wave: 'sine',
      durationMs: 1000,
      pace: 'fast',
      frequency: 1000,
      amplitude: 0.25,
    });
    const pcm = joinFrames(await collect(source));
    expect(Math.abs(risingZeroCrossings(pcm) - 1000)).toBeLessThanOrEqual(1);
    expect(toneAmplitude(pcm, 1000)).toBeCloseTo(0.25, 3);
    expect(toneAmplitude(pcm, 440)).toBeLessThan(0.001);
  });

  it('keeps the tone unbroken across frame boundaries', async () => {
    // Frame boundaries fall in the middle of a 440 Hz cycle; the frames must join into one clean sine.
    const frames = await collect(new SyntheticSource({ wave: 'sine', durationMs: 300, pace: 'fast' }));
    expect(joinFrames(frames).equals(tonePcm({ frequency: 440, durationMs: 300, amplitudes: [0.5] }))).toBe(
      true,
    );
  });

  it('reaches full scale without overflowing', async () => {
    const source = new SyntheticSource({ wave: 'sine', durationMs: 100, pace: 'fast', amplitude: 1 });
    const level = measureLevel(joinFrames(await collect(source)));
    expect(level.peak).toBeGreaterThan(0.99);
    expect(level.peak).toBeLessThan(1);
  });

  it('generates the same noise for the same seed and different noise for another', async () => {
    const noise = async (seed?: number) =>
      joinFrames(await collect(new SyntheticSource({ wave: 'noise', durationMs: 300, pace: 'fast', seed })));
    const first = await noise(7);
    expect(first.equals(await noise(7))).toBe(true);
    expect(first.equals(await noise(8))).toBe(false);
    // The default seed is fixed as well: no run differs from the last.
    expect((await noise()).equals(await noise())).toBe(true);
  });

  it('keeps noise within its amplitude and spreads it over the whole range', async () => {
    const source = new SyntheticSource({ wave: 'noise', durationMs: 1000, pace: 'fast', amplitude: 0.25 });
    const level = measureLevel(joinFrames(await collect(source)));
    expect(level.peak).toBeLessThanOrEqual(0.25);
    expect(level.peak).toBeGreaterThan(0.24);
    // Uniform noise has an RMS of its peak over the square root of three.
    expect(level.rms).toBeCloseTo(0.25 / Math.sqrt(3), 2);
  });

  it('pads the last frame with silence when the duration is not a whole number of frames', async () => {
    const frames = await collect(new SyntheticSource({ wave: 'sine', durationMs: 250, pace: 'fast' }));
    expect(frames).toHaveLength(3);
    expect(hasContinuousOffsets(frames)).toBe(true);
    const last = frames[2]!.pcm;
    expect(isSilence(last.subarray(0, 1600))).toBe(false);
    expect(last.subarray(1600).every((byte) => byte === 0)).toBe(true);
  });

  it('yields nothing for a duration of zero', async () => {
    expect(await collect(new SyntheticSource({ wave: 'sine', durationMs: 0, pace: 'fast' }))).toEqual([]);
  });

  it('runs until stopped when no duration is given', async () => {
    const source = new SyntheticSource({ wave: 'noise', pace: 'fast' });
    const frames = await collect(source, 250);
    expect(frames).toHaveLength(250);
    expect(hasContinuousOffsets(frames)).toBe(true);
  });

  it('leaves the event loop room to breathe, however fast and endless the stream', async () => {
    const source = new SyntheticSource({ wave: 'silence', pace: 'fast' });
    let frames = 0;
    const consuming = (async () => {
      for await (const _frame of source.frames()) frames += 1;
    })();
    // A timer only fires if the consumer's loop lets go of the thread now and then.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await source.stop();
    await consuming;
    expect(frames).toBeGreaterThan(0);
  });

  it('does not drift out of tune as an endless stream goes on', async () => {
    // A frame holds exactly 44 cycles of 440 Hz, so every frame must be identical to the first: the phase is
    // worked out from the position in the stream, where rounding errors cannot pile up.
    const frames = await collect(new SyntheticSource({ wave: 'sine', pace: 'fast' }), 1000);
    expect(frames[999]!.offsetMs).toBe(99_900);
    expect(frames.every((frame) => frame.pcm.equals(frames[0]!.pcm))).toBe(true);
  });
});

describe('SyntheticSource in real time', () => {
  it('hands over exactly one frame per 100 ms of clock time', async () => {
    const clock = new TestClock();
    const playback = play(new SyntheticSource({ wave: 'sine', durationMs: 1000, clock }));
    const idle = () => playback.done;
    await clock.settled(idle);
    expect(playback.frames).toHaveLength(0);
    for (let elapsed = 50; elapsed <= 1000; elapsed += 50) {
      await clock.elapse(50, idle);
      expect(playback.frames, `after ${elapsed} ms`).toHaveLength(Math.floor(elapsed / 100));
    }
    await playback.finished;
    expect(playback.error).toBeUndefined();
    expect(playback.frames).toHaveLength(10);
    expect(hasContinuousOffsets(playback.frames)).toBe(true);
  });

  it('is real-time unless told otherwise', async () => {
    const clock = new TestClock();
    const source = new SyntheticSource({ wave: 'silence', durationMs: 300, clock });
    expect(source.describe()).toContain('realtime');
    const playback = play(source);
    await clock.settled(() => playback.done);
    expect(playback.done).toBe(false);
    await clock.elapse(300, () => playback.done);
    await playback.finished;
    expect(playback.frames).toHaveLength(3);
  });

  it('survives one large jump of the clock without losing its place', async () => {
    const clock = new TestClock();
    const playback = play(new SyntheticSource({ wave: 'silence', clock }));
    // A single advance wakes the source ten times in a row, each sleep scheduled from the same start.
    await clock.advance(1000);
    expect(playback.frames).toHaveLength(10);
    await clock.advance(250);
    expect(playback.frames).toHaveLength(12);
  });

  it('ends promptly when stopped during a sleep', async () => {
    const clock = new TestClock();
    const source = new SyntheticSource({ wave: 'silence', clock });
    const playback = play(source);
    await clock.elapse(250);
    expect(playback.frames).toHaveLength(2);
    expect(clock.sleeping).toBe(1);
    await source.stop();
    await playback.finished;
    expect(playback.error).toBeUndefined();
    expect(playback.frames).toHaveLength(2);
    expect(clock.sleeping).toBe(0);
  });
});

describe('SyntheticSource', () => {
  it('yields nothing when stopped before it starts', async () => {
    const source = new SyntheticSource({ wave: 'sine', pace: 'fast' });
    await source.stop();
    expect(await collect(source)).toEqual([]);
  });

  it('can be stopped more than once', async () => {
    const source = new SyntheticSource({ wave: 'sine', pace: 'fast' });
    await source.stop();
    await expect(source.stop()).resolves.toBeUndefined();
  });

  it('can be consumed only once', async () => {
    const source = new SyntheticSource({ wave: 'silence', durationMs: 100, pace: 'fast' });
    await collect(source);
    expect(() => source.frames()).toThrow(/only be consumed once/);
  });

  it('produces full frames', async () => {
    const frames = await collect(new SyntheticSource({ wave: 'noise', durationMs: 150, pace: 'fast' }));
    expect(frames.map((frame) => frame.pcm.length)).toEqual([AUDIO_FRAME_BYTES, AUDIO_FRAME_BYTES]);
  });

  it('describes what it generates', () => {
    expect(new SyntheticSource({ wave: 'sine', durationMs: 2500, pace: 'fast' }).describe()).toBe(
      'synthetic 440 Hz sine, 2.5 s (fast)',
    );
    expect(new SyntheticSource({ wave: 'silence' }).describe()).toBe('synthetic silence, endless (realtime)');
    expect(new SyntheticSource({ wave: 'noise' }).id).toBe('synthetic');
  });

  it('rejects options that make no sense', () => {
    expect(() => new SyntheticSource({ wave: 'sine', durationMs: -1 })).toThrow(RangeError);
    expect(() => new SyntheticSource({ wave: 'sine', durationMs: Number.NaN })).toThrow(RangeError);
    expect(() => new SyntheticSource({ wave: 'sine', frequency: 0 })).toThrow(RangeError);
    // 8 kHz is the Nyquist limit of the internal format: a tone there cannot be represented.
    expect(() => new SyntheticSource({ wave: 'sine', frequency: 8000 })).toThrow(RangeError);
    expect(() => new SyntheticSource({ wave: 'sine', amplitude: 1.5 })).toThrow(RangeError);
    expect(() => new SyntheticSource({ wave: 'noise', amplitude: -0.1 })).toThrow(RangeError);
  });
});
