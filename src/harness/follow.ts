/**
 * The durable follow task: one live service as a Pi Durable state machine.
 *
 * A Pi Durable task saves a checkpoint at every step and, after a crash, continues from the last one. Here the
 * checkpoint is where the service stands (item, slide, part, armed), committed with each slide change. The phase runs
 * the engine; if the process dies, reopening the store runs the phase again, which builds a new engine that
 * starts on the same item, tells the model which slide is showing and the guide which part of the service it is, and
 * carries on. A deliberate stop ends the task for good, so it is crashes that resume, not decisions.
 *
 * Slide changes need no replay protection: the presenter is addressed by absolute slide number, so the worst a
 * restart can do is ask for the slide that is already showing.
 */

import { defineTask } from '@earendil-works/pi-durable';
import type { PartSince } from '../core/types.ts';
import type { Engine } from '../engine/engine.ts';
import { RecordEntry, ServiceDoc, toRecord } from './records.ts';

export type FollowInput = { planTitle: string };

export type FollowCheckpoint = {
  phase: 'live';
  itemId: string | null;
  currentIndex: number | null;
  armed: boolean;
  /** The part of the service it is. Not there in stores of older versions. */
  part?: PartSince | null;
  /** What following a speaker's slides has cost, so that a restart does not begin a new budget. */
  speakerUsd?: number;
  /** Invocations so far; above 0 means this run is a resumption. */
  starts: number;
  startedAt: string;
};

export type FollowResult = {
  fired: number;
  refused: number;
  overrides: number;
  costUsd: number;
  reason: string;
};

/** What the task needs from the program around it. */
export interface FollowHost {
  /** Build the engine for this run. `resume` is set when the service was already under way. */
  buildEngine(resume: {
    itemId: string | null;
    armed: boolean;
    resuming: boolean;
    part?: PartSince;
    speakerUsd?: number;
  }): Promise<Engine> | Engine;
  /** The engine that is live, or null once it has stopped: how the console and the copilot reach it. */
  onEngine?(engine: Engine | null): void;
}

