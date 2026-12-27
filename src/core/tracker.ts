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
  /** How plausible a move to any other slide is: the middle of a section, where leaders seldom go. */
  priorAnySlide: number;
  /** How closely the last words heard must match the last words of a slide to call it finished. */
  endThreshold: number;
  /** The same, when the transcript has lost or added a word near the end but the last two words are exact. */
  endLooseThreshold: number;
  /** The share of a slide's words that must have been heard since it came up before it can be called finished. */
  endProgress: number;
}

export const DEFAULT_TRACKER_OPTIONS: TrackerOptions = {
  tailTokens: 16,
  proposeThreshold: 0.82,
  boundaryThreshold: 0.72,
  minEvidenceTokens: 4,
  priorContinue: 1.0,
  priorRepeat: 0.92,
  priorJump: 0.8,
  priorAnySlide: 0.7,
  endThreshold: 0.9,
  endLooseThreshold: 0.78,
  endProgress: 0.6,
};

/** How many closing words of a slide are compared with the last words heard: at least, and at most. */
const END_WORDS_MIN = 3;
const END_WORDS_MAX = 6;
/**
 * How many of a slide's opening words must be heard before the words alone take the screen to the middle of a
 * section. Every slide is a candidate for that, so a few common words must not be enough.
 */
const SLIDE_JUMP_WORDS_MIN = 5;
/** How many words of something else may have followed a slide's closing words for them to count as just heard. */
const END_TRAIL_MAX = 8;
/**
 * Two slides with this much of their words in common are the same words sung with a change (one verse for the
 * morning and the same one for the evening). What is heard seldom tells them apart, so the plan has to.
 */
const NEAR_COPY = 0.8;
/** How far behind the best match a near copy may be and still be taken because the plan comes to it next. */
const NEAR_COPY_SLACK = 0.2;

export type HypothesisReason =
  | 'current'
  | 'arrangement_next'
  | 'repeat_section'
  | 'section_jump'
  /** A move to a slide that is not the start of a section: rare, and the least plausible before words are heard. */
  | 'slide_jump';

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
  /** `slide_end`: the last words of the slide on screen were heard, so the planned next one is due. */
  reason: Exclude<HypothesisReason, 'current'> | 'slide_end';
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
  // At least `minK` words, or the whole of a slide that has fewer. Fewer heard than that is no evidence yet.
  const least = Math.max(1, Math.min(minK, opening.length));
  for (let k = least; k <= kMax; k += 1) {
    const score = tokenSimilarity(tail.slice(tail.length - k), opening.slice(0, k));
    if (score > best) best = score;
  }
  return best;
}

/**
 * An arrangement, entry by entry, with the slides each one stands for. Entries name sections; each section owns all
 * its slides. An entry naming no section ("Intro", "Instrumental") has none: it takes time and is no target.
 */
export function expandArrangement(
  blocks: readonly { index: number; label: string }[],
  arrangement: readonly string[] | null,
): { entry: string; indices: number[] }[] {
  const byLabel = new Map<string, number[]>();
  for (const block of blocks) {
    const key = normLabel(block.label);
    const list = byLabel.get(key);
    if (list) list.push(block.index);
    else byLabel.set(key, [block.index]);
  }
  return (arrangement ?? []).map((raw) => {
    // Tolerate numbered-list formatting ("3. Chorus 1").
    const entry = raw.replace(/^\s*\d+[.)]\s*/, '').trim();
    return { entry, indices: [...(byLabel.get(normLabel(entry)) ?? [])] };
  });
}

function normLabel(label: string): string {
  return tokens(label).join(' ');
}

/** Whether a slide's last few words also occur earlier in it ("holy, holy, holy ... holy, holy, holy"). */
function endingRecurs(words: readonly string[]): boolean {
  if (words.length <= END_WORDS_MIN) return false;
  const ending = words.slice(words.length - END_WORDS_MIN).join(' ');
  for (let start = 0; start + END_WORDS_MIN < words.length; start += 1) {
    if (words.slice(start, start + END_WORDS_MIN).join(' ') === ending) return true;
  }
  return false;
}

