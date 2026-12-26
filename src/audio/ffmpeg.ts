/**
 * Audio through ffmpeg: every file format and network stream it can decode, and live capture from a sound card.
 *
 * ffmpeg does the listening and the converting and writes Seeker's internal format to its standard output;
 * this file builds its command line, cuts the output into frames and looks after the process. Looking after it
 * is most of the work: say why it died in words the operator can act on, and never leave one running after
 * Seeker has moved on, because an orphaned ffmpeg keeps the sound card open.
 *
 * The command lines follow ffmpeg's own documentation (ffmpeg.org/ffmpeg.html and ffmpeg-devices.html); the
 * shape of the device listings that are parsed here was read from its source, libavdevice/avfoundation.m and
 * dshow.c, and from pactl.c and aplay.c for the Linux tools.
 */

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import type { Readable } from 'node:stream';
import { AUDIO_SAMPLE_RATE, type AudioFrame, type AudioSource } from '../core/types.ts';
import { Framer } from './framer.ts';

// -nostdin: no interactive key commands. ffmpeg is given no standard input by Seeker either; the flag keeps
// that true for anyone who copies the command line into a terminal.
// -loglevel error: stderr then holds only what explains a failure, so it can go into the error as it is.
const GLOBAL_ARGS = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
// "-" is standard output; "-f s16le" is headerless 16-bit little-endian PCM. -vn keeps cover art and video out.
const OUTPUT_ARGS = ['-vn', '-ac', '1', '-ar', String(AUDIO_SAMPLE_RATE), '-f', 's16le', '-'];

/** A file or network stream for ffmpeg to decode. */
export interface FfmpegFileInput {
  /**
   * A path or a URL. A path that could be read as a URL ("sermon: part 1.mp3") needs a `file:` prefix, or
   * ffmpeg takes the word in front of the colon for a protocol.
   */
  input: string;
  /** Read at the speed of the recording and not as fast as it decodes. Default false. */
  realtime?: boolean;
  /** Skip this much of the input before the first frame. */
  startMs?: number;
  /** Start again from the beginning each time the input ends, until stopped. */
  loop?: boolean;
}

/** The command line that makes ffmpeg decode a file or URL to the internal format on standard output. */
export function ffmpegFileArgs(options: FfmpegFileInput): string[] {
  const { input, realtime = false, startMs = 0, loop = false } = options;
  if (!(startMs >= 0 && Number.isFinite(startMs))) {
    throw new RangeError(`startMs must be zero or more, got ${startMs}`);
  }
  const args = [...GLOBAL_ARGS];
  // -re paces reading by the timestamps in the input. From ffmpeg 6.1 on, the first half second still comes
  // at once (-readrate_initial_burst defaults to 0.5). The option is not passed to switch that off: versions
  // before 6.1 do not know it and refuse to start.
  if (realtime) args.push('-re');
  if (loop) args.push('-stream_loop', '-1');
  if (startMs > 0) args.push('-ss', (startMs / 1000).toFixed(3));
  args.push('-i', input, ...OUTPUT_ARGS);
  return args;
}

/** A sound input for ffmpeg to capture from. */
export interface FfmpegDeviceInput {
  /** The operating system whose capture interface to use. Default: the one Seeker runs on. */
  platform?: NodeJS.Platform;
  /**
   * The input, by the `id` that `listInputDevices()` gives it. Leave out for the system's default input, which
   * macOS and Linux have and Windows does not.
   */
  device?: string;
  /** Linux only: PulseAudio (also served by PipeWire), the default, or ALSA directly. */
  backend?: 'pulse' | 'alsa';
}

/** The command line that makes ffmpeg capture a live input to the internal format on standard output. */
export function ffmpegDeviceArgs(options: FfmpegDeviceInput = {}): string[] {
  return [...GLOBAL_ARGS, ...captureInput(options).args, ...OUTPUT_ARGS];
}

