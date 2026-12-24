/**
 * Plays a reading of four lines of a hymn to the real model and reports what came back, slide by slide.
 *
 *   GEMINI_API_KEY=... node test/live/listen.ts                 one run, as Seeker is configured by default
 *   GEMINI_API_KEY=... node test/live/listen.ts --matrix        the four runs that the first one called for
 *   ... --profile quiet | --interruption high | --reader continuous | --thinking medium | --verbose
 *
 * Each run is one session of about forty seconds (roughly six cents). The recording and the time each line
 * starts and ends are in `fixtures/`; a continuous reading, without the pauses between lines, is cut from the
 * same recording. SEEKER_LIVE_AUDIO names another recording (16 kHz mono .wav or .pcm) to play instead.
 *
 * For each slide the report gives three times, all measured from the start of the audio:
 *
 * - when Seeker's own lyric tracker, fed the model's transcript of the room, would have shown it;
 * - when the model asked for it by saying its number;
 * - when the model asked for it by calling the function.
 *
 * It needs a direct connection: `seeker doctor` says whether a WebSocket gets through.
 */

import { readFile } from 'node:fs/promises';
import { Duplex1Brain, SPOKEN_CALL_PREFIX } from '../../src/brain/duplex1.ts';
import type { LiveEndpoint } from '../../src/brain/live/http.ts';
import type { ThinkingLevel } from '../../src/brain/live/protocol.ts';
import type { PromptProfile } from '../../src/brain/prompt.ts';
import { PositionTracker } from '../../src/core/tracker.ts';
import {
  AUDIO_FRAME_BYTES,
  type AudioFrame,
  type BrainEvent,
  type BrainUsage,
  type Item,
  type Plan,
} from '../../src/core/types.ts';
import { DEFAULT_ENGINE_POLICY } from '../../src/engine/engine.ts';
import type { Speech, SpokenLine } from './speech.ts';

/** One line per slide, as the recording reads them. */
export const item: Item = {
  id: 'live-test',
  kind: 'song',
  title: 'Amazing Grace',
  arrangement: ['Verse 1', 'Verse 2'],
  cues: [
    {
      index: 0,
      label: 'Verse 1',
      text: 'Amazing grace how sweet the sound\nthat saved a wretch like me',
      match: 'verbatim',
    },
    {
      index: 1,
      label: 'Verse 1',
      text: 'I once was lost but now am found\nwas blind but now I see',
      match: 'verbatim',
    },
    {
      index: 2,
      label: 'Verse 2',
      text: 'Twas grace that taught my heart to fear\nand grace my fears relieved',
      match: 'verbatim',
    },
    {
      index: 3,
      label: 'Verse 2',
      text: 'How precious did that grace appear\nthe hour I first believed',
      match: 'verbatim',
    },
  ],
};
export const plan: Plan = { id: 'live', title: 'Live API test', items: [item] };

export interface Variant {
  style: PromptProfile['style'];
  interruption: PromptProfile['interruption'];
  backchannel: PromptProfile['backchannel'];
  thinking: ThinkingLevel;
  /** `paused`: 2.5 seconds between lines, as recorded. `continuous`: a quarter of a second. */
  reader: 'paused' | 'continuous';
}

export const DEFAULT_VARIANT: Variant = {
  style: 'callout',
  interruption: 'default',
  backchannel: 'default',
  thinking: 'low',
  reader: 'paused',
};

/** What the first real run (2026-12-24) left to find out. */
export const MATRIX: Variant[] = [
  DEFAULT_VARIANT,
  // Does the model call the function when it has been told not to speak?
  { ...DEFAULT_VARIANT, style: 'quiet' },
  // It spoke in the pauses between lines. What does it do when there are none?
  { ...DEFAULT_VARIANT, reader: 'continuous' },
  // Google's block for a model that chimes in while the other side is still speaking.
  { ...DEFAULT_VARIANT, reader: 'continuous', interruption: 'high' },
];

export interface Asked {
  /** Slide number, from 1. */
  slide: number;
  atMs: number;
}

