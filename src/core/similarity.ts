/**
 * Sequence similarity, a faithful port of Python's `difflib.SequenceMatcher(None, a, b).ratio()`.
 *
 * The lyric tracker's thresholds (0.72 boundary, 0.82 propose, 0.9 autofire) were tuned against difflib in the
 * Python implementation; porting the algorithm exactly, popular-element heuristic included, keeps them valid. The
 * golden values in `similarity.test.ts` were produced by CPython.
 */

/** Matching characters times two over the total length: 1 for equal strings, 0 for nothing in common. */
export function ratio(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  const total = x.length + y.length;
  if (total === 0) return 1;
  return (2 * matchingCharacters(x, y)) / total;
}

function matchingCharacters(a: string[], b: string[]): number {
  // b2j: where each element of b occurs. difflib drops "popular" elements of a long b (autojunk).
  const b2j = new Map<string, number[]>();
  for (let j = 0; j < b.length; j += 1) {
    const element = b[j]!;
    const indices = b2j.get(element);
    if (indices) indices.push(j);
    else b2j.set(element, [j]);
  }
  if (b.length >= 200) {
    const limit = Math.floor(b.length / 100) + 1;
    for (const [element, indices] of b2j) {
      if (indices.length > limit) b2j.delete(element);
    }
  }

  let matches = 0;
  const queue: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  while (queue.length > 0) {
    const [alo, ahi, blo, bhi] = queue.pop()!;
    const [i, j, k] = longestMatch(a, b, b2j, alo, ahi, blo, bhi);
    if (k === 0) continue;
    matches += k;
    if (alo < i && blo < j) queue.push([alo, i, blo, j]);
    if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
  }
  return matches;
}

function longestMatch(
  a: string[],
  b: string[],
  b2j: Map<string, number[]>,
  alo: number,
  ahi: number,
  blo: number,
  bhi: number,
): [number, number, number] {
  let besti = alo;
  let bestj = blo;
  let bestsize = 0;
  let j2len = new Map<number, number>();
  for (let i = alo; i < ahi; i += 1) {
    const next = new Map<number, number>();
    const indices = b2j.get(a[i]!);
    if (indices) {
      for (const j of indices) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        next.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
    }
    j2len = next;
  }
  // Extend over elements the popularity heuristic dropped from b2j.
  while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
    besti -= 1;
    bestj -= 1;
    bestsize += 1;
  }
  while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) {
    bestsize += 1;
  }
  return [besti, bestj, bestsize];
}

/**
 * Lowercase word tokens, punctuation dropped.
 *
 * ASCII text gives exactly what the Python tracker's `[a-z0-9']+` gave. Beyond that: accents are folded
 * ("Señor" → "senor"), typographic apostrophes become plain ones, and scripts written without spaces (Chinese,
 * Japanese, Thai) yield one token per character so that windows and suffixes still mean something.
 */
export function tokens(text: string): string[] {
  const folded = text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .toLowerCase();
  const out: string[] = [];
  for (const match of folded.matchAll(/[\p{L}\p{N}']+/gu)) {
    const word = match[0];
    if (UNSPACED.test(word)) {
      for (const part of word.matchAll(UNSPACED_SPLIT)) out.push(part[0]);
    } else {
      out.push(word);
    }
  }
  return out;
}

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const UNSPACED_SPLIT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]+/gu;

/** Similarity of two token sequences, 0 to 1, as the Python tracker computed it: on the space-joined words. */
export function tokenSimilarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  return ratio(a.join(' '), b.join(' '));
}
