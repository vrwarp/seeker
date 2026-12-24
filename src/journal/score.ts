/**
 * Scoring a journal: how well did Seeker follow, measured against what the human operator actually did?
 *
 * Run Seeker disarmed beside a person operating the slides by hand. The journal then holds both stories: every
 * slide the person put up (seen by the reconcile loop) and every slide Seeker would have put up (its proposals).
 * This file lines the two up. For each change the person made it looks for Seeker's proposal of the same slide
 * nearby in time: found, Seeker agreed, early or late by so many milliseconds; not found, Seeker missed it.
 * Proposals that match nothing the person did are counted as false.
 *
 * The human is the reference, not the truth: operators are late too. But a brain or prompt that agrees with the
 * operator more often and sooner is better, and this turns that into numbers.
 */

import type { ProposalSource, SeekerEvent } from '../core/types.ts';

/** One slide change by the reference operator. */
export interface ReferenceChange {
  t: number;
  itemId: string;
  index: number;
}

export interface SourceScore {
  /** Proposals this source made. */
  proposals: number;
  /** Reference changes this source proposed within the window. */
  matched: number;
  /** Proposals that matched no reference change: a slide the operator never showed around then. */
  false: number;
  /** Seeker's time minus the operator's, over matched changes: negative is earlier than the human. */
  medianOffsetMs: number | null;
  p90AbsOffsetMs: number | null;
}

export interface Score {
  referenceChanges: number;
  /** Reference changes that some automatic source proposed within the window. */
  matched: number;
  missed: number;
  bySource: Partial<Record<ProposalSource, SourceScore>>;
  /** Slide changes Seeker made itself (armed) that a person then corrected within the window. */
  corrected: number;
  fired: number;
  refusals: Record<string, number>;
  /** Presenter round trip for fired changes. */
  medianLatencyMs: number | null;
}

/** The slide changes a person made, from a journal: overrides seen on screen and requests made by hand. */
export function referenceFromJournal(events: readonly SeekerEvent[]): ReferenceChange[] {
  const changes: ReferenceChange[] = [];
  let itemId = '';
  for (const event of events) {
    if (event.type === 'item.start') itemId = event.itemId;
    else if (event.type === 'operator.override') changes.push({ t: event.t, itemId, index: event.to });
    else if (
      event.type === 'decision' &&
      event.decision.fired &&
      event.decision.proposal.source === 'operator'
    ) {
      changes.push({
        t: event.t,
        itemId: event.decision.proposal.itemId,
        index: event.decision.proposal.index,
      });
    }
  }
  return changes;
}

const AUTOMATIC: readonly ProposalSource[] = ['model', 'tracker'];

/**
 * Score a journal against a reference. `windowMs` is how far apart in time a proposal and an operator change of
 * the same slide may be and still count as the same moment.
 */
