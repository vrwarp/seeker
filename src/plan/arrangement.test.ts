import { describe, expect, it } from 'vitest';
import type { Cue } from '../core/types.ts';
import { defaultArrangement, parseArrangement, resolveArrangement, writtenBars } from './arrangement.ts';

describe('parseArrangement', () => {
  it('does not split an entry at a comma inside brackets', () => {
    expect(parseArrangement('B 2x (soft, then build)')).toEqual(['Bridge', 'Bridge']);
    expect(parseArrangement('V1 (keys, pads; no drums), C [x2, loud] > B')).toEqual([
      'Verse 1',
      'Chorus',
      'Chorus',
      'Bridge',
    ]);
  });

  it('reads a numbered list, one entry per line', () => {
    // The arrangement sheet the Python tests used, legacy/python/tests/arrangement_all_my_boast.txt.
    const sheet = [
      '1. Intro',
      '2. Verse 1',
      '3. Chorus 1',
      '4. Verse 2',
      '5. Chorus 1',
      '6. Bridge',
      '7. Bridge',
      '8. Verse 3',
      '9. Chorus 1',
      '10. Chorus 2',
      '',
    ].join('\n');
    expect(parseArrangement(sheet)).toEqual([
      'Intro',
      'Verse 1',
      'Chorus 1',
      'Verse 2',
      'Chorus 1',
      'Bridge',
      'Bridge',
      'Verse 3',
      'Chorus 1',
      'Chorus 2',
    ]);
  });

  it('reads a line of shorthand separated by commas', () => {
    expect(parseArrangement('V1, C, V2, C x2, B, C')).toEqual([
      'Verse 1',
      'Chorus',
      'Verse 2',
      'Chorus',
      'Chorus',
      'Bridge',
      'Chorus',
    ]);
  });

  it('expands shorthand exactly as the Python table did', () => {
    const table: [string, string][] = [
      ['V1', 'Verse 1'],
      ['V12', 'Verse 12'],
      ['V', 'Verse'],
      ['v2', 'Verse 2'],
      ['PC', 'Pre-Chorus'],
      ['PC2', 'Pre-Chorus 2'],
      ['pc', 'Pre-Chorus'],
      ['C', 'Chorus'],
      ['C2', 'Chorus 2'],
      // Halves of a chorus on the sheet, one chorus in the deck.
      ['C1A', 'Chorus 1'],
      ['C1B', 'Chorus 1'],
      ['c1a', 'Chorus 1'],
      ['B', 'Bridge'],
      ['B2', 'Bridge 2'],
      ['B2a', 'Bridge 2a'],
      ['b2A', 'Bridge 2A'],
    ];
    for (const [short, long] of table) expect(parseArrangement(short), short).toEqual([long]);
  });

  it('passes full names through with their numbers, in tidy case', () => {
    expect(
      parseArrangement(
        'verse 2\nCHORUS 1\nbridge\nIntro\nINSTRUMENTAL\nInterlude 2\nEnding\nTurnaround\nOutro',
      ),
    ).toEqual([
      'Verse 2',
      'Chorus 1',
      'Bridge',
      'Intro',
      'Instrumental',
      'Interlude 2',
      'Ending',
      'Turnaround',
      'Outro',
    ]);
    expect(parseArrangement('Pre Chorus, PreChorus 2, Chorus 1A')).toEqual([
      'Pre-Chorus',
      'Pre-Chorus 2',
      'Chorus 1A',
    ]);
  });

  it('knows a few more shorthands than the Python did', () => {
    expect(parseArrangement('I, Vs1, Ch, Pre, Br, Inst, Inter, TA, Turn, R, Ref, T, E, End, O')).toEqual([
      'Intro',
      'Verse 1',
      'Chorus',
      'Pre-Chorus',
      'Bridge',
      'Instrumental',
      'Interlude',
      'Turnaround',
      'Turnaround',
      'Refrain',
      'Refrain',
      'Tag',
      'Ending',
      'Ending',
      'Outro',
    ]);
  });

  it('drops performance notes after a dash', () => {
    expect(parseArrangement('V1 - Susanna')).toEqual(['Verse 1']);
    expect(parseArrangement('V2 - Susanna\nC - all in\nChorus \u2013 a cappella\nB\u2014build')).toEqual([
      'Verse 2',
      'Chorus',
      'Chorus',
      'Bridge',
    ]);
  });

  it('keeps the hyphen that belongs to a name', () => {
    expect(parseArrangement('Pre-Chorus\nPre-Chorus 2 - soft\nPost-Chorus')).toEqual([
      'Pre-Chorus',
      'Pre-Chorus 2',
      'Post-Chorus',
    ]);
  });

  it('drops notes in brackets', () => {
    expect(parseArrangement('Intro (band only)\nVerse 1 [Susanna]\nChorus (a cappella) x2')).toEqual([
      'Intro',
      'Verse 1',
      'Chorus',
      'Chorus',
    ]);
  });

  it('keeps bars that are written out, and repeats them when the mark stands behind the bar line', () => {
    expect(parseArrangement('C\nD/// | - 2x\nV2')).toEqual(['Chorus', 'D///', 'D///', 'Verse 2']);
    expect(parseArrangement('G/// | C/// | x2')).toEqual(['G///', 'C///', 'G///', 'C///']);
    expect(parseArrangement('C | x2')).toEqual(['Chorus']);
    expect(resolveArrangement(['D///', '2 bars G'], ['Verse 1']).unmatched).toEqual([]);
  });

  it('counts the bars an entry writes out', () => {
    for (const [entry, bars] of [
      ['D///', 1],
      ['D ////', 1],
      ['Intro: D ////', 1],
      ['G/// C///', 2],
      ['F#m7/// Bb///', 2],
      ['D/F# ////', 1],
      ['2 bars G', 2],
      ['Instrumental 8 measures', 8],
      ['Turnaround', null],
      ['Chorus 2', null],
      ['AC/DC', null],
    ] as const)
      expect(writtenBars(entry), entry).toBe(bars);
  });

  it('repeats an entry marked x2, however the mark is written', () => {
    expect(parseArrangement('C x2')).toEqual(['Chorus', 'Chorus']);
    for (const text of [
      'Chorus x3',
      'Chorus X3',
      'Chorus (x3)',
      'Chorus (3x)',
      'Chorus 3x',
      'Chorus [x3]',
      '3x Chorus',
      'Chorus \u00d73',
      'Chorus x 3',
    ]) {
      expect(parseArrangement(text), text).toEqual(['Chorus', 'Chorus', 'Chorus']);
    }
    expect(parseArrangement('Cx2, V1x2')).toEqual(['Chorus', 'Chorus', 'Verse 1', 'Verse 1']);
  });

  it('tells a section number from a repeat', () => {
    expect(parseArrangement('Chorus 2')).toEqual(['Chorus 2']);
    expect(parseArrangement('Chorus 2 x2')).toEqual(['Chorus 2', 'Chorus 2']);
    expect(parseArrangement('C2 x2')).toEqual(['Chorus 2', 'Chorus 2']);
    expect(parseArrangement('Bridge x1')).toEqual(['Bridge']);
    expect(parseArrangement('Bridge x0')).toEqual(['Bridge']);
  });

  it('strips list numbering and bullets', () => {
    expect(parseArrangement('1. Intro')).toEqual(['Intro']);
    expect(parseArrangement('1. Intro\n2) V1\n3: C\n- Bridge\n* Tag\n\u2022 Outro\n12.Ending')).toEqual([
      'Intro',
      'Verse 1',
      'Chorus',
      'Bridge',
      'Tag',
      'Outro',
      'Ending',
    ]);
  });

  it('splits on commas, semicolons, pipes and arrows', () => {
    const expected = ['Verse 1', 'Chorus', 'Bridge'];
    for (const text of [
      'V1, C, B',
      'V1; C; B',
      'V1 | C | B',
      'V1 > C > B',
      'V1 -> C -> B',
      'V1 => C => B',
      'V1 \u2192 C \u2192 B',
      'V1,C,B',
    ]) {
      expect(parseArrangement(text), text).toEqual(expected);
    }
  });

  it('reads a line of bare shorthand without separators', () => {
    expect(parseArrangement('V1 C V2 C x2 B')).toEqual([
      'Verse 1',
      'Chorus',
      'Verse 2',
      'Chorus',
      'Chorus',
      'Bridge',
    ]);
    expect(parseArrangement('PC C (x2) T')).toEqual(['Pre-Chorus', 'Chorus', 'Chorus', 'Tag']);
  });

  it('does not split words that only look like shorthand in part', () => {
    expect(parseArrangement('O Come O Come Emmanuel')).toEqual(['O Come O Come Emmanuel']);
    expect(parseArrangement('B 2')).toEqual(['Bridge 2']);
    expect(parseArrangement('Verse 1 Chorus')).toEqual(['Verse 1 Chorus']);
  });

  it('keeps anything that is not a section name as written', () => {
    expect(parseArrangement('Sing a Little Louder')).toEqual(['Sing a Little Louder']);
    expect(parseArrangement('"Oh praise the name" x2')).toEqual([
      '"Oh praise the name"',
      '"Oh praise the name"',
    ]);
    expect(parseArrangement('Sax2')).toEqual(['Sax2']);
    expect(parseArrangement('Spontaneous,  Prayer   time')).toEqual(['Spontaneous', 'Prayer time']);
  });

  it('ignores blank lines, stray separators and invisible characters', () => {
    expect(parseArrangement('')).toEqual([]);
    expect(parseArrangement('\n \n,\n- \n3.\n')).toEqual([]);
    expect(parseArrangement('V1,, C,\r\n\r\nB:')).toEqual(['Verse 1', 'Chorus', 'Bridge']);
    expect(parseArrangement('\u200bIntro\u200b\n\ufeffV1')).toEqual(['Intro', 'Verse 1']);
  });

  it('reads a realistic planning sheet', () => {
    const sheet = [
      'Intro (pads) - 8 bars',
      'V1 - Susanna',
      'V2 - Susanna + band',
      'PC',
      'C1A',
      'Turnaround',
      'V3',
      'PC',
      'C1A x2',
      'B2a (build) x4',
      'Instrumental - guitar lead',
      'C1B',
      'Ending',
    ].join('\n');
    expect(parseArrangement(sheet)).toEqual([
      'Intro',
      'Verse 1',
      'Verse 2',
      'Pre-Chorus',
      'Chorus 1',
      'Turnaround',
      'Verse 3',
      'Pre-Chorus',
      'Chorus 1',
      'Chorus 1',
      'Bridge 2a',
      'Bridge 2a',
      'Bridge 2a',
      'Bridge 2a',
      'Instrumental',
      'Chorus 1',
      'Ending',
    ]);
  });
});

