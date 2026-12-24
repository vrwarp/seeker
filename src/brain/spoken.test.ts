import { describe, expect, it } from 'vitest';
import { parseSpokenNumber, SpokenCueParser } from './spoken.ts';

describe('parseSpokenNumber', () => {
  it('reads digits and English number words up to 999', () => {
    expect(parseSpokenNumber('7')).toBe(7);
    expect(parseSpokenNumber('12')).toBe(12);
    expect(parseSpokenNumber('zero')).toBe(0);
    expect(parseSpokenNumber('four')).toBe(4);
    expect(parseSpokenNumber('Nineteen')).toBe(19);
    expect(parseSpokenNumber('twenty')).toBe(20);
    expect(parseSpokenNumber('twenty-one')).toBe(21);
    expect(parseSpokenNumber('forty two')).toBe(42);
    expect(parseSpokenNumber('one hundred')).toBe(100);
    expect(parseSpokenNumber('one hundred and five')).toBe(105);
    expect(parseSpokenNumber('two hundred thirty four')).toBe(234);
  });

  it('answers null for anything else', () => {
    expect(parseSpokenNumber('')).toBeNull();
    expect(parseSpokenNumber('next')).toBeNull();
    expect(parseSpokenNumber('four please')).toBeNull();
    expect(parseSpokenNumber('hundred')).toBeNull();
    expect(parseSpokenNumber('1234')).toBeNull();
    expect(parseSpokenNumber('and')).toBeNull();
  });
});

describe('SpokenCueParser', () => {
  it('reports a slide number once the utterance shows it is complete', () => {
    const parser = new SpokenCueParser();
    expect(parser.feed('a', 'slide 4.')).toEqual([4]);
    expect(parser.feed('b', 'Slide seven, ')).toEqual([7]);
  });

  it('holds a number at the very end back until more text or the end arrives', () => {
    const parser = new SpokenCueParser();
    expect(parser.feed('a', 'slide twenty')).toEqual([]);
    expect(parser.feed('a', ' one')).toEqual([]);
    expect(parser.end('a')).toEqual([21]);

    expect(parser.feed('b', 'slide 1')).toEqual([]);
    expect(parser.feed('b', '2')).toEqual([]);
    expect(parser.end('b')).toEqual([12]);
  });

  it('joins pieces that split the phrase anywhere', () => {
    const parser = new SpokenCueParser();
    expect(parser.feed('a', 'sli')).toEqual([]);
    expect(parser.feed('a', 'de ')).toEqual([]);
    expect(parser.feed('a', 'three')).toEqual([]);
    expect(parser.feed('a', '. Okay')).toEqual([3]);
    expect(parser.end('a')).toEqual([]);
  });

  it('reports each number once, and several in one utterance in order', () => {
    const parser = new SpokenCueParser();
    expect(parser.feed('a', 'slide 2, then slide number three and ')).toEqual([2, 3]);
    expect(parser.feed('a', 'more words')).toEqual([]);
    expect(parser.end('a')).toEqual([]);
  });

  it('waits on "hundred and", which may still grow', () => {
    const parser = new SpokenCueParser();
    expect(parser.feed('a', 'slide one hundred and')).toEqual([]);
    expect(parser.feed('a', ' five now')).toEqual([105]);
    expect(parser.feed('b', 'slide one hundred and')).toEqual([]);
    expect(parser.end('b')).toEqual([100]);
  });

  it('keeps utterances apart', () => {
    const parser = new SpokenCueParser();
    expect(parser.feed('a', 'slide ')).toEqual([]);
    expect(parser.feed('b', 'five.')).toEqual([]);
    expect(parser.end('a')).toEqual([]);
  });

  it('ignores talk that names no slide number', () => {
    const parser = new SpokenCueParser();
    expect(parser.feed('a', 'I will stay quiet and listen. The slide is fine.')).toEqual([]);
    expect(parser.end('a')).toEqual([]);
    expect(parser.end('never-seen')).toEqual([]);
  });

  it('does not read a number out of the middle of a word', () => {
    const parser = new SpokenCueParser();
    expect(parser.feed('a', 'landslide 4 times. backslide one more.')).toEqual([]);
  });
});
