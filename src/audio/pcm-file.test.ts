import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { AUDIO_FRAME_BYTES, type AudioFrame } from '../core/types.ts';
import { isSilence } from './level.ts';
import { PcmFileSource, type PcmFileSourceOptions, wavKind } from './pcm-file.ts';
import {
  collect,
  hasContinuousOffsets,
  joinFrames,
  play,
  rampPcm,
  riffChunk,
  risingZeroCrossings,
  TestClock,
  toneAmplitude,
  tonePcm,
  useTempDir,
  type WavFixture,
  watch,
  wavFile,
} from './test-helpers.ts';

const temp = useTempDir();
let files = 0;

/** Writes `bytes` to a new temporary file with the given extension and returns its path. */
async function fileWith(bytes: Buffer, extension = '.pcm'): Promise<string> {
  files += 1;
  const path = temp.path(`fixture-${files}${extension}`);
  await writeFile(path, bytes);
  return path;
}

/** Plays `bytes` as fast as possible and returns the frames. */
async function framesOf(
  bytes: Buffer,
  extension = '.pcm',
  options: Partial<PcmFileSourceOptions> = {},
): Promise<AudioFrame[]> {
  const path = await fileWith(bytes, extension);
  return collect(new PcmFileSource({ path, pace: 'fast', ...options }));
}

const wavFrames = (data: Buffer, fixture: WavFixture = {}, options: Partial<PcmFileSourceOptions> = {}) =>
  framesOf(wavFile(data, fixture), '.wav', options);

describe('PcmFileSource with headerless PCM', () => {
  it('reads the file as 16 kHz mono and cuts it into frames', async () => {
    const pcm = rampPcm(1600 * 4);
    const frames = await framesOf(pcm);
    expect(frames).toHaveLength(4);
    expect(hasContinuousOffsets(frames)).toBe(true);
    expect(joinFrames(frames).equals(pcm)).toBe(true);
  });

  it('treats .raw like .pcm', async () => {
    const pcm = rampPcm(1600);
    expect(joinFrames(await framesOf(pcm, '.raw')).equals(pcm)).toBe(true);
  });

  it('pads the last frame with silence when the file is not a whole number of frames', async () => {
    const pcm = rampPcm(1600 * 2 + 800);
    const frames = await framesOf(pcm);
    expect(frames).toHaveLength(3);
    expect(hasContinuousOffsets(frames)).toBe(true);
    const last = frames[2]!.pcm;
    expect(last.subarray(0, 1600).equals(pcm.subarray(6400))).toBe(true);
    expect(last.subarray(1600).every((byte) => byte === 0)).toBe(true);
  });

  it('ignores a trailing half sample', async () => {
    const pcm = rampPcm(1600);
    const frames = await framesOf(Buffer.concat([pcm, Buffer.from([0x7f])]));
    expect(frames).toHaveLength(1);
    expect(frames[0]!.pcm.equals(pcm)).toBe(true);
  });

  it('yields nothing for an empty file', async () => {
    expect(await framesOf(Buffer.alloc(0))).toEqual([]);
  });

  it('reads a file larger than one read in pieces, losing nothing at the seams', async () => {
    // 150,000 samples: 300 kB, several reads of 64 kB, and 93.75 frames.
    const pcm = rampPcm(150_000);
    const frames = await framesOf(pcm);
    expect(frames).toHaveLength(94);
    expect(hasContinuousOffsets(frames)).toBe(true);
    const audio = joinFrames(frames);
    expect(audio.subarray(0, pcm.length).equals(pcm)).toBe(true);
    expect(audio.subarray(pcm.length).every((byte) => byte === 0)).toBe(true);
  });

  it('converts when told the file is in another rate and channel count', async () => {
    const pcm = tonePcm({ frequency: 440, durationMs: 1000, sampleRate: 48000, amplitudes: [0.6, 0.2] });
    const frames = await framesOf(pcm, '.raw', { sampleRate: 48000, channels: 2 });
    const audio = joinFrames(frames);
    expect(frames).toHaveLength(10);
    expect(Math.abs(risingZeroCrossings(audio) - 440)).toBeLessThanOrEqual(1);
    expect(toneAmplitude(audio, 440)).toBeCloseTo(0.4, 2);
  });

  it('skips startMs of audio, and still counts offsets from 0', async () => {
    const pcm = rampPcm(1600 * 3);
    const frames = await framesOf(pcm, '.pcm', { startMs: 150 });
    expect(frames.map((frame) => frame.offsetMs)).toEqual([0, 100]);
    // 150 ms is 2400 samples: the first frame starts there, the second is half audio, half padding.
    expect(frames[0]!.pcm.equals(pcm.subarray(4800, 8000))).toBe(true);
    expect(frames[1]!.pcm.subarray(0, 1600).equals(pcm.subarray(8000))).toBe(true);
    expect(frames[1]!.pcm.subarray(1600).every((byte) => byte === 0)).toBe(true);
  });

  it('yields nothing when startMs is past the end', async () => {
    expect(await framesOf(rampPcm(1600), '.pcm', { startMs: 5000 })).toEqual([]);
  });
});

