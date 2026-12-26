import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { AUDIO_FRAME_BYTES, type AudioFrame } from '../core/types.ts';
import {
  type CommandResult,
  type CommandRunner,
  FfmpegSource,
  ffmpegDeviceArgs,
  ffmpegFileArgs,
  listInputDevices,
  parseArecordDevices,
  parseAvfoundationDevices,
  parseDshowDevices,
  parsePactlSources,
} from './ffmpeg.ts';
import { isSilence } from './level.ts';
import {
  collect,
  hasContinuousOffsets,
  joinFrames,
  risingZeroCrossings,
  toneAmplitude,
  useTempDir,
} from './test-helpers.ts';

const temp = useTempDir();

const GLOBAL = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
const OUTPUT = ['-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', '-'];

describe('ffmpegFileArgs', () => {
  it('decodes a file to the internal format on standard output', () => {
    expect(ffmpegFileArgs({ input: 'talk.mp3' })).toEqual([...GLOBAL, '-i', 'talk.mp3', ...OUTPUT]);
  });

  it('reads at the speed of the recording with -re, placed in front of the input it applies to', () => {
    const args = ffmpegFileArgs({ input: 'talk.mp3', realtime: true });
    expect(args).toEqual([...GLOBAL, '-re', '-i', 'talk.mp3', ...OUTPUT]);
    expect(ffmpegFileArgs({ input: 'talk.mp3', realtime: false })).not.toContain('-re');
  });

  it('seeks with -ss in seconds, as an input option', () => {
    const args = ffmpegFileArgs({ input: 'talk.mp3', startMs: 754_250 });
    expect(args).toEqual([...GLOBAL, '-ss', '754.250', '-i', 'talk.mp3', ...OUTPUT]);
    expect(ffmpegFileArgs({ input: 'talk.mp3', startMs: 0 })).not.toContain('-ss');
  });

  it('loops for ever with -stream_loop -1', () => {
    const args = ffmpegFileArgs({ input: 'talk.mp3', loop: true });
    expect(args).toEqual([...GLOBAL, '-stream_loop', '-1', '-i', 'talk.mp3', ...OUTPUT]);
  });

  it('combines the options, all of them in front of the input', () => {
    const args = ffmpegFileArgs({
      input: 'https://example.org/live.m3u8',
      realtime: true,
      loop: true,
      startMs: 1500,
    });
    expect(args).toEqual([
      ...GLOBAL,
      '-re',
      '-stream_loop',
      '-1',
      '-ss',
      '1.500',
      '-i',
      'https://example.org/live.m3u8',
      ...OUTPUT,
    ]);
  });

  it('passes the input on untouched, as a single argument', () => {
    const input = 'file:/recordings/2026-12-20 sermon: part 1.mp3';
    const args = ffmpegFileArgs({ input });
    expect(args[args.indexOf('-i') + 1]).toBe(input);
  });

  it('rejects a start that is not a time', () => {
    expect(() => ffmpegFileArgs({ input: 'talk.mp3', startMs: -1 })).toThrow(RangeError);
    expect(() => ffmpegFileArgs({ input: 'talk.mp3', startMs: Number.NaN })).toThrow(RangeError);
  });
});

describe('ffmpegDeviceArgs', () => {
  it('captures the default input on macOS through AVFoundation, audio only', () => {
    expect(ffmpegDeviceArgs({ platform: 'darwin' })).toEqual([
      ...GLOBAL,
      '-f',
      'avfoundation',
      '-i',
      ':default',
      ...OUTPUT,
    ]);
  });

  it('names a macOS input after the colon, by name or by position', () => {
    expect(ffmpegDeviceArgs({ platform: 'darwin', device: 'Scarlett 2i2 USB' })).toContain(
      ':Scarlett 2i2 USB',
    );
    expect(ffmpegDeviceArgs({ platform: 'darwin', device: '1' })).toContain(':1');
  });

  it('captures a named input on Windows through DirectShow', () => {
    const device = 'Microphone (Realtek(R) Audio)';
    expect(ffmpegDeviceArgs({ platform: 'win32', device })).toEqual([
      ...GLOBAL,
      '-f',
      'dshow',
      '-i',
      'audio=Microphone (Realtek(R) Audio)',
      ...OUTPUT,
    ]);
  });

  it('asks for a device name on Windows, where there is no default to fall back on', () => {
    expect(() => ffmpegDeviceArgs({ platform: 'win32' })).toThrow(
      /no default capture device.*listInputDevices/,
    );
    expect(() => ffmpegDeviceArgs({ platform: 'win32', device: '' })).toThrow(/no default capture device/);
  });

  it('captures through PulseAudio on Linux unless ALSA is asked for', () => {
    expect(ffmpegDeviceArgs({ platform: 'linux' })).toEqual([
      ...GLOBAL,
      '-f',
      'pulse',
      '-i',
      'default',
      ...OUTPUT,
    ]);
    const source = 'alsa_input.usb-Focusrite_Scarlett_2i2_USB-00.analog-stereo';
    expect(ffmpegDeviceArgs({ platform: 'linux', device: source })).toEqual([
      ...GLOBAL,
      '-f',
      'pulse',
      '-i',
      source,
      ...OUTPUT,
    ]);
    expect(ffmpegDeviceArgs({ platform: 'linux', backend: 'alsa', device: 'hw:1,0' })).toEqual([
      ...GLOBAL,
      '-f',
      'alsa',
      '-i',
      'hw:1,0',
      ...OUTPUT,
    ]);
    expect(ffmpegDeviceArgs({ platform: 'linux', backend: 'alsa' })).toContain('default');
  });

  it('never paces a live input with -re', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      expect(ffmpegDeviceArgs({ platform })).not.toContain('-re');
    }
  });

  it('says so when the platform has no capture support', () => {
    expect(() => ffmpegDeviceArgs({ platform: 'freebsd' })).toThrow(
      /not supported on freebsd.*standard input/,
    );
  });

  it('uses the platform it runs on by default', () => {
    if (process.platform === 'darwin' || process.platform === 'linux') {
      expect(ffmpegDeviceArgs()).toEqual(ffmpegDeviceArgs({ platform: process.platform }));
    }
  });
});

