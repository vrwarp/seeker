/**
 * Plays a recording from disk as if it were the room: a WAV file or headerless PCM.
 *
 * Replaying a recorded service is how Seeker is rehearsed and measured, so this source needs nothing but Node:
 * no ffmpeg and no audio device. It reads the file a piece at a time, because a two-hour recording is hundreds
 * of megabytes, and in real-time mode it hands the frames over on the clock, because the realtime model follows
 * a replay exactly the way it follows a live service.
 */

import { closeSync, openSync, readSync } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { type Clock, systemClock } from '../core/clock.ts';
import {
  AUDIO_BYTES_PER_SAMPLE,
  AUDIO_FRAME_MS,
  AUDIO_SAMPLE_RATE,
  type AudioFrame,
  type AudioSource,
} from '../core/types.ts';
import { Framer } from './framer.ts';
import { type Pace, Pacer } from './pacing.ts';
import { isInternalFormat, PcmConverter, type PcmFormat } from './resample.ts';

/** Which file a `PcmFileSource` plays, and how. */
export interface PcmFileSourceOptions {
  /** A `.wav` file, or headerless 16-bit little-endian PCM under any other name (`.pcm`, `.raw`). */
  path: string;
  clock?: Clock;
  /** `realtime` (the default) hands over one frame every 100 ms; `fast` as quickly as they are pulled. */
  pace?: Pace;
  /** When the file ends, carry on from its beginning without a seam, until `stop()`. */
  loop?: boolean;
  /** Skip this much of the file before the first frame. Frame offsets still start at 0. */
  startMs?: number;
  /** Headerless files only: samples per second, 16000 unless given. A WAV file states its own. */
  sampleRate?: number;
  /** Headerless files only: interleaved channels, 1 unless given. A WAV file states its own. */
  channels?: number;
}

/** Where the samples sit in a file, and in which layout. */
interface PcmLayout extends PcmFormat {
  /** Byte position of the first sample. */
  start: number;
  /** Bytes of audio from `start`. */
  bytes: number;
}

// About two seconds of internal-format audio per read: large enough to make a fast replay cheap, small enough
// that memory use does not depend on the length of the recording.
const READ_BYTES = 64 * 1024;

const WAVE_FORMAT_PCM = 0x0001;
const WAVE_FORMAT_EXTENSIBLE = 0xfffe;
// An extensible header names its encoding with a GUID: the plain format tag in the first two bytes, then this.
const SUBFORMAT_GUID_TAIL = Buffer.from('000000001000800000aa00389b71', 'hex');
// The encodings a WAV file is likely to turn up in, by format tag, for the error that turns the others away.
const WAVE_FORMAT_NAMES = new Map([
  [0x0001, 'PCM'],
  [0x0002, 'Microsoft ADPCM'],
  [0x0003, 'IEEE float'],
  [0x0006, 'A-law'],
  [0x0007, 'mu-law'],
  [0x0011, 'IMA ADPCM'],
  [0x0055, 'MP3'],
]);

/** A WAV or raw PCM file as an audio source, converted to the internal format when it is in another one. */
export class PcmFileSource implements AudioSource {
  readonly id = 'pcm-file';
  readonly #path: string;
  readonly #clock: Clock;
  readonly #pace: Pace;
  readonly #loop: boolean;
  readonly #startMs: number;
  readonly #rawFormat: PcmFormat;
  readonly #abort = new AbortController();
  #file: FileHandle | null = null;
  #consumed = false;

  constructor(options: PcmFileSourceOptions) {
    const { startMs = 0, sampleRate = AUDIO_SAMPLE_RATE, channels = 1 } = options;
    if (!(startMs >= 0 && Number.isFinite(startMs))) {
      throw new RangeError(`startMs must be zero or more, got ${startMs}`);
    }
    if (!Number.isInteger(sampleRate) || sampleRate < 1) {
      throw new RangeError(`sampleRate must be a positive integer, got ${sampleRate}`);
    }
    if (!Number.isInteger(channels) || channels < 1) {
      throw new RangeError(`channels must be a positive integer, got ${channels}`);
    }
    this.#path = options.path;
    this.#clock = options.clock ?? systemClock;
    this.#pace = options.pace ?? 'realtime';
    this.#loop = options.loop ?? false;
    this.#startMs = startMs;
    this.#rawFormat = { sampleRate, channels };
  }

  describe(): string {
    return `${this.#path} (${this.#pace}${this.#loop ? ', looping' : ''})`;
  }

