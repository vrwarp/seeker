import { describe, expect, it } from 'vitest';
import type { Deck, Item } from '../core/types.ts';
import { applyNotes, itemFromDeck } from './deck.ts';
import type { NoteBlock } from './notes.ts';

const ref = { driver: 'propresenter', id: 'ABC-123', name: 'Blessed Assurance' };
const songDeck: Deck = {
  ref,
  title: 'Blessed Assurance',
  currentIndex: null,
  slides: [
    { index: 0, text: 'Blessed assurance Jesus is mine', label: 'Verse 1', enabled: true },
    {
      index: 1,
      text: 'Heir of salvation purchase of God',
      label: 'Verse 1',
      enabled: true,
      notes: 'band in',
    },
    { index: 2, text: '(spare slide)', label: 'Verse 1', enabled: false },
    { index: 3, text: 'This is my story this is my song', label: 'Chorus', enabled: true },
    { index: 4, text: '   ', label: 'Blank', enabled: true },
    { index: 5, text: 'Perfect submission perfect delight', label: 'Verse 2', enabled: true },
  ],
};
const sermonDeck: Deck = {
  ref: { driver: 'propresenter', id: 'SER-1', name: 'Sermon' },
  title: 'The Light Has Come',
  currentIndex: 0,
  slides: [
    {
      index: 0,
      text: 'THE LIGHT HAS COME',
      label: '',
      enabled: true,
      notes: 'Why all of us fear the dark a little.',
    },
    { index: 1, text: 'Light reveals', label: 'Point 1', enabled: true },
    { index: 2, text: '', label: '', enabled: true, notes: 'A story with no slide text.' },
    { index: 3, text: 'Light heals', label: 'Point 2', enabled: true, notes: 'Light heals' },
  ],
};

describe('itemFromDeck', () => {
  it("makes one cue per slide that will be shown, keeping the presenter's own slide numbers", () => {
    const item = itemFromDeck(songDeck);
    expect(item).toMatchObject({
      id: 'blessed-assurance',
      kind: 'song',
      title: 'Blessed Assurance',
      deck: ref,
    });
    expect(item.cues.map((cue) => cue.index)).toEqual([0, 1, 3, 5]); // disabled and empty slides leave holes
    expect(item.cues.every((cue) => cue.match === 'verbatim')).toBe(true);
    expect(item.cues[1]).toEqual({
      index: 1,
      label: 'Verse 1',
      text: 'Heir of salvation purchase of God', // in a song the notes are not what is heard
      match: 'verbatim',
    });
    expect(item.arrangement).toBeUndefined();
  });

  it('remembers where the empty slides of a song are, and leaves out those switched off', () => {
    const slide = (index: number, text: string, enabled = true) => ({
      index,
      text,
      label: 'Verse 1',
      enabled,
    });
    const deck: Deck = {
      ...songDeck,
      slides: [slide(0, ''), slide(1, 'a'), slide(2, ' '), slide(3, '', false), slide(4, 'b')],
    };
    expect(itemFromDeck(deck)).toMatchObject({ empty: [0, 2], cues: [{ index: 1 }, { index: 4 }] });
    expect(itemFromDeck(deck, { kind: 'other' }).empty).toBeUndefined();
  });

  it('guesses a song from its section names and anything else as other', () => {
    expect(itemFromDeck(songDeck).kind).toBe('song');
    expect(itemFromDeck(sermonDeck).kind).toBe('other');
    const mostlyPoints: Deck = {
      ...sermonDeck,
      slides: [
        { index: 0, text: 'a', label: 'Intro', enabled: true },
        { index: 1, text: 'b', label: 'Point 1', enabled: true },
        { index: 2, text: 'c', label: 'Point 2', enabled: true },
        { index: 3, text: 'd', label: 'Ending', enabled: true },
        { index: 4, text: 'e', label: 'Point 3', enabled: true },
      ],
    };
    expect(itemFromDeck(mostlyPoints).kind).toBe('other');
  });

  it('outside songs, takes the speaker notes as what is heard and keeps the slide words as what is shown', () => {
    const item = itemFromDeck(sermonDeck, { kind: 'sermon', id: '03-sermon', title: 'Sermon' });
    expect(item).toMatchObject({ id: '03-sermon', kind: 'sermon', title: 'Sermon' });
    expect(item.cues).toEqual([
      {
        index: 0,
        label: '',
        text: 'Why all of us fear the dark a little.',
        match: 'semantic',
        display: 'THE LIGHT HAS COME',
      },
      { index: 1, label: 'Point 1', text: 'Light reveals', match: 'semantic' },
      { index: 2, label: '', text: 'A story with no slide text.', match: 'semantic', display: '' },
      { index: 3, label: 'Point 2', text: 'Light heals', match: 'semantic' }, // notes equal to the slide: no display
    ]);
  });

  it('keeps an arrangement it is given and reads readings verbatim', () => {
    expect(itemFromDeck(songDeck, { arrangement: ['Verse 1', 'Chorus'] }).arrangement).toEqual([
      'Verse 1',
      'Chorus',
    ]);
    expect(itemFromDeck(sermonDeck, { kind: 'reading' }).cues.every((cue) => cue.match === 'verbatim')).toBe(
      true,
    );
  });
});

