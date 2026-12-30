/** A model for tests: answers what it is told to, or fails, and remembers what it was asked. Nothing is sent. */

import type { SlideReader, SpeakerAnswer, SpeakerQuestion } from './claude.ts';

export class FakeReader implements SlideReader {
  readonly asked: SpeakerQuestion[] = [];
  readonly signals: AbortSignal[] = [];
  /** The next answers, one each; after them `always`. A position counted from 1, null for none, or what went wrong. */
  answers: (number | null | Error)[] = [];
  always: number | null | Error = null;
  costUsd = 0.001;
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

  /** Answers the questions that wait, whether or not anybody still wants to know. */
  release(): void {
    this.hold = false;
    for (const go of this.#held.splice(0)) go();
  }
}
