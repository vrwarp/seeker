import { describe, expect, it } from 'vitest';
import {
  formatSectionName,
  isTimingGap,
  labelKey,
  parseSectionName,
  type SectionFamily,
} from './sections.ts';

const full = (family: SectionFamily, number?: number, suffix?: string) => ({
  family,
  abbreviated: false,
  ...(number === undefined ? {} : { number }),
  ...(suffix === undefined ? {} : { suffix }),
});
const short = (family: SectionFamily, number?: number, suffix?: string) => ({
  ...full(family, number, suffix),
  abbreviated: true,
});

describe('parseSectionName', () => {
  it('reads every section name a lyric sheet uses, in any case', () => {
    const names: [string, SectionFamily][] = [
      ['Verse', 'verse'],
      ['CHORUS', 'chorus'],
      ['pre-chorus', 'pre-chorus'],
      ['Post-Chorus', 'post-chorus'],
      ['Bridge', 'bridge'],
      ['Tag', 'tag'],
      ['Refrain', 'refrain'],
      ['Vamp', 'vamp'],
      ['Coda', 'coda'],
      ['Misc', 'misc'],
      ['Intro', 'intro'],
      ['Introduction', 'intro'],
      ['Outro', 'outro'],
      ['Ending', 'ending'],
      ['Interlude', 'interlude'],
      ['Instrumental', 'instrumental'],
      ['Turnaround', 'turnaround'],
    ];
    for (const [text, family] of names) expect(parseSectionName(text), text).toEqual(full(family));
  });

  it('reads the number, with or without a space, and a letter stuck to it', () => {
    expect(parseSectionName('Verse 1')).toEqual(full('verse', 1));
    expect(parseSectionName('VERSE 12')).toEqual(full('verse', 12));
    expect(parseSectionName('Verse1')).toEqual(full('verse', 1));
    expect(parseSectionName('Bridge 2a')).toEqual(full('bridge', 2, 'a'));
    expect(parseSectionName('Chorus 1B')).toEqual(full('chorus', 1, 'B'));
  });

  it('takes Pre-Chorus in all its spellings', () => {
    for (const text of ['Pre-Chorus 2', 'Pre Chorus 2', 'PreChorus 2', 'PRECHORUS2']) {
      expect(parseSectionName(text), text).toEqual(full('pre-chorus', 2));
    }
    expect(parseSectionName('Turn Around')).toEqual(full('turnaround'));
  });

  it('ignores space around the name and punctuation after it', () => {
    expect(parseSectionName('  Chorus  ')).toEqual(full('chorus'));
    expect(parseSectionName('Verse 2:')).toEqual(full('verse', 2));
    expect(parseSectionName('Ending.')).toEqual(full('ending'));
  });

  it('reads shorthand only when asked to', () => {
    expect(parseSectionName('V1')).toBeNull();
    expect(parseSectionName('C')).toBeNull();
    expect(parseSectionName('PC')).toBeNull();
    const abbreviations = { abbreviations: true };
    expect(parseSectionName('V1', abbreviations)).toEqual(short('verse', 1));
    expect(parseSectionName('v', abbreviations)).toEqual(short('verse'));
    expect(parseSectionName('Vs. 2', abbreviations)).toEqual(short('verse', 2));
    expect(parseSectionName('C', abbreviations)).toEqual(short('chorus'));
    expect(parseSectionName('C1A', abbreviations)).toEqual(short('chorus', 1, 'A'));
    expect(parseSectionName('Ch2', abbreviations)).toEqual(short('chorus', 2));
    expect(parseSectionName('PC', abbreviations)).toEqual(short('pre-chorus'));
    expect(parseSectionName('pc2', abbreviations)).toEqual(short('pre-chorus', 2));
    expect(parseSectionName('Pre', abbreviations)).toEqual(short('pre-chorus'));
    expect(parseSectionName('B', abbreviations)).toEqual(short('bridge'));
    expect(parseSectionName('B2a', abbreviations)).toEqual(short('bridge', 2, 'a'));
    expect(parseSectionName('Br', abbreviations)).toEqual(short('bridge'));
    expect(parseSectionName('T', abbreviations)).toEqual(short('tag'));
    expect(parseSectionName('R', abbreviations)).toEqual(short('refrain'));
    expect(parseSectionName('I', abbreviations)).toEqual(short('intro'));
    expect(parseSectionName('O', abbreviations)).toEqual(short('outro'));
    expect(parseSectionName('E', abbreviations)).toEqual(short('ending'));
    expect(parseSectionName('End', abbreviations)).toEqual(short('ending'));
    expect(parseSectionName('Inst.', abbreviations)).toEqual(short('instrumental'));
    expect(parseSectionName('Inter', abbreviations)).toEqual(short('interlude'));
    expect(parseSectionName('TA', abbreviations)).toEqual(short('turnaround'));
  });

  it('says a full name is not abbreviated even when shorthand is allowed', () => {
    expect(parseSectionName('Chorus 2', { abbreviations: true })).toEqual(full('chorus', 2));
  });

  it('is null for anything that is not a section name', () => {
    for (const text of [
      '',
      'A',
      'Amazing grace how sweet the sound',
      'Chorus of angels',
      'Verse 1 and 2',
      'Last Chorus',
      'Point 2',
      'Blank',
      '12',
      'Verse 2 b',
    ]) {
      expect(parseSectionName(text, { abbreviations: true }), text).toBeNull();
    }
  });

  it('does not take the x of a repeat mark for a letter', () => {
    expect(parseSectionName('Tag 2x')).toBeNull();
    expect(parseSectionName('C2x', { abbreviations: true })).toBeNull();
  });
});

