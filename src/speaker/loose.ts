/**
 * Follows a talk on this computer, by loose evidence: somebody who makes announcements says them in their own words, but
 * uses more of the words that are on the slide, or in the text they were given, than people do otherwise. No order of
 * words counts, and no single word decides. Nothing leaves the computer.
 *
 * Once a second a step forward: the talk stays on its slide or goes on, mostly to the next one, and each word heard makes
 * the slides likelier that have it.
 */

import { COMMON_WORDS, LESS_COMMON_WORDS, RARE_WORD } from './common-words.ts';

/** These are the numbers that were measured (docs/research/speaker-slides/README.md). */
export const LOOSE = {
  /** How much of what is said comes from the slide and its text. */
  own: 0.2,
  /** Seconds on a slide. */
  stay: 60,
  /** How much of what leaves a slide goes to the next one; four fifths of the rest go further on. */
  next: 0.95,
  /** The most that one word counts. */
  most: 3.5,
  /** What an answer of the model counts. */
  answer: 2,
  /** How sure it takes to be to move a slide, with the model's answers and without. */
  sure: 0.8,
  sureAlone: 0.9,
  /** What a word counts that was only expected to be said, where one on the slide counts 1. */
  expected: 0.5,
};

type Bag = Map<string, number>;

/** The words of a text as they are compared: without short ones and most endings. */
export function wordsOf(text: string): string[] {
  const words =
    text
      .toLowerCase()
      .replace(/[\u2019']/g, '')
      .match(/[a-z0-9]+/g) ?? [];
  return words.filter((word) => word.length > 2).map((word) => word.replace(/(ing|ed|s)$/, ''));
}

/** How likely a word is in any talk. */
const usual = (word: string): number => (COMMON_WORDS.get(word) ?? RARE_WORD) / 10_000;
const usualInTalk = (word: string): number =>
  (COMMON_WORDS.get(word) ?? LESS_COMMON_WORDS.get(word) ?? RARE_WORD) / 10_000;

function bagOf(text: string): Bag {
  const bag: Bag = new Map();
  for (const word of wordsOf(text)) bag.set(word, (bag.get(word) ?? 0) + 1);
  return bag;
}

const sizeOf = (bag: Bag): number => [...bag.values()].reduce((sum, count) => sum + count, 0) || 1;

/** How much two texts have in common; rare words count more. */
function likeness(a: Bag, b: Bag): number {
  const weight = (bag: Bag, only?: Bag) =>
    [...bag.keys()].reduce((sum, word) => sum - (only && !only.has(word) ? 0 : Math.log(usual(word))), 0);
  return weight(a, b) / Math.sqrt(1 + weight(a)) / Math.sqrt(1 + weight(b));
}

/** The paragraph that belongs to each slide, or -1: both in order, and either may have what the other does not. */
export function pairUp(slides: readonly Bag[], paragraphs: readonly Bag[]): number[] {
  const best: number[][] = [];
  for (let p = 0; p <= paragraphs.length; p += 1) {
    best.push([]);
    for (let s = 0; s <= slides.length; s += 1) {
      const skip = Math.max(p > 0 ? best[p - 1]![s]! : 0, s > 0 ? best[p]![s - 1]! : 0);
      const pair = p > 0 && s > 0 ? paired(p, s) : 0;
      best[p]!.push(Math.max(skip, pair));
    }
  }
  function paired(p: number, s: number): number {
    return best[p - 1]![s - 1]! + likeness(paragraphs[p - 1]!, slides[s - 1]!) - 0.05;
  }
  const pairs = slides.map(() => -1);
  let [p, s] = [paragraphs.length, slides.length];
  while (p > 0 && s > 0) {
    const here = best[p]![s]!;
    if (here === best[p - 1]![s]) p -= 1;
    else if (here === best[p]![s - 1]) s -= 1;
    else {
      p -= 1;
      s -= 1;
      pairs[s] = p;
    }
  }
  return pairs;
}

export class LoosePlace {
  readonly #bags: Bag[];
  #sizes: number[];
  #usual = usual;
  readonly #steps: number[][];
  readonly #useful: boolean;
  /** How likely each slide is, as logarithms; the likeliest has 0. */
  #likely: number[];
  #heard: string[] = [];
  #answers: number[] = [];

  /** `paragraphs`: of the text that was given to whoever speaks. */
  constructor(slides: readonly string[], paragraphs: readonly string[] = []) {
    this.#bags = slides.map(bagOf);
    const texts = paragraphs.map(bagOf);
    pairUp(this.#bags, texts).forEach((paragraph, at) => {
      for (const [word, count] of texts[paragraph] ?? [])
        this.#bags[at]!.set(word, (this.#bags[at]!.get(word) ?? 0) + count);
    });
    this.#sizes = this.#bags.map(sizeOf);
    this.#useful = this.#bags.filter((bag) => bag.size >= 3).length >= this.#bags.length / 2;
    const count = slides.length;
    const others = Math.max(1, count - 1);
    const leave = 1 / LOOSE.stay;
    this.#steps = this.#bags.map((_, from) =>
      this.#bags.map((__, to) => {
        if (to === from) return 1 - leave;
        if (to === from + 1) return leave * LOOSE.next;
        return (leave * (1 - LOOSE.next) * (to > from ? 0.8 : 0.2)) / others;
      }),
    );
    this.#likely = [];
    this.is(1);
  }

  /** Whether there are words to go by: on half of the slides at least. */
  get useful(): boolean {
    return this.#useful;
  }

  /** What will probably be said with each slide counts from now on as well, but less than what is on it. */
  expect(said: readonly string[]): void {
    for (const [at, bag] of this.#bags.entries())
      for (const word of wordsOf(said[at] ?? '')) bag.set(word, (bag.get(word) ?? 0) + LOOSE.expected);
    this.#sizes = this.#bags.map(sizeOf);
    this.#usual = usualInTalk;
  }

  /** This slide it is, whatever was heard before. Positions from 1. */
  is(position: number): void {
    this.#likely = this.#bags.map((_, at) => (at === position - 1 ? 0 : -20));
    this.#heard = [];
    this.#answers = [];
  }

  hear(text: string): void {
    this.#heard.push(...wordsOf(text));
  }

  /** The model named this slide. */
  answer(position: number): void {
    this.#answers.push(position);
  }

  /** A second has passed. Where the talk is now, and how sure that is, 0 to 1. */
  second(): { position: number; sure: number } {
    let likely = this.#likely.map((_, to) =>
      Math.log(
        this.#likely.reduce((sum, from, at) => sum + Math.exp(from) * this.#steps[at]![to]!, 0) + 1e-300,
      ),
    );
    for (const word of this.#heard) {
      const least = this.#usual(word);
      likely = likely.map((value, at) => {
        const share = (this.#bags[at]!.get(word) ?? 0) / this.#sizes[at]!;
        return value + Math.min(LOOSE.most, Math.log(1 - LOOSE.own + (LOOSE.own * share) / least));
      });
    }
    for (const position of this.#answers)
      likely = likely.map((value, at) => (at === position - 1 ? value + LOOSE.answer : value));
    this.#heard = [];
    this.#answers = [];
    const top = Math.max(...likely);
    this.#likely = likely.map((value) => value - top);
    const all = this.#likely.reduce((sum, value) => sum + Math.exp(value), 0);
    return { position: this.#likely.indexOf(0) + 1, sure: 1 / all };
  }
}
