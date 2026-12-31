import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOOSE, LoosePlace, wordsOf } from './loose.ts';
import { paragraphsOf, readParagraphs } from './text.ts';

const SLIDES = [
  'Welcome to our Sunday service',
  'Picnic in the park, Saturday noon',
  'Choir rehearsal, Tuesday evening',
  'Clothes drive: coats and blankets',
];

/** Says the text at two words a second, and gives the last place. */
function say(place: LoosePlace, text: string) {
  let last = { position: 0, sure: 0 };
  const words = text.split(' ');
  for (let at = 0; at < words.length; at += 2) {
    place.hear(words.slice(at, at + 2).join(' '));
    last = place.second();
  }
  return last;
}

describe('following by loose evidence', () => {
  it('compares words without endings and short ones', () => {
    expect(wordsOf("We\u2019re singing songs at 10:30, John's asked")).toEqual([
      'were',
      'sing',
      'song',
      'john',
      'ask',
    ]);
  });

  it('goes to the slide whose words are used, in any order', () => {
    const place = new LoosePlace(SLIDES);
    expect(
      say(place, 'so if you have not been to one the park on saturday is the place for a picnic').position,
    ).toBe(2);
    const last = say(place, 'and on tuesday there is a rehearsal for everybody who sings in the choir');
    expect(last.position).toBe(3);
    expect(last.sure).toBeGreaterThan(LOOSE.sureAlone);
  });

  it('goes by what will probably be said as well, but less than by what is on a slide', () => {
    const said = ['', 'bring a sandwich and a frisbee', '', 'winter jackets'];
    const talk = 'bring a sandwich and a frisbee';
    const without = new LoosePlace(SLIDES);
    expect(say(without, talk).position).toBe(1);
    const place = new LoosePlace(SLIDES);
    place.expect(said);
    expect(say(place, talk).position).toBe(2);
    // Both slides have the word, one of them really.
    const both = new LoosePlace(['Welcome to church', 'Garden party', 'Summer party']);
    both.expect(['', '', 'garden garden']);
    expect(say(both, 'garden and garden and garden and garden').position).toBe(2);
    // Whether there are words enough to follow by is for the slides to say.
    const bare = new LoosePlace(['Welcome to church', '', '']);
    bare.expect(['', ...said.slice(1, 3)]);
    expect(bare.useful).toBe(false);
  });

  it('stays where it is when nothing fits', () => {
    const last = say(
      new LoosePlace(SLIDES),
      'the other day my neighbour told me a story about his dog and i laughed',
    );
    expect(last.position).toBe(1);
  });

  it('knows more with the text that was given to the speaker', () => {
    const said = 'bring a sandwich and a frisbee and your grandmother';
    const paragraphs = [
      'Good morning.',
      'Saturday is our picnic. Bring a sandwich and a frisbee.',
      'An item without a slide.',
    ];
    expect(say(new LoosePlace(SLIDES), said).position).toBe(1);
    expect(say(new LoosePlace(SLIDES, paragraphs), said).position).toBe(2);
  });

  it('counts the answers of the model as evidence, and begins anew where a person went', () => {
    const place = new LoosePlace(SLIDES);
    place.answer(3);
    expect(place.second().position).toBe(1);
    for (let i = 0; i < 4; i += 1) {
      place.answer(3);
      place.second();
    }
    expect(place.second().position).toBe(3);
    place.is(1);
    expect(place.second().position).toBe(1);
  });

  it('is of no use when most slides have no words', () => {
    expect(new LoosePlace(SLIDES).useful).toBe(true);
    expect(new LoosePlace(['', 'Picnic', '', SLIDES[2]!]).useful).toBe(false);
  });
});

describe('the text of the announcements', () => {
  it('has its paragraphs between empty lines, or one on each line', () => {
    expect(paragraphsOf('One\nand more\n\n  Two\n')).toEqual(['One\nand more', 'Two']);
    expect(paragraphsOf('One\nTwo\n')).toEqual(['One', 'Two']);
  });

  it('is not used when it is last week\u2019s, empty or not there', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'seeker-text-'));
    const path = join(folder, 'news.txt');
    await expect(readParagraphs(path)).rejects.toThrow('cannot be read');
    await writeFile(path, ' \n');
    await expect(readParagraphs(path)).rejects.toThrow('is empty');
    await writeFile(path, 'One\n\nTwo');
    expect(await readParagraphs(path)).toEqual(['One', 'Two']);
    const lastWeek = new Date(Date.now() - 7 * 24 * 60 * 60_000);
    await utimes(path, lastWeek, lastWeek);
    await expect(readParagraphs(path)).rejects.toThrow('more than six days old');
    await rm(folder, { recursive: true });
  });
});
