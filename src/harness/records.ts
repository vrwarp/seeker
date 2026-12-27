/**
 * What Seeker keeps in the durable store: the state of the service and the record of what happened.
 *
 * The store is a Pi Durable session (https://docs.earendil.com/pi/latest/durable): every change below is an
 * atomic commit, written before anything is shown, so a process that dies mid-service finds on reopening exactly
 * what the last commit left.
 *
 * - `ServiceDoc` is the state to resume from and what a console shows first: which item, which slide, armed or
 *   not, what it has cost.
 * - The entries are the record: one per slide change, refusal worth knowing about, human override, item, error.
 *   They sit in the same conversation as the operator's chat with the copilot, in order.
 *
 * The high-rate material (every transcript piece, every wire frame) is not here; that is the journal file's job.
 */

import { defineDoc, defineEntry } from '@earendil-works/pi-durable';
import type { SeekerEvent } from '../core/types.ts';

export type ServiceState = {
  status: 'idle' | 'live' | 'ended';
  planTitle: string;
  /** The follow task driving the service, while there is one. */
  taskId: number | null;
  itemId: string | null;
  itemTitle: string | null;
  currentIndex: number | null;
  armed: boolean;
  startedAt: string | null;
  endedAt: string | null;
  /** How many times the follow task has been started: more than 1 means the service survived a restart. */
  starts: number;
  fired: number;
  refused: number;
  overrides: number;
  audioSeconds: number;
  costUsd: number;
  lastError: string | null;
};

/** The state of a store in which no service has run yet. */
export function initialService(): ServiceState {
  return {
    status: 'idle',
    planTitle: '',
    taskId: null,
    itemId: null,
    itemTitle: null,
    currentIndex: null,
    armed: false,
    startedAt: null,
    endedAt: null,
    starts: 0,
    fired: 0,
    refused: 0,
    overrides: 0,
    audioSeconds: 0,
    costUsd: 0,
    lastError: null,
  };
}

export const ServiceDoc = defineDoc<ServiceState>({
  kind: 'seeker.service',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => initialService(),
  checkpointWhen: () => false,
});

/** One line of the durable record. `t` and `at` are the event's own times. */
export type RecordData = {
  kind: 'slide' | 'refused' | 'override' | 'item' | 'armed' | 'brain' | 'error' | 'note' | 'service';
  t: number;
  at: string;
  /** One sentence a person can read. */
  text: string;
  itemId?: string;
  index?: number;
  source?: string;
  reason?: string;
};

export const RecordEntry = defineEntry<RecordData>('seeker.record');

/**
 * The durable record line for an engine event, or null for events that are not kept there.
 *
 * Kept: every slide change; every refusal except "already showing", which is just two sources agreeing; what the
 * human did; items; errors. Slide numbers in `text` count from 1, as people do.
 */
export function toRecord(event: SeekerEvent): RecordData | null {
  const base = { t: event.t, at: event.at };
  switch (event.type) {
    case 'decision': {
      const { decision } = event;
      const { proposal } = decision;
      const why = proposal.reason ? ` (${proposal.reason})` : '';
      if (decision.fired) {
        return {
          ...base,
          kind: 'slide',
          text: `Slide ${proposal.index + 1} shown by ${proposal.source}${why}`,
          itemId: proposal.itemId,
          index: proposal.index,
          source: proposal.source,
        };
      }
      if (decision.reason === 'noop_already_current') return null;
      return {
        ...base,
        kind: 'refused',
        text: `Slide ${proposal.index + 1} from ${proposal.source} not shown: ${decision.reason}${why}`,
        itemId: proposal.itemId,
        index: proposal.index,
        source: proposal.source,
        reason: decision.reason,
      };
    }
    case 'blank': {
      const { source, fired, reason } = event.result;
      if (reason === 'noop_already_current') return null;
      return fired
        ? { ...base, kind: 'slide', text: `Words taken off the screen by ${source}`, source }
        : { ...base, kind: 'refused', text: `Screen not blanked for ${source}: ${reason}`, source, reason };
    }
    case 'operator.override':
      return {
        ...base,
        kind: 'override',
        text: `A person moved to slide ${event.to + 1}; automatic changes wait ${Math.round(event.yieldMs / 1000)} s`,
        index: event.to,
      };
    case 'item.start':
      return {
        ...base,
        kind: 'item',
        text: `Following "${event.title}" (${event.kind}, ${event.cues} slides)`,
        itemId: event.itemId,
      };
    case 'item.end':
      return {
        ...base,
        kind: 'item',
        text: `Stopped following: ${event.reason}`,
        itemId: event.itemId,
        reason: event.reason,
      };
    case 'engine.armed':
      return {
        ...base,
        kind: 'armed',
        text: event.armed ? `Armed by ${event.by}` : `Disarmed by ${event.by}`,
        source: event.by,
      };
    case 'brain.status':
      if (event.status !== 'reconnecting' && event.status !== 'failed') return null;
      return {
        ...base,
        kind: 'brain',
        text: `Model session ${event.status}${event.detail ? `: ${event.detail}` : ''}`,
      };
    case 'brain.error':
      return {
        ...base,
        kind: 'error',
        text: `Model: ${event.message}`,
        ...(event.code ? { reason: event.code } : {}),
      };
    case 'error':
      return { ...base, kind: 'error', text: `${event.where}: ${event.message}` };
    case 'note':
      return { ...base, kind: 'note', text: event.text };
    default:
      return null;
  }
}