/** The input half of a capture command line, and how to call the device in a log. */
function captureInput(options: FfmpegDeviceInput): { args: string[]; label: string } {
  const { platform = process.platform, backend = 'pulse' } = options;
  // An empty name means "not chosen", which is what a blank field in a configuration file comes out as.
  const device = options.device || undefined;
  switch (platform) {
    case 'darwin':
      // AVFoundation takes "video:audio"; an empty video half captures sound only.
      return {
        args: ['-f', 'avfoundation', '-i', `:${device ?? 'default'}`],
        label: `avfoundation input "${device ?? 'default'}"`,
      };
    case 'win32':
      if (device === undefined) {
        throw new Error(
          'On Windows there is no default capture device for ffmpeg: name the one to listen to. ' +
            'listInputDevices() lists them, as does: ffmpeg -list_devices true -f dshow -i dummy',
        );
      }
      return { args: ['-f', 'dshow', '-i', `audio=${device}`], label: `dshow input "${device}"` };
    case 'linux':
      return {
        args: ['-f', backend, '-i', device ?? 'default'],
        label: `${backend} input "${device ?? 'default'}"`,
      };
    default:
      throw new Error(
        `Live capture is not supported on ${platform}. Pipe raw PCM into Seeker's standard input instead.`,
      );
  }
}

/** What an `FfmpegSource` runs: a decode of a file or URL, or a capture from a device. */
export type FfmpegSourceOptions = (
  | ({ mode: 'file' } & FfmpegFileInput)
  | ({ mode: 'device' } & FfmpegDeviceInput)
) & {
  /** The ffmpeg program: a name to look up on the PATH or a full path. Default `ffmpeg`. */
  binary?: string;
  /** How long ffmpeg gets to exit when asked before it is killed outright. Default 2000 ms. */
  killGraceMs?: number;
};

const DEFAULT_KILL_GRACE_MS = 2000;
// Enough for the handful of lines ffmpeg prints when it gives up, without growing over a long capture.
const STDERR_LIMIT = 4000;

/**
 * Audio decoded or captured by an ffmpeg child process. The process starts when the frames are first asked
 * for. Iteration fails with what ffmpeg wrote on stderr when it exits with an error, at the start or hours in.
 */
export class FfmpegSource implements AudioSource {
  readonly id = 'ffmpeg';
  readonly #binary: string;
  readonly #args: string[];
  readonly #description: string;
  readonly #killGraceMs: number;
  #child: Child | null = null;
  #consumed = false;
  #stopped = false;

