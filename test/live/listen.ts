/**
 * Plays a reading of four lines of a hymn to the model with all of Seeker listening: the model's session, the
 * lyric tracker, the arbiter and a presenter that only remembers what it was asked for. Then reports what the
 * screen would have done, line by line.
 *
 *   GEMINI_API_KEY=... node test/live/listen.ts                 one run, as Seeker is configured by default
 *   GEMINI_API_KEY=... node test/live/listen.ts --matrix        the runs that the ones so far called for
 *   node test/live/listen.ts --dry [--matrix] [--speed 10]      no key: a stand-in that does what the real model did
 *   ... --profile quiet | --interruption high | --reader continuous|reordered | --thinking medium|high | --verbose
 *
 * Each run is one session of about forty seconds: roughly six cents on a paid key, and one of the five
 * sessions a day the free tier allows. The recording and the time each line starts and ends are in
 * `fixtures/`; a continuous reading, without the pauses between lines, and a reading with two lines swapped
 * are cut from the same recording. SEEKER_LIVE_AUDIO names another recording (16 kHz mono .wav or .pcm) to
 * play instead.
 *
 * The report gives, for each line, when its slide came up and what brought it up; every request for a slide
 * in order, from the tracker and from the model, with what the arbiter did with it; what the model said; and
 * a count of every kind of event the server sent, so that a function call arriving in some form Seeker does
 * not read would show. The words heard are listed with their times, so that a report pasted from a terminal
 * is enough to replay the run.
 *
 * It needs a direct connection: `seeker doctor` says whether a WebSocket gets through.
 */

import { Duplex1Brain, SPOKEN_CALL_PREFIX } from '../../src/brain/duplex1.ts';
import type { LiveEndpoint } from '../../src/brain/live/http.ts';
import type { ThinkingLevel } from '../../src/brain/live/protocol.ts';
import type { PromptProfile } from '../../src/brain/prompt.ts';
import type { Clock } from '../../src/core/clock.ts';
import type {
  AudioSource,
  BrainUsage,
  DecisionReason,
  Item,
  Plan,
  ProposalSource,
} from '../../src/core/types.ts';
import { Engine } from '../../src/engine/engine.ts';
import { MemoryPresenter } from '../../src/presenter/memory.ts';
import { countsOf, loadFixture, Played, regap, seconds, timed } from './playing.ts';
import type { Speech, SpokenLine } from './speech.ts';

/** One line per slide, as the recording reads them. */
export const item: Item = {
  id: 'live-test',
  kind: 'song',
  title: 'Amazing Grace',
  arrangement: ['Verse 1', 'Verse 2'],
  deck: { driver: 'memory', id: 'live-test' },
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
  /**
   * `paused`: 2.5 seconds between lines, as recorded. `continuous`: a quarter of a second. `reordered`: paused,
   * with the second and third lines swapped, so the reading leaves the plan and comes back.
   */
  reader: 'paused' | 'continuous' | 'reordered';
}

export const DEFAULT_VARIANT: Variant = {
  style: 'callout',
  interruption: 'default',
  backchannel: 'default',
  thinking: 'low',
  reader: 'paused',
};

/** One request for a slide, and what the arbiter did with it. */
export interface Request {
  atMs: number;
  /** Slide number, from 1. */
  slide: number;
  by: ProposalSource;
  /** For the tracker, what it went by. For the model, `spoken` or `call`. */
  how: string;
  /** `ok` when the screen changed. Otherwise why it did not. */
  outcome: DecisionReason;
}

export interface ListenResult {
  variant: Variant;
  audio: string;
  lines: SpokenLine[];
  /** Committed pieces of the room's transcript, in order, with when each arrived. */
  room: { atMs: number; text: string }[];
  /** What the model said, one entry per utterance. */
  said: { atMs: number; text: string }[];
  requests: Request[];
  usage: BrainUsage;
  /** How many events of each kind the server sent. */
  events: Record<string, number>;
  errors: string[];
}