describe('parseAvfoundationDevices', () => {
  it('reads the audio devices of a listing, not the cameras and screens', () => {
    const stderr = [
      '[AVFoundation indev @ 0x7f9d5b704a40] AVFoundation video devices:',
      '[AVFoundation indev @ 0x7f9d5b704a40] [0] FaceTime HD Camera',
      '[AVFoundation indev @ 0x7f9d5b704a40] [1] Capture screen 0',
      '[AVFoundation indev @ 0x7f9d5b704a40] AVFoundation audio devices:',
      '[AVFoundation indev @ 0x7f9d5b704a40] [0] MacBook Pro Microphone',
      '[AVFoundation indev @ 0x7f9d5b704a40] [1] Scarlett 2i2 USB',
      '[AVFoundation indev @ 0x7f9d5b704a40] [2] BlackHole 2ch',
      '[in#0 @ 0x7f9d5b704540] Error opening input: Input/output error',
      'Error opening input file .',
      'Error opening input files: Input/output error',
      '',
    ].join('\n');
    expect(parseAvfoundationDevices(stderr)).toEqual([
      { id: 'MacBook Pro Microphone', name: 'MacBook Pro Microphone' },
      { id: 'Scarlett 2i2 USB', name: 'Scarlett 2i2 USB' },
      { id: 'BlackHole 2ch', name: 'BlackHole 2ch' },
    ]);
  });

  it('drops the unique id and serial number that recent versions append', () => {
    const stderr = [
      '[AVFoundation indev @ 0x12f004a00] AVFoundation video devices:',
      '[AVFoundation indev @ 0x12f004a00] [0] FaceTime HD Camera  [uid:3F45E80A-0176-46F7-B185-BB9E2C0E82E3]',
      '[AVFoundation indev @ 0x12f004a00] [1] Capture screen 0',
      '[AVFoundation indev @ 0x12f004a00] AVFoundation audio devices:',
      '[AVFoundation indev @ 0x12f004a00] [0] MacBook Pro Microphone  [uid:BuiltInMicrophoneDevice]',
      '[AVFoundation indev @ 0x12f004a00] [1] Scarlett 2i2 USB  [uid:AppleUSBAudioEngine:Focusrite:Scarlett 2i2 USB:Y8ABCDE123456:1,2] [serial:Y8ABCDE123456]',
    ].join('\r\n');
    expect(parseAvfoundationDevices(stderr)).toEqual([
      { id: 'MacBook Pro Microphone', name: 'MacBook Pro Microphone' },
      { id: 'Scarlett 2i2 USB', name: 'Scarlett 2i2 USB' },
    ]);
  });

  it('falls back to the position for names ffmpeg would resolve to something else', () => {
    const stderr = [
      '[AVFoundation indev @ 0x7f9d5b704a40] AVFoundation audio devices:',
      '[AVFoundation indev @ 0x7f9d5b704a40] [0] USB Audio CODEC',
      // Starts with a number: ffmpeg would read "4" as a position.
      '[AVFoundation indev @ 0x7f9d5b704a40] [1] 4i4 Mixer',
      // ffmpeg cuts the name at the colon.
      '[AVFoundation indev @ 0x7f9d5b704a40] [2] Dante: Stage Box',
      // A keyword to ffmpeg.
      '[AVFoundation indev @ 0x7f9d5b704a40] [3] default loopback',
      // ffmpeg takes the first device whose name starts with what it is given: that would be device 0.
      '[AVFoundation indev @ 0x7f9d5b704a40] [4] USB Audio',
      // The second of two identical interfaces.
      '[AVFoundation indev @ 0x7f9d5b704a40] [5] USB Audio CODEC',
      '[AVFoundation indev @ 0x7f9d5b704a40] [6] Yeti [Stereo]',
    ].join('\n');
    expect(parseAvfoundationDevices(stderr)).toEqual([
      { id: 'USB Audio CODEC', name: 'USB Audio CODEC' },
      { id: '1', name: '4i4 Mixer' },
      { id: '2', name: 'Dante: Stage Box' },
      { id: '3', name: 'default loopback' },
      { id: '4', name: 'USB Audio' },
      { id: '5', name: 'USB Audio CODEC' },
      { id: 'Yeti [Stereo]', name: 'Yeti [Stereo]' },
    ]);
  });

  it('finds nothing in output that is not a listing', () => {
    expect(parseAvfoundationDevices('')).toEqual([]);
    expect(parseAvfoundationDevices("Unknown input format: 'avfoundation'\n")).toEqual([]);
    // Video devices alone, as on a machine without any input.
    const stderr = [
      '[AVFoundation indev @ 0x7f9d5b704a40] AVFoundation video devices:',
      '[AVFoundation indev @ 0x7f9d5b704a40] [0] FaceTime HD Camera',
      '[AVFoundation indev @ 0x7f9d5b704a40] AVFoundation audio devices:',
    ].join('\n');
    expect(parseAvfoundationDevices(stderr)).toEqual([]);
  });
});

