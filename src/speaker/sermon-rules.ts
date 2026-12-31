/**
 * How the slides of a sermon are followed: what the model is told, and the numbers `sermon-place.ts` decides by. They are
 * the ones that were measured (docs/research/speaker-slides/README.md), and they did not pass: whoever changes a word or a
 * number here has something that was not measured at all.
 */

import type { AskingRules } from './rules.ts';

/** What a slide is there for. The model says it once, before anything is followed. */
export const SLIDE_KINDS = ['reading', 'headline', 'picture', 'title', 'blank'] as const;
export type SlideKind = (typeof SLIDE_KINDS)[number];

export const SERMON: AskingRules & { everyMs: number; repeatMs: number } = {
  model: 'claude-haiku-5-5',
  effort: 'low',
  maxTokens: 1500,
  pictureHeight: 240,
  system: `You follow a speaker's slides by listening. You get every slide of the deck as a picture, in order, then the transcript so far from a small speech recogniser that mishears words and leaves some out. Say which slide should be on the screen now.

The speaker has no strict script. Slides nearly always go forward, usually one at a time; now and then one is passed quickly or skipped. Stay on the present slide while the speaker explains, tells a story or prays: most slides stay up for minutes. Go on when the speaker begins to read or clearly takes up what a later slide shows. A picture without words belongs to the story or example it illustrates.
Do not go back because an earlier verse or point is mentioned again. Go back only if the speaker asks for it ("previous slide", "go back to") or plainly returns to teaching from it.
Do not run ahead: a word in common with a later slide is not enough. If in doubt, stay. A few seconds late is fine; a wrong slide is not.`,
  everyMs: 4000,
  repeatMs: 30_000,
  answerWithinMs: 8000,
};

export const KINDS: AskingRules & { question: string } = {
  model: SERMON.model,
  effort: 'low',
  maxTokens: 4000,
  pictureHeight: 240,
  system: '',
  question: `Say for every slide of this deck what kind it is. reading: a Bible passage or a long quotation meant to be read aloud. headline: a point, main idea, question or list in the speaker's own words. picture: a photo, drawing, map, chart, book cover, poster or screenshot, even if something is printed on it. title: the title of the talk or series. blank: empty. Give every slide exactly once, with its number.`,
  answerWithinMs: 60_000,
};

/** Said after the slides, before the transcript. `closing`: the position of the title that is shown again at the end. */
export function aboutDeck(closing: number | null): string[] {
  const about: string[] = [];
  if (closing !== null)
    about.push(
      `Slide ${closing}, the last, shows the title again. It is for the closing and its words are usually not said. It comes up when the teaching and the last story are over and the speaker turns to the listeners to close: sums up the whole talk, asks them questions about their own lives, urges them, or leads into the final prayer. Not before the last point and story are done.`,
    );
  about.push(
    'If time runs short the speaker may leave out whole sections; then go straight to the slide that fits what is said now.',
  );
  return about;
}

/** The same question in two wordings. Only when both are answered with yes has the closing begun. */
export const CLOSING: readonly AskingRules[] = [
  `You listen to a sermon through a small speech recogniser that mishears words. You get the title, the points of the talk, and what was said lately. Is the speaker still explaining or illustrating the last point, or has the speaker finished it and turned to the closing of the whole talk?
The closing begins with things like: "as we close", "as we go into this week", "as we gather around the table"; a question to the listeners about their own lives in the words of the title; a last story or summary about the theme of the whole talk; an appeal to live it out. The closing often lasts two to four minutes and still sounds like teaching. Answer true once the closing has begun, and stay true until the end.`,
  `You listen to a sermon through a small speech recogniser that mishears words. You get the title, the points of the talk, and what was said lately. The operator must put the closing title slide up at the moment the speaker leaves the last point and brings the whole talk home. Is that moment past?
Signs, any one is enough: the words of the title come back ("small steps matter", "are you good at waiting?"); "so I want to ask you", "as we close", "as we cross into", "as we come to the table"; a new story that starts after the last point was applied; a summary that names several points of the talk; an appeal about the listeners' whole life with God. Not a sign: reading or explaining a verse, defining the last point, an example given to explain the last point right after it was stated.`,
].map((system) => ({
  model: SERMON.model,
  effort: 'low',
  maxTokens: 1500,
  system,
  answerWithinMs: SERMON.answerWithinMs,
}));

export interface ClosingFacts {
  title: string;
  points: readonly string[];
  talkedMs: number;
  /** The slide that is up: its words, and for how long. */
  slide: string;
  upMs: number;
  /** What was said from three minutes ago to half a minute ago, and since then. */
  before: string;
  lately: string;
}

export function closingQuestion(facts: ClosingFacts): string {
  const up = Math.floor(facts.upMs / 1000);
  return (
    `Title of the talk: "${facts.title}".\n` +
    `Its points, in order: ${facts.points.map((point) => `"${point}"`).join(' / ')}.\n` +
    `The talk has lasted ${Math.floor(facts.talkedMs / 60_000)} minutes. The last slide before the closing title has been up for ` +
    `${Math.floor(up / 60)} min ${up % 60} s; it says: "${facts.slide || '(a picture)'}".\n` +
    `Said in the last three minutes: "${facts.before}"\n` +
    `Said in the last 30 seconds: "${facts.lately}"\n` +
    'Has the closing of the whole talk begun?'
  );
}
