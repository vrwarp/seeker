import { describe, expect, it } from 'vitest';
import {
  convertPcm,
  downmixToMono,
  isInternalFormat,
  LinearResampler,
  PcmConverter,
  pcmToSamples,
  samplesToPcm,
} from './resample.ts';
import { risingZeroCrossings, toneAmplitude, tonePcm } from './test-helpers.ts';

/** A small seeded generator, so that "random" inputs and chunk sizes are the same on every run. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function noise(samples: number, seed = 7): Int16Array {
  const random = seeded(seed);
  return Int16Array.from({ length: samples }, () => Math.round((random() * 2 - 1) * 30000));
}

/** Runs `input` through a fresh resampler in one call, flush included. */
function resample(input: Int16Array, from: number, to?: number): number[] {
  const resampler = new LinearResampler(from, to);
  return [...resampler.process(input), ...resampler.flush()];
}

describe('pcmToSamples and samplesToPcm', () => {
  it('decodes little-endian signed samples', () => {
    const pcm = Buffer.from([0x34, 0x12, 0xff, 0xff, 0x00, 0x80, 0xff, 0x7f]);
    expect([...pcmToSamples(pcm)]).toEqual([0x1234, -1, -32768, 32767]);
  });

  it('drops a trailing half sample', () => {
    expect([...pcmToSamples(Buffer.from([0x01, 0x00, 0x7f]))]).toEqual([1]);
    expect(pcmToSamples(Buffer.from([0x7f]))).toHaveLength(0);
  });

  it('encodes back to the same bytes', () => {
    const pcm = Buffer.from([0x34, 0x12, 0xff, 0xff, 0x00, 0x80, 0xff, 0x7f]);
    expect(samplesToPcm(pcmToSamples(pcm)).equals(pcm)).toBe(true);
    expect(samplesToPcm(new Int16Array(0))).toHaveLength(0);
  });
});

describe('downmixToMono', () => {
  it('averages the channels of each sample frame', () => {
    const stereo = Int16Array.from([100, 300, -1000, 1000, 32767, 32767, -32768, -32768]);
    expect([...downmixToMono(stereo, 2)]).toEqual([200, 0, 32767, -32768]);
  });

  it('rounds the average to the nearest sample', () => {
    expect([...downmixToMono(Int16Array.from([1, 2, 3, 4]), 2)]).toEqual([2, 4]);
    expect([...downmixToMono(Int16Array.from([1, 1, 2]), 3)]).toEqual([1]);
  });

  it('handles more than two channels', () => {
    const quad = Int16Array.from([4, 8, 12, 16, -4, -8, -12, -16]);
    expect([...downmixToMono(quad, 4)]).toEqual([10, -10]);
  });

  it('returns mono input as it is', () => {
    const mono = Int16Array.from([1, 2, 3]);
    expect(downmixToMono(mono, 1)).toBe(mono);
  });

  it('drops an incomplete trailing sample frame', () => {
    expect([...downmixToMono(Int16Array.from([10, 20, 30]), 2)]).toEqual([15]);
  });

  it('rejects a channel count that is not a positive integer', () => {
    for (const channels of [0, -1, 1.5, Number.NaN]) {
      expect(() => downmixToMono(new Int16Array(4), channels)).toThrow(RangeError);
    }
  });
});

