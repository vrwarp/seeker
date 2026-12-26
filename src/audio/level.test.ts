import { describe, expect, it } from 'vitest';
import { DEFAULT_SILENCE_THRESHOLD, isSilence, measureLevel } from './level.ts';
import { tonePcm } from './test-helpers.ts';

function pcmOf(...samples: number[]): Buffer {
  const pcm = Buffer.alloc(samples.length * 2);
  for (const [index, sample] of samples.entries()) pcm.writeInt16LE(sample, index * 2);
  return pcm;
}

describe('measureLevel', () => {
  it('measures digital silence as zero', () => {
    expect(measureLevel(Buffer.alloc(3200))).toEqual({ rms: 0, peak: 0 });
  });

  it('measures an empty buffer as zero', () => {
    expect(measureLevel(Buffer.alloc(0))).toEqual({ rms: 0, peak: 0 });
  });

  it('puts full scale at exactly 1', () => {
    expect(measureLevel(pcmOf(-32768, -32768, -32768))).toEqual({ rms: 1, peak: 1 });
  });

  it('takes the peak from the largest magnitude, positive or negative', () => {
    expect(measureLevel(pcmOf(100, -16384, 8192)).peak).toBe(0.5);
    expect(measureLevel(pcmOf(100, 16384, -8192)).peak).toBe(0.5);
  });

  it('computes the root mean square of the samples', () => {
    // sqrt((3² + 4²) / 2) = sqrt(12.5)
    expect(measureLevel(pcmOf(3, -4)).rms).toBeCloseTo(Math.sqrt(12.5) / 32768, 12);
    // A square wave at half scale has an RMS of one half.
    expect(measureLevel(pcmOf(16384, -16384, 16384, -16384)).rms).toBe(0.5);
  });

  it('measures a sine at its amplitude over the square root of two', () => {
    const level = measureLevel(tonePcm({ frequency: 440, durationMs: 1000, amplitudes: [0.5] }));
    expect(level.peak).toBeCloseTo(0.5, 3);
    expect(level.rms).toBeCloseTo(0.5 / Math.SQRT2, 3);
  });

  it('ignores a trailing half sample', () => {
    const whole = pcmOf(1000, -2000);
    expect(measureLevel(Buffer.concat([whole, Buffer.from([0x7f])]))).toEqual(measureLevel(whole));
    expect(measureLevel(Buffer.from([0x7f]))).toEqual({ rms: 0, peak: 0 });
  });
});

describe('isSilence', () => {
  it('recognizes digital silence and an empty buffer', () => {
    expect(isSilence(Buffer.alloc(3200))).toBe(true);
    expect(isSilence(Buffer.alloc(0))).toBe(true);
  });

  it('does not call a tone silence', () => {
    expect(isSilence(tonePcm({ frequency: 440, durationMs: 100, amplitudes: [0.1] }))).toBe(false);
  });

  it('draws the default line at about -60 dBFS', () => {
    expect(DEFAULT_SILENCE_THRESHOLD).toBe(0.001);
    // A square wave of ±32 is just under the line (32 / 32768 = 0.00098), one of ±33 just over it.
    expect(isSilence(pcmOf(32, -32, 32, -32))).toBe(true);
    expect(isSilence(pcmOf(33, -33, 33, -33))).toBe(false);
  });

  it('judges by the average level, so a single click in a quiet frame is still silence', () => {
    const pcm = Buffer.alloc(3200);
    pcm.writeInt16LE(1000, 0);
    expect(measureLevel(pcm).peak).toBeGreaterThan(0.03);
    expect(isSilence(pcm)).toBe(true);
  });

  it('takes a custom threshold', () => {
    const quiet = tonePcm({ frequency: 440, durationMs: 100, amplitudes: [0.01] });
    expect(isSilence(quiet)).toBe(false);
    expect(isSilence(quiet, 0.05)).toBe(true);
  });

  it('matches only digital silence at a threshold of zero', () => {
    expect(isSilence(Buffer.alloc(3200), 0)).toBe(true);
    expect(isSilence(pcmOf(0, 0, 1, 0), 0)).toBe(false);
  });
});