describe('PcmFileSource with WAV files', () => {
  it('plays the samples of a 16 kHz mono file and none of the header', async () => {
    const pcm = rampPcm(1600 * 2);
    const frames = await wavFrames(pcm);
    expect(frames).toHaveLength(2);
    expect(joinFrames(frames).equals(pcm)).toBe(true);
  });

  it('recognizes the extension in any case', async () => {
    const pcm = rampPcm(1600);
    expect(joinFrames(await framesOf(wavFile(pcm), '.WAV')).equals(pcm)).toBe(true);
  });

  it('skips a LIST chunk in front of the audio, pad byte included', async () => {
    const pcm = rampPcm(1600 * 2);
    // What ffmpeg writes ("LIST" holding INFO/ISFT), here with an odd length so that a pad byte follows.
    const info = Buffer.from('INFOISFT\x0d\x00\x00\x00Lavf60.16.100', 'latin1');
    expect(info.length % 2).toBe(1);
    const frames = await wavFrames(pcm, { before: [['LIST', info]] });
    expect(joinFrames(frames).equals(pcm)).toBe(true);
  });

  it('skips any number of chunks it does not know', async () => {
    const pcm = rampPcm(1600);
    const frames = await wavFrames(pcm, {
      before: [
        ['JUNK', Buffer.alloc(28)],
        ['bext', Buffer.alloc(602, 0x20)],
        ['fact', Buffer.from([0x40, 0x06, 0x00, 0x00])],
      ],
    });
    expect(joinFrames(frames).equals(pcm)).toBe(true);
  });

  it('stops at the end of the data chunk and does not play what follows it', async () => {
    const pcm = rampPcm(1600);
    const frames = await wavFrames(pcm, { after: [['LIST', Buffer.alloc(5000, 0x55)]] });
    expect(frames).toHaveLength(1);
    expect(frames[0]!.pcm.equals(pcm)).toBe(true);
  });

  it('accepts an extensible header that carries 16-bit PCM', async () => {
    const pcm = rampPcm(1600);
    const frames = await wavFrames(pcm, { formatTag: 0xfffe });
    expect(joinFrames(frames).equals(pcm)).toBe(true);
  });

  it('reads to the end of the file when the data length was never filled in', async () => {
    const pcm = rampPcm(1600);
    for (const declaredDataBytes of [0, 0xffffffff]) {
      const frames = await wavFrames(pcm, { declaredDataBytes });
      expect(joinFrames(frames).equals(pcm), `declared ${declaredDataBytes}`).toBe(true);
    }
  });

  it('plays what is there when the file is shorter than its header claims', async () => {
    const pcm = rampPcm(1600);
    const frames = await wavFrames(pcm, { declaredDataBytes: 1_000_000 });
    expect(frames).toHaveLength(1);
    expect(frames[0]!.pcm.equals(pcm)).toBe(true);
  });

  it('converts stereo 44.1 kHz to mono 16 kHz', async () => {
    // Left louder than right, so that only a true average of both gives the expected level.
    const durationMs = 1234;
    const pcm = tonePcm({ frequency: 440, durationMs, sampleRate: 44100, amplitudes: [0.6, 0.2] });
    const frames = await wavFrames(pcm, { sampleRate: 44100, channels: 2 });
    expect(hasContinuousOffsets(frames)).toBe(true);

    // The length is kept to within one frame: 1234 ms of audio in 13 frames.
    expect(frames).toHaveLength(13);
    const tail = frames[12]!.pcm;
    expect(isSilence(tail.subarray(0, 1000))).toBe(false);
    expect(tail.subarray(1100).every((byte) => byte === 0)).toBe(true);

    // And it is still a 440 Hz tone: 440 cycles per second, with nearly all of the energy at 440 Hz.
    const audio = joinFrames(frames).subarray(0, 12 * AUDIO_FRAME_BYTES);
    const cycles = risingZeroCrossings(audio);
    expect(Math.abs(cycles - 440 * 1.2)).toBeLessThanOrEqual(1);
    expect(toneAmplitude(audio, 440)).toBeCloseTo(0.4, 2);
    for (const other of [220, 330, 660, 880, 1000, 3000]) {
      expect(toneAmplitude(audio, other), `${other} Hz`).toBeLessThan(0.01);
    }
  });

  it('converts mono files of other rates', async () => {
    for (const sampleRate of [8000, 22050, 24000, 48000]) {
      const pcm = tonePcm({ frequency: 440, durationMs: 1000, sampleRate });
      const frames = await wavFrames(pcm, { sampleRate });
      const audio = joinFrames(frames);
      expect(frames, `${sampleRate} Hz`).toHaveLength(10);
      expect(Math.abs(risingZeroCrossings(audio) - 440), `${sampleRate} Hz`).toBeLessThanOrEqual(1);
    }
  });

  it('ignores the sampleRate and channels options: a WAV file states its own', async () => {
    const pcm = rampPcm(1600);
    const frames = await wavFrames(pcm, {}, { sampleRate: 48000, channels: 2 });
    expect(joinFrames(frames).equals(pcm)).toBe(true);
  });

  it('starts at startMs on a whole sample frame of the source', async () => {
    const pcm = tonePcm({ frequency: 440, durationMs: 1000, sampleRate: 44100, amplitudes: [0.5, 0.5] });
    const frames = await wavFrames(pcm, { sampleRate: 44100, channels: 2 }, { startMs: 499 });
    // 501 ms are left. A start in the middle of a sample or of a stereo pair would turn the tone into noise.
    expect(frames).toHaveLength(6);
    const audio = joinFrames(frames).subarray(0, 5 * AUDIO_FRAME_BYTES);
    expect(Math.abs(risingZeroCrossings(audio) - 220)).toBeLessThanOrEqual(1);
    expect(toneAmplitude(audio, 440)).toBeCloseTo(0.5, 2);
  });

  it('rejects encodings other than 16-bit PCM, naming the file and the format', async () => {
    const cases: [WavFixture, RegExp][] = [
      [{ formatTag: 3, bitsPerSample: 32 }, /32-bit IEEE float \(format 0x0003\)/],
      [{ formatTag: 1, bitsPerSample: 24 }, /24-bit PCM \(format 0x0001\)/],
      [{ formatTag: 1, bitsPerSample: 8 }, /8-bit PCM \(format 0x0001\)/],
      [{ formatTag: 7, bitsPerSample: 8 }, /8-bit mu-law \(format 0x0007\)/],
      [{ formatTag: 0x0161, bitsPerSample: 16 }, /16-bit unknown \(format 0x0161\)/],
      [{ formatTag: 0xfffe, subFormatTag: 3, bitsPerSample: 32 }, /32-bit IEEE float \(format 0x0003\)/],
      [{ formatTag: 0xfffe, bitsPerSample: 24 }, /24-bit PCM \(format 0x0001\)/],
    ];
    for (const [fixture, expected] of cases) {
      const path = await fileWith(wavFile(Buffer.alloc(960), fixture), '.wav');
      const failure = collect(new PcmFileSource({ path, pace: 'fast' }));
      await expect(failure).rejects.toThrow(expected);
      await expect(collect(new PcmFileSource({ path, pace: 'fast' }))).rejects.toThrow(path);
      await expect(collect(new PcmFileSource({ path, pace: 'fast' }))).rejects.toThrow(/ffmpeg -i/);
    }
  });

  it('rejects an extensible header whose sub-format is not a wave format', async () => {
    const bytes = wavFile(rampPcm(100), { formatTag: 0xfffe });
    // Break the fixed tail of the GUID inside the fmt chunk (the chunk body starts at byte 20).
    bytes.writeUInt8(0x99, 20 + 39);
    const path = await fileWith(bytes, '.wav');
    await expect(collect(new PcmFileSource({ path, pace: 'fast' }))).rejects.toThrow(/unknown sub-format/);
  });

  it('rejects files that are not WAV at all', async () => {
    const riff = (form: string, container = 'RIFF') =>
      Buffer.concat([riffChunk(container, Buffer.from(form, 'latin1')).subarray(0, 12), Buffer.alloc(64)]);
    const cases: [Buffer, RegExp][] = [
      [Buffer.from('this is not audio at all, just some text'), /is not a WAV file/],
      [riff('AVI '), /is not a WAV file/],
      [Buffer.from('RIFF'), /is not a WAV file/],
      [Buffer.alloc(0), /is not a WAV file/],
      [riff('WAVE', 'RF64'), /RF64 WAV files are not supported/],
      [riff('WAVE', 'RIFX'), /RIFX WAV files are not supported/],
    ];
    for (const [bytes, expected] of cases) {
      const path = await fileWith(bytes, '.wav');
      await expect(collect(new PcmFileSource({ path, pace: 'fast' }))).rejects.toThrow(expected);
    }
  });

  it('rejects a WAV file with a broken structure, saying what is missing', async () => {
    const header = (...chunks: Buffer[]) => {
      const body = Buffer.concat([Buffer.from('WAVE', 'latin1'), ...chunks]);
      return Buffer.concat([riffChunk('RIFF', body).subarray(0, 8), body]);
    };
    const fmt = wavFile(Buffer.alloc(0)).subarray(12, 36);
    const data = riffChunk('data', rampPcm(100));
    const cases: [Buffer, RegExp][] = [
      [header(fmt), /has no "data" chunk/],
      [header(data), /"data" chunk comes before any "fmt " chunk/],
      [header(riffChunk('LIST', Buffer.alloc(10))), /has no "fmt " chunk/],
      [header(riffChunk('fmt ', Buffer.alloc(8)), data), /"fmt " chunk is cut short/],
      [header(fmt.subarray(0, 14)), /"fmt " chunk is cut short/],
    ];
    for (const [bytes, expected] of cases) {
      const path = await fileWith(bytes, '.wav');
      await expect(collect(new PcmFileSource({ path, pace: 'fast' }))).rejects.toThrow(expected);
    }
    const noChannels = await fileWith(wavFile(rampPcm(100), { channels: 0 }), '.wav');
    await expect(collect(new PcmFileSource({ path: noChannels, pace: 'fast' }))).rejects.toThrow(
      /declares 0 channels/,
    );
  });
});