  /** Throws straight away when the options cannot make a command line, such as no device name on Windows. */
  constructor(options: FfmpegSourceOptions) {
    this.#binary = options.binary ?? 'ffmpeg';
    this.#killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    if (options.mode === 'file') {
      this.#args = ffmpegFileArgs(options);
      this.#description = `${options.input} through ffmpeg (${options.realtime ? 'realtime' : 'fast'})`;
    } else {
      const capture = captureInput(options);
      this.#args = [...GLOBAL_ARGS, ...capture.args, ...OUTPUT_ARGS];
      this.#description = `${capture.label} through ffmpeg`;
    }
  }

  describe(): string {
    return this.#description;
  }

  frames(): AsyncIterable<AudioFrame> {
    if (this.#consumed) throw new Error('FfmpegSource.frames() can only be consumed once');
    this.#consumed = true;
    return this.#run();
  }

  /** Ends the iteration and resolves once the ffmpeg process is gone. */
  async stop(): Promise<void> {
    this.#stopped = true;
    await this.#child?.terminate(this.#killGraceMs);
  }

  async *#run(): AsyncGenerator<AudioFrame, void, undefined> {
    if (this.#stopped) return;
    const child = new Child(this.#binary, this.#args);
    this.#child = child;
    const framer = new Framer();
    try {
      let readError: unknown = null;
      try {
        // Pulling from the pipe, not listening to it: a consumer slower than the decoder then holds ffmpeg
        // back through the pipe, and a two-hour file never sits decoded in memory.
        for await (const chunk of child.process.stdout) {
          for (const frame of framer.push(chunk as Buffer)) {
            if (this.#stopped) return;
            yield frame;
          }
        }
      } catch (error) {
        // Judged below, once it is known how ffmpeg ended: its own account is the better explanation.
        readError = error;
      }
      // After a clean end of output ffmpeg is on its way out; after a broken read it may not be.
      if (readError === null) await child.closed;
      else await child.terminate(this.#killGraceMs);
      if (this.#stopped) return;
      if (child.startError) throw startFailure(this.#binary, child.startError);
      if (child.exitCode !== 0) throw exitFailure(child, this.#description);
      if (readError !== null) throw readError;
      const last = framer.flush();
      if (last) yield last;
    } finally {
      await child.terminate(this.#killGraceMs);
    }
  }
}

/** A running ffmpeg, and how it ended. */
class Child {
  readonly process: ChildProcessByStdio<null, Readable, Readable>;
  /** Settles when the process is gone and its pipes are closed, or when it could not be started at all. */
  readonly closed: Promise<void>;
  startError: NodeJS.ErrnoException | null = null;
  exitCode: number | null = null;
  signal: NodeJS.Signals | null = null;
  stderr = '';
  #gone = false;
  #terminating: Promise<void> | null = null;

  constructor(binary: string, args: string[]) {
    this.process = spawn(binary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // Colour codes would end up in the error message.
      env: { ...process.env, AV_LOG_FORCE_NOCOLOR: '1' },
    });
    this.process.stderr.setEncoding('utf8');
    this.process.stderr.on('data', (text: string) => {
      this.stderr = (this.stderr + text).slice(-STDERR_LIMIT);
    });
    this.process.stderr.on('error', () => {});
    // Should Seeker exit without stopping its sources, ffmpeg must not outlive it. A process that is writing
    // would notice the closed pipe; a capture that has gone quiet, or a stream that hangs, never writes.
    const dieWithSeeker = () => {
      this.process.kill('SIGKILL');
    };
    process.once('exit', dieWithSeeker);
    this.closed = new Promise<void>((resolve) => {
      const settle = () => {
        this.#gone = true;
        process.removeListener('exit', dieWithSeeker);
        resolve();
      };
      this.process.on('error', (error: NodeJS.ErrnoException) => {
        // Without a pid the process never existed, and "close" is not promised to follow.
        if (this.process.pid === undefined) {
          this.startError ??= error;
          settle();
        }
      });
      this.process.once('close', (code, signal) => {
        this.exitCode = code;
        this.signal = signal;
        settle();
      });
    });
  }

  /** Makes the process go away and resolves when it has: a polite signal first, a kill after `graceMs`. */
  terminate(graceMs: number): Promise<void> {
    if (this.#gone) return Promise.resolve();
    this.#terminating ??= this.#terminate(graceMs);
    return this.#terminating;
  }

  async #terminate(graceMs: number): Promise<void> {
    // An ffmpeg blocked on a full pipe cannot act on a signal until its write returns; closing our end makes
    // the write fail at once.
    this.process.stdout.destroy();
    this.process.kill('SIGTERM');
    const timer = setTimeout(() => this.process.kill('SIGKILL'), graceMs);
    await this.closed;
    clearTimeout(timer);
  }
}

function startFailure(binary: string, cause: NodeJS.ErrnoException): Error {
  if (cause.code === 'ENOENT') {
    return new Error(
      `ffmpeg was not found (tried "${binary}"). Seeker needs it to decode audio files and to capture from a ` +
        'sound card. Install it (macOS: "brew install ffmpeg"; Debian or Ubuntu: "sudo apt install ffmpeg"; ' +
        'otherwise https://ffmpeg.org/download.html) or give the full path to the binary.',
      { cause },
    );
  }
  return new Error(`ffmpeg could not be run (tried "${binary}"): ${cause.message}`, { cause });
}

function exitFailure(child: Child, description: string): Error {
  const how =
    child.exitCode === null ? `was killed by ${child.signal}` : `exited with code ${child.exitCode}`;
  const said = child.stderr.trim();
  return new Error(`ffmpeg ${how} (${description})${said ? `:\n${said}` : ' without saying why on stderr.'}`);
}

// ---------------------------------------------------------------------------------------------------------
// Listing the inputs
// ---------------------------------------------------------------------------------------------------------

/** A sound input Seeker can capture from. */
export interface InputDevice {
  /** What to pass as the `device` of a capture. */
  id: string;
  /** What to call it in a menu. */
  name: string;
  /** Linux only: the sound system the id belongs to, to pass as the `backend` of a capture. */
  backend?: 'pulse' | 'alsa';
}

/** What a listing command printed, and its exit code (null when a signal ended it). */
export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs a program to its end. Rejects only when the program could not be run at all. */
export type CommandRunner = (command: string, args: string[]) => Promise<CommandResult>;

/** How `listInputDevices` reaches the listing tools. */
export interface ListInputDevicesOptions {
  /** The ffmpeg program, as for `FfmpegSource`. Used on macOS and Windows. */
  binary?: string;
  /** Replaces the real process runner; tests use it to play back recorded listings. */
  run?: CommandRunner;
}

// The listing commands of ffmpeg's device documentation. No "-loglevel error": the list is printed at the info
// level. ffmpeg exits with an error after printing it, which is how these commands are meant to end.
const AVFOUNDATION_LIST_ARGS = ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''];
const DSHOW_LIST_ARGS = ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'];

/**
 * The sound inputs of this machine, as the platform's own listing tool reports them: ffmpeg on macOS and
 * Windows, `pactl` on Linux with `arecord` as the fallback where no PulseAudio-compatible server runs.
 */
export async function listInputDevices(
  platform: NodeJS.Platform = process.platform,
  options: ListInputDevicesOptions = {},
): Promise<InputDevice[]> {
  const { binary = 'ffmpeg', run = runCommand } = options;
  switch (platform) {
    case 'darwin': {
      const listing = await runFfmpeg(run, binary, AVFOUNDATION_LIST_ARGS);
      return parseAvfoundationDevices(listing.stderr);
    }
    case 'win32': {
      const listing = await runFfmpeg(run, binary, DSHOW_LIST_ARGS);
      return parseDshowDevices(listing.stderr);
    }
    case 'linux': {
      const pactl = await run('pactl', ['list', 'short', 'sources']).catch(() => null);
      if (pactl?.code === 0) return parsePactlSources(pactl.stdout);
      const arecord = await run('arecord', ['-L']).catch(() => null);
      if (arecord?.code === 0) return parseArecordDevices(arecord.stdout);
      throw new Error(
        'Could not list the sound inputs: neither "pactl list short sources" (PulseAudio, PipeWire) nor ' +
          '"arecord -L" (ALSA) could be run. Install pulseaudio-utils or alsa-utils, or name the device yourself.',
      );
    }
    default:
      throw new Error(`Listing sound inputs is not supported on ${platform}.`);
  }
}

async function runFfmpeg(run: CommandRunner, binary: string, args: string[]): Promise<CommandResult> {
  try {
    return await run(binary, args);
  } catch (error) {
    throw startFailure(binary, error as NodeJS.ErrnoException);
  }
}

const runCommand: CommandRunner = (command, args) =>
  new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { encoding: 'utf8', windowsHide: true, timeout: 10_000 },
      (error, stdout, stderr) => {
        // A number is an exit code: the program ran. Anything else (ENOENT, a timeout) means it did not finish.
        if (error && typeof error.code !== 'number') reject(error);
        else resolve({ code: error ? (error.code as number) : 0, stdout, stderr });
      },
    );
  });

/** Every line of an ffmpeg log, without the "[component @ address]" it starts with. */
function logLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.replace(/^\[[^\]]* @ [^\]]*\]\s?/, ''));
}

