/**
 * Trigger safety: the pure policy that decides whether a proposed slide change may fire.
 *
 * It makes the worst failures structurally impossible, whichever model is driving: a wild out-of-range index, a
 * redundant re-fire, a jump the item never allows, or fighting the human operator. No I/O, so it is cheap to test
 * and identical for the model, the tracker, the copilot and replays.
 */

/** Where the presentation actually is, and what Seeker last asked for. */
export interface TrackingState {
  /** Number of cues in the item; 0 when unknown (bounds are then not checked). */
  totalCues: number;
  /** The slide last observed on screen, or null when nothing has been observed yet. */
  currentIndex: number | null;
  /** The slide Seeker last asked the presenter for, or null. */
  commandedIndex: number | null;
  /** When Seeker last asked, on the engine clock. */
  commandedAt: number | null;
  /** The slide that was on screen when Seeker last asked: a reading of it just afterwards is only lag. */
  priorIndex: number | null;
  /** The slide the screen last moved on from, whoever moved it, or null. */
  leftIndex: number | null;
  /** When a human last moved the slide, at the desk or through Seeker, on the engine clock, or null. */
  overrideAt: number | null;
  /** Seeker took the words of the current slide off the screen, and no slide has been shown since. */
  blanked: boolean;
}

export function initialTrackingState(totalCues = 0): TrackingState {
  return {
    totalCues,
    currentIndex: null,
    commandedIndex: null,
    commandedAt: null,
    priorIndex: null,
    leftIndex: null,
    overrideAt: null,
    blanked: false,
  };
}

export interface TriggerPolicy {
  /** After a human moves a slide, automatic sources stay quiet this long. 0 disables the yield. */
  yieldMs: number;
  /** Largest allowed distance from the current slide, or null for no limit. */
  maxJump: number | null;
  /** True where jumps are legitimate: songs return to a chorus, scripture is read out of order. */
  allowNonlinear: boolean;
}

export const DEFAULT_TRIGGER_POLICY: TriggerPolicy = { yieldMs: 5000, maxJump: null, allowNonlinear: true };

export type TriggerVerdict =
  | { allow: true; reason: 'ok' }
  | {
      allow: false;
      reason: 'operator_override' | 'out_of_range' | 'noop_already_current' | 'jump_too_large';
    };

/**
 * Guards, in priority order:
 *
 * 1. Operator yield: a human recently moved the slide, so automatic sources wait. The human's own requests
 *    (`byOperator`) are never held back by it.
 * 2. Bounds: never an index outside the item. This is the one that makes "go to slide 999" impossible.
 * 3. No-op: the slide is already on screen, and its words have not been taken off.
 * 4. Locality: where the item is strictly sequential, no jump larger than `maxJump`.
 */
export function evaluateTrigger(
  state: TrackingState,
  requestedIndex: number,
  policy: TriggerPolicy,
  now: number,
  byOperator = false,
): TriggerVerdict {
  if (
    !byOperator &&
    state.overrideAt !== null &&
    policy.yieldMs > 0 &&
    now - state.overrideAt < policy.yieldMs
  ) {
    return { allow: false, reason: 'operator_override' };
  }
  if (
    !Number.isInteger(requestedIndex) ||
    requestedIndex < 0 ||
    (state.totalCues > 0 && requestedIndex >= state.totalCues)
  ) {
    return { allow: false, reason: 'out_of_range' };
  }
  if (requestedIndex === state.currentIndex && !state.blanked) {
    return { allow: false, reason: 'noop_already_current' };
  }
  if (
    !byOperator &&
    policy.maxJump !== null &&
    !policy.allowNonlinear &&
    state.currentIndex !== null &&
    Math.abs(requestedIndex - state.currentIndex) > policy.maxJump
  ) {
    return { allow: false, reason: 'jump_too_large' };
  }
  return { allow: true, reason: 'ok' };
}

export type Observation =
  | { kind: 'unchanged' }
  /** The presenter now shows what Seeker asked for. */
  | { kind: 'confirmed'; index: number }
  /** A human moved the slide: Seeker did not ask for this one. */
  | { kind: 'override'; from: number | null; to: number };

/** A reading of the old slide this soon after a command is the presenter catching up, not a human going back. */
export const DEFAULT_SETTLE_MS = 750;

/**
 * Fold one reading of the presenter's real slide into the state.
 *
 * A change to the slide Seeker commanded is its own change arriving; a change to anything else is a human, who
 * wins: the state re-anchors to where they went and the yield window starts.
 */
export function observe(
  state: TrackingState,
  observedIndex: number | null,
  now: number,
  settleMs = DEFAULT_SETTLE_MS,
): Observation {
  if (observedIndex === null || observedIndex === state.currentIndex) return { kind: 'unchanged' };
  if (
    state.commandedAt !== null &&
    now - state.commandedAt < settleMs &&
    observedIndex === state.priorIndex &&
    state.currentIndex === state.commandedIndex
  ) {
    return { kind: 'unchanged' };
  }
  const from = state.currentIndex;
  state.currentIndex = observedIndex;
  state.blanked = false;
  if (from !== null) state.leftIndex = from;
  if (observedIndex === state.commandedIndex) return { kind: 'confirmed', index: observedIndex };
  // The first reading of a session is where things already were, not somebody moving them.
  if (from === null && state.commandedIndex === null) return { kind: 'confirmed', index: observedIndex };
  state.overrideAt = now;
  return { kind: 'override', from, to: observedIndex };
}

/**
 * Record that Seeker asked the presenter for `index` and, optimistically, that it is now on screen.
 *
 * `byPerson`: a person asked for it through Seeker. That is a human moving the slide as much as a hand at the
 * desk is, so the automatic sources yield to it in the same way.
 */
export function recordCommand(state: TrackingState, index: number, now: number, byPerson = false): void {
  state.priorIndex = state.currentIndex;
  if (state.currentIndex !== null && state.currentIndex !== index) state.leftIndex = state.currentIndex;
  state.commandedIndex = index;
  state.commandedAt = now;
  state.currentIndex = index;
  state.blanked = false;
  if (byPerson) state.overrideAt = now;
}

/** Record that Seeker took the words off the screen. The service stays on the slide it was on. */
export function recordBlank(state: TrackingState, now: number, byPerson = false): void {
  state.blanked = true;
  if (byPerson) state.overrideAt = now;
}

/** Whether automatic sources are currently yielding to a human. */
export function isYielding(state: TrackingState, policy: TriggerPolicy, now: number): boolean {
  return state.overrideAt !== null && policy.yieldMs > 0 && now - state.overrideAt < policy.yieldMs;
}