describe('formatSectionName', () => {
  it('writes names the way decks do', () => {
    expect(formatSectionName({ family: 'verse', number: 1 })).toBe('Verse 1');
    expect(formatSectionName({ family: 'pre-chorus' })).toBe('Pre-Chorus');
    expect(formatSectionName({ family: 'bridge', number: 2, suffix: 'a' })).toBe('Bridge 2a');
    expect(formatSectionName({ family: 'turnaround' })).toBe('Turnaround');
  });

  it('leaves out a letter that has no number to follow', () => {
    expect(formatSectionName({ family: 'chorus', suffix: 'a' })).toBe('Chorus');
  });

  it('round-trips what parseSectionName read', () => {
    for (const text of [
      'Verse 3',
      'Chorus',
      'Pre-Chorus 2',
      'Bridge 2a',
      'Tag',
      'Post-Chorus',
      'Interlude 2',
    ]) {
      const name = parseSectionName(text.toUpperCase());
      expect(name && formatSectionName({ ...name, suffix: name.suffix?.toLowerCase() }), text).toBe(text);
    }
  });
});

describe('isTimingGap', () => {
  it('is true for the parts that are played, not sung', () => {
    const gaps: SectionFamily[] = ['intro', 'instrumental', 'interlude', 'turnaround', 'outro', 'ending'];
    for (const family of gaps) expect(isTimingGap(family), family).toBe(true);
  });

  it('is false for the parts that have words', () => {
    const sung: SectionFamily[] = [
      'verse',
      'chorus',
      'pre-chorus',
      'post-chorus',
      'bridge',
      'tag',
      'refrain',
      'vamp',
      'coda',
      'misc',
    ];
    for (const family of sung) expect(isTimingGap(family), family).toBe(false);
  });
});

describe('labelKey', () => {
  it('ignores case, spacing and punctuation', () => {
    expect(labelKey('Pre-Chorus 2')).toBe('prechorus2');
    expect(labelKey('  pre chorus 2: ')).toBe('prechorus2');
    expect(labelKey('PRECHORUS2')).toBe('prechorus2');
    expect(labelKey('Verse 1')).not.toBe(labelKey('Verse 11'));
  });

  it('folds accents and keeps other scripts', () => {
    expect(labelKey('Estribillo — Señor')).toBe('estribillosenor');
    expect(labelKey('副歌 1')).toBe('副歌1');
  });

  it('is empty for a label with nothing in it', () => {
    expect(labelKey('')).toBe('');
    expect(labelKey(' — ')).toBe('');
  });
});
