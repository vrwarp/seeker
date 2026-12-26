/**
 * Converts PCM that is not yet in Seeker's internal format (16 kHz, 16-bit, mono) without an external tool.
 *
 * Recordings arrive at 44.1 or 48 kHz in stereo, and converting them in process keeps WAV and raw PCM replays
 * free of an ffmpeg dependency.
 *
 * The resampler interpolates linearly between neighbouring samples and has no low-pass filter. That is adequate
 * for speech going into a speech model: from a 44.1 or 48 kHz source the speech band comes through within a
 * fraction of a decibel. It is not a mastering-grade converter: when downsampling, whatever the source holds
 * above the new Nyquist frequency (8 kHz at 16 kHz) folds back into the band almost undiminished. Speech has
 * little energy up there; cymbals have a lot. Anything that needs better goes through ffmpeg (`FfmpegSource`),
 * whose resampler filters properly.
 */

import { AUDIO_BYTES_PER_SAMPLE, AUDIO_SAMPLE_RATE } from '../core/types.ts';

/** Decodes 16-bit little-endian PCM bytes into samples. A trailing half sample is dropped. */
export function pcmToSamples(pcm: Buffer): Int16Array {
  const samples = new Int16Array(Math.floor(pcm.length / AUDIO_BYTES_PER_SAMPLE));
  for (let i = 0; i < samples.length; i += 1) samples[i] = pcm.readInt16LE(i * AUDIO_BYTES_PER_SAMPLE);
  return samples;
}

/** Encodes samples as 16-bit little-endian PCM bytes. */
export function samplesToPcm(samples: Int16Array): Buffer {
  const pcm = Buffer.allocUnsafe(samples.length * AUDIO_BYTES_PER_SAMPLE);
  for (let i = 0; i < samples.length; i += 1) pcm.writeInt16LE(samples[i]!, i * AUDIO_BYTES_PER_SAMPLE);
  return pcm;
}

/**
 * Averages interleaved channels into one. Mono input is returned as it is, not copied. A trailing incomplete
 * sample frame is dropped; callers that stream carry it into the next chunk themselves.
 */
export function downmixToMono(samples: Int16Array, channels: number): Int16Array {
  if (!Number.isInteger(channels) || channels < 1) {
    throw new RangeError(`channels must be a positive integer, got ${channels}`);
  }
  if (channels === 1) return samples;
  const mono = new Int16Array(Math.floor(samples.length / channels));
  let at = 0;
  for (let frame = 0; frame < mono.length; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1) sum += samples[at++]!;
    mono[frame] = Math.round(sum / channels);
  }
  return mono;
}

/**
 * Streaming sample-rate converter for mono samples, by linear interpolation (see the note at the top of this
 * file for what that is good for).
 *
 * It remembers where it stopped, so the chunk sizes never show in the result: split the input anywhere and the
 * outputs concatenate to exactly the samples a single call would produce.
 */
export class LinearResampler {
  readonly #from: number;
  readonly #to: number;
  // Where the next output sample sits in the input. `#index` counts whole input samples from the start of the
  // next chunk, -1 being the last sample of the previous one, and `#phase / #to` is the fraction past it. The
  // fraction is kept as an integer numerator: a floating-point position would round differently depending on
  // where the chunks were cut.
  #index = 0;
  #phase = 0;
  #last = 0;

  /** `fromRate` and `toRate` are whole numbers of samples per second: 8000, 22050, 44100, 48000 and so on. */
  constructor(fromRate: number, toRate: number = AUDIO_SAMPLE_RATE) {
    for (const rate of [fromRate, toRate]) {
      if (!Number.isInteger(rate) || rate < 1) {
        throw new RangeError(`sample rate must be a positive integer, got ${rate}`);
      }
    }
    this.#from = fromRate;
    this.#to = toRate;
  }

