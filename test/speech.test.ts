import { execFileSync } from 'node:child_process';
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