describe('parseDshowDevices', () => {
  const realtek =
    '@device_cm_{33D9A762-90C8-11D0-BD43-00A0C911CE86}\\wave_{6A5BC0E8-93C1-4F0A-B6E6-2C7C0B0C4B5D}';
  const scarlett =
    '@device_cm_{33D9A762-90C8-11D0-BD43-00A0C911CE86}\\wave_{0E1F3A9C-55B1-4B8E-9B0C-7D6E3F2A1B4C}';
  const webcam =
    '@device_pnp_\\\\?\\usb#vid_0c45&pid_6723&mi_00#6&2b8ad3b3&0&0000#{65e8773d-8f56-11d0-a3b9-00a0c9223196}\\global';

  it('reads the audio devices of a listing by ffmpeg 5 or later', () => {
    const stderr = [
      '[dshow @ 000001e3a1f8d5c0] "Integrated Webcam" (video)',
      `[dshow @ 000001e3a1f8d5c0]   Alternative name "${webcam}"`,
      '[dshow @ 000001e3a1f8d5c0] "OBS Virtual Camera" (none)',
      '[dshow @ 000001e3a1f8d5c0]   Alternative name "@device_sw_{860BB310-5D01-11D0-BD3B-00A0C911CE86}\\{A3FCE0F5-3493-419F-958A-ABA1250EC20B}"',
      '[dshow @ 000001e3a1f8d5c0] "Microphone (Realtek(R) Audio)" (audio)',
      `[dshow @ 000001e3a1f8d5c0]   Alternative name "${realtek}"`,
      '[dshow @ 000001e3a1f8d5c0] "Line (2- Scarlett 2i2 USB)" (audio)',
      `[dshow @ 000001e3a1f8d5c0]   Alternative name "${scarlett}"`,
      '[in#0 @ 000001e3a1f8d2c0] Error opening input: Immediate exit requested',
      'Error opening input file dummy.',
      '',
    ].join('\r\n');
    expect(parseDshowDevices(stderr)).toEqual([
      { id: 'Microphone (Realtek(R) Audio)', name: 'Microphone (Realtek(R) Audio)' },
      { id: 'Line (2- Scarlett 2i2 USB)', name: 'Line (2- Scarlett 2i2 USB)' },
    ]);
  });

  it('includes a capture card that offers sound as well as pictures', () => {
    const stderr = [
      '[dshow @ 000001e3a1f8d5c0] "Cam Link 4K" (audio, video)',
      '[dshow @ 000001e3a1f8d5c0]   Alternative name "@device_pnp_\\\\?\\usb#vid_0fd9&pid_0066#0004e2a1#{65e8773d-8f56-11d0-a3b9-00a0c9223196}\\global"',
    ].join('\n');
    expect(parseDshowDevices(stderr)).toEqual([{ id: 'Cam Link 4K', name: 'Cam Link 4K' }]);
  });

  it('reads the layout older versions printed, with its headings', () => {
    const stderr = [
      '[dshow @ 0000020b6f4ba4c0] DirectShow video devices (some may be both video and audio devices)',
      '[dshow @ 0000020b6f4ba4c0]  "Integrated Webcam"',
      `[dshow @ 0000020b6f4ba4c0]     Alternative name "${webcam}"`,
      '[dshow @ 0000020b6f4ba4c0] DirectShow audio devices',
      '[dshow @ 0000020b6f4ba4c0]  "Microphone (Realtek(R) Audio)"',
      `[dshow @ 0000020b6f4ba4c0]     Alternative name "${realtek}"`,
      'dummy: Immediate exit requested',
    ].join('\r\n');
    expect(parseDshowDevices(stderr)).toEqual([
      { id: 'Microphone (Realtek(R) Audio)', name: 'Microphone (Realtek(R) Audio)' },
    ]);
  });

  it('uses the alternative name where the name would not reach the device', () => {
    const stderr = [
      // ffmpeg cuts a device name at a colon.
      '[dshow @ 000001e3a1f8d5c0] "Dante: Stage Box" (audio)',
      '[dshow @ 000001e3a1f8d5c0]   Alternative name "@device_cm_{33D9A762}\\wave_{AAAA}"',
      // Two interfaces of the same model.
      '[dshow @ 000001e3a1f8d5c0] "USB Audio CODEC" (audio)',
      '[dshow @ 000001e3a1f8d5c0]   Alternative name "@device_cm_{33D9A762}\\wave_{BBBB}"',
      '[dshow @ 000001e3a1f8d5c0] "USB Audio CODEC" (audio)',
      '[dshow @ 000001e3a1f8d5c0]   Alternative name "@device_cm_{33D9A762}\\wave_{CCCC}"',
    ].join('\n');
    expect(parseDshowDevices(stderr)).toEqual([
      { id: '@device_cm_{33D9A762}\\wave_{AAAA}', name: 'Dante: Stage Box' },
      { id: '@device_cm_{33D9A762}\\wave_{BBBB}', name: 'USB Audio CODEC' },
      { id: '@device_cm_{33D9A762}\\wave_{CCCC}', name: 'USB Audio CODEC' },
    ]);
  });

  it('finds nothing where there are no audio devices', () => {
    expect(parseDshowDevices('')).toEqual([]);
    const stderr = [
      '[dshow @ 000001e3a1f8d5c0] "Integrated Webcam" (video)',
      `[dshow @ 000001e3a1f8d5c0]   Alternative name "${webcam}"`,
      '[dshow @ 000001e3a1f8d5c0] Could not enumerate audio only devices (or none found).',
    ].join('\n');
    expect(parseDshowDevices(stderr)).toEqual([]);
  });
});