  /** Converts the next chunk and returns every output sample that can be computed from the input so far. */
  process(input: Int16Array): Int16Array {
    const from = this.#from;
    const to = this.#to;
    const output = new Int16Array(Math.ceil(((input.length + 1) * to) / from) + 1);
    let count = 0;
    let index = this.#index;
    let phase = this.#phase;
    for (;;) {
      if (phase === 0) {
        // Exactly on an input sample, so no neighbour is needed. `index` is never negative here: a chunk is
        // only left with a zero phase once the position has moved past its end.
        if (index >= input.length) break;
        output[count] = input[index]!;
      } else {
        if (index + 1 >= input.length) break;
        const left = index < 0 ? this.#last : input[index]!;
        const right = input[index + 1]!;
        output[count] = Math.round((left * (to - phase) + right * phase) / to);
      }
      count += 1;
      phase += from;
      index += Math.floor(phase / to);
      phase %= to;
    }
    if (input.length > 0) this.#last = input[input.length - 1]!;
    this.#index = index - input.length;
    this.#phase = phase;
    return output.subarray(0, count);
  }

  /**
   * Ends the stream: returns the last few output samples and resets for a new stream. In total a stream of `n`
   * samples yields `ceil(n * toRate / fromRate)`, so its duration is kept to within one sample.
   */
  flush(): Int16Array {
    // What is still owed lies between the final input sample and the end of the stream. There is nothing after
    // it to interpolate towards, so the final sample is held.
    const tail: number[] = [];
    let index = this.#index;
    let phase = this.#phase;
    while (index < 0) {
      tail.push(this.#last);
      phase += this.#from;
      index += Math.floor(phase / this.#to);
      phase %= this.#to;
    }
    this.#index = 0;
    this.#phase = 0;
    this.#last = 0;
    return Int16Array.from(tail);
  }
}

/** How a stream of 16-bit little-endian PCM is laid out. */
export interface PcmFormat {
  /** Samples per second, per channel. */
  sampleRate: number;
  /** Interleaved channels: 1 for mono, 2 for stereo. */
  channels: number;
}

/** Whether PCM in `format` is already what Seeker uses internally and needs no conversion. */
export function isInternalFormat(format: PcmFormat): boolean {
  return format.sampleRate === AUDIO_SAMPLE_RATE && format.channels === 1;
}

/**
 * Streaming conversion of 16-bit PCM bytes in any sample rate and channel count to the internal format.
 * Chunks may be cut anywhere, even inside a sample.
 */
export class PcmConverter {
  readonly #channels: number;
  readonly #blockBytes: number;
  readonly #resampler: LinearResampler | null;
  #carry: Buffer = Buffer.alloc(0);

  constructor(format: PcmFormat) {
    if (!Number.isInteger(format.channels) || format.channels < 1) {
      throw new RangeError(`channels must be a positive integer, got ${format.channels}`);
    }
    this.#channels = format.channels;
    this.#blockBytes = format.channels * AUDIO_BYTES_PER_SAMPLE;
    this.#resampler = format.sampleRate === AUDIO_SAMPLE_RATE ? null : new LinearResampler(format.sampleRate);
  }

  /** Converts the next chunk. Bytes of an incomplete sample frame wait for the chunk that completes it. */
  push(chunk: Buffer): Buffer {
    const data = this.#carry.length > 0 ? Buffer.concat([this.#carry, chunk]) : chunk;
    const whole = data.length - (data.length % this.#blockBytes);
    // Copied, not sliced: the caller is free to reuse its buffer for the next read.
    this.#carry = Buffer.from(data.subarray(whole));
    const mono = downmixToMono(pcmToSamples(data.subarray(0, whole)), this.#channels);
    return samplesToPcm(this.#resampler ? this.#resampler.process(mono) : mono);
  }

  /** Ends the stream: returns the last converted bytes and resets. An incomplete sample frame is dropped. */
  flush(): Buffer {
    this.#carry = Buffer.alloc(0);
    return this.#resampler ? samplesToPcm(this.#resampler.flush()) : Buffer.alloc(0);
  }
}

/** Converts a whole buffer of 16-bit PCM to the internal format in one go. */
export function convertPcm(pcm: Buffer, format: PcmFormat): Buffer {
  const converter = new PcmConverter(format);
  return Buffer.concat([converter.push(pcm), converter.flush()]);
}
