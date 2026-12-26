/**
 * The `at-slide-end` timekeeper: switch the moment the words call for it, and plan nothing for later.
 *
 * Two things call for it. The words are on another slide than the one shown; or the last word of the slide shown
 * was heard, and the next one is due. Without the second a slide comes up some way into its first line, since
 * its opening words have to be heard first; a person at the desk changes as the last words are sung.
 */

import type {
  FollowerReport,
  PlannedSwitch,
  Timekeeper,
  TimekeeperContext,
  TimekeeperSettings,
} from '../core/types.ts';

/** The next slide is shown ahead of its words when it is likelier than everything else together. */
const NEXT_LIKELY = 0.5;

export class AtSlideEndTimekeeper implements Timekeeper {
  readonly id = 'at-slide-end';
  readonly #settings: TimekeeperSettings;

  constructor({ settings }: TimekeeperContext) {
    this.#settings = settings;
  }

  decide(report: FollowerReport, now: number): PlannedSwitch | null {
    if (report.state === 'off_script') return null;
    const { confidence, margin, showAhead } = this.#settings;
    // Words of another slide are the stronger sign. Without them, the last words of this slide call for the
    // planned next one.
    const elsewhere = report.places.find((place) => place.index !== report.shown);
    if (elsewhere && elsewhere.sure >= confidence && elsewhere.margin >= margin) {
      return {
        index: elsewhere.index,
        at: now,
        confidence: elsewhere.sure,
        margin: elsewhere.margin,
        reason: elsewhere.reason,
        label: elsewhere.label,
      };
    }
    if (!showAhead) return null;
    // Whether a slide has ended is the follower's judgement: how much of it was heard, and how exactly its last
    // words. `confidence` is about words of another slide, and does not apply.
    const here = report.places.find((place) => place.index === report.shown);
    if (!here || here.word === null || here.word < here.words - 1) return null;
    const next = here.next[0];
    if (!next || next.index === report.shown || next.sure <= NEXT_LIKELY) return null;
    return {
      index: next.index,
      at: now,
      confidence: here.sure,
      margin: here.sure,
      reason: 'slide_end',
      label: next.label,
    };
  }
}