describe('applyNotes', () => {
  const item: Item = {
    id: 'sermon',
    kind: 'sermon',
    title: 'Sermon',
    notes: 'He tells a story first.',
    cues: [
      { index: 0, label: '', text: 'THE LIGHT HAS COME', match: 'semantic' },
      { index: 2, label: 'Point 1', text: 'Light reveals', match: 'semantic' },
      { index: 3, label: 'Point 2', text: 'Light heals', match: 'semantic' },
    ],
  };
  const block = (text: string, extra: Partial<NoteBlock> = {}): NoteBlock => ({
    text,
    match: 'semantic',
    ...extra,
  });

  it('pairs blocks with cues in order when there are as many of one as of the other', () => {
    const { item: laid, mapping } = applyNotes(item, [
      block('Why we fear the dark.', { title: 'Opening' }),
      block('The people that walked in darkness have seen a great light.', {
        match: 'verbatim',
        reference: 'Isaiah 9:2',
      }),
      block('What light shows, light can heal.'),
    ]);
    expect(mapping).toBe('one-to-one');
    expect(laid.cues).toEqual([
      {
        index: 0,
        label: 'Opening',
        text: 'Why we fear the dark.',
        match: 'semantic',
        display: 'THE LIGHT HAS COME',
      },
      {
        index: 2,
        label: 'Point 1',
        text: 'The people that walked in darkness have seen a great light.',
        match: 'verbatim',
        reference: 'Isaiah 9:2',
        display: 'Light reveals',
      },
      {
        index: 3,
        label: 'Point 2',
        text: 'What light shows, light can heal.',
        match: 'semantic',
        display: 'Light heals',
      },
    ]);
    expect(laid.notes).toBe('He tells a story first.');
    // The item given is left as it was.
    expect(item.cues[0]!.text).toBe('THE LIGHT HAS COME');
  });

  it('goes by slide number when the manuscript gives one, and attaches what fits nowhere', () => {
    const { item: laid, mapping } = applyNotes(item, [
      block('For slide three.', { index: 3 }),
      block('For a slide that does not exist.', { index: 9 }),
      block('No slide named.', { title: 'Aside' }),
    ]);
    expect(mapping).toBe('by-index');
    expect(laid.cues.find((cue) => cue.index === 3)).toMatchObject({
      text: 'For slide three.',
      display: 'Light heals',
    });
    expect(laid.cues.find((cue) => cue.index === 0)!.text).toBe('THE LIGHT HAS COME');
    expect(laid.notes).toContain('He tells a story first.');
    expect(laid.notes).toContain('For a slide that does not exist.');
    expect(laid.notes).toContain('No slide named.');
  });

  it('joins two blocks for one slide, verbatim only if both are', () => {
    const { item: laid } = applyNotes(item, [
      block('First part.', { index: 0, match: 'verbatim' }),
      block('Second part.', { index: 0 }),
    ]);
    expect(laid.cues[0]).toMatchObject({ text: 'First part.\n\nSecond part.', match: 'semantic' });
  });

  it('attaches the whole manuscript when it cannot be lined up, leaving the cues alone', () => {
    const { item: laid, mapping } = applyNotes(item, [block('One.', { title: 'A' }), block('Two.')]);
    expect(mapping).toBe('attached');
    expect(laid.cues).toEqual(item.cues);
    expect(laid.notes).toMatch(/^He tells a story first\.\n\n/);
    expect(laid.notes).toContain('One.');
    expect(laid.notes).toContain('Two.');
  });

  it('leaves the words alone for a block that is only a heading', () => {
    const { item: laid } = applyNotes(item, [block('', { title: 'Opening', index: 0 })]);
    expect(laid.cues[0]).toMatchObject({ text: 'THE LIGHT HAS COME', label: 'Opening' });
    expect(laid.cues[0]!.display).toBeUndefined();
  });

  it('does nothing with no blocks', () => {
    expect(applyNotes(item, [])).toEqual({ item: { ...item, cues: item.cues }, mapping: 'attached' });
  });
});
