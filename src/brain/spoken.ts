/**
 * Reads slide numbers out of what the model says.
 *
 * The `callout` prompt asks Duplex 1 to say "slide 4" as it calls the tool. Its speech comes back as a transcript
 * in small pieces, so this parser collects the pieces of one utterance and reports each new "slide N" it finds,
 * once. It understands digits and English number words up to 999.
 */

const UNITS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};
const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};
const NUMBER_WORD = `(?:${[...Object.keys(UNITS), ...Object.keys(TENS), 'hundred'].join('|')})`;
// "and" belongs to a number only between two number words ("one hundred and five").
const SPOKEN_SLIDE = new RegExp(
  `\\bslide\\s+(?:number\\s+)?(\\d{1,3}\\b|${NUMBER_WORD}(?:[\\s-]+(?:and[\\s-]+)?${NUMBER_WORD})*)`,
  'gi',
);

/** "twenty-one" → 21, "one hundred and five" → 105, "7" → 7. Null for anything that is not a whole number. */
export function parseSpokenNumber(text: string): number | null {
  const cleaned = text.trim().toLowerCase();
  if (/^\d{1,3}$/.test(cleaned)) return Number(cleaned);
  const words = cleaned.split(/[\s-]+/).filter((word) => word !== '' && word !== 'and');
  if (words.length === 0) return null;
  let total = 0;
  let current = 0;
  let sawNumber = false;
  for (const word of words) {
    if (word in UNITS) {
      current += UNITS[word]!;
      sawNumber = true;
    } else if (word in TENS) {
      current += TENS[word]!;
      sawNumber = true;
    } else if (word === 'hundred') {
      if (!sawNumber) return null;
      current = (current === 0 ? 1 : current) * 100;
    } else {
      return null;
    }
  }
  total += current;
  return sawNumber ? total : null;
}

export class SpokenCueParser {
  /** Text collected per utterance, and how far into it slide numbers have been reported. */
  readonly #streams = new Map<string, { text: string; reported: number }>();

  /**
   * One more piece of an utterance. Returns the slide numbers that became complete with it.
   *
   * A number at the very end of the text so far is held back until more text or `end()` arrives, because
   * "slide twenty" may still become "slide twenty one".
   */
  feed(streamId: string, piece: string): number[] {
    const stream = this.#streams.get(streamId) ?? { text: '', reported: 0 };
    stream.text += piece;
    this.#streams.set(streamId, stream);
    return this.#scan(stream, false);
  }

  /** The utterance is over: report what was held back, and forget it. */
  end(streamId: string): number[] {
    const stream = this.#streams.get(streamId);
    if (!stream) return [];
    this.#streams.delete(streamId);
    return this.#scan(stream, true);
  }

  #scan(stream: { text: string; reported: number }, final: boolean): number[] {
    const found: number[] = [];
    SPOKEN_SLIDE.lastIndex = stream.reported;
    for (let match = SPOKEN_SLIDE.exec(stream.text); match; match = SPOKEN_SLIDE.exec(stream.text)) {
      const end = match.index + match[0].length;
      const rest = stream.text.slice(end);
      // A number with nothing after it may still grow ("slide twenty" → "slide twenty one", "1" → "12"), and so
      // may "one hundred and". Wait for more text or the end of the utterance.
      const mayGrow = rest.trim() === '' || (/hundred$/i.test(match[0]) && /^[\s-]*and[\s-]*$/i.test(rest));
      if (mayGrow && !final) break;
      const value = parseSpokenNumber(match[1]!);
      if (value !== null) found.push(value);
      stream.reported = end;
    }
    return found;
  }
}