describe('parsePactlSources', () => {
  it('reads the sources of a PulseAudio server, marking the monitors', () => {
    const stdout = [
      '0\talsa_output.pci-0000_00_1f.3.analog-stereo.monitor\tmodule-alsa-card.c\ts16le 2ch 44100Hz\tSUSPENDED',
      '1\talsa_input.pci-0000_00_1f.3.analog-stereo\tmodule-alsa-card.c\ts16le 2ch 44100Hz\tRUNNING',
      '5\talsa_input.usb-Focusrite_Scarlett_2i2_USB_Y8ABCDE123456-00.analog-stereo\tmodule-alsa-card.c\ts32le 2ch 48000Hz\tIDLE',
      '',
    ].join('\n');
    expect(parsePactlSources(stdout)).toEqual([
      {
        id: 'alsa_output.pci-0000_00_1f.3.analog-stereo.monitor',
        name: 'alsa_output.pci-0000_00_1f.3.analog-stereo.monitor (monitor of an output, not a microphone)',
        backend: 'pulse',
      },
      {
        id: 'alsa_input.pci-0000_00_1f.3.analog-stereo',
        name: 'alsa_input.pci-0000_00_1f.3.analog-stereo',
        backend: 'pulse',
      },
      {
        id: 'alsa_input.usb-Focusrite_Scarlett_2i2_USB_Y8ABCDE123456-00.analog-stereo',
        name: 'alsa_input.usb-Focusrite_Scarlett_2i2_USB_Y8ABCDE123456-00.analog-stereo',
        backend: 'pulse',
      },
    ]);
  });

  it('reads the same listing from PipeWire', () => {
    const stdout = [
      '49\talsa_output.pci-0000_00_1f.3.analog-stereo.monitor\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED',
      '50\talsa_input.pci-0000_00_1f.3.analog-stereo\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED',
    ].join('\n');
    expect(parsePactlSources(stdout).map((device) => device.id)).toEqual([
      'alsa_output.pci-0000_00_1f.3.analog-stereo.monitor',
      'alsa_input.pci-0000_00_1f.3.analog-stereo',
    ]);
  });

  it('skips lines that are not sources', () => {
    expect(parsePactlSources('')).toEqual([]);
    expect(
      parsePactlSources('Connection failure: Connection refused\npa_context_connect() failed\n'),
    ).toEqual([]);
  });
});

describe('parseArecordDevices', () => {
  it('reads device names and joins their descriptions', () => {
    const stdout = [
      'null',
      '    Discard all samples (playback) or generate zero samples (capture)',
      'default',
      '    Default ALSA Output (currently PipeWire Media Server)',
      'sysdefault:CARD=PCH',
      '    HDA Intel PCH, ALC3246 Analog',
      '    Default Audio Device',
      'hw:CARD=USB,DEV=0',
      '    Scarlett 2i2 USB, USB Audio',
      '    Direct hardware device without any conversions',
      'plughw:CARD=USB,DEV=0',
      '    Scarlett 2i2 USB, USB Audio',
      '    Hardware device with all software conversions',
      '',
    ].join('\n');
    expect(parseArecordDevices(stdout)).toEqual([
      { id: 'default', name: 'Default ALSA Output (currently PipeWire Media Server)', backend: 'alsa' },
      {
        id: 'sysdefault:CARD=PCH',
        name: 'HDA Intel PCH, ALC3246 Analog, Default Audio Device',
        backend: 'alsa',
      },
      {
        id: 'hw:CARD=USB,DEV=0',
        name: 'Scarlett 2i2 USB, USB Audio, Direct hardware device without any conversions',
        backend: 'alsa',
      },
      {
        id: 'plughw:CARD=USB,DEV=0',
        name: 'Scarlett 2i2 USB, USB Audio, Hardware device with all software conversions',
        backend: 'alsa',
      },
    ]);
  });

  it('names a device without a description after its id', () => {
    expect(parseArecordDevices('pipewire\njack\n    JACK Audio Connection Kit\n')).toEqual([
      { id: 'pipewire', name: 'pipewire', backend: 'alsa' },
      { id: 'jack', name: 'JACK Audio Connection Kit', backend: 'alsa' },
    ]);
  });

  it('finds nothing in empty output', () => {
    expect(parseArecordDevices('')).toEqual([]);
  });
});

