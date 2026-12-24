import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRIGGER_POLICY,
  evaluateTrigger,
  initialTrackingState,
  isYielding,
  observe,
  recordCommand,
  type TrackingState,
  type TriggerPolicy,
} from './guards.ts';

function state(patch: Partial<TrackingState> = {}): TrackingState {
  return { ...initialTrackingState(10), currentIndex: 3, ...patch };
}
const open: TriggerPolicy = { yieldMs: 0, maxJump: null, allowNonlinear: true };

describe('evaluateTrigger', () => {
  it('allows a normal forward advance', () => {
    expect(evaluateTrigger(state(), 4, open, 0)).toEqual({ allow: true, reason: 'ok' });
  });

  it('rejects a negative index, one at or beyond the end, and one that is not an integer', () => {
    expect(evaluateTrigger(state(), -1, open, 0).reason).toBe('out_of_range');
    expect(evaluateTrigger(state(), 10, open, 0).reason).toBe('out_of_range');
    expect(evaluateTrigger(state(), 999, open, 0).reason).toBe('out_of_range');
    expect(evaluateTrigger(state(), 4.5, open, 0).reason).toBe('out_of_range');
    expect(evaluateTrigger(state(), Number.NaN, open, 0).reason).toBe('out_of_range');
  });

  it('skips the upper bound when the item size is unknown', () => {
    expect(evaluateTrigger(state({ totalCues: 0 }), 500, open, 0).allow).toBe(true);
  });

  it('rejects the slide already on screen', () => {
    expect(evaluateTrigger(state(), 3, open, 0).reason).toBe('noop_already_current');
  });

  it('allows any in-range slide when nothing has been observed yet', () => {
    expect(evaluateTrigger(state({ currentIndex: null }), 0, open, 0).allow).toBe(true);
  });

  it('rejects a large jump only where the item is sequential', () => {
    const sequential: TriggerPolicy = { yieldMs: 0, maxJump: 5, allowNonlinear: false };
    const big = state({ totalCues: 50 });
    expect(evaluateTrigger(big, 20, sequential, 0).reason).toBe('jump_too_large');
    expect(evaluateTrigger(big, 8, sequential, 0).allow).toBe(true);
    expect(evaluateTrigger(big, 40, { ...sequential, allowNonlinear: true }, 0).allow).toBe(true);
    expect(evaluateTrigger(big, 40, { ...sequential, maxJump: null }, 0).allow).toBe(true);
  });

  it('holds automatic sources back during the yield after a human moved the slide, then resumes', () => {
    const policy: TriggerPolicy = { yieldMs: 5000, maxJump: null, allowNonlinear: true };
    const overridden = state({ overrideAt: 100_000 });
    expect(evaluateTrigger(overridden, 4, policy, 102_000).reason).toBe('operator_override');
    expect(evaluateTrigger(overridden, 4, policy, 105_000).allow).toBe(true);
    expect(evaluateTrigger(overridden, 4, policy, 106_000).allow).toBe(true);
  });

  it('never holds the operator back, and never limits how far the operator jumps', () => {
    const policy: TriggerPolicy = { yieldMs: 5000, maxJump: 1, allowNonlinear: false };
    const overridden = state({ overrideAt: 100_000 });
    expect(evaluateTrigger(overridden, 9, policy, 100_500, true).allow).toBe(true);
    // Bounds and no-op still apply to the operator: they protect the presenter, not the human.
    expect(evaluateTrigger(overridden, 10, policy, 100_500, true).reason).toBe('out_of_range');
    expect(evaluateTrigger(overridden, 3, policy, 100_500, true).reason).toBe('noop_already_current');
  });

  it('has no yield when yieldMs is 0', () => {
    expect(evaluateTrigger(state({ overrideAt: 1000 }), 4, open, 1001).allow).toBe(true);
  });

  it('ships a default policy that yields five seconds and allows jumps', () => {
    expect(DEFAULT_TRIGGER_POLICY).toEqual({ yieldMs: 5000, maxJump: null, allowNonlinear: true });
  });
});

describe('observe', () => {
  it('adopts the first reading without calling it an override', () => {
    const s = initialTrackingState(10);
    expect(observe(s, 4, 1000)).toEqual({ kind: 'confirmed', index: 4 });
    expect(s.currentIndex).toBe(4);
    expect(s.overrideAt).toBeNull();
  });

  it('reports nothing when the slide did not change or could not be read', () => {
    const s = state();
    expect(observe(s, 3, 1000)).toEqual({ kind: 'unchanged' });
    expect(observe(s, null, 1000)).toEqual({ kind: 'unchanged' });
    expect(s.overrideAt).toBeNull();
  });

  it('treats the commanded slide arriving as its own change', () => {
    const s = state();
    recordCommand(s, 4, 900);
    s.currentIndex = 3; // the presenter had not caught up when last read
    expect(observe(s, 4, 1000)).toEqual({ kind: 'confirmed', index: 4 });
    expect(s.overrideAt).toBeNull();
  });

  it('reads the old slide just after a command as lag, and as a human going back once the presenter has settled', () => {
    const s = state();
    recordCommand(s, 4, 1000);
    expect(observe(s, 3, 1200)).toEqual({ kind: 'unchanged' });
    expect(s.currentIndex).toBe(4);
    expect(s.overrideAt).toBeNull();
    expect(observe(s, 3, 1000 + 750)).toEqual({ kind: 'override', from: 4, to: 3 });
    expect(s.overrideAt).toBe(1750);
  });

  it('flags any other change as a human override, re-anchors and starts the yield', () => {
    const s = state();
    recordCommand(s, 4, 900);
    expect(observe(s, 7, 1000)).toEqual({ kind: 'override', from: 4, to: 7 });
    expect(s.currentIndex).toBe(7);
    expect(s.overrideAt).toBe(1000);
    expect(isYielding(s, DEFAULT_TRIGGER_POLICY, 3000)).toBe(true);
    expect(isYielding(s, DEFAULT_TRIGGER_POLICY, 6000)).toBe(false);
  });

  it('flags a move before Seeker ever commanded anything, once a position is known', () => {
    const s = state();
    expect(observe(s, 5, 1000)).toEqual({ kind: 'override', from: 3, to: 5 });
  });
});

describe('recordCommand', () => {
  it('remembers the command and moves the known position optimistically', () => {
    const s = state();
    recordCommand(s, 6, 1234);
    expect(s).toMatchObject({ commandedIndex: 6, commandedAt: 1234, currentIndex: 6, priorIndex: 3 });
  });
});
