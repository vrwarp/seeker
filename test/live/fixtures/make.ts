/**
 * Regenerates `reader.wav` and `reader.json`, the recording the live listening test plays. Needs an ffmpeg with
 * the `flite` speech filter:
 *
 *   node test/live/fixtures/make.ts
 *
 * The text is the first two verses of Amazing Grace (1779), one line of the test's item per slide.
 */

import { writeFile } from 'node:fs/promises';
import { synthesize } from '../speech.ts';

const lines = [
  'Amazing grace, how sweet the sound, that saved a wretch like me',
  'I once was lost, but now am found, was blind, but now I see',
  'Twas grace that taught my heart to fear, and grace my fears relieved',
  'How precious did that grace appear, the hour I first believed',
];

const speech = await synthesize(lines, { gapMs: 2500, leadMs: 1000 });
if (!speech) throw new Error('This ffmpeg cannot speak: it has no flite filter.');

const header = Buffer.alloc(44);
header.write('RIFF', 0, 'latin1');
header.writeUInt32LE(36 + speech.pcm.length, 4);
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
header.writeUInt32LE(speech.pcm.length, 40);

await writeFile(new URL('./reader.wav', import.meta.url), Buffer.concat([header, speech.pcm]));
await writeFile(
  new URL('./reader.json', import.meta.url),
  `${JSON.stringify({ voice: 'flite slt (CMU)', sampleRate: 16_000, lines: speech.lines }, null, 2)}\n`,
);
console.log(`${(speech.pcm.length / 32_000).toFixed(1)} s of speech, ${lines.length} lines`);
