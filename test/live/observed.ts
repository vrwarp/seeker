/**
 * A stand-in for the model that does what the real one did, so the live runs can be tried, and tested, without a
 * key and without spending one of a free key's five sessions a day.
 *
 * Everything here was seen in the real sessions of 2026-12-24 and 25, unless marked as the documented behaviour
 * that has not been seen yet:
 *
 * - The room's transcript comes one committed word at a time, each with a leading space, a few tenths of a second
 *   after it was spoken, and one stream for each line.
 * - In running speech it loses and changes a word now and then: "that saved a like me", "now I'm found".
 * - The model never calls `show_slide`. In the `callout` profile it says "slide" and the number of the slide it
 *   has just heard to the end, about half a second after the line; told not to speak, it says "show_slide(2)".
 * - When the voice goes on within about a second, it gets as far as "slide" and stops.
 * - Audio comes back the whole time, speech or not.
 *
 * It keeps time by the audio it has been sent, so a recording played ten times faster gets the same answers.
 */

import type { LiveEndpoint } from '../../src/brain/live/http.ts';
import { type MockInteraction, MockLiveServer } from '../../src/brain/live/mock-server.ts';
import type { SpokenLine } from './speech.ts';

interface Step {
  atMs: number;
  run: () => void;
}

/** How long after a word is spoken its transcript arrives. */
const LAG_MS = 300;
/** How long after a line the model starts to speak, and how long it takes over the next piece. */
const REPLY_MS = 400;
/** A voice that goes on this soon after a line cuts the model off. */
const CUT_OFF_WITHIN_MS = 1000;
/** How long the real API takes to say that an utterance of the model's is over. */
const UTTERANCE_END_MS = 2000;

function drive(interaction: MockInteraction, steps: Step[]): void {
  steps.sort((a, b) => a.atMs - b.atMs);
  let audioStarted = false;
  interaction.onAudio((chunks) => {
    if (!audioStarted) {
      audioStarted = true;
      interaction.emit({ event_type: 'output.audio.start', mime_type: 'audio/pcm;rate=24000' });
    }
    interaction.emit({ event_type: 'output.audio.append', data: Buffer.alloc(480).toString('base64') });
    const now = chunks * 100;
    while (steps.length > 0 && (steps[0]?.atMs ?? 0) <= now) steps.shift()?.run();
  });
}