/** The recorded reader and when it says each line; `fixtures/make.ts` made both. */
export async function loadReader(reader: Variant['reader'] = 'paused'): Promise<Speech | null> {
  const recorded = await loadFixture('reader');
  if (!recorded) return null;
  const numbered = { ...recorded, lines: recorded.lines.map((line, at) => ({ ...line, slide: at + 1 })) };
  if (reader === 'paused') return numbered;
  // The same lines cut out and put together again: with the pauses down to a quarter of a second, which is
  // nearer to singing, or in another order.
  return reader === 'continuous' ? regap(numbered, [0, 1, 2, 3], 250) : regap(numbered, [0, 2, 1, 3], 2500);
}

const NO_USAGE: BrainUsage = {
  audioSeconds: 0,
  audioVideoSeconds: 0,
  thinkingInputTokens: 0,
  thinkingOutputTokens: 0,
  estimatedCostUsd: 0,
};

/**
 * One session, with Seeker changing slides: play the audio, then eight seconds of silence, and collect what
 * came of it. `recording` plays a file of the caller's instead of the reader, without line timings. `clock` is
 * for playing the run faster than life to a stand-in.
 */
export async function listen(
  endpoint: LiveEndpoint,
  variant: Variant = DEFAULT_VARIANT,
  options: {
    recording?: string;
    verbose?: (line: string) => void;
    clock?: Clock;
    /** The other side is the stand-in, which answers every frame: the audio waits for it. */
    standIn?: boolean;
  } = {},
): Promise<ListenResult> {
  const speech = options.recording ? null : await loadReader(variant.reader);
  if (!speech && !options.recording) throw new Error('test/live/fixtures/reader.wav is missing');
  let file: AudioSource | null = null;
  if (options.recording) {
    const { PcmFileSource } = await import('../../src/audio/pcm-file.ts');
    file = new PcmFileSource({ path: options.recording, pace: 'realtime' });
  }
  const audio = new Played({
    label: options.recording ?? `the recorded reader, ${variant.reader}`,
    ...(speech ? { pcm: speech.pcm } : {}),
    ...(file ? { inner: file } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.standIn ? { answered: () => result.events['output.audio.append'] ?? 0 } : {}),
  });

  const result: ListenResult = {
    variant,
    audio: audio.describe(),
    lines: speech?.lines ?? [],
    room: [],
    said: [],
    requests: [],
    usage: NO_USAGE,
    events: {},
    errors: [],
  };
  // The whole of Seeker as it runs in a room, with a presenter that shows nothing and remembers everything.
  const presenter = MemoryPresenter.fromItems([item]);
  await presenter.connect();
  presenter.operatorGoTo(0);
  const engine = new Engine({
    plan,
    presenter,
    audio,
    policy: { armed: true },
    ...(options.clock ? { clock: options.clock } : {}),
    createBrain: () => {
      const brain = new Duplex1Brain({
        endpoint,
        ...(options.clock ? { clock: options.clock } : {}),
        // Every frame is passed on, so that each kind of event the server sends can be counted.
        wire: true,
        thinkingLevel: variant.thinking,
        profile: {
          style: variant.style,
          interruption: variant.interruption,
          backchannel: variant.backchannel,
        },
      });
      // Counted here and not from the engine's events, which stop before the session's last word arrives.
      brain.on((event) => {
        if (event.type !== 'wire' || event.direction !== 'in') return;
        const kind = String(event.event['event_type'] ?? '(none)');
        result.events[kind] = (result.events[kind] ?? 0) + 1;
      });
      return brain;
    },
  });

  const speaking = new Map<string, { atMs: number; text: string }>();
  const note = (line: string) => options.verbose?.(`${(audio.now() / 1000).toFixed(1)}s ${line}`);

  const finished = new Promise<void>((resolve) => {
    engine.on((event) => {
      if (event.type === 'engine.state' && (event.state === 'stopped' || event.state === 'failed')) resolve();
    });
  });
  engine.on((event) => {
    const atMs = audio.now();
    switch (event.type) {
      case 'transcript': {
        if (!event.final) return;
        note(`${event.source}: ${event.text}`);
        if (event.source === 'room') {
          result.room.push({ atMs, text: event.text });
          return;
        }
        const utterance = speaking.get(event.streamId) ?? { atMs, text: '' };
        utterance.text += event.text;
        if (!speaking.has(event.streamId)) {
          speaking.set(event.streamId, utterance);
          result.said.push(utterance);
        }
        return;
      }
      case 'decision': {
        const { proposal, reason } = event.decision;
        const spoken = proposal.callId?.startsWith(SPOKEN_CALL_PREFIX) ?? false;
        const how = proposal.source === 'model' ? (spoken ? 'spoken' : 'call') : (proposal.reason ?? '');
        result.requests.push({ atMs, slide: proposal.index + 1, by: proposal.source, how, outcome: reason });
        note(`${proposal.source} asks for slide ${proposal.index + 1} (${how}): ${reason}`);
        return;
      }
      case 'brain.error': {
        result.errors.push(event.message);
        note(`ERROR ${event.message}`);
        return;
      }
      case 'error': {
        result.errors.push(`${event.where}: ${event.message}`);
        note(`ERROR ${event.where}: ${event.message}`);
        return;
      }
    }
  });

  // Rejects with the API's own error when the session cannot be opened: a key refused, a daily limit reached.
  await engine.start();
  // The engine stops by itself when the audio has run out.
  await finished;
  result.usage = engine.status().usage ?? NO_USAGE;
  return result;
}

