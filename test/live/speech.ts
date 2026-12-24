/**
 * A reader for the live tests: turns lines of text into the PCM Seeker sends, with ffmpeg's `flite` speech
 * filter, so the listening test needs no recording and knows exactly when each line was spoken.
 *
 * ffmpeg builds without `flite` exist; then `synthesize` returns null and the caller falls back to a recording.
 */

import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUDIO_BYTES_PER_SAMPLE, AUDIO_SAMPLE_RATE } from '../../src/core/types.ts';

export interface SpokenLine {
  text: string;
  /** When the line starts and ends, milliseconds from the start of the audio. */
  startMs: number;
  endMs: number;
  /** The slide whose words this is, from 1, where the lines are not simply one slide after another. */
  slide?: number;
}

export interface Speech {
  /** 16 kHz, 16-bit, mono. */
  pcm: Buffer;
  lines: SpokenLine[];
}

const BYTES_PER_MS = (AUDIO_SAMPLE_RATE * AUDIO_BYTES_PER_SAMPLE) / 1000;

function run(args: string[]): Promise<Buffer | null> {
  return new Promise((resolve) => {
    execFile('ffmpeg', args, { encoding: 'buffer', maxBuffer: 64 << 20 }, (error, stdout) =>
      resolve(error || stdout.length === 0 ? null : stdout),
    );
  });
}

/**
 * Speak each line, with `gapMs` of silence after it. Null when this ffmpeg cannot speak.
 *
 * @param voice a flite voice: slt (the default here), kal, kal16, awb, rms
 */
export async function synthesize(
  lines: readonly string[],
  options: { gapMs?: number; leadMs?: number; voice?: string } = {},
): Promise<Speech | null> {
  const gapMs = options.gapMs ?? 1500;
  const dir = await mkdtemp(join(tmpdir(), 'seeker-speech-'));
  try {
    const parts: Buffer[] = [Buffer.alloc(Math.round((options.leadMs ?? 1000) * BYTES_PER_MS))];
    const spoken: SpokenLine[] = [];
    let at = options.leadMs ?? 1000;
    for (const [number, text] of lines.entries()) {
      // The text goes in by file: a filter argument would need its commas and quotes escaped.
      const textFile = join(dir, `line-${number}.txt`);
      await writeFile(textFile, text);
      const pcm = await run([
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        `flite=textfile=${textFile}:voice=${options.voice ?? 'slt'}`,
        '-ar',
        String(AUDIO_SAMPLE_RATE),
        '-ac',
        '1',
        '-f',
        's16le',
        '-',
      ]);
      if (!pcm) return null;
      const even = pcm.subarray(0, pcm.length - (pcm.length % AUDIO_BYTES_PER_SAMPLE));
      const ms = even.length / BYTES_PER_MS;
      spoken.push({ text, startMs: Math.round(at), endMs: Math.round(at + ms) });
      parts.push(even, Buffer.alloc(Math.round(gapMs * BYTES_PER_MS)));
      at += ms + gapMs;
    }
    return { pcm: Buffer.concat(parts), lines: spoken };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