describe('LinearResampler', () => {
  it('passes samples through unchanged when the rates are equal', () => {
    const input = noise(1000);
    expect(resample(input, 16000, 16000)).toEqual([...input]);
    // Nothing is held back either: every sample is out before the flush.
    expect([...new LinearResampler(16000, 16000).process(input)]).toEqual([...input]);
  });

  it('picks every third sample from 48 kHz and every second from 32 kHz', () => {
    const input = Int16Array.from({ length: 12 }, (_, index) => index * 10);
    expect(resample(input, 48000)).toEqual([0, 30, 60, 90]);
    expect(resample(input, 32000)).toEqual([0, 20, 40, 60, 80, 100]);
  });

  it('interpolates between neighbours when the position falls between two samples', () => {
    // 24 kHz to 16 kHz: positions 0, 1.5, 3, 4.5.
    expect(resample(Int16Array.from([0, 10, 20, 30, 40, 50]), 24000)).toEqual([0, 15, 30, 45]);
    // 44.1 kHz to 16 kHz: the second output sits 2.75625 samples in, between 200 and 300.
    expect(resample(Int16Array.from([0, 100, 200, 300, 400, 500]), 44100)).toEqual([0, 276, 500]);
  });

  it('doubles 8 kHz with midpoints and holds the last sample at the end', () => {
    expect(resample(Int16Array.from([0, 100, 200]), 8000)).toEqual([0, 50, 100, 150, 200, 200]);
  });

  it('converts between any two rates, not only down to 16 kHz', () => {
    expect(resample(Int16Array.from([0, 30, 60]), 16000, 48000)).toEqual([0, 10, 20, 30, 40, 50, 60, 60, 60]);
  });

  it('keeps the duration: n samples become ceil(n * to / from)', () => {
    for (const from of [8000, 11025, 12000, 22050, 24000, 32000, 44100, 48000, 88200, 96000]) {
      for (const samples of [0, 1, 2, 441, 1000, 44100]) {
        const output = resample(new Int16Array(samples), from);
        expect(output, `${samples} samples at ${from} Hz`).toHaveLength(Math.ceil((samples * 16000) / from));
      }
    }
  });

  it('gives the same samples however the input is cut into chunks', () => {
    const random = seeded(42);
    for (const from of [8000, 11025, 16000, 22050, 24000, 32000, 44100, 48000, 96000]) {
      const input = noise(5000, from);
      const oneShot = resample(input, from);
      const resampler = new LinearResampler(from);
      const chunked: number[] = [];
      for (let at = 0; at < input.length; ) {
        // Sizes from 0 to 99 samples: empty chunks and single samples included.
        const size = Math.floor(random() * 100);
        chunked.push(...resampler.process(input.subarray(at, at + size)));
        at += size;
      }
      chunked.push(...resampler.flush());
      expect(chunked, `from ${from} Hz`).toEqual(oneShot);
    }
  });

  it('gives the same samples when fed one sample at a time', () => {
    const input = noise(500);
    const resampler = new LinearResampler(44100);
    const chunked: number[] = [];
    for (let at = 0; at < input.length; at += 1)
      chunked.push(...resampler.process(input.subarray(at, at + 1)));
    chunked.push(...resampler.flush());
    expect(chunked).toEqual(resample(input, 44100));
  });

  it('keeps a 440 Hz tone at 440 Hz and at its level', () => {
    for (const from of [8000, 22050, 44100, 48000]) {
      const input = pcmToSamples(tonePcm({ frequency: 440, durationMs: 1000, sampleRate: from }));
      const output = samplesToPcm(Int16Array.from(resample(input, from)));
      expect(output, `from ${from} Hz`).toHaveLength(32000);
      expect(Math.abs(risingZeroCrossings(output) - 440), `from ${from} Hz`).toBeLessThanOrEqual(1);
      expect(toneAmplitude(output, 440), `from ${from} Hz`).toBeCloseTo(0.5, 1);
    }
  });

  it('never overshoots the samples it interpolates between', () => {
    const input = Int16Array.from([32767, -32768, 32767, -32768, 32767]);
    for (const value of resample(input, 11025)) {
      expect(value).toBeGreaterThanOrEqual(-32768);
      expect(value).toBeLessThanOrEqual(32767);
    }
    expect(
      resample(
        Int16Array.from({ length: 100 }, () => 1234),
        44100,
      ).every((v) => v === 1234),
    ).toBe(true);
  });

  it('starts a new stream after flush', () => {
    const resampler = new LinearResampler(44100);
    resampler.process(noise(777));
    resampler.flush();
    const input = noise(300, 3);
    expect([...resampler.process(input), ...resampler.flush()]).toEqual(resample(input, 44100));
    // A flush with nothing in between returns nothing.
    expect(resampler.flush()).toHaveLength(0);
  });

  it('rejects rates that are not positive integers', () => {
    for (const rate of [0, -8000, 44100.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new LinearResampler(rate)).toThrow(RangeError);
      expect(() => new LinearResampler(48000, rate)).toThrow(RangeError);
    }
  });
});