describe('PcmFileSource looping', () => {
  it('runs the end of the file straight into its beginning, with no padding at the seam', async () => {
    // Two and a half frames, so that a seam falls in the middle of a frame.
    const pcm = rampPcm(4000);
    const path = await fileWith(pcm);
    const frames = await collect(new PcmFileSource({ path, pace: 'fast', loop: true }), 10);
    expect(hasContinuousOffsets(frames)).toBe(true);
    expect(joinFrames(frames).equals(Buffer.concat([pcm, pcm, pcm, pcm]))).toBe(true);
  });

  it('applies startMs to the first pass only', async () => {
    const pcm = rampPcm(1600 * 2);
    const path = await fileWith(pcm);
    const frames = await collect(new PcmFileSource({ path, pace: 'fast', loop: true, startMs: 100 }), 3);
    expect(joinFrames(frames).equals(Buffer.concat([pcm.subarray(3200), pcm]))).toBe(true);
  });

  it('starts from the beginning when startMs is past the end', async () => {
    const pcm = rampPcm(1600);
    const path = await fileWith(pcm);
    const frames = await collect(new PcmFileSource({ path, pace: 'fast', loop: true, startMs: 9000 }), 2);
    expect(joinFrames(frames).equals(Buffer.concat([pcm, pcm]))).toBe(true);
  });

  it('keeps a converted file aligned from one pass to the next', async () => {
    const pcm = tonePcm({ frequency: 440, durationMs: 250, sampleRate: 44100, amplitudes: [0.5, 0.5] });
    // Three stray bytes at the end: an incomplete stereo frame that must not shift the second pass.
    const path = await fileWith(
      wavFile(Buffer.concat([pcm, Buffer.from([1, 2, 3])]), { sampleRate: 44100, channels: 2 }),
      '.wav',
    );
    const frames = await collect(new PcmFileSource({ path, pace: 'fast', loop: true }), 20);
    expect(hasContinuousOffsets(frames)).toBe(true);
    // 250 ms is 110 whole cycles, so the loop is one endless clean tone.
    expect(toneAmplitude(joinFrames(frames), 440)).toBeCloseTo(0.5, 2);
  });

  it('ends at once when there is nothing to loop', async () => {
    const empty = await fileWith(Buffer.alloc(0));
    expect(await collect(new PcmFileSource({ path: empty, pace: 'fast', loop: true }))).toEqual([]);
    const headerOnly = await fileWith(wavFile(Buffer.alloc(0)), '.wav');
    expect(await collect(new PcmFileSource({ path: headerOnly, pace: 'fast', loop: true }))).toEqual([]);
  });
});

