/**
 * Seeker follows a song of the set, with nobody at the desk, and leaves a journal to be measured.
 *
 * It runs with whichever follower and timekeeper it is given, and with today's pair otherwise. Three kinds of ears:
 *
 * - `perfect`: the words that were sung, each heard shortly after it. Free and instant. It asks how well the
 *   tracker does when the hearing is not the problem, which no model can beat.
 * - an earlier run: the words that run's model heard, at the moments it heard them. Free and instant too, so a
 *   change to the tracker or its settings can be tried on every song without paying for listening again. The
 *   model's own requests for slides are left out: they depend on what was on screen at the time.
 * - `live`: the configured model listens to the sound in real time, and is billed for it.
 */

import { PcmFileSource } from '../audio/pcm-file.ts';
import { ScriptedBrain, type ScriptStep } from '../brain/scripted.ts';
import { ManualClock, systemClock } from '../core/clock.ts';
import {
  AUDIO_FRAME_BYTES,
  AUDIO_FRAME_MS,
  type AudioSource,
  type Brain,
  type Item,
  type SeekerEvent,
} from '../core/types.ts';
import type { Clock } from '../core/clock.ts';
import { Engine, type EngineOptions, type EnginePolicy } from '../engine/engine.ts';
import { MemoryPresenter } from '../presenter/memory.ts';
import type { HeardStep } from './damage.ts';
import type { GoldenSong } from './dataset.ts';
import type { ScreenChange } from './measure.ts';

/** How long after a word is over the perfect listener has it: what Duplex 1 took for clear speech. */
export const PERFECT_DELAY_MS = 400;

/** What a listener who makes no mistakes would write down. */
export function perfectSteps(song: GoldenSong, delayMs = PERFECT_DELAY_MS): HeardStep[] {
  return song.sung.flatMap((passage): HeardStep[] => {
    if (passage.slide !== null)
      return (passage.words ?? []).map((word) => ({ atMs: word.end + delayMs, say: word.text }));
    const heard = (passage.heard ?? '').split(/\s+/).filter(Boolean);
    const each = (passage.endMs - passage.startMs) / Math.max(1, heard.length);
    return heard.map((say, at) => ({ atMs: passage.startMs + each * (at + 1) + delayMs, say }));
  });
}

/** What the room was heard to say in an earlier run, against the start of its sound. */
export function heardSteps(events: readonly SeekerEvent[]): HeardStep[] {
  const origin = soundStart(events);
  return events.flatMap((event) =>
    event.type === 'transcript' && event.source === 'room' && event.final
      ? [{ atMs: event.t - origin, say: event.text, ...(event.sung ? { sung: event.sung } : {}) }]
      : [],
  );
}

/** What was on screen in a replay, on the song's own clock: the first slide from the start, then each change. */
export function screenOf(events: readonly SeekerEvent[]): ScreenChange[] {
  const origin = soundStart(events);
  const screen: ScreenChange[] = [{ t: 0, slide: 0 }];
  for (const event of events) {
    if (event.type === 'decision' && event.decision.fired)
      screen.push({ t: event.t - origin, slide: event.decision.proposal.index });
    else if (event.type === 'operator.override') screen.push({ t: event.t - origin, slide: event.to });
  }
  return screen;
}

/** The engine begins to read its audio at the moment it reports that it is following. */
function soundStart(events: readonly SeekerEvent[]): number {
  const start = events.find((event) => event.type === 'engine.state' && event.state === 'following');
  if (!start) throw new Error('This journal never got as far as listening');
  return start.t;
}

/** The follower and timekeeper to replay with. */
export type FollowingParts = Pick<EngineOptions, 'createFollower' | 'createTimekeeper'>;

export interface ReplayOptions extends FollowingParts {
  item: Item;
  policy: Partial<EnginePolicy>;
  onEvent: (event: SeekerEvent) => void;
}

/** Replay from words already known: takes a moment, whatever the song's length. */
export async function replayScripted(
  steps: readonly ScriptStep[],
  lengthMs: number,
  /** `delayMs`: how long after the singing the words come, for a follower or timekeeper that looks ahead. */
  options: ReplayOptions & { delayMs?: number },
): Promise<void> {
  const clock = new ManualClock();
  const { engine, finished } = await begin(
    options,
    silence(clock, lengthMs),
    clock,
    () => new ScriptedBrain(steps, { typicalDelayMs: options.delayMs }),
  );
  // Each step lets the engine do what fell due; the end of the sound stops it.
  while (engine.state !== 'stopped' && engine.state !== 'failed') await clock.advance(AUDIO_FRAME_MS);
  await finished;
}

/** Replay to a real model, in real time. */
export async function replayLive(
  audioPath: string,
  createBrain: (item: Item) => Brain,
  options: ReplayOptions,
): Promise<{ costUsd: number; errors: string[] }> {
  const errors: string[] = [];
  const { engine, finished } = await begin(
    {
      ...options,
      onEvent: (event) => {
        if (event.type === 'brain.error' && event.fatal) errors.push(event.message);
        options.onEvent(event);
      },
    },
    new PcmFileSource({ path: audioPath }),
    systemClock,
    createBrain,
  );
  await finished;
  return { costUsd: engine.status().usage?.estimatedCostUsd ?? 0, errors };
}

async function begin(
  { item, policy, onEvent, createFollower, createTimekeeper }: ReplayOptions,
  audio: AudioSource,
  clock: Clock,
  createBrain: (item: Item) => Brain,
): Promise<{ engine: Engine; finished: Promise<void> }> {
  const presenter = MemoryPresenter.fromItems([item]);
  // As in a service: somebody opened the song at its first slide, and Seeker takes it from there.
  presenter.operatorGoTo(0);
  const engine = new Engine({
    plan: { id: 'replay', title: item.title, items: [item] },
    presenter,
    audio,
    createBrain,
    clock,
    policy: { ...policy, armed: true },
    createFollower,
    createTimekeeper,
  });
  engine.on(onEvent);
  const finished = new Promise<void>((resolve) => {
    engine.on((event) => {
      if (event.type === 'engine.state' && (event.state === 'stopped' || event.state === 'failed')) resolve();
    });
  });
  await engine.start();
  return { engine, finished };
}

/** Frames of nothing on the given clock, for ears that are told what to hear. */
function silence(clock: Clock, lengthMs: number): AudioSource {
  const abort = new AbortController();
  const pcm = Buffer.alloc(AUDIO_FRAME_BYTES);
  return {
    id: 'silence',
    describe: () => 'silence',
    async *frames() {
      for (let offsetMs = 0; offsetMs < lengthMs; offsetMs += AUDIO_FRAME_MS) {
        try {
          await clock.sleep(AUDIO_FRAME_MS, abort.signal);
        } catch {
          return;
        }
        // Handed over once it is over, as a microphone does; so the words of this moment are due now.
        yield { pcm, offsetMs: offsetMs + AUDIO_FRAME_MS };
      }
    },
    stop: async () => abort.abort(),
  };
}