export function scoreJournal(
  events: readonly SeekerEvent[],
  reference: readonly ReferenceChange[] = referenceFromJournal(events),
  windowMs = 8000,
): Score {
  const proposals = events.flatMap((event) =>
    event.type === 'proposal' && AUTOMATIC.includes(event.proposal.source)
      ? [
          {
            t: event.t,
            source: event.proposal.source,
            itemId: event.proposal.itemId,
            index: event.proposal.index,
          },
        ]
      : [],
  );
  const usedBySource = new Map<ProposalSource, Set<number>>();
  const offsets = new Map<ProposalSource, number[]>();
  let matched = 0;

  for (const change of reference) {
    let any = false;
    for (const source of AUTOMATIC) {
      const used = usedBySource.get(source) ?? new Set<number>();
      usedBySource.set(source, used);
      let best = -1;
      let bestDistance = Number.POSITIVE_INFINITY;
      proposals.forEach((proposal, at) => {
        if (proposal.source !== source || used.has(at)) return;
        if (proposal.index !== change.index || proposal.itemId !== change.itemId) return;
        const distance = Math.abs(proposal.t - change.t);
        if (distance <= windowMs && distance < bestDistance) {
          best = at;
          bestDistance = distance;
        }
      });
      if (best >= 0) {
        used.add(best);
        const list = offsets.get(source) ?? [];
        list.push(proposals[best]!.t - change.t);
        offsets.set(source, list);
        any = true;
      }
    }
    if (any) matched += 1;
  }

  const bySource: Score['bySource'] = {};
  for (const source of AUTOMATIC) {
    const mine = proposals
      .map((proposal, at) => ({ proposal, at }))
      .filter(({ proposal }) => proposal.source === source);
    if (mine.length === 0) continue;
    const used = usedBySource.get(source) ?? new Set<number>();
    const list = offsets.get(source) ?? [];
    // A repeat of a slide already matched (the model saying it twice) is not a false proposal.
    const falseCount = mine.filter(
      ({ proposal, at }) =>
        !used.has(at) &&
        !reference.some(
          (change) =>
            change.index === proposal.index &&
            change.itemId === proposal.itemId &&
            Math.abs(proposal.t - change.t) <= windowMs,
        ),
    ).length;
    bySource[source] = {
      proposals: mine.length,
      matched: list.length,
      false: falseCount,
      medianOffsetMs: percentile(list, 0.5),
      p90AbsOffsetMs: percentile(
        list.map((offset) => Math.abs(offset)),
        0.9,
      ),
    };
  }

  const refusals: Record<string, number> = {};
  const latencies: number[] = [];
  const firedAt: { t: number; index: number }[] = [];
  for (const event of events) {
    if (event.type !== 'decision') continue;
    const { decision } = event;
    if (decision.fired) {
      if (typeof decision.latencyMs === 'number') latencies.push(decision.latencyMs);
      if (AUTOMATIC.includes(decision.proposal.source))
        firedAt.push({ t: event.t, index: decision.proposal.index });
    } else {
      refusals[decision.reason] = (refusals[decision.reason] ?? 0) + 1;
    }
  }
  const overrides = events.filter((event) => event.type === 'operator.override');
  const corrected = firedAt.filter((fire) =>
    overrides.some((override) => override.t > fire.t && override.t - fire.t <= windowMs),
  ).length;

  return {
    referenceChanges: reference.length,
    matched,
    missed: reference.length - matched,
    bySource,
    corrected,
    fired: firedAt.length,
    refusals,
    medianLatencyMs: percentile(latencies, 0.5),
  };
}

function percentile(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[at] ?? null;
}

/** A score as a few lines of text, for the terminal. */
export function formatScore(score: Score): string {
  const lines: string[] = [];
  const pct = (part: number, whole: number) => (whole === 0 ? 'n/a' : `${Math.round((100 * part) / whole)}%`);
  if (score.referenceChanges === 0) {
    // Nothing to compare with: "matched" and "false" would mean nothing.
    lines.push(
      'No slide changes by a person to compare with. To score Seeker, run it disarmed beside an operator.',
    );
    const made = Object.entries(score.bySource)
      .map(([source, s]) => `${source} ${s?.proposals ?? 0}`)
      .join(', ');
    if (made) lines.push(`Proposals: ${made}`);
  } else {
    lines.push(
      `Operator slide changes: ${score.referenceChanges}; proposed by Seeker within the window: ${score.matched} (${pct(score.matched, score.referenceChanges)}); missed: ${score.missed}`,
    );
  }
  for (const [source, s] of Object.entries(score.bySource)) {
    if (!s || score.referenceChanges === 0) continue;
    const median =
      s.medianOffsetMs === null ? 'n/a' : `${s.medianOffsetMs > 0 ? '+' : ''}${s.medianOffsetMs} ms`;
    const p90 = s.p90AbsOffsetMs === null ? 'n/a' : `${s.p90AbsOffsetMs} ms`;
    lines.push(
      `  ${source}: ${s.proposals} proposals, ${s.matched} matched, ${s.false} false; median offset ${median} (negative is before the operator), 90% within ${p90}`,
    );
  }
  lines.push(
    `Slides Seeker changed itself: ${score.fired}; corrected by a person soon after: ${score.corrected}; median presenter latency: ${score.medianLatencyMs === null ? 'n/a' : `${score.medianLatencyMs} ms`}`,
  );
  const refused = Object.entries(score.refusals)
    .map(([reason, count]) => `${reason} ${count}`)
    .join(', ');
  if (refused) lines.push(`Refused: ${refused}`);
  return lines.join('\n');
}
