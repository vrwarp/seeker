/**
 * Deterministic lexical position tracker over the live transcript: the inner ear.
 *
 * The realtime model is the brain; this tracker consumes the words heard in the room (every realtime provider
 * transcribes them continuously) and keeps a cheap, inspectable estimate of where the service is in the reference
 * text.
 *
 * Verbatim text (lyrics, scripture read aloud) makes lexical entry decisive, so the tracker can propose a slide
 * itself when one candidate wins clearly. The arrangement is a prior, not a path: leaders repeat choruses and
 * bridges on a whim and written orders are sometimes wrong, so every update scores the transcript tail against a
 * full candidate set (planned next slide, repeat of the current section, every other section start) and near-ties
 * are left to the model, which can hear what the words cannot say.
 *
 * Paraphrased text (a sermon's exposition) gives weak lexical evidence; such blocks are never proposed.
 *
 * Pure state, no I/O. A port of the Python `position_tracker.py`, whose thresholds it keeps.
 */

import { tokenSimilarity, tokens } from './similarity.ts';

export interface TrackerBlock {
  /** Slide index in the deck. */
  index: number;
  text: string;
  /** Section label; consecutive blocks sharing one form a section. */
  label: string;
  /** False for paraphrased content, which the tracker never proposes. Default true. */
  verbatim?: boolean;
}

export interface TrackerOptions {
  /** How many trailing transcript words to match against. */
  tailTokens: number;
  /** Evidence needed before the tracker proposes a slide itself. */
  proposeThreshold: number;
  /** Evidence that marks "the ending of the current block has been heard". */
  boundaryThreshold: number;
  /** Words that must be heard after a slide change before the next proposal. */
  minEvidenceTokens: number;
  /** How plausible each transition is before a word is heard. */
  priorContinue: number;
  priorRepeat: number;
  priorJump: number;
}

export const DEFAULT_TRACKER_OPTIONS: TrackerOptions = {
  tailTokens: 16,
  proposeThreshold: 0.82,
  boundaryThreshold: 0.72,
  minEvidenceTokens: 4,
  priorContinue: 1.0,
  priorRepeat: 0.92,
  priorJump: 0.8,
};

export type HypothesisReason = 'current' | 'arrangement_next' | 'repeat_section' | 'section_jump';

/** One scored explanation of what is currently being sung or read. */
export interface Hypothesis {
  index: number;
  label: string;
  reason: HypothesisReason;
  /** Raw lexical evidence, 0 to 1. */
  evidence: number;
  /** Structural plausibility weight. */
  prior: number;
  /** evidence × prior. */
  score: number;
}

/** A slide the tracker would put on screen itself. */
export interface TrackerProposal {
  index: number;
  /** Raw lexical evidence for the proposed slide. */
  confidence: number;
  reason: Exclude<HypothesisReason, 'current'>;
  /** Score gap over the best rival, the on-screen slide included. */
  margin: number;
  label: string;
}

