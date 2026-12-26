import { describe, expect, it } from 'vitest';
import { AUDIO_FRAME_BYTES } from '../core/types.ts';
import { Framer } from './framer.ts';
import { joinFrames, rampPcm } from './test-helpers.ts';

describe('Framer', () => {
  it('returns a chunk of exactly one frame as that frame, at offset 0', () => {
    const pcm = rampPcm(1600);
    const frames = new Framer().push(pcm);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.offsetMs).toBe(0);
    expect(frames[0]!.pcm.equals(pcm)).toBe(true);
  });

  it('holds small chunks back until they add up to a frame, and carries the remainder', () => {
    const framer = new Framer();
    const pcm = rampPcm(2000);
    expect(framer.push(pcm.subarray(0, 1000))).toEqual([]);
    expect(framer.push(pcm.subarray(1000, 2000))).toEqual([]);
    expect(framer.push(pcm.subarray(2000, 3000))).toEqual([]);
    const frames = framer.push(pcm.subarray(3000, 4000));
    expect(frames).toHaveLength(1);
    expect(frames[0]!.pcm.equals(pcm.subarray(0, 3200))).toBe(true);
    // The 800 bytes left over open the next frame.
    const next = framer.push(pcm.subarray(0, 2400));
    expect(next).toHaveLength(1);
    expect(next[0]!.offsetMs).toBe(100);
    expect(next[0]!.pcm.subarray(0, 800).equals(pcm.subarray(3200, 4000))).toBe(true);
    expect(next[0]!.pcm.subarray(800).equals(pcm.subarray(0, 2400))).toBe(true);
  });

  it('cuts a large chunk into several frames whose offsets advance by 100 ms', () => {
    const pcm = rampPcm(1600 * 3 + 5);
    const framer = new Framer();
    const frames = framer.push(pcm);
    expect(frames.map((frame) => frame.offsetMs)).toEqual([0, 100, 200]);
    expect(frames.every((frame) => frame.pcm.length === AUDIO_FRAME_BYTES)).toBe(true);
    expect(joinFrames(frames).equals(pcm.subarray(0, 9600))).toBe(true);
  });

  it('reassembles samples that arrive split across odd-sized chunks', () => {
    const pcm = rampPcm(1600 * 4);
    const framer = new Framer();
    const frames = [];
    // 1, 3, 5, ... bytes: every chunk boundary but the first falls in the middle of a sample.
    for (let at = 0, size = 1; at < pcm.length; at += size, size += 2) {
      frames.push(...framer.push(pcm.subarray(at, Math.min(pcm.length, at + size))));
    }
    expect(frames.map((frame) => frame.offsetMs)).toEqual([0, 100, 200, 300]);
    expect(joinFrames(frames).equals(pcm)).toBe(true);
    expect(framer.flush()).toBeNull();
  });

  it('accepts single bytes', () => {
    const pcm = rampPcm(1600);
    const framer = new Framer();
    const frames = [];
    for (let at = 0; at < pcm.length; at += 1) frames.push(...framer.push(pcm.subarray(at, at + 1)));
    expect(frames).toHaveLength(1);
    expect(frames[0]!.pcm.equals(pcm)).toBe(true);
  });

  it('ignores an empty chunk', () => {
    const framer = new Framer();
    expect(framer.push(Buffer.alloc(0))).toEqual([]);
    expect(framer.flush()).toBeNull();
  });

  it('pads the trailing partial frame with digital silence on flush', () => {
    const pcm = rampPcm(1600 + 10);
    const framer = new Framer();
    expect(framer.push(pcm)).toHaveLength(1);
    const last = framer.flush();
    expect(last).not.toBeNull();
    expect(last!.offsetMs).toBe(100);
    expect(last!.pcm).toHaveLength(AUDIO_FRAME_BYTES);
    expect(last!.pcm.subarray(0, 20).equals(pcm.subarray(3200))).toBe(true);
    expect(last!.pcm.subarray(20).every((byte) => byte === 0)).toBe(true);
  });

  it('returns null from flush when nothing is waiting', () => {
    const framer = new Framer();
    expect(framer.flush()).toBeNull();
    framer.push(rampPcm(1600));
    expect(framer.flush()).toBeNull();
  });

  it('drops a dangling half sample on flush instead of padding it into a click', () => {
    const lone = new Framer();
    lone.push(Buffer.from([0x7f]));
    expect(lone.flush()).toBeNull();

    const framer = new Framer();
    framer.push(Buffer.from([0x34, 0x12, 0x7f]));
    const last = framer.flush();
    expect(last!.pcm.readInt16LE(0)).toBe(0x1234);
    expect(last!.pcm.subarray(2).every((byte) => byte === 0)).toBe(true);
  });

  it('starts a fresh frame after flush and keeps counting offsets', () => {
    const framer = new Framer();
    framer.push(rampPcm(100));
    expect(framer.flush()!.offsetMs).toBe(0);
    // Nothing of the flushed frame, the dropped half sample included, leaks into the next one.
    framer.push(Buffer.from([0x01]));
    expect(framer.flush()).toBeNull();
    const pcm = rampPcm(1600, 500);
    const frames = framer.push(pcm);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.offsetMs).toBe(100);
    expect(frames[0]!.pcm.equals(pcm)).toBe(true);
  });

  it('gives every frame bytes of its own, so the caller may reuse its buffer', () => {
    const framer = new Framer();
    const buffer = rampPcm(1600 + 800);
    const expected = Buffer.from(buffer);
    const first = framer.push(buffer)[0]!;
    buffer.fill(0xff);
    expect(first.pcm.equals(expected.subarray(0, 3200))).toBe(true);
    // The carried remainder was copied as well.
    const second = framer.push(Buffer.alloc(1600))[0]!;
    expect(second.pcm.subarray(0, 1600).equals(expected.subarray(3200))).toBe(true);
    // And frames do not share memory with each other.
    first.pcm.fill(0);
    expect(second.pcm.subarray(0, 1600).equals(expected.subarray(3200))).toBe(true);
  });
});
