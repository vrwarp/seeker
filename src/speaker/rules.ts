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

/** How a question is put. */
export interface AskingRules {
  model: string;
  effort: 'low' | 'medium' | 'high';
  /** Room for the answer and for the thinking before it. */
  maxTokens: number;
  /** What the model is told first. */
  system: string;
  /** An answer that takes longer is no use any more. */
  answerWithinMs: number;
  /** Of the pictures that are sent. Default: 360. */
  pictureHeight?: number;
}

/** How it is asked whether somebody is praying at this moment. */
export interface PrayingRules extends AskingRules {
  /** How much of what was said last is sent. */
  lastMs: number;
  /** So long after a yes it is asked again. */
  againMs: number;
}

export interface SpeakerRules extends AskingRules {
  /** How often a line is added to the transcript, and the most often that a question is asked. */
  everyMs: number;
  /** How much of what was said last is repeated with the question. */
  repeatMs: number;
  /** How many answers alike, one after another, it takes. */
  alike: (move: Move) => number;
  /** The first slide is a welcome: it stays until the first item is opened. */
  welcome?: {
    /** What opens an item. */
    opens: RegExp;
    /** So long after a move was first refused it is let through all the same. */
    mostMs: number;
  };
  /** How it is noticed that this talk is over and the sermon has begun: the first slides of the sermon are shown too. */
  sermon?: {
    slides: number;
    /** What the model is told about them. Positions as in `Move`. */
    about: (first: number, last: number) => string;
    /** How many answers alike it takes. */
    alike: number;
    /** Asked before it is opened: while somebody prays, it waits. */
    praying: PrayingRules;
  };
}

const PRAYING: PrayingRules = {
  model: 'claude-haiku-5-5',
  effort: 'low',
  maxTokens: 600,
  system:
    'You hear a church service through a small speech recogniser that mishears words. You get the last 40 seconds of what was said. Is the speaker praying at this very moment, that is speaking to God for the people? Talking about prayer, reading the Bible aloud, or announcing a prayer is not praying. When the prayer has ended with an amen, it is over.',
  lastMs: 40_000,
  againMs: 4000,
  answerWithinMs: 8000,
};

/**
 * How a first item is opened. English, and written with one announcer in mind: somebody who says none of this gets the
 * first item late, by `mostMs` at most.
 */
const OPENS_AN_ITEM =
  /\b(first of all|so first|first (thing|announcement|up|off)|this coming|next (week|sunday|saturday|friday)|let you know|starting|reminder|coming up|we are (having|going to (have|be))|upcoming|we have (a|an|our|some))\b/i;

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
  welcome: { opens: OPENS_AN_ITEM, mostMs: 30_000 },
  sermon: {
    slides: 2,
    about: (first, last) =>
      `${first === last ? `Slide ${first} is not an announcement: it is the first slide` : `Slides ${first} and ${last} are not announcements: they are the first slides`} of the sermon that follows. After the announcements somebody usually prays for the sermon; during that prayer the last announcement slide stays. Slide ${first} comes up as soon as that prayer is over ("in the name of Jesus, amen") and the speaker begins to talk again: with the first sentence of the opening story or question, even though nothing said yet fits the slide. If there is no prayer, it comes up when a guest speaker begins to greet the people, or when the teaching begins. Not during the announcements: a word about today's sermon or speaker there is not the beginning. The recogniser may garble or lose the amen: when the speaker no longer talks to God but to the people, the prayer is over.`,
    alike: 2,
    praying: PRAYING,
  },
};

/** The parts whose slides are followed by these rules alone. The sermon's are in `sermon-rules.ts`. */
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

/** How the words of slides that are only a picture are read off them: see `words.ts`, which has to know of any change. */
export const READING: AskingRules & { question: string } = {
  model: 'claude-haiku-5-5',
  effort: 'low',
  maxTokens: 8000,
  system: '',
  question:
    'Write down the words that are printed on each of these slides, exactly as they are printed, in the order they are ' +
    'read, with " / " between the printed lines. One entry for every slide, with its number. A slide without words gets ' +
    'an empty text. Do not describe pictures.',
  answerWithinMs: 45_000,
};

/** How the model is asked what will probably be said with each slide of the announcements: see `said.ts`. */
export const SAID: AskingRules & { question: string } = {
  model: 'claude-haiku-5-5',
  effort: 'low',
  maxTokens: 16_000,
  system:
    'You know well how announcements are made in an American church: by a friendly emcee, in everyday words, often not the ' +
    'words on the slide.',
  question:
    'For every slide, in order, write what the emcee will probably say while it is up, as it is spoken: the item in ' +
    'everyday words, how they lead into it, who should come, when, where, how to sign up, why it matters, with the synonyms ' +
    'and turns of phrase that are likely. 60 to 90 words for each slide. For the welcome or a general slide: what is said ' +
    'there. Only for that slide; do not repeat phrases that fit every item.',
  answerWithinMs: 60_000,
};

/** Looking back at a song. It is asked before the service, one song after another. */
export const LOOK_BACK: AskingRules & { question: string } = {
  model: 'claude-haiku-5-5',
  effort: 'high',
  // With 16,000 about one answer in seventy was cut short.
  maxTokens: 32_000,
  system:
    'A program shows the words of worship songs by listening to the band and following the song sheet. After a service you ' +
    'look back at how a song went on earlier Sundays and leave hints for the next time it is sung. You never change slides; ' +
    'you only tell the program what to expect. A wrong hint does more harm than none.',
  question:
    'The record of what was sung was made by a program too: a slide missing or doubled once may be a hole in the record, not ' +
    'the band. If the sheet of the coming Sunday differs from the earlier sheets, the band has changed its plan: then trust ' +
    'the new sheet there.\n' +
    'lookback: in at most 60 words, where the program had trouble and why.\n' +
    'hints: only places where the band, by habit, goes on differently from the coming sheet. after = the last 2 to 4 slides ' +
    'sung before that place, in order; expect = the slide that then comes; sheet_says = what the coming sheet has there; ' +
    'sure = 0 to 100. No hint if the band just does it now and then. An empty list is a good answer.\n' +
    'order: the whole order you expect on the coming Sunday, the sheet with only those changes.',
  answerWithinMs: 240_000,
};