describe('resolveArrangement', () => {
  const deck = ['Verse 1', 'Verse 1', 'Chorus 1', 'Chorus 1', 'Verse 2', 'Bridge', ''];

  it('uses the deck’s own label when the entry is the same but for case and punctuation', () => {
    expect(resolveArrangement(['verse 1', 'CHORUS 1:', 'Verse  2', 'bridge'], deck)).toEqual({
      arrangement: ['Verse 1', 'Chorus 1', 'Verse 2', 'Bridge'],
      unmatched: [],
    });
    expect(resolveArrangement(['Pre Chorus', 'PreChorus'], ['PRE-CHORUS'])).toEqual({
      arrangement: ['PRE-CHORUS', 'PRE-CHORUS'],
      unmatched: [],
    });
  });

  it('maps Chorus to Chorus 1 when that is the deck’s only chorus', () => {
    expect(resolveArrangement(['Verse 1', 'Chorus', 'Verse 2', 'Chorus'], deck)).toEqual({
      arrangement: ['Verse 1', 'Chorus 1', 'Verse 2', 'Chorus 1'],
      unmatched: [],
    });
  });

  it('maps Chorus 1 to Chorus when that is the deck’s only chorus', () => {
    expect(resolveArrangement(['Chorus 1', 'Bridge 1'], ['Verse 1', 'Chorus', 'Bridge'])).toEqual({
      arrangement: ['Chorus', 'Bridge'],
      unmatched: [],
    });
  });

  it('does not guess between Chorus 1 and Chorus 2', () => {
    const twins = ['Verse 1', 'Chorus 1', 'Verse 2', 'Chorus 2'];
    expect(resolveArrangement(['Verse 1', 'Chorus', 'Verse 2', 'Chorus'], twins)).toEqual({
      arrangement: ['Verse 1', 'Chorus', 'Verse 2', 'Chorus'],
      unmatched: ['Chorus'],
    });
    expect(resolveArrangement(['Chorus 1', 'Chorus 2'], twins).unmatched).toEqual([]);
  });

  it('applies the same rule to every family', () => {
    const labels = ['Verse 1', 'Pre-Chorus 1', 'Bridge 2', 'Tag', 'Refrain 1'];
    expect(resolveArrangement(['Verse', 'Pre-Chorus', 'Bridge', 'Tag 1', 'Refrain'], labels)).toEqual({
      arrangement: ['Verse 1', 'Pre-Chorus 1', 'Bridge 2', 'Tag', 'Refrain 1'],
      unmatched: [],
    });
    expect(resolveArrangement(['Verse'], ['Verse 1', 'Verse 2']).unmatched).toEqual(['Verse']);
  });

  it('does not stretch the rule to a different number', () => {
    // The deck's one chorus is not the arrangement's second chorus, and its first verse is not the third.
    expect(resolveArrangement(['Chorus 2', 'Verse 3'], ['Verse 1', 'Chorus'])).toEqual({
      arrangement: ['Chorus 2', 'Verse 3'],
      unmatched: ['Chorus 2', 'Verse 3'],
    });
    expect(resolveArrangement(['Chorus 2'], ['Chorus 1']).unmatched).toEqual(['Chorus 2']);
    expect(resolveArrangement(['Bridge 2a'], ['Bridge 2']).unmatched).toEqual(['Bridge 2a']);
  });

  it('keeps timing gaps that have no slide, without reporting them', () => {
    const entries = [
      'Intro',
      'Verse 1',
      'Instrumental',
      'Interlude',
      'Turnaround',
      'Chorus',
      'Outro',
      'Ending',
    ];
    expect(resolveArrangement(entries, deck)).toEqual({
      arrangement: [
        'Intro',
        'Verse 1',
        'Instrumental',
        'Interlude',
        'Turnaround',
        'Chorus 1',
        'Outro',
        'Ending',
      ],
      unmatched: [],
    });
  });

  it('matches a timing gap that does have a slide', () => {
    expect(resolveArrangement(['intro', 'Ending', 'Instrumental'], ['INTRO', 'Ending 1', 'Verse 1'])).toEqual(
      {
        arrangement: ['INTRO', 'Ending 1', 'Instrumental'],
        unmatched: [],
      },
    );
  });

  it('keeps and reports anything else it cannot place, once', () => {
    expect(resolveArrangement(['Verse 1', 'Vamp', 'Sing a Little Louder', 'Verse 3', 'Vamp'], deck)).toEqual({
      arrangement: ['Verse 1', 'Vamp', 'Sing a Little Louder', 'Verse 3', 'Vamp'],
      unmatched: ['Vamp', 'Sing a Little Louder', 'Verse 3'],
    });
  });

  it('matches a deck that labels its slides in shorthand', () => {
    expect(resolveArrangement(['Verse 1', 'Chorus', 'Bridge 2a'], ['V1', 'C', 'B2A'])).toEqual({
      arrangement: ['V1', 'C', 'B2A'],
      unmatched: [],
    });
  });

  it('matches labels that are not section names at all', () => {
    expect(
      resolveArrangement(['point 1', 'Sing a Little Louder'], ['Point 1', 'sing a little louder!']),
    ).toEqual({
      arrangement: ['Point 1', 'sing a little louder!'],
      unmatched: [],
    });
  });

  it('reports everything but timing gaps against a deck with no labels', () => {
    expect(resolveArrangement(['Intro', 'Verse 1', 'Chorus'], ['', ''])).toEqual({
      arrangement: ['Intro', 'Verse 1', 'Chorus'],
      unmatched: ['Verse 1', 'Chorus'],
    });
    expect(resolveArrangement([], deck)).toEqual({ arrangement: [], unmatched: [] });
  });

  it('gives the same answer when run on its own result', () => {
    const first = resolveArrangement(
      ['Intro', 'V1', 'Chorus', 'Vamp', 'Bridge'].flatMap(parseArrangement),
      deck,
    );
    expect(first).toEqual({
      arrangement: ['Intro', 'Verse 1', 'Chorus 1', 'Vamp', 'Bridge'],
      unmatched: ['Vamp'],
    });
    expect(resolveArrangement(first.arrangement, deck)).toEqual(first);
  });

  it('resolves a parsed planning sheet against a real deck’s labels', () => {
    const entries = parseArrangement('Intro, V1, C, V2, C, B x2, C, Tag, Ending');
    const labels = ['Verse 1', 'Verse 2', 'Chorus', 'Bridge', 'Ending'];
    expect(resolveArrangement(entries, labels)).toEqual({
      arrangement: [
        'Intro',
        'Verse 1',
        'Chorus',
        'Verse 2',
        'Chorus',
        'Bridge',
        'Bridge',
        'Chorus',
        'Tag',
        'Ending',
      ],
      unmatched: ['Tag'],
    });
  });
});

