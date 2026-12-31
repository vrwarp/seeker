/** A model for tests: answers what it is told to, or fails, and remembers what it was asked. Nothing is sent. */

import type { SentSlide, SermonReader, SpeakerAnswer, SpeakerQuestion, YesNo } from './claude.ts';
import type { AskingRules } from './rules.ts';
import type { SlideKind } from './sermon-rules.ts';

export class FakeReader implements SermonReader {
  readonly asked: SpeakerQuestion[] = [];
  readonly signals: AbortSignal[] = [];
  /** The next answers, one each; after them `always`. A position counted from 1, null for none, or what went wrong. */
  answers: (number | null | Error)[] = [];
  always: number | null | Error = null;
  costUsd = 0.001;
  /** What each slide is there for; one that is not named is a headline. */
  /** Null is a slide that is left out of the answer. */
  kind: (SlideKind | null)[] = [];
  kindsAsked = 0;
  /** What went wrong the next times it is asked for that. */
  kindErrors: Error[] = [];
  /** The answers to the two questions about the closing, by their wording. */
  closing: (rules: AskingRules) => boolean = () => false;
  readonly closingAsked: string[] = [];
  /** The next answers to whether somebody is praying; after them no. */
  praying: (boolean | Error)[] = [];
  /** What it was given for that. */
  readonly prayingAsked: string[] = [];
  /** While set, questions wait here until `release`. */
  hold = false;
  #held: (() => void)[] = [];

  async ask(question: SpeakerQuestion, signal: AbortSignal): Promise<SpeakerAnswer> {
    this.asked.push(question);
    this.signals.push(signal);
    const answer = this.answers.length > 0 ? this.answers.shift()! : this.always;
    if (this.hold) await new Promise<void>((resolve) => this.#held.push(resolve));
    if (answer instanceof Error) throw answer;
    return { slide: answer, usage: { promptTokens: 5000, cachedTokens: 4800, costUsd: this.costUsd } };
  }

  async kinds(slides: readonly SentSlide[]) {
    this.kindsAsked += 1;
    const error = this.kindErrors.shift();
    if (error) throw error;
    return {
      kinds: slides.map((_, at) => (this.kind[at] === undefined ? 'headline' : this.kind[at])),
      usage: this.#usage(),
    };
  }

  async yes(rules: AskingRules, question: string, _signal: AbortSignal, what: YesNo) {
    if (what === 'praying') {
      this.prayingAsked.push(question);
      const praying = this.praying.shift() ?? false;
      if (praying instanceof Error) throw praying;
      return { yes: praying, usage: this.#usage() };
    }
    this.closingAsked.push(question);
    return { yes: this.closing(rules), usage: this.#usage() };
  }

  #usage() {
    return { promptTokens: 1000, cachedTokens: 0, costUsd: this.costUsd };
  }

  /** Answers the questions that wait, whether or not anybody still wants to know. */
  release(): void {
    this.hold = false;
    for (const go of this.#held.splice(0)) go();
  }
}