describe('PcmFileSource in real time', () => {
  it('yields exactly N frames after N × 100 ms of clock time', async () => {
    const pcm = rampPcm(1600 * 10);
    const clock = new TestClock();
    const playback = play(new PcmFileSource({ path: await fileWith(pcm), clock }));
    const idle = () => playback.done;
    await clock.settled(idle);
    expect(playback.frames).toHaveLength(0);
    for (let elapsed = 50; elapsed <= 1000; elapsed += 50) {
      await clock.elapse(50, idle);
      expect(playback.frames, `after ${elapsed} ms`).toHaveLength(Math.floor(elapsed / 100));
    }
    await playback.finished;
    expect(playback.error).toBeUndefined();
    expect(joinFrames(playback.frames).equals(pcm)).toBe(true);
    expect(hasContinuousOffsets(playback.frames)).toBe(true);
  });

  it('paces a converted WAV file the same way', async () => {
    const pcm = tonePcm({ frequency: 440, durationMs: 500, sampleRate: 44100, amplitudes: [0.5, 0.5] });
    const path = await fileWith(wavFile(pcm, { sampleRate: 44100, channels: 2 }), '.wav');
    const clock = new TestClock();
    const playback = play(new PcmFileSource({ path, clock, pace: 'realtime' }));
    const idle = () => playback.done;
    await clock.elapse(250, idle);
    expect(playback.frames).toHaveLength(2);
    await clock.elapse(250, idle);
    await playback.finished;
    expect(playback.frames).toHaveLength(5);
  });

  it('keeps time over a long file read in several pieces', async () => {
    // 30 seconds: 960 kB, so the source goes back to the disk many times between sleeps.
    const pcm = rampPcm(16_000 * 30);
    const clock = new TestClock();
    const playback = play(new PcmFileSource({ path: await fileWith(pcm), clock }));
    const idle = () => playback.done;
    await clock.elapse(12_340, idle, 100);
    expect(playback.frames).toHaveLength(123);
    await clock.elapse(17_660, idle, 100);
    await playback.finished;
    expect(playback.frames).toHaveLength(300);
    expect(joinFrames(playback.frames).equals(pcm)).toBe(true);
  });

  it('ends promptly when stopped during a sleep', async () => {
    const clock = new TestClock();
    const source = new PcmFileSource({ path: await fileWith(rampPcm(1600 * 10)), clock });
    const iterator = source.frames()[Symbol.asyncIterator]();
    const first = iterator.next();
    const firstPull = watch(first);
    await clock.elapse(100, () => firstPull.settled);
    expect((await first).value?.offsetMs).toBe(0);

    const second = iterator.next();
    await clock.settled();
    expect(clock.sleeping).toBe(1);
    await source.stop();
    // No time has passed and none needs to: the pending pull ends the iteration.
    expect(await second).toEqual({ done: true, value: undefined });
    expect(clock.sleeping).toBe(0);
    expect(await iterator.next()).toEqual({ done: true, value: undefined });
  });

  it('does not burst more than two frames when the consumer comes back from a stall', async () => {
    const clock = new TestClock();
    const source = new PcmFileSource({ path: await fileWith(rampPcm(1600 * 30)), clock });
    const iterator = source.frames()[Symbol.asyncIterator]();
    /** Whether a pull is still unanswered once the source can do no more without the clock. */
    const stillWaiting = async (pull: Promise<IteratorResult<AudioFrame>>) => {
      const state = watch(pull);
      await clock.settled(() => state.settled);
      return !state.settled;
    };

    for (let frame = 0; frame < 3; frame += 1) {
      const pull = iterator.next();
      const state = watch(pull);
      await clock.elapse(100, () => state.settled);
      expect((await pull).value?.offsetMs).toBe(frame * 100);
    }

    // The consumer goes away for a second. Ten frames would be due on the original schedule.
    await clock.advance(1000);
    const burst = [iterator.next(), iterator.next()];
    expect(await stillWaiting(burst[0]!)).toBe(false);
    expect(await stillWaiting(burst[1]!)).toBe(false);
    const next = iterator.next();
    expect(await stillWaiting(next)).toBe(true);

    // Nothing was skipped to catch up, and the source is back to one frame per 100 ms.
    expect((await burst[1]!).value?.offsetMs).toBe(400);
    await clock.advance(99);
    expect(await stillWaiting(next)).toBe(true);
    await clock.advance(1);
    expect((await next).value?.offsetMs).toBe(500);
    const after = iterator.next();
    expect(await stillWaiting(after)).toBe(true);
    await clock.advance(100);
    expect((await after).value?.offsetMs).toBe(600);
    await source.stop();
  });
});