export class PositionTracker {
  readonly options: TrackerOptions;
  readonly #blocks: readonly TrackerBlock[];
  readonly #arrangement: readonly string[] | null;
  readonly #blockTokens = new Map<number, string[]>();
  /** Slides whose closing words also occur earlier in the slide, where hearing them proves less. */
  readonly #endingRecurs = new Set<number>();
  /** The words of each slide in one string: slides that share it are copies, which no words can tell apart. */
  readonly #wording = new Map<number, string>();
  readonly #labels = new Map<number, string>();
  readonly #verbatim = new Map<number, boolean>();
  /** Consecutive blocks sharing a label; each section's first slide is a repeat or jump target. */
  readonly #sections: { label: string; indices: number[] }[] = [];
  readonly #sectionOf = new Map<number, number>();
  readonly #path: number[];
  #pathPos = 0;
  /** The slide on screen when it is one the arrangement leaves out: there is no plan from there. */
  #offPath: number | null = null;
  #tail: string[] = [];
  #tokensSinceFire = 0;
  /**
   * How many of the opening words of the slide on screen had been heard when it came up: the words that brought
   * it up, when it came up by its words. They count towards how much of the slide has been heard.
   */
  #entryCredit = 0;
  /** The slide on screen came straight after a copy of it: the words heard so far were sung on that one. */
  #afterCopy = false;
  /**
   * Whether the place in the plan is believed. It is lost when the service goes somewhere the plan did not say
   * (a repeat, a jump, a person going elsewhere), or when a slide shown ahead of its words is never sung. It is
   * won back when a step the plan called for, into another section, is borne out by the words. While it is
   * lost, the end of a section says nothing about which section comes next.
   */
  #onPlan = true;
  /** The slide on screen was reached by a step the plan called for, into another section: hearing it is proof. */
  #proofPending = false;
  /** Whether a position has been given yet. The first one is where things stand, not a move. */
  #placed = false;
  /**
   * True from a move to a slide whose words had not been heard (shown on the strength of the plan, or by a
   * person) until they are. A slide left again in that state was never sung: the plan was wrong about it.
   */
  #unheard = false;
  /** The place in the plan of the last slide that was heard: where the words were last known to be. */
  #heardPos = 0;

