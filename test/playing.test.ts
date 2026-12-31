import { describe, expect, it } from 'vitest';
import { AUDIO_FRAME_BYTES } from '../src/core/types.ts';
import { countsOf, fastClock, loadFixture, Played, regap, timed } from './live/playing.ts';
import type { Speech } from './live/speech.ts';

/** Two "lines" of a constant sample each, with silence around them: 400 ms of 7 and 600 ms of 9. */
function twoLines(): Speech {
  const samples = (ms: number, value: number) => {
    const out = Buffer.alloc(ms * 32);
    for (let at = 0; at < out.length; at += 2) out.writeInt16LE(value, at);
    return out;
  };
  return {
    pcm: Buffer.concat([samples(200, 0), samples(400, 7), samples(300, 0), samples(600, 9), samples(100, 0)]),
    lines: [
      { text: 'first', startMs: 200, endMs: 600 },
      { text: 'second', startMs: 900, endMs: 1500 },
    ],
  };
}

const at = (speech: Speech, ms: number) => speech.pcm.readInt16LE(ms * 32);

describe('putting a recording together again', () => {
  it('keeps each line whole and says when it is spoken now', () => {
    const swapped = regap(twoLines(), [1, 0], 250, 100);
    expect(swapped.lines).toEqual([
      { text: 'second', startMs: 100, endMs: 700 },
      { text: 'first', startMs: 950, endMs: 1350 },
    ]);
    expect(swapped.pcm.length).toBe((100 + 600 + 250 + 400 + 250) * 32);
    expect([at(swapped, 50), at(swapped, 100), at(swapped, 699), at(swapped, 700)]).toEqual([0, 9, 9, 0]);
    expect([at(swapped, 949), at(swapped, 950), at(swapped, 1349), at(swapped, 1350)]).toEqual([0, 7, 7, 0]);
  });

  it('leaves out a line that is not there', () => {
    expect(regap(twoLines(), [0, 5], 100, 0).lines).toEqual([{ text: 'first', startMs: 0, endMs: 400 }]);
  });
});

describe('playing audio at the pace of a clock', () => {
  it('plays every whole frame in order, then silence, and knows how far it has got', async () => {
    const pcm = Buffer.alloc(AUDIO_FRAME_BYTES * 5 + 100, 1);
    const played = new Played({ label: 'five frames', pcm, tailMs: 300, clock: fastClock(50) });
    expect(played.describe()).toBe('five frames');
    expect(played.now()).toBe(0);
    const frames = [];
    for await (const frame of played.frames()) frames.push(frame);
    expect(frames.map((frame) => frame.offsetMs)).toEqual([0, 100, 200, 300, 400, 500, 600, 700]);
    expect(frames.every((frame) => frame.pcm.length === AUDIO_FRAME_BYTES)).toBe(true);
    expect(frames.map((frame) => frame.pcm[0])).toEqual([1, 1, 1, 1, 1, 0, 0, 0]);
    // The last frame went out at 700 ms of audio, on a clock fifty times faster than life, where a timer that
    // fires a third of a millisecond early is fifteen milliseconds out.
    expect(played.now()).toBeGreaterThanOrEqual(600);
    expect(played.now()).toBeLessThan(3000);
  });

  it('keeps to the clock: a second of audio takes a second of it', async () => {
    const clock = fastClock(100);
    const began = clock.now();
    const played = new Played({
      label: 'a second',
      pcm: Buffer.alloc(AUDIO_FRAME_BYTES * 10),
      tailMs: 0,
      clock,
    });
    for await (const _ of played.frames()) void _;
    // Ten frames: the last is due at 900 ms. Played all at once they would take next to none of it.
    expect(clock.now() - began).toBeGreaterThanOrEqual(750);
  });

  it('does not count a moment in which nothing ran as audio heard', async () => {
    const played = new Played({
      label: 'held up',
      pcm: Buffer.alloc(AUDIO_FRAME_BYTES * 4),
      tailMs: 0,
      clock: fastClock(100),
    });
    const positions: number[] = [];
    for await (const frame of played.frames()) {
      if (frame.offsetMs === 100) {
        // Hold the process up for 30 ms: three seconds on this clock.
        const until = performance.now() + 30;
        while (performance.now() < until);
      }
      positions.push(played.now());
    }
    // Two frames had gone out when it was held up: the position is the third frame's, not three seconds on.
    expect(positions[1]).toBeLessThanOrEqual(200);
    expect(Math.max(...positions)).toBeLessThanOrEqual(400);
  });

  it('keeps its clock from running on while nothing ran', async () => {
    const clock = fastClock(100);
    const played = new Played({
      label: 'held up',
      pcm: Buffer.alloc(AUDIO_FRAME_BYTES * 5),
      tailMs: 0,
      clock,
    });
    const began = clock.now();
    const sentAt: number[] = [];
    for await (const frame of played.frames()) {
      sentAt.push(clock.now() - began);
      if (frame.offsetMs !== 100) continue;
      const until = performance.now() + 30;
      while (performance.now() < until);
    }
    // Every frame goes out in its turn, and nobody's clock is three seconds on.
    for (const [frame, at] of sentAt.entries()) {
      expect(at).toBeGreaterThanOrEqual(frame * 100 - 1);
      expect(at).toBeLessThanOrEqual((frame + 1) * 100 + 50);
    }
  });

  it('waits for a stand-in that answers every frame', async () => {
    let answered = 0;
    const played = new Played({
      label: 'answered',
      pcm: Buffer.alloc(AUDIO_FRAME_BYTES * 6),
      tailMs: 0,
      clock: fastClock(100),
      answered: () => answered,
    });
    const ahead: number[] = [];
    let sent = 0;
    for await (const _ of played.frames()) {
      sent += 1;
      ahead.push(sent - answered);
      setTimeout(() => {
        answered += 1;
      }, 10);
    }
    expect(sent).toBe(6);
    expect(Math.max(...ahead)).toBeLessThanOrEqual(2);
  });

  it('stops when told to', async () => {
    const played = new Played({
      label: 'long',
      pcm: Buffer.alloc(AUDIO_FRAME_BYTES * 1000),
      clock: fastClock(50),
    });
    let count = 0;
    for await (const _ of played.frames()) {
      count += 1;
      if (count === 3) await played.stop();
    }
    expect(count).toBe(3);
  });
});

describe('the small things the reports are made of', () => {
  it('finds no recording where there is none', async () => {
    expect(await loadFixture('no-such-recording')).toBeNull();
    expect((await loadFixture('reader'))?.lines).toHaveLength(4);
  });

  it('counts kinds in alphabetical order and lists words with their times', () => {
    expect(countsOf({ 'output.audio.append': 3, function_call: 1 })).toBe(
      'function_call 1, output.audio.append 3',
    );
    expect(countsOf({})).toBe('(none)');
    expect(
      timed([
        { atMs: 1440, text: ' Amazing' },
        { atMs: 1700, text: ' grace' },
      ]),
    ).toBe('1.4 Amazing | 1.7 grace');
    expect(timed([])).toBe('(nothing)');
  });
});