export function describeVariant(variant: Variant): string {
  const parts = [`${variant.style} profile`, `${variant.reader} reading`, `thinking ${variant.thinking}`];
  if (variant.interruption !== 'default') parts.push(`interruption ${variant.interruption}`);
  if (variant.backchannel !== 'default') parts.push(`backchannel ${variant.backchannel}`);
  return parts.join(', ');
}

const TRACKER_WENT_BY: Record<string, string> = {
  slide_end: 'the slide before had ended',
  arrangement_next: 'its opening words, next in the plan',
  repeat_section: 'its opening words, the section again',
  section_jump: 'its opening words, another section',
  slide_jump: 'its opening words, in the middle of a section',
};
const OUTCOME: Partial<Record<DecisionReason, string>> = {
  ok: 'shown',
  noop_already_current: 'already showing',
  already_sung: 'not needed: just sung, and the screen had moved on',
  operator_override: 'held back: a person had just moved the slide',
};

function wentBy(request: Request): string {
  if (request.by === 'tracker') return TRACKER_WENT_BY[request.how] ?? request.how;
  if (request.by === 'model')
    return request.how === 'spoken' ? 'it said the number' : 'it called the function';
  return request.how;
}

export interface Span {
  fromMs: number;
  toMs: number;
  /** Slide number, from 1. */
  slide: number;
  /** The request that brought it up; null for the slide showing at the start. */
  by: Request | null;
}

/** What was on screen when, given that slide 1 was showing at the start. */
export function screen(result: ListenResult): Span[] {
  const spans: Span[] = [{ fromMs: 0, toMs: Number.POSITIVE_INFINITY, slide: 1, by: null }];
  for (const change of result.requests.filter((request) => request.outcome === 'ok')) {
    const last = spans[spans.length - 1];
    if (last) last.toMs = change.atMs;
    spans.push({ fromMs: change.atMs, toMs: Number.POSITIVE_INFINITY, slide: change.slide, by: change });
  }
  return spans;
}

const overlap = (span: Span, line: SpokenLine): number =>
  Math.max(0, Math.min(span.toMs, line.endMs) - Math.max(span.fromMs, line.startMs));

/** For how much of the time the reader was speaking the slide of the line being read was on screen. */
export function coverage(result: ListenResult): { rightMs: number; spokenMs: number } {
  const spans = screen(result);
  let rightMs = 0;
  let spokenMs = 0;
  for (const [at, line] of result.lines.entries()) {
    const slide = line.slide ?? at + 1;
    spokenMs += line.endMs - line.startMs;
    for (const span of spans) if (span.slide === slide) rightMs += overlap(span, line);
  }
  return { rightMs, spokenMs };
}

