import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ratio, tokenSimilarity, tokens } from './similarity.ts';

const golden = JSON.parse(readFileSync(new URL('./similarity.golden.json', import.meta.url), 'utf8')) as {
  a: string;
  b: string;
  ratio: number;
}[];

describe('ratio', () => {
  it('equals CPython difflib on every golden pair, long strings with popular characters included', () => {
    expect(golden.length).toBeGreaterThan(15);
    for (const pair of golden) {
      expect(ratio(pair.a, pair.b), JSON.stringify(pair.a.slice(0, 40))).toBeCloseTo(pair.ratio, 12);
    }
  });

  it('is 1 for two empty strings and 0 when one side is empty', () => {
    expect(ratio('', '')).toBe(1);
    expect(ratio('abc', '')).toBe(0);
  });

  it('compares code points, so an astral character counts once', () => {
    expect(ratio('a😀b', 'a😀b')).toBe(1);
    expect(ratio('😀', '😃')).toBe(0);
  });
});

describe('tokens', () => {
  it('gives what the Python tracker gave for English lyrics', () => {
    expect(tokens("'Twas grace that taught my heart to FEAR, and grace my fears relieved!")).toEqual([
      "'twas",
      'grace',
      'that',
      'taught',
      'my',
      'heart',
      'to',
      'fear',
      'and',
      'grace',
      'my',
      'fears',
      'relieved',
    ]);
    expect(tokens('3. Chorus 1')).toEqual(['3', 'chorus', '1']);
    expect(tokens('  ...  ')).toEqual([]);
  });

  it('folds accents and typographic apostrophes', () => {
    expect(tokens('Señor, tú eres mi Dios')).toEqual(['senor', 'tu', 'eres', 'mi', 'dios']);
    expect(tokens('I’ve')).toEqual(["i've"]);
  });

  it('splits scripts written without spaces into characters, keeping Latin words whole', () => {
    expect(tokens('奇异恩典 amazing 何等甘甜')).toEqual([
      '奇',
      '异',
      '恩',
      '典',
      'amazing',
      '何',
      '等',
      '甘',
      '甜',
    ]);
  });
});

describe('tokenSimilarity', () => {
  it('is 0 when either side has no tokens', () => {
    expect(tokenSimilarity([], ['a'])).toBe(0);
    expect(tokenSimilarity(['a'], [])).toBe(0);
  });

  it('tolerates a misheard word', () => {
    expect(tokenSimilarity(tokens('saved a rich like me'), tokens('saved a wretch like me'))).toBeGreaterThan(
      0.8,
    );
  });
});