function wordsOf(line: SpokenLine, slips: boolean): string[] {
  const words = line.text
    .replace(/[^A-Za-z' ]/g, '')
    .split(/\s+/)
    .filter(Boolean);
  if (!slips) return words;
  return words.filter((word) => word !== 'wretch').map((word) => (word === 'am' ? "I'm" : word));
}

/** The room's transcript of one line, word by word. */
function hearing(interaction: MockInteraction, line: SpokenLine, id: string, slips = false): Step[] {
  const words = wordsOf(line, slips);
  const length = line.endMs - line.startMs;
  return words.map((word, at) => ({
    atMs: line.startMs + ((at + 1) / words.length) * length + LAG_MS,
    run: () => {
      if (at === 0)
        interaction.emit({ event_type: 'output.transcript.start', transcript_id: id, source: 'user' });
      interaction.emit({
        event_type: 'output.transcript.delta',
        transcript_id: id,
        transcription_type: 'final',
        text: ` ${word}`,
      });
      if (at === words.length - 1)
        interaction.emit({ event_type: 'output.transcript.stop', transcript_id: id });
    },
  }));
}

/** The model says `pieces`, one after another from `atMs`. `cutOff`: it stops after the first. */
function speaking(
  interaction: MockInteraction,
  atMs: number,
  id: string,
  pieces: readonly string[],
  cutOff = false,
): Step[] {
  const said = cutOff ? pieces.slice(0, 1) : pieces;
  const steps: Step[] = said.map((text, at) => ({
    atMs: atMs + at * REPLY_MS,
    run: () => {
      if (at === 0)
        interaction.emit({ event_type: 'output.transcript.start', transcript_id: id, source: 'model' });
      interaction.emit({
        event_type: 'output.transcript.delta',
        transcript_id: id,
        transcription_type: 'final',
        text,
      });
    },
  }));
  steps.push({
    atMs: atMs + (said.length - 1) * REPLY_MS + (cutOff ? 300 : UTTERANCE_END_MS),
    run: () => interaction.emit({ event_type: 'output.transcript.stop', transcript_id: id }),
  });
  return steps;
}

export interface ReadingOptions {
  /** `quiet`: the model was told not to speak, and says the call instead. Default `callout`. */
  style?: 'callout' | 'quiet';
  /** Lose and change the words the real transcript did when the reading had no pauses. */
  slips?: boolean;
}

/** The model as it was while lyrics were read to it: it transcribes, names slides late, and calls nothing. */
export function playReading(
  interaction: MockInteraction,
  lines: readonly SpokenLine[],
  options: ReadingOptions = {},
): void {
  const steps: Step[] = [];
  for (const [at, line] of lines.entries()) {
    steps.push(...hearing(interaction, line, `tr_u${at}`, options.slips));
    const number = line.slide ?? at + 1;
    const next = lines[at + 1];
    const cutOff = next !== undefined && next.startMs - line.endMs < CUT_OFF_WITHIN_MS;
    const pieces = options.style === 'quiet' ? [' show_slide', `(${number})`] : [' slide', ` ${number}`];
    steps.push(...speaking(interaction, line.endMs + REPLY_MS, `tr_m${at}`, pieces, cutOff));
  }
  drive(interaction, steps);
}

const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };

/** The call a spoken request asks for, as far as this stand-in understands English. */
function callFor(text: string): { name: string; args: Record<string, unknown>; spoken: string } | null {
  const weather = /weather in ([A-Z][a-z]+(?: [A-Z][a-z]+)*)/.exec(text);
  if (weather) {
    const location = weather[1] ?? '';
    return { name: 'get_weather', args: { location }, spoken: `get_weather(${location})` };
  }
  const slide = /slide (\w+)/i.exec(text);
  const number = slide ? (NUMBERS[(slide[1] ?? '').toLowerCase()] ?? Number(slide[1])) : Number.NaN;
  if (Number.isInteger(number))
    return { name: 'show_slide', args: { slide: number }, spoken: `show_slide(${number})` };
  return null;
}

export interface AskingOptions {
  /**
   * `true`: the documented behaviour, which no real session has shown yet. The background model makes the call
   * a second or so after the request, and the voice gives the result once it is back. `false`: the model as it
   * has been so far. It says the call and makes none.
   */
  calls: boolean;
}

/** The model while a voice asks it outright for things its functions do. */
export function playAsking(
  interaction: MockInteraction,
  lines: readonly SpokenLine[],
  options: AskingOptions,
): void {
  const steps: Step[] = [];
  for (const [at, line] of lines.entries()) {
    steps.push(...hearing(interaction, line, `tr_u${at}`));
    const call = callFor(line.text);
    if (!call) continue;
    if (!options.calls) {
      steps.push(...speaking(interaction, line.endMs + REPLY_MS, `tr_m${at}`, [` ${call.spoken}`]));
      continue;
    }
    steps.push(...speaking(interaction, line.endMs + REPLY_MS, `tr_m${at}`, [' One', ' moment.']));
    steps.push({ atMs: line.endMs + 1500, run: () => void interaction.functionCall(call.name, call.args) });
  }
  if (options.calls) {
    interaction.onClientEvent((event) => {
      if (event['event_type'] === 'function_result') interaction.transcript('model', ' Done.');
    });
  }
  drive(interaction, steps);
}

export interface StandIn {
  endpoint: LiveEndpoint;
  /** How the next session created will behave. */
  next(play: (interaction: MockInteraction) => void): void;
  close(): Promise<void>;
}

/** A server that takes Seeker's calls as the real API does and answers as `next` says. */
export async function standIn(): Promise<StandIn> {
  const server = await MockLiveServer.start({ statusIntervalMs: 0 });
  let play: ((interaction: MockInteraction) => void) | null = null;
  server.onInteraction((interaction) => play?.(interaction));
  return {
    endpoint: { apiKey: 'test-key', baseUrl: server.baseUrl },
    next: (script) => {
      play = script;
    },
    close: () => server.close(),
  };
}