// Spoken cues that reliably precede an unplanned repeat of the current section. Deliberately narrow.
const REPEAT_CUE =
  /\b(one more time|sing (?:that|it) again|let's sing (?:that|it) again|do it again|one more|last time)\b/i;

/** The leader's cue ("one more time") when `text` contains one. */
export function detectRepeatCue(text: string): string | null {
  const match = REPEAT_CUE.exec(text.replace(/[\u2018\u2019]/g, "'"));
  return match ? match[0].toLowerCase() : null;
}

/** Best similarity between the tail and any same-length window of the block. */
function bestWindowSimilarity(tail: readonly string[], block: readonly string[]): number {
  if (tail.length === 0 || block.length === 0) return 0;
  const width = Math.min(tail.length, block.length);
  const probe = tail.slice(tail.length - width);
  if (block.length <= width) return tokenSimilarity(probe, block);
  let best = 0;
  for (let start = 0; start + width <= block.length; start += 1) {
    const score = tokenSimilarity(probe, block.slice(start, start + width));
    if (score > best) best = score;
  }
  return best;
}

/**
 * How strongly the tail's suffix matches the block's prefix: "the last k words heard are the first k words of the
 * next block" is the signature of having crossed into it. Trying every k keeps stale words of the previous block,
 * still sitting in the tail, from diluting the score.
 */
function entryScore(tail: readonly string[], opening: readonly string[], minK: number): number {
  let best = 0;
  const kMax = Math.min(tail.length, opening.length);
  for (let k = Math.max(1, Math.min(minK, kMax)); k <= kMax; k += 1) {
    const score = tokenSimilarity(tail.slice(tail.length - k), opening.slice(0, k));
    if (score > best) best = score;
  }
  return best;
}

function normLabel(label: string): string {
  return tokens(label).join(' ');
}

export class PositionTracker {
  readonly options: TrackerOptions;
  readonly #blocks: readonly TrackerBlock[];
  readonly #arrangement: readonly string[] | null;
  readonly #blockTokens = new Map<number, string[]>();
  readonly #labels = new Map<number, string>();
  readonly #verbatim = new Map<number, boolean>();
  /** Consecutive blocks sharing a label; each section's first slide is a repeat or jump target. */
  readonly #sections: { label: string; indices: number[] }[] = [];
  readonly #sectionOf = new Map<number, number>();
  readonly #path: number[];
  #pathPos = 0;
  #tail: string[] = [];
  #tokensSinceFire = 0;

  constructor(
    blocks: readonly TrackerBlock[],
    arrangement: readonly string[] | null = null,
    options: Partial<TrackerOptions> = {},
  ) {
    this.options = { ...DEFAULT_TRACKER_OPTIONS, ...options };
    this.#blocks = blocks;
    this.#arrangement = arrangement && arrangement.length > 0 ? arrangement : null;
    for (const block of blocks) {
      this.#blockTokens.set(block.index, tokens(block.text));
      this.#labels.set(block.index, block.label);
      this.#verbatim.set(block.index, block.verbatim !== false);
      const last = this.#sections[this.#sections.length - 1];
      if (last && last.label === block.label) last.indices.push(block.index);
      else this.#sections.push({ label: block.label, indices: [block.index] });
    }
    this.#sections.forEach((section, at) => {
      for (const index of section.indices) this.#sectionOf.set(index, at);
    });
    this.#path = this.#expandPath();
  }

  /**
   * The arrangement as a sequence of slide indices. Entries name sections; each section owns its consecutive
   * slides. Entries naming no section ("Intro", "Instrumental") are timing gaps, not targets. Without an
   * arrangement the path is deck order.
   */
  #expandPath(): number[] {
    const deckOrder = this.#blocks.map((block) => block.index);
    if (!this.#arrangement) return deckOrder;
    const byLabel = new Map<string, number[]>();
    for (const block of this.#blocks) {
      const key = normLabel(block.label);
      const list = byLabel.get(key);
      if (list) list.push(block.index);
      else byLabel.set(key, [block.index]);
    }
    const path: number[] = [];
    for (const raw of this.#arrangement) {
      // Tolerate numbered-list formatting ("3. Chorus 1").
      const entry = raw.replace(/^\s*\d+[.)]\s*/, '').trim();
      const indices = byLabel.get(normLabel(entry));
      if (indices) path.push(...indices);
    }
    return path.length > 0 ? path : deckOrder;
  }

  get path(): number[] {
    return [...this.#path];
  }

  /** The slide the tracker believes is on screen. */
  get currentIndex(): number | null {
    if (this.#path.length === 0) return null;
    return this.#path[Math.min(this.#pathPos, this.#path.length - 1)] ?? null;
  }

  /** The planned next slide, or null at the end of the arrangement. */
  get nextIndex(): number | null {
    return this.#path[this.#pathPos + 1] ?? null;
  }

  /** The last words heard, oldest first. */
  get tail(): string[] {
    return [...this.#tail];
  }

  labelFor(index: number): string {
    return this.#labels.get(index) ?? '';
  }

  /** Consume a fragment of transcript. */
  feed(transcript: string): void {
    const heard = tokens(transcript);
    if (heard.length === 0) return;
    this.#tail.push(...heard);
    this.#tokensSinceFire += heard.length;
    if (this.#tail.length > this.options.tailTokens) {
      this.#tail = this.#tail.slice(this.#tail.length - this.options.tailTokens);
    }
  }

  /**
   * Re-anchor after any confirmed slide change, whoever caused it. Prefers the nearest occurrence of the slide at
   * or after the current path position, so a repeated chorus resolves to the upcoming repeat, not the one already
   * sung; falls back to the nearest occurrence anywhere, so an off-plan change repositions the plan pointer
   * instead of derailing it.
   */
  anchor(slideIndex: number): void {
    let found = -1;
    for (let i = this.#pathPos; i < this.#path.length; i += 1) {
      if (this.#path[i] === slideIndex) {
        found = i;
        break;
      }
    }
    if (found < 0) {
      let bestDistance = Number.POSITIVE_INFINITY;
      this.#path.forEach((index, i) => {
        const distance = Math.abs(i - this.#pathPos);
        if (index === slideIndex && distance < bestDistance) {
          bestDistance = distance;
          found = i;
        }
      });
    }
    if (found >= 0) this.#pathPos = found;
    this.#tokensSinceFire = 0;
  }

  /** True when the ending of the on-screen block has been heard: the next change is imminent. */
  nearBoundary(): boolean {
    const current = this.currentIndex;
    if (current === null) return false;
    const block = this.#blockTokens.get(current) ?? [];
    if (block.length === 0) return false;
    const width = Math.min(block.length, Math.floor(this.options.tailTokens / 2));
    const ending = block.slice(block.length - width);
    return bestWindowSimilarity(this.#tail, ending) >= this.options.boundaryThreshold;
  }

  /**
   * Every plausible explanation of the current tail, best first:
   *
   * - `current`: still inside the on-screen slide. Never proposed; it exists so rivals must beat it.
   * - `arrangement_next`: the planned next slide.
   * - `repeat_section`: the first slide of the section just sung ("one more time").
   * - `section_jump`: the first slide of any other section (wrong arrangement, called jumps, tag endings).
   *
   * Only verbatim blocks can be candidates to move to.
   */
  hypotheses(): Hypothesis[] {
    const { priorContinue, priorRepeat, priorJump, tailTokens, minEvidenceTokens } = this.options;
    const current = this.currentIndex;
    const candidates = new Map<number, { reason: HypothesisReason; prior: number }>();
    const consider = (index: number, reason: HypothesisReason, prior: number): void => {
      if (index === current || candidates.has(index) || !this.#verbatim.get(index)) return;
      candidates.set(index, { reason, prior });
    };

    const next = this.nextIndex;
    if (next !== null) consider(next, 'arrangement_next', priorContinue);
    if (current !== null) {
      const section = this.#sectionOf.get(current);
      const start = section === undefined ? undefined : this.#sections[section]?.indices[0];
      if (start !== undefined) consider(start, 'repeat_section', priorRepeat);
    }
    for (const section of this.#sections) {
      const start = section.indices[0];
      if (start !== undefined) consider(start, 'section_jump', priorJump);
    }

    const scored: Hypothesis[] = [];
    for (const [index, { reason, prior }] of candidates) {
      const block = this.#blockTokens.get(index) ?? [];
      const evidence = entryScore(this.#tail, block.slice(0, tailTokens), minEvidenceTokens);
      scored.push({ index, label: this.labelFor(index), reason, evidence, prior, score: evidence * prior });
    }
    // The incumbent: how well the on-screen slide still explains the tail. Window similarity, since the singers
    // may be in the middle of the block rather than at its opening.
    if (current !== null) {
      const evidence = bestWindowSimilarity(this.#tail, this.#blockTokens.get(current) ?? []);
      scored.push({
        index: current,
        label: this.labelFor(current),
        reason: 'current',
        evidence,
        prior: priorContinue,
        score: evidence * priorContinue,
      });
    }
    // Stable sort: on a tie the earlier candidate (the more plausible structurally) stays first.
    return scored.sort((a, b) => b.score - a.score);
  }

  /**
   * A slide, when the transcript unambiguously entered one. The proposal carries its margin over the best rival
   * ("we are still on the current slide" included), so the caller can demand a clear win before firing on its
   * own; near-ties, such as twin sections with identical words, yield nothing.
   */
  propose(): TrackerProposal | null {
    if (this.#tokensSinceFire < this.options.minEvidenceTokens) return null;
    const hypotheses = this.hypotheses();
    const top = hypotheses.find((hypothesis) => hypothesis.reason !== 'current');
    if (!top || top.reason === 'current') return null;
    if (top.evidence < this.options.proposeThreshold) return null;
    const rival = hypotheses.find((hypothesis) => hypothesis.index !== top.index);
    const margin = rival ? top.score - rival.score : top.score;
    if (margin <= 0) return null; // the on-screen slide, or a twin, explains the words as well
    return { index: top.index, confidence: top.evidence, reason: top.reason, margin, label: top.label };
  }
}