/**
 * Reads the audio half of `ffmpeg -f avfoundation -list_devices true -i ""` (stderr).
 *
 * The id is the device's name where ffmpeg will resolve it to that device, because a name survives replugging
 * and the position in the list does not. ffmpeg reads a leading number as a position, cuts the name at a colon,
 * treats "none" and "default" as keywords and takes the first device whose name starts with what it was given;
 * a name that would trip over one of those gets its position as the id.
 */
export function parseAvfoundationDevices(stderr: string): InputDevice[] {
  const names: string[] = [];
  let inAudio = false;
  for (const line of logLines(stderr)) {
    const section = /^AVFoundation (video|audio) devices:/.exec(line);
    if (section) {
      inAudio = section[1] === 'audio';
      continue;
    }
    const entry = /^\[(\d+)\] (.+)$/.exec(line);
    if (!inAudio || !entry) continue;
    // Recent versions append the unique id and the USB serial number: "[0] Name  [uid:...] [serial:...]".
    names[Number(entry[1])] = entry[2]!.replace(/\s+\[uid:.*$/, '').trim();
  }
  const devices: InputDevice[] = [];
  names.forEach((name, index) => {
    const ambiguous =
      /^\s*[+-]?\d/.test(name) ||
      name.includes(':') ||
      name.startsWith('none') ||
      name.startsWith('default') ||
      names.slice(0, index).some((earlier) => earlier?.startsWith(name));
    devices.push({ id: ambiguous ? String(index) : name, name });
  });
  return devices;
}

/**
 * Reads the audio devices out of `ffmpeg -list_devices true -f dshow -i dummy` (stderr), in the layout ffmpeg
 * has used since 5.0 (`"Name" (audio)`) and the older one with a "DirectShow audio devices" heading.
 *
 * The id is the device's name. ffmpeg cuts a name at a colon, and two devices can share a name, so in those
 * cases the id is the "alternative name" ffmpeg prints for the purpose.
 */
export function parseDshowDevices(stderr: string): InputDevice[] {
  const found: { name: string; alternative?: string }[] = [];
  let section: string | null = null;
  let last: { name: string; alternative?: string } | null = null;
  for (const raw of logLines(stderr)) {
    const line = raw.trim();
    const heading = /^DirectShow (video|audio) devices/.exec(line);
    if (heading) {
      section = heading[1]!;
      last = null;
      continue;
    }
    const alternative = /^Alternative name "(.*)"$/.exec(line);
    if (alternative) {
      if (last) last.alternative = alternative[1]!;
      continue;
    }
    const entry = /^"(.*)"(?:\s+\(([^()]*)\))?$/.exec(line);
    if (!entry) continue;
    const kinds = entry[2]?.split(',').map((kind) => kind.trim());
    last = null;
    if (kinds ? kinds.includes('audio') : section === 'audio') {
      last = { name: entry[1]! };
      found.push(last);
    }
  }
  return found.map(({ name, alternative }) => {
    const shared = found.filter((other) => other.name === name).length > 1;
    return { id: alternative && (shared || name.includes(':')) ? alternative : name, name };
  });
}

/**
 * Reads `pactl list short sources` (stdout): one source per line, tab-separated, the name in the second
 * column. Monitors are kept, since capturing what the computer plays is sometimes exactly what is wanted, but
 * they are marked, because picked by mistake they hear nothing of the room.
 */
export function parsePactlSources(stdout: string): InputDevice[] {
  const devices: InputDevice[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const [index, source] = line.split('\t');
    if (!index || !/^\d+$/.test(index) || !source) continue;
    const name = source.endsWith('.monitor') ? `${source} (monitor of an output, not a microphone)` : source;
    devices.push({ id: source, name, backend: 'pulse' });
  }
  return devices;
}

/**
 * Reads `arecord -L` (stdout): each device name on a line of its own, its description indented underneath.
 * The `null` device is left out: it records nothing.
 */
export function parseArecordDevices(stdout: string): InputDevice[] {
  const devices: InputDevice[] = [];
  let current: { id: string; description: string[] } | null = null;
  const finish = () => {
    if (current && current.id !== 'null') {
      const name = current.description.length > 0 ? current.description.join(', ') : current.id;
      devices.push({ id: current.id, name, backend: 'alsa' });
    }
    current = null;
  };
  for (const line of stdout.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    if (/^\s/.test(line)) {
      current?.description.push(line.trim());
    } else {
      finish();
      current = { id: line.trim(), description: [] };
    }
  }
  finish();
  return devices;
}