export function createFollowTask(host: FollowHost) {
  return defineTask<FollowInput, FollowCheckpoint, FollowResult>({
    name: 'seeker.follow',
    version: 1,
    initial: () => ({
      phase: 'live',
      itemId: null,
      currentIndex: null,
      armed: false,
      starts: 0,
      startedAt: new Date().toISOString(),
    }),
    phases: {
      live: async (task, runtime, context) => {
        const conversationId = runtime.conversationId;
        let checkpoint: FollowCheckpoint = { ...task.state.checkpoint };
        const resuming = checkpoint.starts > 0;
        checkpoint = { ...checkpoint, starts: checkpoint.starts + 1 };
        await runtime.commit(async (tx) => {
          const doc = await tx.doc(ServiceDoc, conversationId);
          doc.status = 'live';
          doc.planTitle = task.input.planTitle;
          doc.taskId = Number(task.id);
          doc.starts = checkpoint.starts;
          doc.startedAt = checkpoint.startedAt;
          doc.endedAt = null;
          if (resuming) {
            await tx.appendEntry(RecordEntry, conversationId, {
              data: {
                kind: 'service',
                t: 0,
                at: new Date().toISOString(),
                text: `Resumed after an interruption (start ${checkpoint.starts})`,
              },
            });
          }
          return { status: 'running', checkpoint };
        }, context);

        const engine = await host.buildEngine({
          itemId: checkpoint.itemId,
          armed: checkpoint.armed,
          resuming,
          ...(checkpoint.part ? { part: checkpoint.part } : {}),
          ...(checkpoint.speakerUsd ? { speakerUsd: checkpoint.speakerUsd } : {}),
        });
        // Commits are made one after another, in the order the events happened.
        let chain: Promise<void> = Promise.resolve();
        let finished: (reason: string) => void = () => undefined;
        const done = new Promise<string>((resolve) => {
          finished = resolve;
        });
        const unsubscribe = engine.on((event) => {
          if (event.type === 'engine.state' && (event.state === 'stopped' || event.state === 'failed')) {
            finished(event.detail ?? event.state);
          }
          const record = toRecord(event);
          let next = checkpoint;
          if (event.type === 'item.start') next = { ...next, itemId: event.itemId, currentIndex: null };
          if (event.type === 'decision' && event.decision.fired)
            next = { ...next, currentIndex: event.decision.currentIndex };
          if (event.type === 'operator.override') next = { ...next, currentIndex: event.to };
          if (event.type === 'engine.armed') next = { ...next, armed: event.armed };
          if (event.type === 'service.part')
            next = {
              ...next,
              part: event.part ? { part: event.part, at: event.since ?? event.at } : null,
            };
          if (event.type === 'speaker.answer') next = { ...next, speakerUsd: event.spentUsd };
          const moved = next !== checkpoint;
          checkpoint = next;
          if (!record && !moved && event.type !== 'usage') return;
          const snapshot = checkpoint;
          chain = chain
            .then(() =>
              runtime.commit(async (tx) => {
                const doc = await tx.doc(ServiceDoc, conversationId);
                const status = engine.status();
                doc.itemId = snapshot.itemId;
                doc.itemTitle = status.item?.title ?? doc.itemTitle;
                doc.currentIndex = snapshot.currentIndex;
                doc.armed = snapshot.armed;
                doc.fired = status.counts.fired;
                doc.refused = status.counts.refused;
                doc.overrides = status.counts.overrides;
                doc.audioSeconds = status.usage?.audioSeconds ?? doc.audioSeconds;
                doc.costUsd = Math.round((status.usage?.estimatedCostUsd ?? doc.costUsd) * 10_000) / 10_000;
                if (record?.kind === 'error') doc.lastError = record.text;
                if (record) await tx.appendEntry(RecordEntry, conversationId, { data: record });
                return moved ? { status: 'running', checkpoint: snapshot } : undefined;
              }, context),
            )
            .catch(() => undefined); // the invocation ended under us; the journal file still has the event
        });

        host.onEngine?.(engine);
        let reason: string;
        let failed = false;
        try {
          await engine.start();
          const aborted = new Promise<string>((resolve) =>
            runtime.signal.addEventListener('abort', () => resolve('interrupted'), { once: true }),
          );
          reason = await Promise.race([done, aborted]);
          if (runtime.signal.aborted) {
            // The store is closing or the task was aborted. Let go of the room; the abort handler, or the next
            // process, decides what the task becomes.
            await engine.stop(reason).catch(() => undefined);
            return;
          }
        } catch (error) {
          reason = (error as Error).message;
          failed = true;
        } finally {
          unsubscribe();
          host.onEngine?.(null);
          await chain;
        }

        const status = engine.status();
        const result: FollowResult = {
          fired: status.counts.fired,
          refused: status.counts.refused,
          overrides: status.counts.overrides,
          costUsd: Math.round((status.usage?.estimatedCostUsd ?? 0) * 10_000) / 10_000,
          reason,
        };
        await runtime.commit(async (tx) => {
          const doc = await tx.doc(ServiceDoc, conversationId);
          doc.status = 'ended';
          doc.taskId = null;
          doc.endedAt = new Date().toISOString();
          if (failed) doc.lastError = reason;
          await tx.appendEntry(RecordEntry, conversationId, {
            data: {
              kind: 'service',
              t: status.elapsedMs,
              at: new Date().toISOString(),
              text: failed ? `Could not follow the service: ${reason}` : `Service ended: ${reason}`,
              reason,
            },
          });
          return failed
            ? { status: 'terminal', outcome: { status: 'failed', error: { message: reason } } }
            : { status: 'terminal', outcome: { status: 'completed', result } };
        }, context);
      },
    },
    abort: async (_task, runtime, context) => {
      const conversationId = runtime.conversationId;
      await runtime.commit(async (tx) => {
        const doc = await tx.doc(ServiceDoc, conversationId);
        doc.status = 'ended';
        doc.taskId = null;
        doc.endedAt = new Date().toISOString();
        return { status: 'terminal', outcome: { status: 'aborted' } };
      }, context);
    },
  });
}