/** The report for one run, as plain text. */
export function report(result: ListenResult): string {
  const out: string[] = [`== ${describeVariant(result.variant)} ==`, `audio: ${result.audio}`];
  const spans = screen(result);

  if (result.lines.length > 0) {
    out.push('the screen, line by line (slide 1 was showing at the start):');
    for (const [at, line] of result.lines.entries()) {
      const slide = line.slide ?? at + 1;
      const read = `read ${seconds(line.startMs)} to ${seconds(line.endMs)}`;
      // The stretch of the right slide that was up for some of the line.
      const up = spans.find((span) => span.slide === slide && overlap(span, line) > 0);
      let shown: string;
      if (!up) shown = 'never on screen while it was read';
      else if (!up.by) shown = 'on screen from the start';
      else {
        const lead = line.startMs - up.fromMs;
        const when =
          Math.abs(lead) < 50
            ? 'as the line began'
            : lead > 0
              ? `${seconds(lead)} before the line`
              : `${seconds(-lead)} into it`;
        shown = `shown at ${seconds(up.fromMs)}, ${when}, by the ${up.by.by}: ${wentBy(up.by)}`;
      }
      const amiss = spans
        // Less than a twentieth of a second is the change itself, not a wrong slide.
        .filter((span) => span.slide !== slide && overlap(span, line) >= 50)
        .map((span) => `slide ${span.slide} showed for ${seconds(overlap(span, line))} of it`)
        .join('; ');
      out.push(`  slide ${slide} | ${read} | ${shown}${amiss ? ` | ${amiss}` : ''}`);
    }
    const { rightMs, spokenMs } = coverage(result);
    const share = spokenMs > 0 ? Math.round((rightMs / spokenMs) * 100) : 0;
    out.push(
      `the right slide was on screen for ${seconds(rightMs)} of the ${seconds(spokenMs)} of reading (${share}%)`,
    );
  }

  out.push(`every request for a slide, in order (${result.requests.length}):`);
  for (const request of result.requests) {
    const outcome = OUTCOME[request.outcome] ?? `refused: ${request.outcome}`;
    out.push(
      `  ${seconds(request.atMs).padStart(7)}  ${request.by.padEnd(7)}  slide ${request.slide}  ${outcome}` +
        `  (${wentBy(request)})`,
    );
  }
  const fromModel = result.requests.filter((request) => request.by === 'model');
  const calls = fromModel.filter((request) => request.how === 'call').length;
  const acted = fromModel.filter((request) => request.outcome === 'ok').length;
  out.push(
    `from the model: ${calls} by function call, ${fromModel.length - calls} by spoken number; ` +
      `${acted} of them changed the screen`,
  );
  const said = result.said.map((utterance) => `"${utterance.text.trim()}" at ${seconds(utterance.atMs)}`);
  out.push(`the model spoke ${result.said.length} times${said.length > 0 ? `: ${said.join('; ')}` : ''}`);

  const { usage } = result;
  // The function calls come from a second, reasoning model, whose tokens are billed apart. None means it never ran.
  out.push(
    `usage: ${usage.audioSeconds} s of audio, thinking tokens ${usage.thinkingInputTokens} in and ` +
      `${usage.thinkingOutputTokens} out, about $${usage.estimatedCostUsd.toFixed(3)}`,
  );
  // Everything the server sent, by kind. `function_call` is the only event that asks for a tool; a call that
  // came in any other form would show here as something Seeker does not read.
  out.push(`events received: ${countsOf(result.events)}`);
  out.push(`heard, with seconds (${result.room.length} pieces): ${timed(result.room)}`);
  for (const error of result.errors) out.push(`error: ${error}`);
  return out.join('\n');
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  // The command line is shared with the other live runs: see `matrix.ts`. Not awaited at the top level, since
  // that file imports this one.
  import('./matrix.ts')
    .then(({ main }) => main(process.argv.slice(2), 'listen'))
    .then(
      (code) => process.exit(code),
      (error) => {
        console.error(error);
        process.exit(1);
      },
    );
}