describe('defaultArrangement', () => {
  const cue = (index: number, label: string): Cue => ({
    index,
    label,
    text: `words ${index}`,
    match: 'verbatim',
  });

  it('is the deck’s sections in deck order, each run once', () => {
    const cues = ['Verse 1', 'Verse 1', 'Chorus', 'Chorus', 'Verse 2', 'Chorus'].map((label, at) =>
      cue(at, label),
    );
    expect(defaultArrangement(cues)).toEqual(['Verse 1', 'Chorus', 'Verse 2', 'Chorus']);
  });

  it('drops slides without a label', () => {
    const cues = ['', 'Verse 1', '', '', 'Chorus'].map((label, at) => cue(at, label));
    expect(defaultArrangement(cues)).toEqual(['Verse 1', 'Chorus']);
  });

  it('keeps two runs of one label apart when an unlabelled slide sits between them, as the Python did', () => {
    const cues = ['Verse 1', '', 'Verse 1'].map((label, at) => cue(at, label));
    expect(defaultArrangement(cues)).toEqual(['Verse 1', 'Verse 1']);
  });

  it('is empty for an empty deck and for a deck with no labels', () => {
    expect(defaultArrangement([])).toEqual([]);
    expect(defaultArrangement([cue(0, ''), cue(1, '')])).toEqual([]);
  });
});