describe('listInputDevices', () => {
  /** A runner that plays back canned results and records what was asked of it. */
  function recorded(results: Record<string, CommandResult | Error>) {
    const calls: [string, string[]][] = [];
    const run: CommandRunner = async (command, args) => {
      calls.push([command, args]);
      const result = results[command];
      if (!result) throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
      if (result instanceof Error) throw result;
      return result;
    };
    return { calls, run };
  }
  const ok = (stdout: string): CommandResult => ({ code: 0, stdout, stderr: '' });
  const pactlListing = '1\talsa_input.pci-0000_00_1f.3.analog-stereo\tPipeWire\ts32le 2ch 48000Hz\tIDLE\n';
  const arecordListing = 'default\n    Default ALSA Output\n';

  it('asks pactl on Linux', async () => {
    const { calls, run } = recorded({ pactl: ok(pactlListing), arecord: ok(arecordListing) });
    expect(await listInputDevices('linux', { run })).toEqual([
      {
        id: 'alsa_input.pci-0000_00_1f.3.analog-stereo',
        name: 'alsa_input.pci-0000_00_1f.3.analog-stereo',
        backend: 'pulse',
      },
    ]);
    expect(calls).toEqual([['pactl', ['list', 'short', 'sources']]]);
  });

  it('falls back to arecord when pactl is not installed', async () => {
    const { calls, run } = recorded({ arecord: ok(arecordListing) });
    expect(await listInputDevices('linux', { run })).toEqual([
      { id: 'default', name: 'Default ALSA Output', backend: 'alsa' },
    ]);
    expect(calls).toEqual([
      ['pactl', ['list', 'short', 'sources']],
      ['arecord', ['-L']],
    ]);
  });

  it('falls back to arecord when pactl cannot reach a sound server', async () => {
    const refused: CommandResult = {
      code: 1,
      stdout: '',
      stderr: 'Connection failure: Connection refused\n',
    };
    const { run } = recorded({ pactl: refused, arecord: ok(arecordListing) });
    expect(await listInputDevices('linux', { run })).toEqual([
      { id: 'default', name: 'Default ALSA Output', backend: 'alsa' },
    ]);
  });

  it('believes a sound server that reports no sources', async () => {
    const { calls, run } = recorded({ pactl: ok(''), arecord: ok(arecordListing) });
    expect(await listInputDevices('linux', { run })).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('says what to install when Linux has neither tool', async () => {
    const { run } = recorded({});
    await expect(listInputDevices('linux', { run })).rejects.toThrow(
      /neither "pactl list short sources".*alsa-utils/,
    );
  });

  it('runs the AVFoundation listing on macOS and reads it from stderr, whatever the exit code', async () => {
    const stderr = [
      '[AVFoundation indev @ 0x7f9d5b704a40] AVFoundation audio devices:',
      '[AVFoundation indev @ 0x7f9d5b704a40] [0] MacBook Pro Microphone',
      'Error opening input files: Input/output error',
    ].join('\n');
    const { calls, run } = recorded({ ffmpeg: { code: 251, stdout: '', stderr } });
    expect(await listInputDevices('darwin', { run })).toEqual([
      { id: 'MacBook Pro Microphone', name: 'MacBook Pro Microphone' },
    ]);
    expect(calls).toEqual([
      ['ffmpeg', ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', '']],
    ]);
  });

  it('runs the DirectShow listing on Windows, with the ffmpeg it was given', async () => {
    const stderr = [
      '[dshow @ 000001e3a1f8d5c0] "Microphone (Realtek(R) Audio)" (audio)',
      '[dshow @ 000001e3a1f8d5c0]   Alternative name "@device_cm_{33D9A762}\\wave_{AAAA}"',
    ].join('\r\n');
    const binary = 'C:\\Tools\\ffmpeg.exe';
    const { calls, run } = recorded({ [binary]: { code: 1, stdout: '', stderr } });
    expect(await listInputDevices('win32', { run, binary })).toEqual([
      { id: 'Microphone (Realtek(R) Audio)', name: 'Microphone (Realtek(R) Audio)' },
    ]);
    expect(calls).toEqual([
      [binary, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy']],
    ]);
  });

  it('explains how to get ffmpeg when it is missing', async () => {
    const { run } = recorded({});
    await expect(listInputDevices('darwin', { run })).rejects.toThrow(
      /ffmpeg was not found \(tried "ffmpeg"\)/,
    );
    await expect(listInputDevices('win32', { run })).rejects.toThrow(/ffmpeg was not found/);
  });

  it('really runs the command: a binary that does not exist is reported as missing', async () => {
    const binary = temp.path('no-such-ffmpeg');
    await expect(listInputDevices('darwin', { binary })).rejects.toThrow(
      `ffmpeg was not found (tried "${binary}")`,
    );
  });

  it('says so when the platform is not supported', async () => {
    await expect(listInputDevices('aix')).rejects.toThrow(/not supported on aix/);
  });
});

// ---------------------------------------------------------------------------------------------------------
// The process, with a stand-in for ffmpeg
// ---------------------------------------------------------------------------------------------------------

let fakes = 0;

/**
 * Writes a program that stands in for ffmpeg and returns its path: a shell wrapper around a Node script, so
 * that every way a child process can behave is tested without the real thing, and the same on every run.
 */
async function fakeFfmpeg(script: string): Promise<string> {
  fakes += 1;
  const scriptPath = temp.path(`fake-ffmpeg-${fakes}.cjs`);
  const wrapperPath = temp.path(`fake-ffmpeg-${fakes}`);
  // Should a test fail before it stops its stand-in, the stand-in ends itself and does not linger.
  await writeFile(scriptPath, `setTimeout(() => process.exit(0), 30_000).unref();\n${script}`);
  await writeFile(wrapperPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, {
    mode: 0o755,
  });
  return wrapperPath;
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    // A killed process whose parent has gone stays in the table as a zombie until init collects it, and
    // still answers to signal 0. Linux shows the state after the name in /proc; elsewhere, trust the signal.
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
  } catch {
    return true;
  }
}

const FRAME = `Buffer.alloc(${AUDIO_FRAME_BYTES}, 1)`;

// The stand-in is a shell script, which Windows cannot run as a program.
describe.skipIf(process.platform === 'win32')('FfmpegSource and its child process', () => {
  it('frames whatever the process writes and pads the last frame when it exits cleanly', async () => {
    const binary = await fakeFfmpeg(`
      const pcm = Buffer.alloc(5001, 1);
      process.stdout.write(pcm.subarray(0, 1001));
      setTimeout(() => process.stdout.write(pcm.subarray(1001)), 30);
    `);
    const frames = await collect(new FfmpegSource({ mode: 'file', input: 'x.mp3', binary }));
    expect(frames).toHaveLength(2);
    expect(hasContinuousOffsets(frames)).toBe(true);
    expect(frames[0]!.pcm.every((byte) => byte === 1)).toBe(true);
    // 5001 bytes: 1800 whole bytes of audio in the second frame, a dangling half sample dropped, zeros after.
    expect(frames[1]!.pcm.subarray(0, 1800).every((byte) => byte === 1)).toBe(true);
    expect(frames[1]!.pcm.subarray(1800).every((byte) => byte === 0)).toBe(true);
  });

  it('starts the process with the command line of its mode, colours off', async () => {
    const report = temp.path('argv.json');
    const binary = await fakeFfmpeg(`
      const report = { argv: process.argv.slice(2), noColor: process.env.AV_LOG_FORCE_NOCOLOR };
      require('node:fs').writeFileSync(${JSON.stringify(report)}, JSON.stringify(report));
    `);
    const file = new FfmpegSource({ mode: 'file', input: 'talk.mp3', realtime: true, startMs: 2500, binary });
    expect(await collect(file)).toEqual([]);
    expect(JSON.parse(await readFile(report, 'utf8'))).toEqual({
      argv: ffmpegFileArgs({ input: 'talk.mp3', realtime: true, startMs: 2500 }),
      noColor: '1',
    });

    const device = new FfmpegSource({
      mode: 'device',
      platform: 'linux',
      device: 'hw:1',
      backend: 'alsa',
      binary,
    });
    expect(await collect(device)).toEqual([]);
    expect(JSON.parse(await readFile(report, 'utf8')).argv).toEqual(
      ffmpegDeviceArgs({ platform: 'linux', device: 'hw:1', backend: 'alsa' }),
    );
  });

  it('does not start the process before the frames are asked for', async () => {
    const marker = temp.path('started');
    const binary = await fakeFfmpeg(`require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'yes');`);
    const source = new FfmpegSource({ mode: 'file', input: 'x.mp3', binary });
    source.frames();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(readFile(marker, 'utf8')).rejects.toThrow(/ENOENT/);
    await source.stop();
  });

  it('fails with what ffmpeg wrote on stderr when it exits with an error straight away', async () => {
    const binary = await fakeFfmpeg(`
      process.stderr.write('[in#0 @ 0x55d0c8a7e400] Error opening input: No such file or directory\\n');
      process.stderr.write('Error opening input file missing.mp3.\\n');
      process.exitCode = 254;
    `);
    const source = new FfmpegSource({ mode: 'file', input: 'missing.mp3', binary });
    const failure = collect(source);
    await expect(failure).rejects.toThrow(
      /ffmpeg exited with code 254 \(missing\.mp3 through ffmpeg \(fast\)\)/,
    );
    await expect(failure).rejects.toThrow(
      /Error opening input: No such file or directory\nError opening input file/,
    );
  });

  it('hands over the frames that came before a failure in the middle of the stream', async () => {
    const binary = await fakeFfmpeg(`
      process.stdout.write(${FRAME});
      process.stdout.write(${FRAME});
      process.stdout.write(Buffer.alloc(100, 1));
      process.stderr.write('[alsa @ 0x5581e0f0c700] ALSA read error: No such device\\n');
      process.exitCode = 1;
    `);
    const source = new FfmpegSource({
      mode: 'device',
      platform: 'linux',
      backend: 'alsa',
      device: 'hw:1',
      binary,
    });
    const frames: AudioFrame[] = [];
    const consuming = (async () => {
      for await (const frame of source.frames()) frames.push(frame);
    })();
    await expect(consuming).rejects.toThrow(
      /exited with code 1 \(alsa input "hw:1" through ffmpeg\):\n.*No such device/,
    );
    // The two whole frames arrived; the 100 stray bytes are not padded into a frame after an error.
    expect(frames).toHaveLength(2);
  });

  it('says so when ffmpeg fails without a word', async () => {
    const binary = await fakeFfmpeg('process.exitCode = 7;');
    const failure = collect(new FfmpegSource({ mode: 'file', input: 'x.mp3', binary }));
    await expect(failure).rejects.toThrow(/exited with code 7 .*without saying why on stderr/);
  });

  it('reports a process that was killed from outside', async () => {
    const binary = await fakeFfmpeg(`
      process.stdout.write(${FRAME}, () => process.kill(process.pid, 'SIGKILL'));
      setInterval(() => {}, 1000);
    `);
    const failure = collect(new FfmpegSource({ mode: 'file', input: 'x.mp3', binary }));
    await expect(failure).rejects.toThrow(/ffmpeg was killed by SIGKILL/);
  });

  it('keeps only the end of a long stderr', async () => {
    const binary = await fakeFfmpeg(`
      for (let i = 0; i < 2000; i += 1) process.stderr.write('[mp3 @ 0x1] Header missing, line ' + i + '\\n');
      process.stderr.write('the last line\\n');
      process.exitCode = 1;
    `);
    const error = await collect(new FfmpegSource({ mode: 'file', input: 'x.mp3', binary })).catch(
      (e: Error) => e,
    );
    expect(error).toBeInstanceOf(Error);
    const { message } = error as Error;
    expect(message.length).toBeLessThan(4500);
    expect(message).toMatch(/line 1999\nthe last line$/);
    expect(message).not.toContain('line 100\n');
  });

  it('kills the process on stop and resolves only when it is gone', async () => {
    const pidFile = temp.path('endless.pid');
    const binary = await fakeFfmpeg(`
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      setInterval(() => process.stdout.write(${FRAME}), 5);
    `);
    const source = new FfmpegSource({ mode: 'device', platform: 'linux', binary });
    const frames: AudioFrame[] = [];
    let pid = 0;
    for await (const frame of source.frames()) {
      frames.push(frame);
      if (frames.length === 3) {
        pid = Number(await readFile(pidFile, 'utf8'));
        expect(isRunning(pid)).toBe(true);
        await source.stop();
        expect(isRunning(pid)).toBe(false);
      }
    }
    // Stopping ends the iteration, without an error for the signal that ended ffmpeg.
    expect(frames).toHaveLength(3);
    expect(pid).toBeGreaterThan(0);
  });

  it('ends a pull that is waiting for audio when stopped', async () => {
    const pidFile = temp.path('quiet.pid');
    // A capture that has gone quiet: one frame, then nothing.
    const binary = await fakeFfmpeg(`
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      process.stdout.write(${FRAME});
      setInterval(() => {}, 1000);
    `);
    const source = new FfmpegSource({ mode: 'device', platform: 'linux', binary });
    const iterator = source.frames()[Symbol.asyncIterator]();
    expect((await iterator.next()).value?.offsetMs).toBe(0);
    const waiting = iterator.next();
    await new Promise((resolve) => setTimeout(resolve, 30));
    await source.stop();
    expect(await waiting).toEqual({ done: true, value: undefined });
    expect(isRunning(Number(await readFile(pidFile, 'utf8')))).toBe(false);
  });

  it('kills a process that ignores the polite signal, after the grace period', async () => {
    const pidFile = temp.path('stubborn.pid');
    const binary = await fakeFfmpeg(`
      process.on('SIGTERM', () => {});
      process.stdout.on('error', () => {});
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      process.stdout.write(${FRAME});
      setInterval(() => {}, 1000);
    `);
    const source = new FfmpegSource({ mode: 'device', platform: 'linux', binary, killGraceMs: 150 });
    const iterator = source.frames()[Symbol.asyncIterator]();
    await iterator.next();
    const pid = Number(await readFile(pidFile, 'utf8'));
    const started = performance.now();
    await source.stop();
    const took = performance.now() - started;
    expect(isRunning(pid)).toBe(false);
    // It had its 150 ms, and not the default two seconds.
    expect(took).toBeGreaterThan(120);
    expect(took).toBeLessThan(1500);
    expect(await iterator.next()).toEqual({ done: true, value: undefined });
  });

  it('kills the process when the consumer walks away', async () => {
    const pidFile = temp.path('abandoned.pid');
    const binary = await fakeFfmpeg(`
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      setInterval(() => process.stdout.write(${FRAME}), 5);
    `);
    const source = new FfmpegSource({ mode: 'device', platform: 'linux', binary });
    for await (const frame of source.frames()) {
      if (frame.offsetMs === 200) break;
    }
    expect(isRunning(Number(await readFile(pidFile, 'utf8')))).toBe(false);
  });

  it('takes the process down with it when Seeker exits without stopping the source', async () => {
    const pidFile = temp.path('orphan.pid');
    // A capture that has gone quiet: it never writes again, so a closed pipe alone would not end it.
    const binary = await fakeFfmpeg(`
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      process.stdout.write(${FRAME});
      setInterval(() => {}, 1000);
    `);
    const program = temp.path('exits-early.ts');
    await writeFile(
      program,
      `import { FfmpegSource } from ${JSON.stringify(new URL('./ffmpeg.ts', import.meta.url).href)};
       const source = new FfmpegSource({ mode: 'device', platform: 'linux', binary: ${JSON.stringify(binary)} });
       for await (const frame of source.frames()) process.exit(frame.offsetMs);
      `,
    );
    execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', program], { stdio: 'ignore' });
    const pid = Number(await readFile(pidFile, 'utf8'));
    await expect.poll(() => isRunning(pid), { timeout: 5000 }).toBe(false);
  });

  it('holds a fast decoder back instead of buffering its whole output', async () => {
    const progress = temp.path('written');
    // Tries to write 64 MB as fast as the pipe takes it, noting how far it got.
    const binary = await fakeFfmpeg(`
      const fs = require('node:fs');
      const chunk = Buffer.alloc(64 * 1024, 1);
      let written = 0;
      const pump = () => {
        while (written < 64 * 1024 * 1024) {
          written += chunk.length;
          fs.writeFileSync(${JSON.stringify(progress)}, String(written));
          if (!process.stdout.write(chunk)) return process.stdout.once('drain', pump);
        }
      };
      pump();
    `);
    const source = new FfmpegSource({ mode: 'file', input: 'x.mp3', binary });
    const iterator = source.frames()[Symbol.asyncIterator]();
    await iterator.next();
    // The consumer takes one frame and stops pulling; the writer must stall after a few pipe buffers.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(Number(await readFile(progress, 'utf8'))).toBeLessThan(8 * 1024 * 1024);
    await source.stop();
  });
});

describe('FfmpegSource', () => {
  it('explains how to get ffmpeg when the binary is missing', async () => {
    const binary = temp.path('no-such-ffmpeg');
    const failure = collect(new FfmpegSource({ mode: 'file', input: 'talk.mp3', binary }));
    await expect(failure).rejects.toThrow(`ffmpeg was not found (tried "${binary}")`);
    await expect(failure).rejects.toThrow(/brew install ffmpeg.*apt install ffmpeg.*ffmpeg\.org\/download/);
    await expect(failure).rejects.toMatchObject({ cause: { code: 'ENOENT' } });
  });

  it.skipIf(process.platform === 'win32')('explains when the binary cannot be run', async () => {
    const binary = temp.path('not-a-program');
    await writeFile(binary, 'just a text file', { mode: 0o644 });
    const failure = collect(new FfmpegSource({ mode: 'file', input: 'talk.mp3', binary }));
    await expect(failure).rejects.toThrow(`ffmpeg could not be run (tried "${binary}")`);
  });

  it('yields nothing when stopped before it starts, and may be stopped again', async () => {
    const source = new FfmpegSource({ mode: 'file', input: 'talk.mp3', binary: temp.path('no-such-ffmpeg') });
    await source.stop();
    expect(await collect(source)).toEqual([]);
    await expect(source.stop()).resolves.toBeUndefined();
  });

  it('can be consumed only once', async () => {
    const source = new FfmpegSource({ mode: 'file', input: 'talk.mp3', binary: temp.path('no-such-ffmpeg') });
    source.frames();
    expect(() => source.frames()).toThrow(/only be consumed once/);
  });

  it('refuses at construction what could never be a command line', () => {
    expect(() => new FfmpegSource({ mode: 'device', platform: 'win32' })).toThrow(
      /no default capture device/,
    );
    expect(() => new FfmpegSource({ mode: 'device', platform: 'sunos' })).toThrow(/not supported on sunos/);
    expect(() => new FfmpegSource({ mode: 'file', input: 'talk.mp3', startMs: -5 })).toThrow(RangeError);
  });

  it('describes what it listens to', () => {
    expect(new FfmpegSource({ mode: 'file', input: 'talk.mp3' }).describe()).toBe(
      'talk.mp3 through ffmpeg (fast)',
    );
    expect(new FfmpegSource({ mode: 'file', input: 'talk.mp3', realtime: true }).describe()).toBe(
      'talk.mp3 through ffmpeg (realtime)',
    );
    expect(new FfmpegSource({ mode: 'device', platform: 'darwin' }).describe()).toBe(
      'avfoundation input "default" through ffmpeg',
    );
    expect(new FfmpegSource({ mode: 'device', platform: 'win32', device: 'Mixer' }).describe()).toBe(
      'dshow input "Mixer" through ffmpeg',
    );
    expect(new FfmpegSource({ mode: 'device', platform: 'linux', backend: 'alsa' }).describe()).toBe(
      'alsa input "default" through ffmpeg',
    );
    expect(new FfmpegSource({ mode: 'file', input: 'talk.mp3' }).id).toBe('ffmpeg');
  });
});

// ---------------------------------------------------------------------------------------------------------
// The real ffmpeg
// ---------------------------------------------------------------------------------------------------------

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

describe.skipIf(!hasFfmpeg)('FfmpegSource with the real ffmpeg', () => {
  let flac = '';

  beforeAll(() => {
    // One second of a 440 Hz sine, generated by ffmpeg itself, in a format the PCM reader does not know.
    flac = temp.path('sine.flac');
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
        flac,
      ],
      { stdio: 'ignore' },
    );
  });

  it('decodes a compressed file into about ten frames of the tone that went in', async () => {
    const frames = await collect(new FfmpegSource({ mode: 'file', input: flac }));
    expect(frames).toHaveLength(10);
    expect(hasContinuousOffsets(frames)).toBe(true);
    expect(frames.every((frame) => !isSilence(frame.pcm))).toBe(true);
    const audio = joinFrames(frames);
    expect(Math.abs(risingZeroCrossings(audio) - 440)).toBeLessThanOrEqual(2);
    // lavfi's sine is an eighth of full scale; nearly all of it is still at 440 Hz after 44.1 kHz to 16 kHz.
    expect(toneAmplitude(audio, 440)).toBeCloseTo(0.125, 2);
  });

  it('skips into the file with startMs', async () => {
    const frames = await collect(new FfmpegSource({ mode: 'file', input: flac, startMs: 500 }));
    expect(frames).toHaveLength(5);
    expect(frames.every((frame) => !isSilence(frame.pcm))).toBe(true);
  });

  it('loops a file until stopped', async () => {
    const source = new FfmpegSource({ mode: 'file', input: flac, loop: true });
    const frames = await collect(source, 25);
    expect(frames).toHaveLength(25);
    expect(hasContinuousOffsets(frames)).toBe(true);
    expect(frames.every((frame) => !isSilence(frame.pcm))).toBe(true);
  });

  it('paces itself in realtime mode', async () => {
    const started = performance.now();
    const frames = await collect(new FfmpegSource({ mode: 'file', input: flac, realtime: true }));
    expect(frames).toHaveLength(10);
    // A second of audio cannot arrive in no time; how much of a head start ffmpeg allows depends on its version.
    expect(performance.now() - started).toBeGreaterThan(300);
  });

  it('opens a path marked with file: as it is written, colon and all', async () => {
    const awkward = temp.path('sermon: part 1.flac');
    await writeFile(awkward, await readFile(flac));
    expect(await collect(new FfmpegSource({ mode: 'file', input: `file:${awkward}` }))).toHaveLength(10);
  });

  it('fails with the reason ffmpeg gives for a file that does not exist', async () => {
    const missing = temp.path('missing.mp3');
    const failure = collect(new FfmpegSource({ mode: 'file', input: missing }));
    await expect(failure).rejects.toThrow(/ffmpeg exited with code \d+/);
    await expect(failure).rejects.toThrow(/No such file or directory/);
  });

  it('fails with the reason ffmpeg gives for a file that is not audio', async () => {
    const garbage = temp.path('garbage.mp3');
    await writeFile(garbage, 'these are not the bytes of an MP3 file\n'.repeat(200));
    const failure = collect(new FfmpegSource({ mode: 'file', input: garbage }));
    await expect(failure).rejects.toThrow(
      /ffmpeg exited with code \d+ \(.*garbage\.mp3 through ffmpeg \(fast\)\):\n\S/,
    );
  });

  it('lists devices with the real ffmpeg without throwing, whatever the machine has', async () => {
    // On a Mac this is the true list; elsewhere ffmpeg does not know the format and nothing is found.
    expect(Array.isArray(await listInputDevices('darwin'))).toBe(true);
  });
});