  frames(): AsyncIterable<AudioFrame> {
    if (this.#consumed) throw new Error('PcmFileSource.frames() can only be consumed once');
    this.#consumed = true;
    return this.#run();
  }

  async stop(): Promise<void> {
    this.#abort.abort();
    // The consumer may never pull again, so the file is closed here and not left to the iterator's cleanup.
    await this.#file?.close();
  }

  async *#run(): AsyncGenerator<AudioFrame, void, undefined> {
    const signal = this.#abort.signal;
    if (signal.aborted) return;
    const startedAt = this.#clock.now();
    const file = await open(this.#path, 'r');
    this.#file = file;
    try {
      if (signal.aborted) return;
      const layout = /\.wave?$/i.test(this.#path)
        ? await readWavLayout(file, this.#path)
        : { ...this.#rawFormat, start: 0, bytes: (await file.stat()).size };
      // A frame is due once the 100 ms it holds have gone by, as with a microphone.
      const pacer = this.#pace === 'realtime' ? new Pacer(this.#clock, startedAt + AUDIO_FRAME_MS) : null;
      const framer = new Framer();
      const converter = isInternalFormat(layout) ? null : new PcmConverter(layout);
      const buffer = Buffer.allocUnsafe(READ_BYTES);

      // Only whole sample frames are played: a cut-off one would shift every channel after a loop.
      const blockBytes = layout.channels * AUDIO_BYTES_PER_SAMPLE;
      let end = layout.start + layout.bytes - (layout.bytes % blockBytes);
      const skipBlocks = Math.floor((this.#startMs * layout.sampleRate) / 1000);
      let position = Math.min(end, layout.start + skipBlocks * blockBytes);

      for (;;) {
        if (signal.aborted) return;
        const atEnd = position >= end;
        if (atEnd && this.#loop && end > layout.start) {
          // Nothing is flushed at the seam, so the last samples run straight into the first ones.
          position = layout.start;
          continue;
        }
        let frames: AudioFrame[];
        if (atEnd) {
          frames = converter ? framer.push(converter.flush()) : [];
          const padded = framer.flush();
          if (padded) frames.push(padded);
        } else {
          const want = Math.min(buffer.length, end - position);
          const { bytesRead } = await file.read(buffer, 0, want, position);
          // The file became shorter while it was being played: what was read is all there is.
          if (bytesRead === 0) end = position;
          position += bytesRead;
          const chunk = buffer.subarray(0, bytesRead);
          frames = framer.push(converter ? converter.push(chunk) : chunk);
        }
        for (const frame of frames) {
          if (pacer && !(await pacer.wait(signal))) return;
          if (signal.aborted) return;
          yield frame;
        }
        if (atEnd) return;
      }
    } catch (error) {
      // stop() closes the file, and a read that was about to start then fails. That is the stop, not an error.
      if (signal.aborted) return;
      throw error;
    } finally {
      await file.close();
    }
  }
}

/** Finds the samples in a WAV file: walks the RIFF chunks to `fmt ` and `data`, skipping every other one. */
async function readWavLayout(file: FileHandle, path: string): Promise<PcmLayout> {
  const { size } = await file.stat();
  const riff = await readAt(file, 0, 12);
  const container = riff.toString('latin1', 0, 4);
  // RF64 and BW64 are the 64-bit variants for recordings over 4 GB; RIFX is big-endian.
  const isWave = riff.length === 12 && riff.toString('latin1', 8, 12) === 'WAVE';
  if (!isWave || !['RIFF', 'RF64', 'BW64', 'RIFX'].includes(container)) {
    throw new Error(`${path} is not a WAV file: it does not start with a RIFF/WAVE header`);
  }
  if (container !== 'RIFF') {
    throw new Error(
      `${path}: ${container} WAV files are not supported, only plain RIFF. ${conversionHint(path)}`,
    );
  }

  let format: PcmFormat | null = null;
  let position = 12;
  while (position + 8 <= size) {
    const header = await readAt(file, position, 8);
    const id = header.toString('latin1', 0, 4);
    const length = header.readUInt32LE(4);
    const body = position + 8;
    if (id === 'fmt ') {
      format = parseWavFormat(await readAt(file, body, Math.min(length, 40)), path);
    } else if (id === 'data') {
      if (!format) throw new Error(`${path}: the WAV "data" chunk comes before any "fmt " chunk`);
      const available = size - body;
      // A recorder that cannot seek back to fill in the length (ffmpeg writing to a pipe) leaves 0 or the
      // maximum there; the audio then runs to the end of the file.
      const unknown = length === 0 || length === 0xffffffff;
      return { ...format, start: body, bytes: unknown ? available : Math.min(length, available) };
    }
    // Chunks are padded to an even length.
    position = body + length + (length % 2);
  }
  throw new Error(`${path}: WAV file has no "${format ? 'data' : 'fmt '}" chunk`);
}

/** Reads the `fmt ` chunk, accepting 16-bit PCM in a plain or an extensible header and nothing else. */
function parseWavFormat(fmt: Buffer, path: string): PcmFormat {
  if (fmt.length < 16) throw new Error(`${path}: the WAV "fmt " chunk is cut short`);
  const tag = fmt.readUInt16LE(0);
  const channels = fmt.readUInt16LE(2);
  const sampleRate = fmt.readUInt32LE(4);
  const bits = fmt.readUInt16LE(14);
  let encoding = tag;
  if (tag === WAVE_FORMAT_EXTENSIBLE) {
    if (fmt.length < 40 || !fmt.subarray(26, 40).equals(SUBFORMAT_GUID_TAIL)) {
      throw new Error(
        `${path}: unsupported WAV encoding: an extensible header with an unknown sub-format. ` +
          conversionHint(path),
      );
    }
    encoding = fmt.readUInt16LE(24);
  }
  if (encoding !== WAVE_FORMAT_PCM || bits !== 16) {
    const name = WAVE_FORMAT_NAMES.get(encoding) ?? 'unknown';
    const code = `0x${encoding.toString(16).padStart(4, '0')}`;
    throw new Error(
      `${path}: unsupported WAV encoding: ${bits}-bit ${name} (format ${code}). ` +
        `Only 16-bit PCM is read directly. ${conversionHint(path)}`,
    );
  }
  if (channels < 1 || sampleRate < 1) {
    throw new Error(`${path}: the WAV header declares ${channels} channels at ${sampleRate} Hz`);
  }
  return { sampleRate, channels };
}

/**
 * What a look at a WAV file's header says about reading it:
 *
 * - `internal`: already 16 kHz, 16-bit, mono PCM, so its samples are the frames as they stand;
 * - `other`: a WAV in another rate, width, channel count or encoding, which has to be converted;
 * - `unreadable`: missing, not a RIFF/WAVE file, or without a format chunk near its start.
 *
 * Synchronous and small, for deciding which reader a file gets before anything is played.
 */
export function wavKind(path: string): 'internal' | 'other' | 'unreadable' {
  let file: number;
  try {
    file = openSync(path, 'r');
  } catch {
    return 'unreadable';
  }
  try {
    const read = (position: number, length: number): Buffer => {
      const buffer = Buffer.alloc(length);
      return buffer.subarray(0, readSync(file, buffer, 0, length, position));
    };
    const riff = read(0, 12);
    if (riff.length < 12 || riff.toString('latin1', 8, 12) !== 'WAVE') return 'unreadable';
    if (riff.toString('latin1', 0, 4) !== 'RIFF') return 'other';
    // The format chunk comes first in practice; a few metadata chunks may precede it.
    let position = 12;
    for (let chunk = 0; chunk < 16; chunk += 1) {
      const header = read(position, 8);
      if (header.length < 8) return 'unreadable';
      const length = header.readUInt32LE(4);
      if (header.toString('latin1', 0, 4) === 'fmt ') {
        const fmt = read(position + 8, Math.min(length, 40));
        if (fmt.length < 16) return 'unreadable';
        let encoding = fmt.readUInt16LE(0);
        if (encoding === WAVE_FORMAT_EXTENSIBLE) {
          if (fmt.length < 40 || !fmt.subarray(26, 40).equals(SUBFORMAT_GUID_TAIL)) return 'other';
          encoding = fmt.readUInt16LE(24);
        }
        const format = { sampleRate: fmt.readUInt32LE(4), channels: fmt.readUInt16LE(2) };
        const plain = encoding === WAVE_FORMAT_PCM && fmt.readUInt16LE(14) === 16;
        return plain && isInternalFormat(format) ? 'internal' : 'other';
      }
      position += 8 + length + (length % 2);
    }
    return 'unreadable';
  } catch {
    return 'unreadable';
  } finally {
    closeSync(file);
  }
}

function conversionHint(path: string): string {
  return `Convert it first, for example: ffmpeg -i "${path}" -c:a pcm_s16le converted.wav`;
}

/** Up to `length` bytes at `position`; fewer when the file ends first. */
async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}
