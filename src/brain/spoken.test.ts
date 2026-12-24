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

  it('holds a number at the very end back while it could still become a longer one', () => {
    const parser = new SpokenCueParser();
    expect(parser.feed('a', 'slide twenty')).toEqual([]);
    expect(parser.holding('a')).toBe(true);
    // "twenty one" cannot grow any further, so it is not held for the end of the utterance.
    expect(parser.feed('a', ' one')).toEqual([21]);
    expect(parser.holding('a')).toBe(false);
    expect(parser.end('a')).toEqual([]);

    expect(parser.feed('b', 'slide 1')).toEqual([]);
    expect(parser.feed('b', '2')).toEqual([]);
    expect(parser.end('b')).toEqual([12]);
  });

  it('reports at once a number that no longer slide number could begin with', () => {
    // As the real API sent it on 2026-12-24: " slide", then " 1", then nothing for two seconds.
    const four = new SpokenCueParser(4);
    expect(four.feed('tr_3', ' slide')).toEqual([]);
    expect(four.feed('tr_3', ' 1')).toEqual([1]);
    expect(four.holding('tr_3')).toBe(false);
    expect(four.end('tr_3')).toEqual([]);

    // With twelve slides, "1" may be the start of 10, 11 or 12; "2" may not be the start of anything.
    const twelve = new SpokenCueParser(12);
    expect(twelve.feed('a', 'slide 2')).toEqual([2]);
    expect(twelve.feed('b', 'slide 1')).toEqual([]);
    expect(twelve.holding('b')).toBe(true);
    expect(twelve.feed('b', '1')).toEqual([11]);
    expect(twelve.feed('c', 'slide one')).toEqual([1]); // "one hundred" is not a slide here
    expect(twelve.feed('d', 'slide ten')).toEqual([10]);

    // Thirty slides: "twenty" may go on to "twenty nine", "thirty" may not go on to "thirty one".
    const thirty = new SpokenCueParser(30);
    expect(thirty.feed('a', 'slide twenty')).toEqual([]);
    expect(thirty.feed('b', 'slide thirty')).toEqual([30]);
    expect(thirty.feed('c', 'slide 3')).toEqual([]);
    expect(thirty.feed('d', 'slide 4')).toEqual([4]);
  });

  it('lets go of a held number when told that enough time has passed, and keeps listening', () => {
    const parser = new SpokenCueParser(12);
    expect(parser.feed('a', 'slide 1')).toEqual([]);
    expect(parser.settle('a')).toEqual([1]);
    expect(parser.holding('a')).toBe(false);
    // Settled once, it is not reported again, and later words of the same utterance are still read.
    expect(parser.settle('a')).toEqual([]);
    expect(parser.feed('a', ' and now slide 3.')).toEqual([3]);
    expect(parser.end('a')).toEqual([]);
    expect(parser.settle('never-seen')).toEqual([]);
    expect(parser.holding('never-seen')).toBe(false);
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

  it('reads the tool call when the model says it instead of making it', () => {
    // Seen on the real API: "show_slide(1)" in the transcript of the model's speech, and no function call.
    const parser = new SpokenCueParser(4);
    expect(parser.feed('a', 'show_slide(1)')).toEqual([1]);
    expect(parser.feed('b', ' show_slide(slide=2)')).toEqual([2]);
    expect(parser.feed('c', 'Show_Slide( slide: 3 )')).toEqual([3]);
    expect(parser.feed('d', 'show_slide("4")')).toEqual([4]);
    expect(parser.feed('e', 'show_slide 2')).toEqual([2]);
    expect(parser.feed('f', 'show slide (3)')).toEqual([3]);
    expect(parser.feed('g', 'show_slide(two)')).toEqual([2]);
    // In pieces, however they fall.
    expect(parser.feed('h', ' show')).toEqual([]);
    expect(parser.feed('h', '_slide')).toEqual([]);
    expect(parser.feed('h', '(')).toEqual([]);
    expect(parser.feed('h', '3)')).toEqual([3]);
    // With more slides than nine, a digit before the closing bracket is held, and the bracket settles it.
    const many = new SpokenCueParser(40);
    expect(many.feed('a', 'show_slide(1')).toEqual([]);
    expect(many.feed('a', '2)')).toEqual([12]);
    expect(many.feed('b', 'show_slide(3')).toEqual([]);
    expect(many.feed('b', ')')).toEqual([3]);
  });

  it('does not take other names that end in "slide" for the tool', () => {
    const parser = new SpokenCueParser(9);
    expect(parser.feed('a', 'next_slide(2) and hide_slide 3 and landslide(4)')).toEqual([]);
    expect(parser.end('a')).toEqual([]);
  });

  it('does not read a number out of the middle of a word', () => {
    const parser = new SpokenCueParser();
    expect(parser.feed('a', 'landslide 4 times. backslide one more.')).toEqual([]);
  });
});
