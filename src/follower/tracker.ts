/**
 * The `tracker` follower: `PositionTracker`, behind the follower's interface.
 *
 * The tracker is kept whole. Its two answers, "the opening words of another slide were heard" (`propose`) and
 * "this slide is over" (`atSlideEnd`), rest on the same private state, so taking them apart would risk changing
 * what they say. They are reported here as places instead: another slide, or the last word of this one.
 *
 * What it cannot say is left out rather than guessed. It knows which slide is being sung, not which word, so
 * `word` is only given at the end of a slide, and only when the tracker holds that the end counts (it has rules
 * for when it does not: see `atSlideEnd`). A timekeeper that needs the word at every moment needs another
 * follower. Nor does it know when the room is off script: a prayer is to it a song it hears badly.
 */

import { tokens } from '../core/similarity.ts';
import { PositionTracker } from '../core/tracker.ts';
import type {
  Follower,
  FollowerContext,
  FollowerReport,
  HeardWords,
  Place,
  ProposalSource,
} from '../core/types.ts';

export class TrackerFollower implements Follower {
  readonly id = 'tracker';
  readonly #tracker: PositionTracker;
  /** How many words each slide has. */
  readonly #words: ReadonlyMap<number, number>;

  constructor({ item }: FollowerContext) {
    const song = item.kind === 'song';
    this.#tracker = new PositionTracker(
      item.cues.map((cue) => ({
        index: cue.index,
        text: cue.text,
        // Outside songs every reading stands alone, so each must be its own section to be a candidate.
        label:
          song || cue.match !== 'verbatim' ? cue.label : cue.label || cue.reference || `reading ${cue.index}`,
        verbatim: cue.match === 'verbatim',
      })),
      song ? (item.arrangement ?? null) : null,
    );
    this.#words = new Map(item.cues.map((cue) => [cue.index, tokens(cue.text).length]));
  }

  get shown(): number | null {
    return this.#tracker.currentIndex;
  }

  hear(heard: HeardWords): FollowerReport {
    const tracker = this.#tracker;
    tracker.feed(heard.text);
    const hypotheses = tracker.hypotheses();
    const elsewhere = tracker.propose();
    const end = tracker.atSlideEnd();
    const shown = tracker.currentIndex;

    const places: Place[] = [];
    if (elsewhere) {
      places.push({
        index: elsewhere.index,
        label: elsewhere.label,
        word: null,
        words: this.#words.get(elsewhere.index) ?? 0,
        sure: elsewhere.confidence,
        margin: elsewhere.margin,
        reason: elsewhere.reason,
        next: [], // it only keeps a plan from the slide on screen
      });
    }
    if (shown !== null) {
      const words = this.#words.get(shown) ?? 0;
      // The tracker does not weigh what comes next. It has one plan, and believes it or not.
      const planned = tracker.nextIndex;
      const evidence = hypotheses.find((hypothesis) => hypothesis.reason === 'current')?.evidence ?? 0;
      const rival = hypotheses.find((hypothesis) => hypothesis.index !== shown)?.score ?? 0;
      places.push({
        index: shown,
        label: tracker.labelFor(shown),
        word: end ? words - 1 : null,
        words,
        sure: end ? end.confidence : evidence,
        margin: end ? end.margin : evidence - rival,
        reason: end ? end.reason : 'current',
        next:
          planned === null
            ? []
            : [{ index: planned, label: tracker.labelFor(planned), sure: end || tracker.onPlan ? 1 : 0 }],
      });
    }

    return {
      state: 'in_item',
      at: heard.heardAt,
      ...(heard.sung ? { sungAt: heard.sung.endAt } : {}),
      shown,
      places,
      journal: { hypotheses, nearBoundary: tracker.nearBoundary() },
    };
  }

  moved(index: number, _by: ProposalSource | null, _at: number): void {
    this.#tracker.anchor(index);
  }

  justSung(index: number): boolean {
    return this.#tracker.endHeard(index);
  }
}
