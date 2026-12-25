import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { synthesize } from './live/speech.ts';

/** Whether this machine's ffmpeg has the `flite` speech filter the live tests read lyrics with. */
function canSpeak(): boolean {
  try {
    return execFileSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' }).includes(' flite ');
  } catch {
    return false;
  }
}

describe.skipIf(!canSpeak())('the reader used by the live tests', () => {
  it('speaks each line into 16 kHz mono PCM and says when each was spoken', async () => {
    const speech = await synthesize(['Amazing grace, how sweet the sound', 'that saved a wretch like me'], {
      gapMs: 500,
      leadMs: 200,
    });
    expect(speech).not.toBeNull();
    const { pcm, lines } = speech!;
    expect(lines.map((line) => line.text)).toEqual([
      'Amazing grace, how sweet the sound',
      'that saved a wretch like me',
    ]);
    const [first, second] = lines;
    expect(first!.startMs).toBe(200);
    // A spoken line of six words takes between one and six seconds.
    expect(first!.endMs - first!.startMs).toBeGreaterThan(1000);
    expect(first!.endMs - first!.startMs).toBeLessThan(6000);
    expect(second!.startMs).toBe(first!.endMs + 500);
    expect(pcm.length % 2).toBe(0);
    expect(Math.abs(pcm.length / 32 - (second!.endMs + 500))).toBeLessThan(5);

    // The lead and the gaps are silence, and the lines are not.
    const loudest = (fromMs: number, toMs: number): number => {
      let peak = 0;
      for (let at = Math.round(fromMs * 16) * 2; at < Math.round(toMs * 16) * 2; at += 2) {
        peak = Math.max(peak, Math.abs(pcm.readInt16LE(at)));
      }
      return peak;
    };
    expect(loudest(0, 200)).toBe(0);
    expect(loudest(first!.endMs, second!.startMs)).toBe(0);
    expect(loudest(first!.startMs, first!.endMs)).toBeGreaterThan(3000);
    expect(loudest(second!.startMs, second!.endMs)).toBeGreaterThan(3000);
  });
});

describe('the reader without a speaking ffmpeg', () => {
  it('returns null rather than failing, so the live test can fall back to a recording', async () => {
    const before = process.env['PATH'];
    process.env['PATH'] = '/nonexistent';
    try {
      expect(await synthesize(['anything'])).toBeNull();
    } finally {
      process.env['PATH'] = before;
    }
  });
});

describe.each([
  {
    name: 'reader',
    opens: [
      'Amazing grace',
      'I once was lost',
      'Twas grace that taught my heart to fear',
      'How precious did that',
    ],
    pauseMs: 2000,
  },
  {
    name: 'ask',
    opens: [
      'What is the weather in San Francisco',
      'And what is the weather in Boston',
      'Please show',
      'Now show',
    ],
    pauseMs: 500,
  },
])('the recording $name.wav that the live runs play', ({ name, opens, pauseMs }) => {
  it('is 16 kHz mono speech with silence between the lines, at the times its timings say', async () => {
    const wav = await readFile(new URL(`./live/fixtures/${name}.wav`, import.meta.url));
    const { lines } = JSON.parse(
      await readFile(new URL(`./live/fixtures/${name}.json`, import.meta.url), 'utf8'),
    ) as { lines: { text: string; startMs: number; endMs: number }[] };

    // The canonical header the live runs skip: PCM, one channel, 16 kHz, 16 bits, then the samples.
    expect(wav.toString('latin1', 0, 4)).toBe('RIFF');
    expect(wav.toString('latin1', 8, 16)).toBe('WAVEfmt ');
    expect([wav.readUInt16LE(20), wav.readUInt16LE(22), wav.readUInt32LE(24), wav.readUInt16LE(34)]).toEqual([
      1, 1, 16_000, 16,
    ]);
    expect(wav.toString('latin1', 36, 40)).toBe('data');
    const pcm = wav.subarray(44);
    expect(wav.readUInt32LE(40)).toBe(pcm.length);

    expect(lines).toHaveLength(opens.length);
    for (const [at, line] of lines.entries())
      expect(line.text.startsWith(opens[at] ?? '?'), line.text).toBe(true);
    const loudest = (fromMs: number, toMs: number): number => {
      let peak = 0;
      for (let at = Math.round(fromMs * 16) * 2; at < Math.round(toMs * 16) * 2; at += 2) {
        peak = Math.max(peak, Math.abs(pcm.readInt16LE(at)));
      }
      return peak;
    };
    let previousEnd = 0;
    for (const line of lines) {
      expect(line.startMs).toBeGreaterThan(previousEnd);
      expect(loudest(previousEnd, line.startMs), `before "${line.text}"`).toBe(0);
      expect(loudest(line.startMs, line.endMs), line.text).toBeGreaterThan(3000);
      previousEnd = line.endMs;
    }
    // It ends with the pause after the last line and nothing else.
    expect(pcm.length / 32).toBeGreaterThanOrEqual(previousEnd + pauseMs);
    expect(loudest(previousEnd, pcm.length / 32)).toBe(0);
  });
});
