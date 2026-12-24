/**
 * How loud a piece of audio is.
 *
 * The console shows a level meter so the operator can see that Seeker hears the room, and a feed that has gone
 * quiet (a muted channel, an unplugged cable) is the first thing to rule out when the slides stop following.
 */

import { AUDIO_BYTES_PER_SAMPLE } from '../core/types.ts';

/** The largest magnitude a 16-bit sample can have; levels are fractions of it. */
const FULL_SCALE = 32768;

/** Loudness of a piece of audio, both values from 0 (digital silence) to 1 (full scale). */
export interface AudioLevel {
  /** Root mean square: the average energy, which is what a level meter shows. */
  rms: number;
  /** The single loudest sample: 1 means the signal touches the limit and is probably clipping. */
  peak: number;
}

/**
 * RMS level under which audio counts as silence: about -60 dBFS. A live microphone in a quiet room sits above
 * it; a muted channel, an unplugged input and the keepalive filler sit below.
 */
export const DEFAULT_SILENCE_THRESHOLD = 0.001;

/** Measures internal-format PCM. A trailing half sample is ignored; an empty buffer measures as silence. */
export function measureLevel(pcm: Buffer): AudioLevel {
  const samples = Math.floor(pcm.length / AUDIO_BYTES_PER_SAMPLE);
  if (samples === 0) return { rms: 0, peak: 0 };
  let sumOfSquares = 0;
  let peak = 0;
  for (let i = 0; i < samples; i += 1) {
    const sample = pcm.readInt16LE(i * AUDIO_BYTES_PER_SAMPLE);
    sumOfSquares += sample * sample;
    const magnitude = Math.abs(sample);
    if (magnitude > peak) peak = magnitude;
  }
  return { rms: Math.sqrt(sumOfSquares / samples) / FULL_SCALE, peak: peak / FULL_SCALE };
}

/**
 * Whether the audio carries no usable signal: its RMS level is at or under `threshold`. A threshold of 0
 * matches digital silence only, which is how the keepalive filler can be told from a quiet room.
 */
export function isSilence(pcm: Buffer, threshold = DEFAULT_SILENCE_THRESHOLD): boolean {
  return measureLevel(pcm).rms <= threshold;
}