describe('PcmFileSource', () => {
  it('ends when stopped in the middle of a fast replay', async () => {
    const source = new PcmFileSource({ path: await fileWith(rampPcm(1600 * 50)), pace: 'fast' });
    const frames: AudioFrame[] = [];
    for await (const frame of source.frames()) {
      frames.push(frame);
      if (frames.length === 7) await source.stop();
    }
    expect(frames).toHaveLength(7);
  });

  it('ends without an error when stopped while it is still opening the file', async () => {
    for (const extension of ['.pcm', '.wav']) {
      const bytes = extension === '.wav' ? wavFile(rampPcm(1600 * 5)) : rampPcm(1600 * 5);
      const source = new PcmFileSource({ path: await fileWith(bytes, extension), pace: 'fast' });
      const iterator = source.frames()[Symbol.asyncIterator]();
      const pull = iterator.next();
      await source.stop();
      expect(await pull, extension).toEqual({ done: true, value: undefined });
    }
  });

  it('yields nothing when stopped before it starts, and may be stopped again', async () => {
    const source = new PcmFileSource({ path: await fileWith(rampPcm(1600)), pace: 'fast' });
    await source.stop();
    expect(await collect(source)).toEqual([]);
    await expect(source.stop()).resolves.toBeUndefined();
  });

  it('may be stopped after it has ended', async () => {
    const source = new PcmFileSource({ path: await fileWith(rampPcm(1600)), pace: 'fast' });
    expect(await collect(source)).toHaveLength(1);
    await expect(source.stop()).resolves.toBeUndefined();
  });

  it('can be consumed only once', async () => {
    const source = new PcmFileSource({ path: await fileWith(rampPcm(1600)), pace: 'fast' });
    await collect(source);
    expect(() => source.frames()).toThrow(/only be consumed once/);
  });

  it('fails with the path when the file does not exist', async () => {
    const path = temp.path('missing.wav');
    await expect(collect(new PcmFileSource({ path, pace: 'fast' }))).rejects.toThrow(path);
  });

  it('describes itself by its path and pace', () => {
    expect(new PcmFileSource({ path: '/recordings/sunday.wav' }).describe()).toBe(
      '/recordings/sunday.wav (realtime)',
    );
    expect(new PcmFileSource({ path: 'a.pcm', pace: 'fast', loop: true }).describe()).toBe(
      'a.pcm (fast, looping)',
    );
    expect(new PcmFileSource({ path: 'a.pcm' }).id).toBe('pcm-file');
  });

  it('rejects options that make no sense', () => {
    expect(() => new PcmFileSource({ path: 'a.pcm', startMs: -1 })).toThrow(RangeError);
    expect(() => new PcmFileSource({ path: 'a.pcm', startMs: Number.NaN })).toThrow(RangeError);
    expect(() => new PcmFileSource({ path: 'a.pcm', sampleRate: 0 })).toThrow(RangeError);
    expect(() => new PcmFileSource({ path: 'a.pcm', sampleRate: 44100.5 })).toThrow(RangeError);
    expect(() => new PcmFileSource({ path: 'a.pcm', channels: 0 })).toThrow(RangeError);
  });
});

