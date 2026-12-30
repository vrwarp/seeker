/**
 * How the slides of somebody who speaks are followed: what the model is told, how often it is asked, and how many
 * answers alike it takes to move a slide. All of it is here and nowhere else, one entry for each part of the service.
 *
 * The announcements' rules are the ones that were measured (docs/research/speaker-slides/README.md). Whoever changes a
 * word or a number here has something that was not.
 */

import type { ServicePart } from '../core/types.ts';

/** A change of slide that answers ask for. Positions count the slides that are shown, from 1. */
export interface Move {
  from: number;
  to: number;
  /** How long the present slide has been up. */
  upMs: number;
  /** The slide that was up before it, or null. */
  before: number | null;
}

export interface SpeakerRules {
  model: string;
  effort: 'low' | 'medium' | 'high';
  /** Room for the answer and for the thinking before it. */
  maxTokens: number;
  /** What the model is told first. */
  system: string;
  /** How often a line is added to the transcript, and the most often that a question is asked. */
  everyMs: number;
  /** How much of what was said last is repeated with the question. */
  repeatMs: number;
  /** An answer that takes longer is no use any more. */
  answerWithinMs: number;
  /** How many answers alike, one after another, it takes. */
  alike: (move: Move) => number;
}

const ANNOUNCEMENTS: SpeakerRules = {
  model: 'claude-haiku-5-5',
  effort: 'low',
  maxTokens: 1500,
  system: `You follow a church's announcement slides by listening to the person who gives them. You get every slide as a picture, in order, then what was said so far from a small speech recogniser that mishears words and names. Say which slide should be on the screen now.

Each slide is one item: a welcome, an event, a prayer list, where to find more. The speaker talks freely and gives each item about half a minute. Most items come in slide order, but items may be left out, swapped, or come back when the speaker asks for it ("can we go back one?").
Change as soon as the speaker has clearly begun another item, even if its name has not been said yet but the facts fit only that slide. Stay on the present slide during jokes, stories, and items that have no slide. An early mention ("we will get to that in a minute") or a look back in passing is not a change.`,
  everyMs: 2000,
  repeatMs: 30_000,
  answerWithinMs: 8000,
  alike: ({ from, to }) => (to === from + 1 ? 1 : to > from ? 2 : 3),
};

/** The parts whose slides can be followed. A sermon's cannot yet: what was tried was not good enough. */
export const SPEAKER_RULES: Partial<Record<ServicePart, SpeakerRules>> = {
  announcements: ANNOUNCEMENTS,
};

/** Counts answers alike, one after another, and says when they are enough. */
export class Votes {
  readonly #alike: SpeakerRules['alike'];
  #wanted: number | null = null;
  #times = 0;

  constructor(alike: SpeakerRules['alike']) {
    this.#alike = alike;
  }

  /** An answer: `move.to` should be up. True when that is to be done. */
  count(move: Move): boolean {
    if (move.to === move.from) {
      this.clear();
      return false;
    }
    this.#times = move.to === this.#wanted ? this.#times + 1 : 1;
    this.#wanted = move.to;
    return this.#times >= this.#alike(move);
  }

  clear(): void {
    this.#wanted = null;
    this.#times = 0;
  }
}
