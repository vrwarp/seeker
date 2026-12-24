import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { StdinSource } from './stdin.ts';
import { collect, hasContinuousOffsets, joinFrames, play, rampPcm } from './test-helpers.ts';

describe('StdinSource', () => {
  it('frames the PCM written to the stream, whatever the size of the writes', async () => {
    const pcm = rampPcm(1600 * 3);
    const stream = new PassThrough();
    const collecting = collect(new StdinSource(stream));
    // 1, 8, 15, ... bytes: writes end in the middle of samples.
    for (let at = 0, size = 1; at < pcm.length; at += size, size += 7) {
      stream.write(pcm.subarray(at, Math.min(pcm.length, at + size)));
    }
    stream.end();
    const frames = await collecting;
    expect(frames).toHaveLength(3);
    expect(hasContinuousOffsets(frames)).toBe(true);
    expect(joinFrames(frames).equals(pcm)).toBe(true);
  });

  it('pads the last frame with silence when the stream ends inside one', async () => {
    const pcm = rampPcm(1600 + 400);
    const stream = new PassThrough();
    stream.end(pcm);
    const frames = await collect(new StdinSource(stream));
    expect(frames).toHaveLength(2);
    expect(frames[1]!.pcm.subarray(0, 800).equals(pcm.subarray(3200))).toBe(true);
    expect(frames[1]!.pcm.subarray(800).every((byte) => byte === 0)).toBe(true);
  });

  it('hands frames over as they come in, without waiting for the end of the stream', async () => {
    const stream = new PassThrough();
    const iterator = new StdinSource(stream).frames()[Symbol.asyncIterator]();
    stream.write(rampPcm(1600));
    expect((await iterator.next()).value?.offsetMs).toBe(0);
    stream.write(rampPcm(1600 * 2));
    expect((await iterator.next()).value?.offsetMs).toBe(100);
    expect((await iterator.next()).value?.offsetMs).toBe(200);
    stream.end();
    expect((await iterator.next()).done).toBe(true);
  });

  it('yields nothing for a stream that ends without data', async () => {
    const stream = new PassThrough();
    stream.end();
    expect(await collect(new StdinSource(stream))).toEqual([]);
  });

  it('ends promptly when stopped while it waits for data', async () => {
    const stream = new PassThrough();
    const source = new StdinSource(stream);
    const playback = play(source);
    stream.write(rampPcm(1600));
    await expect.poll(() => playback.frames.length).toBe(1);
    // The writer has gone quiet and the source is waiting for it.
    await source.stop();
    await playback.finished;
    expect(playback.error).toBeUndefined();
    expect(playback.frames).toHaveLength(1);
    expect(stream.destroyed).toBe(true);
  });

  it('does not hand over frames that were waiting when it was stopped', async () => {
    const stream = new PassThrough();
    const source = new StdinSource(stream);
    const iterator = source.frames()[Symbol.asyncIterator]();
    stream.write(rampPcm(1600 * 5));
    expect((await iterator.next()).value?.offsetMs).toBe(0);
    await source.stop();
    expect(await iterator.next()).toEqual({ done: true, value: undefined });
  });

  it('yields nothing when stopped before it starts, and may be stopped again', async () => {
    const stream = new PassThrough();
    const source = new StdinSource(stream);
    stream.write(rampPcm(1600));
    await source.stop();
    expect(await collect(source)).toEqual([]);
    await expect(source.stop()).resolves.toBeUndefined();
  });

  it('fails when the stream fails', async () => {
    const stream = new PassThrough();
    const collecting = collect(new StdinSource(stream));
    stream.write(rampPcm(1600));
    stream.destroy(new Error('the pipe broke'));
    await expect(collecting).rejects.toThrow('the pipe broke');
  });

  it('refuses a terminal: nobody types PCM', async () => {
    const terminal = Object.assign(new PassThrough(), { isTTY: true });
    await expect(collect(new StdinSource(terminal))).rejects.toThrow(/Standard input is a terminal/);
  });

  it('refuses a stream that delivers text', async () => {
    const stream = new PassThrough();
    stream.setEncoding('utf8');
    stream.end('not audio');
    await expect(collect(new StdinSource(stream))).rejects.toThrow(/needs a binary stream/);
  });

  it('can be consumed only once', async () => {
    const stream = new PassThrough();
    stream.end();
    const source = new StdinSource(stream);
    await collect(source);
    expect(() => source.frames()).toThrow(/only be consumed once/);
  });

  it('reads standard input unless given another stream', () => {
    const source = new StdinSource();
    expect(source.id).toBe('stdin');
    expect(source.describe()).toBe('raw PCM on standard input');
    expect(new StdinSource(new PassThrough()).describe()).toBe('raw PCM from a stream');
  });
});
