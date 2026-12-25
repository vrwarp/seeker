/**
 * Asks the model outright, in a voice, for things its declared functions do, and reports whether a function
 * call ever comes back.
 *
 *   GEMINI_API_KEY=... node test/live/ask.ts [--thinking low|medium|high] [--verbose]
 *   node test/live/ask.ts --dry [--speed 10]       no key: a stand-in that calls, as the documents describe
 *   node test/live/ask.ts --dry --no-calls         no key: a stand-in that says the call, as the real model has
 *
 * Why. In every real session so far, with lyrics read for the model to overhear, no `function_call` arrived:
 * it said the number, or said the call. That leaves two possibilities, and this run tells them apart. Either
 * the model does not call for what it only overhears, or calls do not come at all for this key and model.
 *
 * So nothing here is Seeker's own way of asking. The session is set up as in Google's example of function
 * calling on this API: its weather function, its one-sentence instruction, `thinking_level: "low"`. Seeker's
 * `show_slide` is declared beside it with the same kind of sentence. A voice then asks four times, twelve
 * seconds apart: twice for the weather and twice for a slide. Calls are answered at once, the weather as the
 * example answers it.
 *
 * One session of about 75 seconds: roughly eleven cents on a paid key, and one of the free tier's five a day.
 */

import type { LiveEndpoint } from '../../src/brain/live/http.ts';
import type { Clock } from '../../src/core/clock.ts';
import {
  DUPLEX_1,
  estimateDuplexCostUsd,
  type FunctionTool,
  type LiveUsage,
  type ThinkingLevel,
} from '../../src/brain/live/protocol.ts';
import { LiveSession } from '../../src/brain/live/session.ts';
import { showSlideTool } from '../../src/brain/prompt.ts';
import { countsOf, loadFixture, Played, regap, seconds, timed } from './playing.ts';
import type { Speech, SpokenLine } from './speech.ts';

/** The function of Google's example, as its guide declares it. */
export const WEATHER_TOOL: FunctionTool = {
  type: 'function',
  name: 'get_weather',
  description: 'Get the current weather for a city.',
  parameters: {
    type: 'object',
    properties: { location: { type: 'string', description: 'City name' } },
    required: ['location'],
  },
};

/** The first sentence is the whole instruction of Google's example. The second is the same for Seeker's tool. */
export const ASK_INSTRUCTION =
  'Call get_weather when asked about weather. Call show_slide when asked to show a slide.';

/** How long the model is given after each request before the next one. */
const BETWEEN_MS = 12_000;

export interface AskedCall {
  atMs: number;
  name: string;
  args: Record<string, unknown>;
  /** Whether the result could be sent back. */
  answered: boolean;
}

export interface AskResult {
  thinking: ThinkingLevel;
  /** What the voice asked, and when. */
  asked: SpokenLine[];
  room: { atMs: number; text: string }[];
  said: { atMs: number; text: string }[];
  calls: AskedCall[];
  usage: LiveUsage;
  events: Record<string, number>;
  errors: string[];
}

/** The recorded questions, twelve seconds apart; `fixtures/make.ts` made the recording. */
export async function loadAsker(): Promise<Speech | null> {
  const recorded = await loadFixture('ask');
  if (!recorded) return null;
  return regap(
    recorded,
    recorded.lines.map((_, at) => at),
    BETWEEN_MS,
  );
}

