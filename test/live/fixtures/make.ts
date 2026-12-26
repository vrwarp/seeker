/**
 * Regenerates the recordings the live runs play, with the times of their lines. Needs an ffmpeg with the `flite`
 * speech filter:
 *
 *   node test/live/fixtures/make.ts            both
 *   node test/live/fixtures/make.ts ask        one of them: reader, ask
 *
 * `reader`: the first two verses of Amazing Grace (1779), one line of the listening test's item per slide.
 * `ask`: four requests made outright, for the run that looks for a function call. The live run spaces them out.
 */

import { writeFile } from 'node:fs/promises';
import { synthesize } from '../speech.ts';

const RECORDINGS: Record<string, { lines: string[]; gapMs: number }> = {
  reader: {
    lines: [
      'Amazing grace, how sweet the sound, that saved a wretch like me',
      'I once was lost, but now am found, was blind, but now I see',
      'Twas grace that taught my heart to fear, and grace my fears relieved',
      'How precious did that grace appear, the hour I first believed',
    ],
    gapMs: 2500,
  },
  ask: {
    lines: [
      'What is the weather in San Francisco right now?',
      'And what is the weather in Boston?',
      'Please show slide two.',
      'Now show slide three.',
    ],
    gapMs: 500,
  },
};

function wav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

const asked = process.argv.slice(2);
for (const name of asked.length > 0 ? asked : Object.keys(RECORDINGS)) {
  const recording = RECORDINGS[name];
  if (!recording) throw new Error(`No recording called ${name}: ${Object.keys(RECORDINGS).join(', ')}`);
  const speech = await synthesize(recording.lines, { gapMs: recording.gapMs, leadMs: 1000 });
  if (!speech) throw new Error('This ffmpeg cannot speak: it has no flite filter.');
  await writeFile(new URL(`./${name}.wav`, import.meta.url), wav(speech.pcm));
  await writeFile(
    new URL(`./${name}.json`, import.meta.url),
    `${JSON.stringify({ voice: 'flite slt (CMU)', sampleRate: 16_000, lines: speech.lines }, null, 2)}\n`,
  );
  console.log(`${name}: ${(speech.pcm.length / 32_000).toFixed(1)} s, ${recording.lines.length} lines`);
}
