/**
 * Seeker's ears: everything that turns a sound input into 100 ms frames of 16 kHz, 16-bit, mono PCM.
 *
 * `createAudioSource` is the one place where a line of configuration ("listen to this device", "replay that
 * recording") becomes a source. The rest of Seeker sees only the `AudioSource` interface, so the room, a
 * recording of last Sunday and a generated tone are interchangeable.
 */

import { spawnSync } from 'node:child_process';
import { type Clock, systemClock } from '../core/clock.ts';
import type { AudioSource } from '../core/types.ts';
import { FfmpegSource } from './ffmpeg.ts';
import type { Pace } from './pacing.ts';
import { PcmFileSource, wavKind } from './pcm-file.ts';
import { StdinSource } from './stdin.ts';
import { SyntheticSource, type SyntheticWave } from './synthetic.ts';

export {
  type CommandResult,
  type CommandRunner,
  type FfmpegDeviceInput,
  type FfmpegFileInput,
  FfmpegSource,
  type FfmpegSourceOptions,
  ffmpegDeviceArgs,
  ffmpegFileArgs,
  type InputDevice,
  type ListInputDevicesOptions,
  listInputDevices,
  parseArecordDevices,
  parseAvfoundationDevices,
  parseDshowDevices,
  parsePactlSources,
} from './ffmpeg.ts';
export { Framer } from './framer.ts';
export { DEFAULT_MAX_GAP_MS, type KeepaliveOptions, withKeepalive } from './gapless.ts';
export { type AudioLevel, DEFAULT_SILENCE_THRESHOLD, isSilence, measureLevel } from './level.ts';
export { MAX_BURST_FRAMES, type Pace, Pacer } from './pacing.ts';
export { PcmFileSource, type PcmFileSourceOptions, wavKind } from './pcm-file.ts';
export {
  convertPcm,
  downmixToMono,
  isInternalFormat,
  LinearResampler,
  PcmConverter,
  type PcmFormat,
  pcmToSamples,
  samplesToPcm,
} from './resample.ts';
export { StdinSource } from './stdin.ts';
export { SyntheticSource, type SyntheticSourceOptions, type SyntheticWave } from './synthetic.ts';

/** Where the audio comes from, as configuration states it. */
export type AudioSpec =
  /** A live input of this machine; the system's default one when `device` is left out. */
  | { kind: 'device'; device?: string; backend?: 'pulse' | 'alsa' }
  /** A recording on disk. */
  | { kind: 'file'; path: string; pace?: Pace; loop?: boolean; startMs?: number }
  /** A network stream or a remote file, anything ffmpeg can open. */
  | { kind: 'url'; url: string }
  /** Raw internal-format PCM piped into Seeker. */
  | { kind: 'stdin' }
  /** Generated audio, for tests and demonstrations. */
  | { kind: 'synthetic'; wave: SyntheticWave; durationMs?: number; pace?: Pace };

// Files this module reads itself. Every other format is ffmpeg's business.
const PCM_FILE = /\.(pcm|raw|wave?)$/i;
const WAV_FILE = /\.wave?$/i;

/** Whether an `ffmpeg` that runs is on the PATH. */
export function ffmpegAvailable(): boolean {
  return spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
}

/**
 * Whether a recording is read here, without ffmpeg.
 *
 * Headerless PCM always is, and so is a WAV file that is already in the internal format: Seeker's own recordings
 * replay anywhere. A WAV in another rate, width or layout (a desk recording at 48 kHz, 24-bit) is better left to
 * ffmpeg, which filters before it resamples and reads encodings the plain reader turns away; without ffmpeg the
 * plain reader still converts 16-bit PCM, by linear interpolation.
 */
function readsDirectly(path: string): boolean {
  if (!PCM_FILE.test(path)) return false;
  if (!WAV_FILE.test(path)) return true;
  return wavKind(path) !== 'other' || !ffmpegAvailable();
}

/** Builds the source a spec describes. Nothing is opened or started until its frames are asked for. */
export function createAudioSource(spec: AudioSpec, clock: Clock = systemClock): AudioSource {
  switch (spec.kind) {
    case 'device':
      return new FfmpegSource({ mode: 'device', device: spec.device, backend: spec.backend });
    case 'file':
      if (readsDirectly(spec.path)) {
        return new PcmFileSource({
          path: spec.path,
          clock,
          pace: spec.pace,
          loop: spec.loop,
          startMs: spec.startMs,
        });
      }
      return new FfmpegSource({
        mode: 'file',
        // Marked as a file so that ffmpeg does not take a path such as "sermon: part 1.mp3" for a URL.
        input: `file:${spec.path}`,
        realtime: spec.pace !== 'fast',
        loop: spec.loop,
        startMs: spec.startMs,
      });
    case 'url':
      // Paced by ffmpeg: a remote file would otherwise arrive as fast as the network delivers it.
      return new FfmpegSource({ mode: 'file', input: spec.url, realtime: true });
    case 'stdin':
      return new StdinSource();
    case 'synthetic':
      return new SyntheticSource({ wave: spec.wave, durationMs: spec.durationMs, pace: spec.pace, clock });
    default: {
      const unknown: { kind?: unknown } = spec satisfies never;
      throw new Error(`Unknown audio source kind: ${String(unknown.kind)}`);
    }
  }
}