describe('PcmConverter', () => {
  it('leaves internal-format audio as it is, however it is chunked', () => {
    const pcm = samplesToPcm(noise(2000));
    const converter = new PcmConverter({ sampleRate: 16000, channels: 1 });
    const parts = [];
    for (let at = 0; at < pcm.length; at += 333) parts.push(converter.push(pcm.subarray(at, at + 333)));
    parts.push(converter.flush());
    expect(Buffer.concat(parts).equals(pcm)).toBe(true);
  });

  it('converts stereo 44.1 kHz bytes the same in odd-sized chunks as in one go', () => {
    const pcm = tonePcm({ frequency: 440, durationMs: 500, sampleRate: 44100, amplitudes: [0.6, 0.2] });
    const oneShot = convertPcm(pcm, { sampleRate: 44100, channels: 2 });
    const converter = new PcmConverter({ sampleRate: 44100, channels: 2 });
    const parts = [];
    // 1, 4, 7, ... bytes: chunks end inside samples and inside stereo pairs.
    for (let at = 0, size = 1; at < pcm.length; at += size, size += 3) {
      parts.push(converter.push(pcm.subarray(at, Math.min(pcm.length, at + size))));
    }
    parts.push(converter.flush());
    expect(Buffer.concat(parts).equals(oneShot)).toBe(true);
    expect(oneShot).toHaveLength(16000);
  });

  it('mixes the channels down before resampling', () => {
    const pcm = tonePcm({ frequency: 440, durationMs: 1000, sampleRate: 48000, amplitudes: [0.6, 0.2] });
    const mono = convertPcm(pcm, { sampleRate: 48000, channels: 2 });
    expect(mono).toHaveLength(32000);
    expect(toneAmplitude(mono, 440)).toBeCloseTo(0.4, 2);
  });

  it('does not let the caller reuse of its buffer disturb carried bytes', () => {
    const pcm = tonePcm({ frequency: 440, durationMs: 100, sampleRate: 22050, amplitudes: [0.5, 0.5] });
    const expected = convertPcm(pcm, { sampleRate: 22050, channels: 2 });
    const converter = new PcmConverter({ sampleRate: 22050, channels: 2 });
    const parts = [];
    const scratch = Buffer.alloc(501);
    for (let at = 0; at < pcm.length; at += scratch.length) {
      const length = pcm.copy(scratch, 0, at, at + scratch.length);
      parts.push(converter.push(scratch.subarray(0, length)));
      scratch.fill(0xee);
    }
    parts.push(converter.flush());
    expect(Buffer.concat(parts).equals(expected)).toBe(true);
  });

  it('drops an incomplete sample frame at the end', () => {
    const converter = new PcmConverter({ sampleRate: 16000, channels: 2 });
    // One whole stereo frame, then three bytes of the next.
    const head = converter.push(Buffer.from([0x10, 0x00, 0x30, 0x00, 0x01, 0x02, 0x03]));
    expect([...pcmToSamples(head)]).toEqual([0x20]);
    expect(converter.flush()).toHaveLength(0);
    // And the dropped bytes do not shift the next stream.
    expect([...pcmToSamples(converter.push(Buffer.from([0x02, 0x00, 0x04, 0x00])))]).toEqual([3]);
  });

  it('rejects a format it cannot read', () => {
    expect(() => new PcmConverter({ sampleRate: 16000, channels: 0 })).toThrow(RangeError);
    expect(() => new PcmConverter({ sampleRate: 0, channels: 1 })).toThrow(RangeError);
    expect(() => new PcmConverter({ sampleRate: 44100.5, channels: 2 })).toThrow(RangeError);
  });
});

describe('isInternalFormat', () => {
  it('is true only for 16 kHz mono', () => {
    expect(isInternalFormat({ sampleRate: 16000, channels: 1 })).toBe(true);
    expect(isInternalFormat({ sampleRate: 16000, channels: 2 })).toBe(false);
    expect(isInternalFormat({ sampleRate: 44100, channels: 1 })).toBe(false);
  });
});