/** One session: the voice asks, calls are answered, everything that comes back is kept. */
export async function ask(
  endpoint: LiveEndpoint,
  thinking: ThinkingLevel = 'low',
  options: { verbose?: (line: string) => void; clock?: Clock } = {},
): Promise<AskResult> {
  const speech = await loadAsker();
  if (!speech) throw new Error('test/live/fixtures/ask.wav is missing');
  const audio = new Played({
    label: 'the recorded questions',
    pcm: speech.pcm,
    // The last request has had its twelve seconds already.
    tailMs: 2000,
    ...(options.clock ? { clock: options.clock } : {}),
  });
  const session = new LiveSession({
    endpoint,
    wire: true,
    ...(options.clock ? { clock: options.clock } : {}),
    create: {
      model: DUPLEX_1,
      store: false,
      system_instruction: ASK_INSTRUCTION,
      tools: [WEATHER_TOOL, showSlideTool(4)],
      generation_config: { thinking_level: thinking, audio_config: { input_stream: 'audio/pcm;rate=16000' } },
    },
  });
  const result: AskResult = {
    thinking,
    asked: speech.lines,
    room: [],
    said: [],
    calls: [],
    usage: {},
    events: {},
    errors: [],
  };
  const speaking = new Map<string, { atMs: number; text: string }>();
  const note = (line: string) => options.verbose?.(`${(audio.now() / 1000).toFixed(1)}s ${line}`);

  session.on((event) => {
    const atMs = audio.now();
    switch (event.type) {
      case 'function_call': {
        // The weather as Google's example answers it; a slide as Seeker answers one it has shown.
        const answer =
          event.name === 'get_weather'
            ? { location: event.args['location'] ?? 'San Francisco', temperature: '66F', condition: 'Sunny' }
            : { ok: true, showing: event.args['slide'] ?? null };
        const answered = session.sendFunctionResult(event.callId, event.name, answer);
        result.calls.push({ atMs, name: event.name, args: event.args, answered });
        note(`FUNCTION CALL ${event.name} ${JSON.stringify(event.args)}`);
        return;
      }
      case 'transcript': {
        if (!event.final) return;
        note(`${event.source}: ${event.text}`);
        if (event.source === 'user') {
          result.room.push({ atMs, text: event.text });
          return;
        }
        const utterance = speaking.get(event.transcriptId) ?? { atMs, text: '' };
        utterance.text += event.text;
        if (!speaking.has(event.transcriptId)) {
          speaking.set(event.transcriptId, utterance);
          result.said.push(utterance);
        }
        return;
      }
      case 'wire': {
        if (event.direction !== 'in') return;
        const kind = String(event.event['event_type'] ?? '(none)');
        result.events[kind] = (result.events[kind] ?? 0) + 1;
        return;
      }
      case 'error': {
        result.errors.push(event.message);
        note(`ERROR ${event.message}`);
        return;
      }
    }
  });

  await session.start();
  try {
    for await (const frame of audio.frames()) session.pushAudio(frame.pcm);
  } finally {
    result.usage = await session.stop();
  }
  return result;
}

/** The report for one run, as plain text. */
export function report(result: AskResult): string {
  const out: string[] = [`== asked outright, thinking ${result.thinking} ==`];
  out.push(`instruction: ${ASK_INSTRUCTION}`);
  out.push(
    `the voice asked ${result.asked.length} times, and for each, the calls that came before the next:`,
  );
  let answered = 0;
  for (const [at, line] of result.asked.entries()) {
    const until = result.asked[at + 1]?.startMs ?? Number.POSITIVE_INFINITY;
    const calls = result.calls.filter((call) => call.atMs >= line.startMs && call.atMs < until);
    if (calls.length > 0) answered += 1;
    const came =
      calls.length === 0
        ? 'no call'
        : calls
            .map((call) => {
              const after = call.atMs - line.endMs;
              const when =
                after >= 0 ? `${seconds(after)} after the question` : `${seconds(-after)} before its end`;
              return `${call.name} ${JSON.stringify(call.args)} at ${seconds(call.atMs)}, ${when}`;
            })
            .join('; ');
    out.push(`  ${seconds(line.startMs).padStart(7)}  "${line.text}"  ->  ${came}`);
  }
  const stray = result.calls.filter((call) => call.atMs < (result.asked[0]?.startMs ?? 0));
  for (const call of stray) out.push(`  a call nobody asked for: ${call.name} at ${seconds(call.atMs)}`);
  const unanswered = result.calls.filter((call) => !call.answered).length;
  if (unanswered > 0) out.push(`  ${unanswered} of the results could not be sent back`);

  const said = result.said.map((utterance) => `"${utterance.text.trim()}" at ${seconds(utterance.atMs)}`);
  out.push(`the model spoke ${result.said.length} times${said.length > 0 ? `: ${said.join('; ')}` : ''}`);
  // The function calls come from a second, reasoning model. Tokens of its own mean it ran.
  out.push(
    `usage: ${JSON.stringify(result.usage)}, about $${estimateDuplexCostUsd(result.usage).toFixed(3)} at paid prices`,
  );
  out.push(`events received: ${countsOf(result.events)}`);
  out.push(`heard, with seconds (${result.room.length} pieces): ${timed(result.room)}`);
  for (const error of result.errors) out.push(`error: ${error}`);
  out.push(
    result.calls.length === 0
      ? `verdict: no function call came, for ${result.asked.length} requests made outright in Google's own form`
      : `verdict: the function path is alive: ${answered} of ${result.asked.length} requests brought a call`,
  );
  return out.join('\n');
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  // The command line is shared with the other live runs: see `matrix.ts`. Not awaited at the top level, since
  // that file imports this one.
  import('./matrix.ts')
    .then(({ main }) => main(process.argv.slice(2), 'ask'))
    .then(
      (code) => process.exit(code),
      (error) => {
        console.error(error);
        process.exit(1);
      },
    );
}
