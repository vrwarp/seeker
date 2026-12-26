/**
 * Reads slide numbers out of what the model says.
 *
 * The `callout` prompt asks Duplex 1 to say "slide 4" as it calls the tool. Its speech comes back as a transcript
 * in small pieces, so this parser collects the pieces of one utterance and reports each new "slide N" it finds,
 * once. It understands digits and English number words up to 999.
 *
 * How the real API delivers it (first run, 2026-12-24): one word per piece, the number as a digit (" slide", then
 * " 1" about half a second later), and the end of the utterance a full two seconds after the last word. So a
 * number is reported the moment it cannot become a longer one, which the highest slide number decides, and the
 * end of the utterance is not waited for.
 *
 * The same day, told never to speak and only to call the tool, the model called nothing and said the call
 * instead: "show_slide(2)". That is read too, in its likely spellings.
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
// The word "slide", on its own or as the end of the tool's name, then the number: after a space ("slide 4",
// "slide number four", "show_slide 4") or as an argument ("show_slide(4)", "show_slide(slide=4)").
// "and" belongs to a number only between two number words ("one hundred and five").
const SPOKEN_SLIDE = new RegExp(
  '(?:\\b|(?<=show_))slide' +
    `(?:\\s+(?:number\\s+)?|\\s*\\(\\s*(?:slide\\s*[:=]\\s*)?["']?)` +
    `(\\d{1,3}\\b|${NUMBER_WORD}(?:[\\s-]+(?:and[\\s-]+)?${NUMBER_WORD})*)`,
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
  /** Text collected per utterance, how far into it slide numbers have been reported, and whether one is held. */
  readonly #streams = new Map<string, { text: string; reported: number; holding: boolean }>();
  readonly #highest: number;

  /**
   * @param highest the highest slide number there is. A number that cannot grow into another one up to this is
   *   complete as soon as it is heard: with nine slides or fewer, every digit is.
   */
  constructor(highest = 999) {
    this.#highest = Math.max(1, Math.min(999, Math.floor(highest)));
  }

  /**
   * One more piece of an utterance. Returns the slide numbers that became complete with it.
   *
   * A number at the very end of the text so far is held back while it could still become a longer one that
   * exists ("slide 1" with twelve slides, "slide twenty"). It is released by more text, by `settle()` or by
   * `end()`.
   */
  feed(streamId: string, piece: string): number[] {
    const stream = this.#streams.get(streamId) ?? { text: '', reported: 0, holding: false };
    stream.text += piece;
    this.#streams.set(streamId, stream);
    return this.#scan(stream, false);
  }

  /** Whether a number at the end of this utterance is being held back. */
  holding(streamId: string): boolean {
    return this.#streams.get(streamId)?.holding ?? false;
  }

  /** Enough time has passed without more words: report what is held back, and go on listening. */
  settle(streamId: string): number[] {
    const stream = this.#streams.get(streamId);
    return stream ? this.#scan(stream, true) : [];
  }

  /** The utterance is over: report what was held back, and forget it. */
  end(streamId: string): number[] {
    const stream = this.#streams.get(streamId);
    if (!stream) return [];
    this.#streams.delete(streamId);
    return this.#scan(stream, true);
  }

  #scan(stream: { text: string; reported: number; holding: boolean }, final: boolean): number[] {
    const found: number[] = [];
    stream.holding = false;
    SPOKEN_SLIDE.lastIndex = stream.reported;
    for (let match = SPOKEN_SLIDE.exec(stream.text); match; match = SPOKEN_SLIDE.exec(stream.text)) {
      const end = match.index + match[0].length;
      const rest = stream.text.slice(end);
      const value = parseSpokenNumber(match[1]!);
      // A number with nothing after it may still grow ("slide twenty" → "slide twenty one", "1" → "12"), and so
      // may "one hundred and". Wait for more text, unless no longer number exists.
      const mayGrow =
        (rest.trim() === '' && this.#mayGrow(match[1]!, value)) ||
        (/hundred$/i.test(match[0]) && /^[\s-]*and[\s-]*$/i.test(rest));
      if (mayGrow && !final) {
        stream.holding = true;
        break;
      }
      if (value !== null) found.push(value);
      stream.reported = end;
    }
    return found;
  }

  /** Whether more words could turn this number into another slide number that exists. */
  #mayGrow(text: string, value: number | null): boolean {
    if (value === null) return true;
    if (/^\d+$/.test(text.trim())) return value > 0 && value * 10 <= this.#highest;
    const last =
      text
        .trim()
        .toLowerCase()
        .split(/[\s-]+/)
        .at(-1) ?? '';
    if (last in TENS || last === 'hundred') return value + 1 <= this.#highest; // "twenty" → "twenty one"
    return value >= 1 && value <= 9 && value * 100 <= this.#highest; // "two" → "two hundred"
  }
}
