import { execFileSync, spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { ManualClock } from '../core/clock.ts';
import * as audio from './index.ts';
import {
  type AudioSpec,
  createAudioSource,
  FfmpegSource,
  PcmFileSource,
  StdinSource,
  SyntheticSource,
} from './index.ts';
import { isSilence } from './level.ts';
import {
  collect,
  hasContinuousOffsets,
  joinFrames,
  play,
  rampPcm,
  TestClock,
  toneAmplitude,
  useTempDir,
  wavFile,
} from './test-helpers.ts';

const temp = useTempDir();
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

describe('createAudioSource', () => {
  it('reads .pcm, .raw and .wav files itself, whatever the case of the extension', () => {
    for (const path of ['a.pcm', 'a.raw', 'a.wav', 'A.WAV', 'dir.mp3/take.Pcm', '/abs/path/b.wave']) {
      const source = createAudioSource({ kind: 'file', path });
      expect(source, path).toBeInstanceOf(PcmFileSource);
      expect(source.describe()).toContain(path);
    }
  });

  it('leaves every other file to ffmpeg', () => {
    for (const path of ['a.mp3', 'a.flac', 'a.m4a', 'a.ogg', 'a.wav.mp3', 'recording', 'pcm']) {
      expect(createAudioSource({ kind: 'file', path }), path).toBeInstanceOf(FfmpegSource);
    }
  });

  it('reads a WAV that is already 16 kHz mono itself, and its own recordings need nothing else', async () => {
    const path = temp.path('own.wav');
    await writeFile(path, wavFile(rampPcm(1600)));
    expect(createAudioSource({ kind: 'file', path })).toBeInstanceOf(PcmFileSource);
  });

  it.skipIf(!hasFfmpeg)(
    'hands a WAV that needs converting to ffmpeg, which filters and reads more',
    async () => {
      const desk = temp.path('desk.wav');
      await writeFile(desk, wavFile(Buffer.alloc(48_000 * 2 * 3), { sampleRate: 48_000, bitsPerSample: 24 }));
      const stereo = temp.path('stereo.wav');
      await writeFile(stereo, wavFile(rampPcm(3200), { channels: 2 }));
      for (const path of [desk, stereo]) {
        const source = createAudioSource({ kind: 'file', path, pace: 'fast' });
        expect(source, path).toBeInstanceOf(FfmpegSource);
        expect(source.describe()).toBe(`file:${path} through ffmpeg (fast)`);
      }
    },
  );

  it('converts such a WAV itself where there is no ffmpeg', async () => {
    const path = temp.path('no-ffmpeg.wav');
    await writeFile(path, wavFile(rampPcm(4800), { sampleRate: 48_000 }));
    const before = process.env['PATH'];
    process.env['PATH'] = '/nonexistent';
    try {
      expect(audio.ffmpegAvailable()).toBe(false);
      expect(createAudioSource({ kind: 'file', path })).toBeInstanceOf(PcmFileSource);
    } finally {
      process.env['PATH'] = before;
    }
    expect(audio.ffmpegAvailable()).toBe(hasFfmpeg);
  });

  it('marks a path for ffmpeg as a file, so that it is not mistaken for a URL', () => {
    const source = createAudioSource({ kind: 'file', path: 'sermon: part 1.mp3' });
    expect(source.describe()).toBe('file:sermon: part 1.mp3 through ffmpeg (realtime)');
  });

  it('plays files in real time unless asked to be fast, through either reader', () => {
    expect(createAudioSource({ kind: 'file', path: 'a.wav' }).describe()).toContain('(realtime)');
    expect(createAudioSource({ kind: 'file', path: 'a.wav', pace: 'fast' }).describe()).toContain('(fast)');
    expect(createAudioSource({ kind: 'file', path: 'a.mp3' }).describe()).toContain('(realtime)');
    expect(createAudioSource({ kind: 'file', path: 'a.mp3', pace: 'fast' }).describe()).toContain('(fast)');
  });

  it('passes the file options on to the PCM reader', async () => {
    const pcm = rampPcm(1600 * 2);
    const path = temp.path('options.wav');
    await writeFile(path, wavFile(pcm));
    const spec: AudioSpec = { kind: 'file', path, pace: 'fast', loop: true, startMs: 100 };
    const source = createAudioSource(spec);
    expect(source.describe()).toBe(`${path} (fast, looping)`);
    const frames = await collect(source, 3);
    expect(joinFrames(frames).equals(Buffer.concat([pcm.subarray(3200), pcm]))).toBe(true);
  });

  it('gives the PCM reader the clock it was handed', async () => {
    const path = temp.path('clocked.pcm');
    await writeFile(path, rampPcm(1600 * 3));
    const clock = new TestClock();
    const playback = play(createAudioSource({ kind: 'file', path }, clock));
    await clock.elapse(200, () => playback.done);
    expect(playback.frames).toHaveLength(2);
    await clock.elapse(100, () => playback.done);
    await playback.finished;
    expect(playback.frames).toHaveLength(3);
  });

  it('opens a URL through ffmpeg, paced by ffmpeg', () => {
    const source = createAudioSource({ kind: 'url', url: 'https://example.org/live/stream.m3u8' });
    expect(source).toBeInstanceOf(FfmpegSource);
    expect(source.describe()).toBe('https://example.org/live/stream.m3u8 through ffmpeg (realtime)');
  });

  it('captures a device through ffmpeg', () => {
    // A named device is valid on every platform ffmpeg can capture on; the default one is not (Windows).
    const source = createAudioSource({ kind: 'device', device: 'Mixer', backend: 'alsa' });
    expect(source).toBeInstanceOf(FfmpegSource);
    expect(source.describe()).toMatch(/input "Mixer" through ffmpeg$/);
    if (process.platform === 'linux') {
      expect(source.describe()).toBe('alsa input "Mixer" through ffmpeg');
      expect(createAudioSource({ kind: 'device' }).describe()).toBe('pulse input "default" through ffmpeg');
    }
  });

  it('reads standard input', () => {
    const source = createAudioSource({ kind: 'stdin' });
    expect(source).toBeInstanceOf(StdinSource);
    expect(source.describe()).toBe('raw PCM on standard input');
  });

  it('generates synthetic audio with the options and the clock it was given', async () => {
    const fast = createAudioSource({ kind: 'synthetic', wave: 'sine', durationMs: 300, pace: 'fast' });
    expect(fast).toBeInstanceOf(SyntheticSource);
    const frames = await collect(fast);
    expect(frames).toHaveLength(3);
    expect(hasContinuousOffsets(frames)).toBe(true);
    expect(frames.every((frame) => !isSilence(frame.pcm))).toBe(true);

    const clock = new ManualClock();
    const playback = play(createAudioSource({ kind: 'synthetic', wave: 'silence', durationMs: 500 }, clock));
    await clock.advance(250);
    expect(playback.frames).toHaveLength(2);
    await clock.advance(250);
    await playback.finished;
    expect(playback.frames).toHaveLength(5);
    expect(createAudioSource({ kind: 'synthetic', wave: 'noise' }).describe()).toBe(
      'synthetic noise, endless (realtime)',
    );
  });

  it('opens nothing until the frames are asked for', () => {
    // None of these exist or can be reached; building the sources must not care.
    expect(() => createAudioSource({ kind: 'file', path: '/no/such/file.wav' })).not.toThrow();
    expect(() => createAudioSource({ kind: 'file', path: '/no/such/file.mp3' })).not.toThrow();
    expect(() => createAudioSource({ kind: 'url', url: 'https://invalid.invalid/x' })).not.toThrow();
  });

  it('rejects a spec of a kind it does not know', () => {
    const spec = { kind: 'telepathy' } as unknown as AudioSpec;
    expect(() => createAudioSource(spec)).toThrow('Unknown audio source kind: telepathy');
  });

  it.skipIf(!hasFfmpeg)(
    'plays a 48 kHz, 24-bit, stereo desk recording without folding its treble back',
    async () => {
      // 1 kHz, which must come through, and 10 kHz, which is above what 16 kHz audio can hold: plain decimation
      // would fold it down to 6 kHz at full strength.
      const path = temp.path('desk-tones.wav');
      execFileSync(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-nostdin',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=1000:duration=1',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=10000:duration=1',
          '-filter_complex',
          'amix=inputs=2:normalize=0',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-c:a',
          'pcm_s24le',
          path,
        ],
        { stdio: 'ignore' },
      );
      expect(audio.wavKind(path)).toBe('other');
      const frames = await collect(createAudioSource({ kind: 'file', path, pace: 'fast' }));
      expect(frames).toHaveLength(10);
      expect(hasContinuousOffsets(frames)).toBe(true);
      const pcm = joinFrames(frames);
      const kept = toneAmplitude(pcm, 1000);
      expect(kept).toBeGreaterThan(0.05);
      expect(toneAmplitude(pcm, 6000)).toBeLessThan(kept / 20);
    },
  );

  it.skipIf(!hasFfmpeg)('decodes a compressed file end to end', async () => {
    const path = temp.path('tone.flac');
    execFileSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1',
        path,
      ],
      { stdio: 'ignore' },
    );
    const frames = await collect(createAudioSource({ kind: 'file', path, pace: 'fast' }));
    expect(frames).toHaveLength(10);
    expect(frames.every((frame) => !isSilence(frame.pcm))).toBe(true);
    const skipped = await collect(createAudioSource({ kind: 'file', path, pace: 'fast', startMs: 700 }));
    expect(skipped).toHaveLength(3);
  });
});

