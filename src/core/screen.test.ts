import { describe, expect, it } from 'vitest';
import { checkScreen, wordOverlap } from './screen.ts';
import { tokens } from './similarity.ts';
import type { Cue } from './types.ts';

const lyric = (index: number, label: string, text: string): Cue => ({
  index,
  label,
  text,
  match: 'verbatim',
});

const hymn: Cue[] = [
  lyric(0, 'Verse 1', 'Amazing grace how sweet the sound\nthat saved a wretch like me'),
  lyric(1, 'Verse 1', 'I once was lost but now am found\nwas blind but now I see'),
  lyric(2, 'Verse 2', "'Twas grace that taught my heart to fear\nand grace my fears relieved"),
  lyric(3, 'Verse 2', 'How precious did that grace appear\nthe hour I first believed'),
];

describe('wordOverlap', () => {
  it('is 1 for the same words and 0 for none in common', () => {
    expect(wordOverlap(tokens('was blind but now I see'), tokens('Was blind, but now I see!'))).toBe(1);
    expect(wordOverlap(tokens('amazing grace'), tokens('how sweet the sound'))).toBe(0);
  });

  it('measures against the shorter text, so a part of a slide still counts as that slide', () => {
    const whole = tokens('I once was lost but now am found was blind but now I see');
    expect(wordOverlap(tokens('was blind but now I see'), whole)).toBe(1);
    expect(wordOverlap(whole, tokens('was blind but now I see'))).toBe(1);
  });

  it('counts a repeated word only as often as both texts have it', () => {
    expect(wordOverlap(tokens('holy holy holy holy'), tokens('holy lord god almighty'))).toBe(0.25);
  });

  it('is 0 when either text is empty', () => {
    expect(wordOverlap([], tokens('grace'))).toBe(0);
    expect(wordOverlap(tokens('grace'), [])).toBe(0);
  });
});

describe('checkScreen', () => {
  it('matches the expected slide, whatever the punctuation, case and line breaks', () => {
    expect(checkScreen(hymn, 1, 'I once was lost, but now am found;\r\nWas blind, but now I see.')).toEqual({
      verdict: 'match',
    });
  });

  it('matches when the screen holds only part of the slide, or more than it', () => {
    expect(checkScreen(hymn, 1, 'Was blind, but now I see')).toEqual({ verdict: 'match' });
    expect(
      checkScreen(hymn, 1, 'I once was lost but now am found was blind but now I see\n(Verse 1, CCLI 12345)'),
    ).toEqual({ verdict: 'match' });
  });

  it('calls a mismatch when the words on screen are plainly another slide of the list', () => {
    expect(checkScreen(hymn, 1, 'How precious did that grace appear\nthe hour I first believed')).toEqual({
      verdict: 'mismatch',
      shows: 3,
    });
  });

  it('calls a mismatch for a reported slide outside the list whose words are one of the list', () => {
    // An arrangement repeats a section: the presenter counts on past the end of the list Seeker was given.
    expect(checkScreen(hymn, 6, 'Amazing grace how sweet the sound that saved a wretch like me')).toEqual({
      verdict: 'mismatch',
      shows: 0,
    });
  });

  it('does not accuse on too few words', () => {
    expect(checkScreen(hymn, 1, 'Amazing grace')).toEqual({ verdict: 'unknown' });
    expect(checkScreen(hymn, 1, '')).toEqual({ verdict: 'unknown' });
  });

  it('does not accuse when the words fit nothing well: a slide that is not in the list at all', () => {
    expect(checkScreen(hymn, 1, 'Please silence your phones and find a seat')).toEqual({
      verdict: 'unknown',
    });
  });

  it('does not accuse when the expected slide still shares half its words', () => {
    // A re-worded slide: closer to its own cue than the bar for doubt, even though another cue fits better.
    const cues = [
      lyric(0, '', 'the lord is my shepherd I shall not want'),
      lyric(1, '', 'the lord is my light and my salvation'),
    ];
    expect(checkScreen(cues, 0, 'the lord is my light and my salvation whom shall I fear')).toEqual({
      verdict: 'unknown',
    });
  });

  it('takes two slides with the same words as the same: a chorus that is in the list twice', () => {
    const cues = [...hymn, lyric(4, 'Verse 1', hymn[0]?.text ?? '')];
    expect(checkScreen(cues, 4, 'Amazing grace how sweet the sound that saved a wretch like me')).toEqual({
      verdict: 'match',
    });
  });

  it('never accuses on the strength of a slide of a few words', () => {
    const cues = [...hymn, lyric(4, 'Tag', 'Amazing grace')];
    // "amazing grace" is inside the screen text, but so short a slide proves nothing.
    expect(checkScreen(cues, 3, 'Amazing grace shall always be my song of praise')).toEqual({
      verdict: 'unknown',
    });
  });

  it('compares with the words a slide shows when they differ from the words listened for', () => {
    const sermon: Cue[] = [
      {
        index: 0,
        label: 'Point 1',
        text: 'I want to begin with the night the shepherds were out in the fields keeping watch',
        display: 'The light came to people who were not looking for it',
        match: 'semantic',
      },
      {
        index: 1,
        label: 'Point 2',
        text: 'Second, notice that the darkness did not understand it and could not put it out',
        display: 'The darkness has not overcome the light of the world',
        match: 'semantic',
      },
    ];
    expect(checkScreen(sermon, 0, 'The light came to people who were not looking for it')).toEqual({
      verdict: 'match',
    });
    expect(checkScreen(sermon, 0, 'The darkness has not overcome the light of the world')).toEqual({
      verdict: 'mismatch',
      shows: 1,
    });
  });
});