export interface ListenResult {
  variant: Variant;
  audio: string;
  lines: SpokenLine[];
  /** Committed pieces of the room's transcript, in order, with when each arrived. */
  room: { atMs: number; text: string }[];
  /** What the model said, one entry per utterance. */
  said: { atMs: number; text: string }[];
  byTracker: (Asked & { reason: string })[];
  bySpeech: Asked[];
  byFunction: Asked[];
  usage: BrainUsage;
  errors: string[];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const BYTES_PER_MS = 32;

/** The recorded reader and when it says each line; `fixtures/make.ts` made both. */
export async function loadReader(reader: Variant['reader'] = 'paused'): Promise<Speech | null> {
  let wav: Buffer;
  let lines: SpokenLine[];
  try {
    wav = await readFile(new URL('./fixtures/reader.wav', import.meta.url));
    ({ lines } = JSON.parse(await readFile(new URL('./fixtures/reader.json', import.meta.url), 'utf8')) as {
      lines: SpokenLine[];
    });
  } catch {
    return null;
  }
  // A canonical 44-byte header, then 16 kHz, 16-bit, mono samples: the file is written that way.
  const pcm = wav.subarray(44);
  if (reader === 'paused') return { pcm, lines };

  // The same lines with the pauses cut down to a quarter of a second: nearer to singing, which has none.
  const gap = Buffer.alloc(250 * BYTES_PER_MS);
  const parts: Buffer[] = [Buffer.alloc(1000 * BYTES_PER_MS)];
  const moved: SpokenLine[] = [];
  let at = 1000;
  for (const line of lines) {
    const spoken = pcm.subarray(line.startMs * BYTES_PER_MS, line.endMs * BYTES_PER_MS);
    const length = line.endMs - line.startMs;
    moved.push({ text: line.text, startMs: at, endMs: at + length });
    parts.push(spoken, gap);
    at += length + 250;
  }
  return { pcm: Buffer.concat(parts), lines: moved };
}

/** Frames of `pcm` at the pace of the clock. */
async function* paced(pcm: Buffer): AsyncIterable<AudioFrame> {
  const began = Date.now();
  for (let at = 0; at + AUDIO_FRAME_BYTES <= pcm.length; at += AUDIO_FRAME_BYTES) {
    const offsetMs = (at / AUDIO_FRAME_BYTES) * 100;
    await sleep(Math.max(0, began + offsetMs - Date.now()));
    yield { pcm: pcm.subarray(at, at + AUDIO_FRAME_BYTES), offsetMs };
  }
}

/**
 * One session: play the audio, then eight seconds of silence, and collect what the model and the tracker made
 * of it. `recording` plays a file of the caller's instead of the reader, without line timings.
 */
export async function listen(
  endpoint: LiveEndpoint,
  variant: Variant = DEFAULT_VARIANT,
  options: { recording?: string; verbose?: (line: string) => void } = {},
): Promise<ListenResult> {
  const speech = options.recording ? null : await loadReader(variant.reader);
  if (!speech && !options.recording) throw new Error('test/live/fixtures/reader.wav is missing');
  const brain = new Duplex1Brain({
    endpoint,
    wire: false,
    thinkingLevel: variant.thinking,
    profile: { style: variant.style, interruption: variant.interruption, backchannel: variant.backchannel },
  });
  // The tracker as the engine runs it when Seeker is armed: words of another slide first, else the end of this
  // one; and its own slide changes are taken as made.
  const tracker = new PositionTracker(
    item.cues.map((cue) => ({ index: cue.index, label: cue.label, text: cue.text })),
    item.arrangement ?? null,
  );
  tracker.anchor(0);

  const result: ListenResult = {
    variant,
    audio: options.recording ?? `the recorded reader, ${variant.reader}`,
    lines: speech?.lines ?? [],
    room: [],
    said: [],
    byTracker: [],
    bySpeech: [],
    byFunction: [],
    usage: {
      audioSeconds: 0,
      audioVideoSeconds: 0,
      thinkingInputTokens: 0,
      thinkingOutputTokens: 0,
      estimatedCostUsd: 0,
    },
    errors: [],
  };
  const speaking = new Map<string, { atMs: number; text: string }>();
  let started = Date.now();
  const note = (line: string) => options.verbose?.(`${((Date.now() - started) / 1000).toFixed(1)}s ${line}`);

  brain.on((event: BrainEvent) => {
    const atMs = Date.now() - started;
    if (event.type === 'transcript' && event.final) {
      note(`${event.source}: ${event.text}`);
      if (event.source === 'model') {
        const utterance = speaking.get(event.streamId) ?? { atMs, text: '' };
        utterance.text += event.text;
        if (!speaking.has(event.streamId)) {
          speaking.set(event.streamId, utterance);
          result.said.push(utterance);
        }
        return;
      }
      result.room.push({ atMs, text: event.text });
      tracker.feed(event.text);
      const entered = tracker.propose();
      const proposal =
        entered &&
        entered.confidence >= DEFAULT_ENGINE_POLICY.trackerConfidence &&
        entered.margin >= DEFAULT_ENGINE_POLICY.trackerMargin
          ? entered
          : tracker.atSlideEnd();
      if (proposal && proposal.confidence >= DEFAULT_ENGINE_POLICY.trackerConfidence) {
        result.byTracker.push({ slide: proposal.index + 1, atMs, reason: proposal.reason });
        tracker.anchor(proposal.index);
      }
    }
    if (event.type === 'proposal') {
      const spoken = event.callId.startsWith(SPOKEN_CALL_PREFIX);
      (spoken ? result.bySpeech : result.byFunction).push({ slide: event.index + 1, atMs });
      note(`SLIDE ${event.index + 1} by ${spoken ? 'spoken number' : 'function call'}`);
      brain.resolve(event.callId, {
        proposal: { id: 'p', source: 'model', itemId: item.id, index: event.index, at: 0 },
        allow: true,
        reason: 'ok',
        fired: true,
        currentIndex: event.index,
      });
    }
    if (event.type === 'error') {
      result.errors.push(event.message);
      note(`ERROR ${event.message}`);
    }
  });

  await brain.start({ plan, item, currentIndex: 0, resuming: false });
  started = Date.now();
  let frames = 0;
  if (speech) {
    for await (const frame of paced(speech.pcm)) {
      brain.pushAudio(frame);
      frames += 1;
    }
  } else {
    const { PcmFileSource } = await import('../../src/audio/pcm-file.ts');
    for await (const frame of new PcmFileSource({ path: options.recording!, pace: 'realtime' }).frames()) {
      brain.pushAudio(frame);
      frames += 1;
    }
  }
  // Let the model finish with trailing silence, as a room would give it.
  for (let i = 0; i < 80; i += 1) {
    brain.pushAudio({ pcm: Buffer.alloc(AUDIO_FRAME_BYTES), offsetMs: (frames + i) * 100 });
    await sleep(100);
  }
  result.usage = await brain.stop();
  return result;
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

function against(line: SpokenLine, asked: Asked | undefined): string {
  if (!asked) return 'never';
  const lead = line.startMs - asked.atMs;
  return lead >= 0
    ? `${seconds(asked.atMs)} (${seconds(lead)} before the line)`
    : `${seconds(asked.atMs)} (${seconds(-lead)} into or after it)`;
}

export function describeVariant(variant: Variant): string {
  const parts = [`${variant.style} profile`, `${variant.reader} reading`, `thinking ${variant.thinking}`];
  if (variant.interruption !== 'default') parts.push(`interruption ${variant.interruption}`);
  if (variant.backchannel !== 'default') parts.push(`backchannel ${variant.backchannel}`);
  return parts.join(', ');
}

/** The report for one run, as plain text. */
export function report(result: ListenResult): string {
  const out: string[] = [`== ${describeVariant(result.variant)} ==`, `audio: ${result.audio}`];
  const words = result.room
    .map((piece) => piece.text.trim())
    .join(' ')
    .trim();
  out.push(`room transcript (${result.room.length} pieces): ${words || '(nothing)'}`);
  if (result.lines.length > 0) {
    // Slide 1 is showing at the start, so line N should bring up slide N from the second on.
    out.push(
      'slide: line begins | tracker would show it | model said its number | model called the function',
    );
    for (const [number, line] of result.lines.entries()) {
      if (number === 0) continue;
      const slide = number + 1;
      const first = (list: Asked[]) => list.find((entry) => entry.slide === slide);
      out.push(
        `  ${slide}: ${seconds(line.startMs)} | ${against(line, first(result.byTracker))} | ` +
          `${against(line, first(result.bySpeech))} | ${against(line, first(result.byFunction))}`,
      );
    }
  }
  const said = result.said.map((utterance) => `"${utterance.text.trim()}" at ${seconds(utterance.atMs)}`);
  out.push(`the model spoke ${result.said.length} times${said.length > 0 ? `: ${said.join('; ')}` : ''}`);
  out.push(
    `asked for slides: ${result.byFunction.length} by function call, ${result.bySpeech.length} by spoken ` +
      `number; the tracker would have changed ${result.byTracker.length}`,
  );
  const { usage } = result;
  // The function calls come from a second, reasoning model, whose tokens are billed apart. None means it never ran.
  out.push(
    `usage: ${usage.audioSeconds} s of audio, thinking tokens ${usage.thinkingInputTokens} in and ` +
      `${usage.thinkingOutputTokens} out, about $${usage.estimatedCostUsd.toFixed(3)}`,
  );
  for (const error of result.errors) out.push(`error: ${error}`);
  return out.join('\n');
}

async function main(argv: string[]): Promise<number> {
  const apiKey = process.env['GEMINI_API_KEY'] ?? '';
  if (apiKey === '') {
    console.error('Set GEMINI_API_KEY to run this.');
    return 2;
  }
  const baseUrl = process.env['SEEKER_LIVE_BASE_URL'];
  const endpoint: LiveEndpoint = { apiKey, ...(baseUrl ? { baseUrl } : {}) };
  const value = (flag: string): string | undefined => {
    const at = argv.indexOf(flag);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const verbose = argv.includes('--verbose') ? (line: string) => console.log(`  ${line}`) : undefined;
  const single: Variant = {
    style: value('--profile') === 'quiet' ? 'quiet' : 'callout',
    interruption: (value('--interruption') as Variant['interruption']) ?? 'default',
    backchannel: (value('--backchannel') as Variant['backchannel']) ?? 'default',
    thinking: (value('--thinking') as Variant['thinking']) ?? 'low',
    reader: value('--reader') === 'continuous' ? 'continuous' : 'paused',
  };
  const recording = process.env['SEEKER_LIVE_AUDIO'];
  const variants = argv.includes('--matrix') ? MATRIX : [single];
  let failed = 0;
  for (const variant of variants) {
    try {
      const result = await listen(endpoint, variant, {
        ...(recording ? { recording } : {}),
        ...(verbose ? { verbose } : {}),
      });
      console.log(`${report(result)}\n`);
    } catch (error) {
      failed += 1;
      console.log(`== ${describeVariant(variant)} ==\nfailed: ${(error as Error).message}\n`);
    }
  }
  return failed === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
}