describe('wavKind', () => {
  const kindOf = async (bytes: Buffer, extension = '.wav') => wavKind(await fileWith(bytes, extension));

  it('knows a WAV that is already 16 kHz, 16-bit, mono PCM, in a plain or an extensible header', async () => {
    expect(await kindOf(wavFile(rampPcm(1600)))).toBe('internal');
    expect(await kindOf(wavFile(rampPcm(1600), { formatTag: 0xfffe }))).toBe('internal');
    expect(await kindOf(wavFile(Buffer.alloc(0)))).toBe('internal');
  });

  it('calls every other WAV one that needs converting', async () => {
    expect(await kindOf(wavFile(rampPcm(4800), { sampleRate: 48_000 }))).toBe('other');
    expect(await kindOf(wavFile(rampPcm(3200), { channels: 2 }))).toBe('other');
    expect(await kindOf(wavFile(Buffer.alloc(4800), { bitsPerSample: 24 }))).toBe('other');
    expect(await kindOf(wavFile(Buffer.alloc(6400), { formatTag: 3, bitsPerSample: 32 }))).toBe('other');
    expect(await kindOf(wavFile(rampPcm(1600), { formatTag: 0xfffe, subFormatTag: 3 }))).toBe('other');
    const rf64 = wavFile(rampPcm(1600));
    rf64.write('RF64', 0, 'latin1');
    expect(await kindOf(rf64)).toBe('other');
  });

  it('finds the format behind metadata chunks that come first', async () => {
    const plain = wavFile(rampPcm(1600), { sampleRate: 44_100 });
    // RIFF header (12 bytes), then a broadcast-extension chunk of odd length, then the original chunks.
    const withBext = Buffer.concat([
      plain.subarray(0, 12),
      riffChunk('bext', Buffer.alloc(7)),
      plain.subarray(12),
    ]);
    expect(await kindOf(withBext)).toBe('other');
  });

  it('answers unreadable for what is missing, not a WAV, or cut short', async () => {
    expect(wavKind(temp.path('never-written.wav'))).toBe('unreadable');
    expect(await kindOf(Buffer.from('not a wave file at all, just text'))).toBe('unreadable');
    expect(await kindOf(Buffer.alloc(0))).toBe('unreadable');
    expect(await kindOf(wavFile(rampPcm(1600)).subarray(0, 20))).toBe('unreadable');
    expect(await kindOf(wavFile(rampPcm(1600)).subarray(0, 30))).toBe('unreadable');
  });
});