describe('the audio module', () => {
  it('exports its sources, its building blocks and the keepalive wrapper', () => {
    expect(Object.keys(audio)).toEqual(
      expect.arrayContaining([
        'createAudioSource',
        'PcmFileSource',
        'SyntheticSource',
        'FfmpegSource',
        'StdinSource',
        'withKeepalive',
        'Framer',
        'measureLevel',
        'isSilence',
        'downmixToMono',
        'LinearResampler',
        'PcmConverter',
        'convertPcm',
        'pcmToSamples',
        'samplesToPcm',
        'ffmpegFileArgs',
        'ffmpegDeviceArgs',
        'listInputDevices',
        'parseAvfoundationDevices',
        'parseDshowDevices',
        'parsePactlSources',
        'parseArecordDevices',
        'Pacer',
      ]),
    );
    expect(audio.DEFAULT_MAX_GAP_MS).toBe(200);
    expect(audio.DEFAULT_SILENCE_THRESHOLD).toBe(0.001);
    expect(audio.MAX_BURST_FRAMES).toBe(2);
  });

  it('lets a file source and the keepalive wrapper work together', async () => {
    const path = temp.path('together.pcm');
    await writeFile(path, rampPcm(1600 * 5));
    // Two sleepers when all is quiet: the file source waiting for its next frame, the wrapper for a stall.
    const clock = new TestClock(2);
    const gaps: number[] = [];
    const source = audio.withKeepalive(createAudioSource({ kind: 'file', path }, clock), {
      clock,
      onGap: (missingMs) => gaps.push(missingMs),
    });
    const playback = play(source);
    await clock.elapse(500, () => playback.done);
    await playback.finished;
    expect(playback.error).toBeUndefined();
    expect(playback.frames).toHaveLength(5);
    expect(joinFrames(playback.frames).equals(rampPcm(1600 * 5))).toBe(true);
    expect(gaps).toEqual([]);
  });
});
