/**
 * The command line of the live runs, and the set of runs that the ones so far called for.
 *
 *   GEMINI_API_KEY=... node test/live/listen.ts --matrix      four sessions against the real API
 *   node test/live/listen.ts --matrix --dry --speed 10        the same against a stand-in, in a few seconds
 *
 * A free key has five sessions a day, so the set is four, most telling first, and the second depends on the
 * first:
 *
 * 1. `ask.ts`: is a function call to be had at all, asked for outright as in Google's example?
 * 2. If not, the same again with the reasoning model at `high`, the deepest setting. If so, the reading with two
 *    lines swapped, which leaves the plan and comes back.
 * 3. The reading as recorded, with all of Seeker changing slides.
 * 4. The reading without pauses, which is nearest to singing.
 *
 * A daily limit stops the set and lists what was not run.
 */

import { LiveApiError, type LiveEndpoint } from '../../src/brain/live/http.ts';
import type { ThinkingLevel } from '../../src/brain/live/protocol.ts';
import { ask, loadAsker, report as reportAsk } from './ask.ts';
import {
  DEFAULT_VARIANT,
  describeVariant,
  listen,
  loadReader,
  report as reportListen,
  type Variant,
} from './listen.ts';
import { playAsking, playReading, type StandIn, standIn } from './observed.ts';
import { fastClock } from './playing.ts';

export type Run = { kind: 'ask'; thinking: ThinkingLevel } | { kind: 'listen'; variant: Variant };

export const describeRun = (run: Run): string =>
  run.kind === 'ask' ? `asked outright, thinking ${run.thinking}` : describeVariant(run.variant);

const ASK_LOW: Run = { kind: 'ask', thinking: 'low' };
const ASK_HIGH: Run = { kind: 'ask', thinking: 'high' };
const PAUSED: Run = { kind: 'listen', variant: DEFAULT_VARIANT };
const CONTINUOUS: Run = { kind: 'listen', variant: { ...DEFAULT_VARIANT, reader: 'continuous' } };
const REORDERED: Run = { kind: 'listen', variant: { ...DEFAULT_VARIANT, reader: 'reordered' } };

/** The set, given how many function calls the first run brought (null before it has been run). */
export function matrix(callsWhenAsked: number | null): Run[] {
  return [ASK_LOW, callsWhenAsked === 0 ? ASK_HIGH : REORDERED, PAUSED, CONTINUOUS];
}

export interface Target {
  endpoint: LiveEndpoint;
  /** Set when a stand-in answers instead of the real API. */
  standIn: StandIn | null;
  speed: number;
  /** Whether the stand-in makes function calls when asked outright, as the documents describe. */
  calls: boolean;
  verbose: ((line: string) => void) | undefined;
  recording: string | undefined;
}

const flag = (argv: readonly string[], name: string): string | undefined => {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
};

/** Where the runs go: the real API with the key from the environment, or with `--dry` a stand-in. */
export async function targetFor(argv: readonly string[]): Promise<Target | null> {
  const verbose = argv.includes('--verbose') ? (line: string) => console.log(`  ${line}`) : undefined;
  const recording = process.env['SEEKER_LIVE_AUDIO'];
  if (argv.includes('--dry')) {
    const server = await standIn();
    const speed = Math.max(1, Number(flag(argv, '--speed') ?? 1) || 1);
    return {
      endpoint: server.endpoint,
      standIn: server,
      speed,
      calls: !argv.includes('--no-calls'),
      verbose,
      recording,
    };
  }
  const apiKey = process.env['GEMINI_API_KEY'] ?? '';
  if (apiKey === '') {
    console.error(
      'Set GEMINI_API_KEY to run this against the real API, or pass --dry to try it without one.',
    );
    return null;
  }
  if (argv.includes('--speed')) {
    console.error('--speed is for --dry only: the real API expects audio at the pace it was spoken.');
    return null;
  }
  const baseUrl = process.env['SEEKER_LIVE_BASE_URL'];
  return {
    endpoint: { apiKey, ...(baseUrl ? { baseUrl } : {}) },
    standIn: null,
    speed: 1,
    calls: false,
    verbose,
    recording,
  };
}

/** One run. Resolves with its report and, for `ask`, how many function calls came. */
export async function perform(
  target: Target,
  run: Run,
): Promise<{ text: string; calls: number; errors: number }> {
  const shared = {
    ...(target.verbose ? { verbose: target.verbose } : {}),
    // A clock of its own for each run, so that each starts at nought.
    ...(target.speed > 1 ? { clock: fastClock(target.speed) } : {}),
  };
  if (run.kind === 'ask') {
    if (target.standIn) {
      const speech = await loadAsker();
      target.standIn.next((interaction) =>
        playAsking(interaction, speech?.lines ?? [], { calls: target.calls }),
      );
    }
    const result = await ask(target.endpoint, run.thinking, shared);
    return { text: reportAsk(result), calls: result.calls.length, errors: result.errors.length };
  }
  if (target.standIn) {
    const speech = await loadReader(run.variant.reader);
    const { style, reader } = run.variant;
    target.standIn.next((interaction) =>
      playReading(interaction, speech?.lines ?? [], { style, slips: reader === 'continuous' }),
    );
  }
  const result = await listen(target.endpoint, run.variant, {
    ...shared,
    ...(target.recording ? { recording: target.recording } : {}),
  });
  return { text: reportListen(result), calls: 0, errors: result.errors.length };
}

function single(argv: readonly string[], command: 'listen' | 'ask'): Run {
  const thinking = (flag(argv, '--thinking') as ThinkingLevel | undefined) ?? 'low';
  if (command === 'ask') return { kind: 'ask', thinking };
  const reader = flag(argv, '--reader');
  return {
    kind: 'listen',
    variant: {
      style: flag(argv, '--profile') === 'quiet' ? 'quiet' : 'callout',
      interruption: (flag(argv, '--interruption') as Variant['interruption']) ?? 'default',
      backchannel: (flag(argv, '--backchannel') as Variant['backchannel']) ?? 'default',
      thinking,
      reader: reader === 'continuous' ? 'continuous' : reader === 'reordered' ? 'reordered' : 'paused',
    },
  };
}

/** `command` is what the file run does by itself; `--matrix` on either runs the set. */
export async function main(argv: readonly string[], command: 'listen' | 'ask'): Promise<number> {
  const target = await targetFor(argv);
  if (!target) return 2;
  const whole = argv.includes('--matrix');
  let runs = whole ? matrix(null) : [single(argv, command)];
  let failed = 0;
  try {
    if (target.standIn) console.log('A stand-in is answering, not the real model.\n');
    for (let at = 0; at < runs.length; at += 1) {
      const run = runs[at];
      if (!run) break;
      try {
        const outcome = await perform(target, run);
        console.log(`${outcome.text}\n`);
        if (outcome.errors > 0) failed += 1;
        // What the first run found decides the second.
        if (whole && at === 0) runs = matrix(outcome.calls);
      } catch (error) {
        failed += 1;
        console.log(`== ${describeRun(run)} ==\nfailed: ${(error as Error).message}\n`);
        // A limit that will not pass for hours: the runs still to come would only fail the same way.
        if (error instanceof LiveApiError && error.status === 429 && !error.retryable) {
          const left = runs.slice(at + 1).map((next) => `  ${describeRun(next)}`);
          if (left.length > 0) console.log(`not run, for the same reason:\n${left.join('\n')}\n`);
          break;
        }
      }
    }
  } finally {
    await target.standIn?.close();
  }
  return failed === 0 ? 0 : 1;
}