  constructor(
    blocks: readonly TrackerBlock[],
    arrangement: readonly string[] | null = null,
    options: Partial<TrackerOptions> = {},
  ) {
    this.options = { ...DEFAULT_TRACKER_OPTIONS, ...options };
    this.#blocks = blocks;
    this.#arrangement = arrangement && arrangement.length > 0 ? arrangement : null;
    for (const block of blocks) {
      const words = tokens(block.text);
      this.#blockTokens.set(block.index, words);
      this.#wording.set(block.index, words.join(' '));
      if (endingRecurs(words)) this.#endingRecurs.add(block.index);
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

  /** The arrangement as a sequence of slide indices; without one, or when it names no slide, deck order. */
  #expandPath(): number[] {
    const path = expandArrangement(this.#blocks, this.#arrangement).flatMap((part) => part.indices);
    return path.length > 0 ? path : this.#blocks.map((block) => block.index);
  }

  get path(): number[] {
    return [...this.#path];
  }

  /** The slide the tracker believes is on screen. */
  get currentIndex(): number | null {
    if (this.#offPath !== null) return this.#offPath;
    if (this.#path.length === 0) return null;
    return this.#path[Math.min(this.#pathPos, this.#path.length - 1)] ?? null;
  }

  /** The planned next slide, or null at the end of the arrangement and on a slide the arrangement leaves out. */
  get nextIndex(): number | null {
    if (this.#offPath !== null) return null;
    return this.#path[this.#pathPos + 1] ?? null;
  }

  /** The last words heard, oldest first. */
  get tail(): string[] {
    return [...this.#tail];
  }

  labelFor(index: number): string {
    return this.#labels.get(index) ?? '';
  }

  /** Whether the place in the plan is believed: see `atSlideEnd`. */
  get onPlan(): boolean {
    return this.#onPlan;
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
    this.#confirmPlan();
  }

  /**
   * Whether the words say the slide on screen is the one being sung. Either it came up on the strength of its
   * opening words, which are then the last words heard; or it came up ahead of them (by the plan, or by a
   * person) and the words heard since are words of its own.
   */
  #sungHere(): boolean {
    const current = this.currentIndex;
    if (current === null) return false;
    const block = this.#blockTokens.get(current) ?? [];
    const { minEvidenceTokens, proposeThreshold, tailTokens } = this.options;
    const need = Math.min(minEvidenceTokens, block.length);
    if (need === 0 || this.#tail.length < need) return false;
    if (entryScore(this.#tail, block.slice(0, tailTokens), minEvidenceTokens) >= proposeThreshold)
      return true;
    const since = Math.min(this.#tokensSinceFire, this.#tail.length);
    if (since < need) return false;
    return bestWindowSimilarity(this.#tail.slice(this.#tail.length - since), block) >= proposeThreshold;
  }

  /**
   * Settle a slide that came up ahead of its words once they are heard, and believe the plan again when the
   * plan is what called for it.
   */
  #confirmPlan(): void {
    if (!this.#unheard && !this.#proofPending) return;
    if (!this.#sungHere()) return;
    this.#unheard = false;
    if (this.#offPath === null) this.#heardPos = this.#pathPos;
    if (this.#proofPending) this.#onPlan = true;
    this.#proofPending = false;
  }

  /** How many opening words of a slide are the last words heard: 0 unless enough of them are, and closely. */
  #openingHeard(index: number): number {
    const opening = (this.#blockTokens.get(index) ?? []).slice(0, this.options.tailTokens);
    const least = Math.max(1, Math.min(this.options.minEvidenceTokens, opening.length));
    for (let k = Math.min(this.#tail.length, opening.length); k >= least; k -= 1) {
      const heard = this.#tail.slice(this.#tail.length - k);
      if (tokenSimilarity(heard, opening.slice(0, k)) >= this.options.proposeThreshold) return k;
    }
    return 0;
  }

  /** The stretch of the plan around `position` that is one singing of one section. */
  #runAt(position: number): [number, number] {
    const sectionAt = (at: number) => this.#sectionOf.get(this.#path[at] ?? -1);
    const section = sectionAt(position);
    let from = position;
    let to = position;
    while (from > 0 && sectionAt(from - 1) === section) from -= 1;
    while (to + 1 < this.#path.length && sectionAt(to + 1) === section) to += 1;
    return [from, to];
  }

  /**
   * Re-anchor after any confirmed slide change, whoever caused it.
   *
   * A slide can occur more than once in the plan (a chorus), so a move the plan did not call for has to be
   * placed. Within the section being sung it is that section again: a repeat, and the plan goes on afterwards
   * from where it was. "Being sung" means where the words were last heard, which is one step behind when the
   * screen has been taken ahead of them. Otherwise it is the next occurrence ahead, so a chorus reached early
   * is the upcoming one and not the one already sung; and failing that, the nearest one behind.
   */
  anchor(slideIndex: number): void {
    const from = this.currentIndex;
    const moved = slideIndex !== from;
    // Told again of the slide it already has: nothing changed, and what has been heard of it still stands.
    if (!moved && this.#placed) return;
    const planned = slideIndex === this.nextIndex;
    let found = -1;
    if (planned) found = this.#pathPos + 1;
    else if (!moved && this.#offPath === null && this.#path.length > 0) found = this.#pathPos;
    else if (this.#path.length > 0) {
      const ahead = this.#unheard && this.#heardPos === this.#pathPos - 1;
      const origin = Math.min(ahead ? this.#heardPos : this.#pathPos, this.#path.length - 1);
      const [runFrom, runTo] = this.#runAt(origin);
      let nearest = Number.POSITIVE_INFINITY;
      for (let at = runFrom; at <= runTo; at += 1) {
        if (this.#path[at] === slideIndex && Math.abs(at - origin) < nearest) {
          nearest = Math.abs(at - origin);
          found = at;
        }
      }
      for (let at = origin; found < 0 && at < this.#path.length; at += 1) {
        if (this.#path[at] === slideIndex) found = at;
      }
      if (found < 0) {
        this.#path.forEach((index, at) => {
          if (index === slideIndex && Math.abs(at - origin) < nearest) {
            nearest = Math.abs(at - origin);
            found = at;
          }
        });
      }
    }
    if (found >= 0) {
      this.#pathPos = found;
      this.#offPath = null;
    } else if (this.#blockTokens.has(slideIndex)) {
      // A slide the arrangement leaves out (a tag, a blank, a section nobody planned to sing). The place in
      // the plan is kept for when the words come back to it.
      this.#offPath = slideIndex;
    }
    this.#tokensSinceFire = 0;
    this.#afterCopy = moved && from !== null && this.#copies(from, slideIndex);
    this.#entryCredit = this.#afterCopy ? 0 : this.#openingHeard(slideIndex);
    // Only a slide whose words can be recognised can be found never to have been sung.
    const recognisable =
      (this.#blockTokens.get(slideIndex)?.length ?? 0) > 0 && !!this.#verbatim.get(slideIndex);
    // Where things stand when following begins (a song joined at its third slide) is not a departure from
    // the plan. After that, the plan has failed when a move goes somewhere it did not say, and also when the
    // slide being left was shown ahead of its words and they never came: then even a move that looks like
    // the plan's next step is only how the mistake was found.
    if (moved && this.#placed) {
      const kept = planned && !this.#unheard;
      if (!kept) this.#onPlan = false;
      const crossed = from === null || this.#sectionOf.get(from) !== this.#sectionOf.get(slideIndex);
      this.#proofPending = kept && crossed && recognisable;
    }
    if (moved || !this.#placed) {
      this.#unheard = this.#placed && recognisable;
      // A slide with no words to recognise is taken as given: there is nothing to wait for.
      if (!this.#unheard && this.#offPath === null) this.#heardPos = this.#pathPos;
    }
    this.#placed = true;
    this.#confirmPlan();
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
   * - `slide_jump`: any other slide. It needs more of its opening words, and a wider lead, than the others.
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
    // Every other slide, last and least: leaders seldom go to the middle of a section, but when the words say
    // so there is nobody else to notice in time. (The model names a slide only once it has been sung.)
    for (const block of this.#blocks) consider(block.index, 'slide_jump', this.options.priorAnySlide);

    // The case for going somewhere has to be made by words heard since the screen last changed. What was heard
    // before belongs to the slide that was showing then. Without this, a person who goes on to the next slide
    // early would be fought: the rest of the slide they left, as it is sung, reads as that slide being entered.
    const fresh = this.#tail.slice(this.#tail.length - Math.min(this.#tail.length, this.#tokensSinceFire));
    const scored: Hypothesis[] = [];
    for (const [index, { reason, prior }] of candidates) {
      const block = this.#blockTokens.get(index) ?? [];
      const least =
        reason === 'slide_jump' ? Math.max(minEvidenceTokens, SLIDE_JUMP_WORDS_MIN) : minEvidenceTokens;
      const evidence = entryScore(fresh, block.slice(0, tailTokens), least);
      scored.push({ index, label: this.labelFor(index), reason, evidence, prior, score: evidence * prior });
    }
    // The incumbent: how well the on-screen slide still explains the tail. Window similarity, since the singers
    // may be in the middle of the block rather than at its opening. Just after a change the tail is still full
    // of the slide before, so the words heard since are also judged by themselves: otherwise a slide that has
    // just come up, and is being sung, would lose to any other slide that opens with the same line (the first
    // and last verses of many hymns).
    if (current !== null) {
      const block = this.#blockTokens.get(current) ?? [];
      const evidence = Math.max(
        bestWindowSimilarity(this.#tail, block),
        fresh.length >= Math.min(minEvidenceTokens, block.length) ? bestWindowSimilarity(fresh, block) : 0,
      );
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
   * The planned next slide, the moment the last words of the slide on screen have been heard.
   *
   * `propose()` waits for the opening words of the next slide, so its slide comes up some way into the line: 1.7
   * to 1.9 seconds in, in the first run against the real API, after the room needed the words. A person at the
   * desk changes as the last words of a slide are sung. This does the same, for the planned path only: where the
   * singing goes somewhere else instead, `propose()` hears it and corrects, as it always did.
   *
   * It asks for four things. The plan is believed, when the next slide belongs to another section: after a
   * repeat or a jump the plan has to be seen to hold again first (`onPlan`). The slide on screen has itself
   * been heard, if it came up this way. Both slides are sung or read as written. Most of the slide has been
   * heard since it came up (all of it, when its closing words also occur earlier in it), so that an echo of the
   * previous slide or a refrain inside this one does not end it early. And the last words heard are its last
   * words, give or take one the transcript lost or added, as it does in running speech.
   */
  atSlideEnd(): TrackerProposal | null {
    // Never twice running: a slide that came up ahead of its words has to be heard before the one after it is
    // shown the same way.
    if (this.#unheard) return null;
    const current = this.currentIndex;
    const next = this.nextIndex;
    if (current === null || next === null || next === current) return null;
    // A section is sung through, so its next slide can be shown ahead whatever has happened. Which section
    // comes after it is the plan's word alone, and is taken only while the plan is believed.
    if (!this.#onPlan && this.#sectionOf.get(current) !== this.#sectionOf.get(next)) return null;
    if (!this.#verbatim.get(current) || !this.#verbatim.get(next)) return null;
    const block = this.#blockTokens.get(current) ?? [];
    if (block.length < END_WORDS_MIN + 1) return null;
    let needed = Math.max(this.options.minEvidenceTokens, Math.ceil(block.length * this.options.endProgress));
    if (this.#endingRecurs.has(current)) needed = block.length - 1;
    // After a copy of itself, the last words heard match before anything of this one is sung: all must be new.
    if (this.#afterCopy) needed = block.length;
    // The words that brought the slide up are part of it too. Without them a slide that came up late, by its
    // opening words, could not be heard out unless it was long, and every short slide after it came up late.
    if (this.#tokensSinceFire + this.#entryCredit < needed) return null;

    const best = this.#closingScore(this.#tail, current);
    if (best === 0) return null;
    return { index: next, confidence: best, reason: 'slide_end', margin: best, label: this.labelFor(next) };
  }

  /**
   * How well `heard`, taken up to its last word, matches the closing words of a slide. 0 when it does not.
   */
  #closingScore(heard: readonly string[], index: number): number {
    const block = this.#blockTokens.get(index) ?? [];
    const lastWords = (words: readonly string[], k: number) => words.slice(Math.max(0, words.length - k));
    let best = 0;
    const most = Math.min(END_WORDS_MAX, block.length, heard.length);
    for (let k = END_WORDS_MIN; k <= most; k += 1) {
      best = Math.max(best, tokenSimilarity(lastWords(heard, k), lastWords(block, k)));
    }
    if (best >= this.options.endThreshold) return best;
    // A word lost or added near the end ("that saved a like me") leaves the two out of step. When the last two
    // words are exactly the slide's, compare windows that differ by one word and ask a little less of them.
    // Not where the slide's last word is also one of the few before it ("holy, holy, holy"): there a word
    // short is as likely to be a word still to come.
    const lastWord = block[block.length - 1];
    const distinct = !this.#endingRecurs.has(index) && !block.slice(-4, -1).includes(lastWord ?? '');
    const exactEnding = heard.length >= 2 && lastWords(heard, 2).join(' ') === lastWords(block, 2).join(' ');
    if (!distinct || !exactEnding) return 0;
    let loose = 0;
    for (let k = END_WORDS_MIN + 1; k <= Math.min(END_WORDS_MAX, block.length); k += 1) {
      for (const j of [k - 1, k + 1]) {
        if (j < END_WORDS_MIN || j > heard.length) continue;
        loose = Math.max(loose, tokenSimilarity(lastWords(heard, j), lastWords(block, k)));
      }
    }
    return loose >= this.options.endLooseThreshold ? loose : 0;
  }

  /**
   * Whether the closing words of a slide are the last words heard, or were a moment ago: a few words of
   * something else may have followed. The slide need not be the one on screen. This is how a number the model
   * says for a slide that has just been sung is told from a request to go back to it.
   */
  endHeard(index: number): boolean {
    if (!this.#verbatim.get(index)) return false;
    const tail = this.#tail;
    for (let after = 0; after <= Math.min(END_TRAIL_MAX, tail.length); after += 1) {
      if (this.#closingScore(tail.slice(0, tail.length - after), index) > 0) return true;
    }
    return false;
  }

  /**
   * A slide, when the transcript unambiguously entered one. The proposal carries its margin over the best rival
   * ("we are still on the current slide" included), so the caller can demand a clear win before firing on its
   * own; near-ties yield nothing.
   *
   * Copies of a slide (a deck that has the chorus three times over) are not each other's rivals: the words are
   * the same whichever is shown, and the one the plan comes to next is taken. Nor are slides that differ in a
   * word or two, unless one of them fits what was heard clearly better. And the planned next slide, when it
   * fits best, has only the slide on screen to beat: many slides may open with the same words, and the plan is
   * right far more often than they are sung out of turn. Words that are on the slide on screen are never a
   * reason to go to a copy of it: they do not say that it is being sung again.
   */
  propose(): TrackerProposal | null {
    if (this.#tokensSinceFire < this.options.minEvidenceTokens) return null;
    const hypotheses = this.hypotheses();
    const top = hypotheses.find((hypothesis) => hypothesis.reason !== 'current');
    if (!top || top.reason === 'current') return null;
    if (top.evidence < this.options.proposeThreshold) return null;
    const current = this.currentIndex;
    if (current !== null && this.#copies(current, top.index)) return null;
    const rival = hypotheses.find(
      (hypothesis) =>
        hypothesis.index !== top.index &&
        (hypothesis.reason === 'current' ||
          (top.reason !== 'arrangement_next' && !this.#nearCopies(hypothesis.index, top.index))),
    );
    const margin = rival ? top.score - rival.score : top.score;
    if (margin <= 0) return null; // the on-screen slide explains the words as well
    const evidence = new Map(hypotheses.map((hypothesis) => [hypothesis.index, hypothesis.evidence]));
    const ahead = this.#path
      .slice(this.#pathPos + 1)
      .find(
        (other) =>
          other !== current &&
          this.#verbatim.get(other) &&
          (this.#copies(other, top.index) ||
            (this.#nearCopies(other, top.index) &&
              (evidence.get(other) ?? 0) >= top.evidence - NEAR_COPY_SLACK)),
      );
    const index = ahead ?? top.index;
    // Near copies vouch for one another: words that are all on one of them say the song is at one of them.
    const confidence = Math.max(
      top.evidence,
      ...hypotheses
        .filter((other) => other.reason !== 'current' && this.#nearCopies(other.index, index))
        .map((other) => other.evidence),
    );
    return { index, confidence, reason: top.reason, margin, label: this.labelFor(index) };
  }

  /** Whether two slides have the same words. A slide without words is a copy of nothing but itself. */
  #copies(a: number, b: number): boolean {
    return a === b || (this.#wording.get(a) !== '' && this.#wording.get(a) === this.#wording.get(b));
  }

  /** Whether two slides have the same words but for a few. */
  #nearCopies(a: number, b: number): boolean {
    if (this.#copies(a, b)) return true;
    const [one, other] = [this.#blockTokens.get(a) ?? [], this.#blockTokens.get(b) ?? []];
    // A few words that are alike are not a verse sung with a change.
    if (Math.min(one.length, other.length) < SLIDE_JUMP_WORDS_MIN) return false;
    return tokenSimilarity(one, other) >= NEAR_COPY;
  }
}
