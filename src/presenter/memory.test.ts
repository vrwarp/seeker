import { describe, expect, it } from 'vitest';
import type { Item } from '../core/types.ts';
import { MemoryPresenter } from './memory.ts';

const decks = [
  {
    id: 'song',
    title: 'Amazing Grace',
    slides: [
      { text: 'Amazing grace', label: 'Verse 1' },
      { text: '(blank)', enabled: false },
      { text: 'Through many dangers', label: 'Chorus', notes: 'band drops out' },
    ],
  },
  { id: 'sermon', title: 'The Light', slides: [{ text: 'Title' }, { text: 'Point 1' }] },
];

describe('MemoryPresenter', () => {
  it('describes itself and shows the first deck with nothing on screen', async () => {
    const presenter = new MemoryPresenter(decks);
    expect(await presenter.connect()).toEqual({ driver: 'memory', description: 'in-memory presenter' });
    const deck = await presenter.activeDeck();
    expect(deck).toMatchObject({
      ref: { driver: 'memory', id: 'song', name: 'Amazing Grace' },
      currentIndex: null,
    });
    expect(deck!.slides).toEqual([
      { index: 0, text: 'Amazing grace', label: 'Verse 1', enabled: true },
      { index: 1, text: '(blank)', label: '', enabled: false },
      { index: 2, text: 'Through many dangers', label: 'Chorus', enabled: true, notes: 'band drops out' },
    ]);
    expect(presenter.screen).toEqual({ deck: deck!.ref, index: null, slide: null });
  });

  it('has no active deck when it has none', async () => {
    expect(await new MemoryPresenter().activeDeck()).toBeNull();
    expect(new MemoryPresenter().screen).toEqual({ deck: null, index: null, slide: null });
  });

  it('shows the slide it is asked for, records the command and tells whoever is watching', async () => {
    const presenter = new MemoryPresenter(decks);
    await presenter.connect();
    const ref = (await presenter.activeDeck())!.ref;
    const seen: (number | null)[] = [];
    presenter.onScreen((screen) => seen.push(screen.index));

    await presenter.goTo(ref, 2);
    expect(await presenter.currentIndex(ref)).toBe(2);
    expect(presenter.commands).toEqual([{ deckId: 'song', index: 2 }]);
    expect(presenter.screen.slide).toMatchObject({ text: 'Through many dangers' });
    expect(seen).toEqual([2]);

    // Absolute and repeatable.
    await presenter.goTo(ref, 2);
    expect(await presenter.currentIndex(ref)).toBe(2);
  });

  it('refuses a slide or deck that does not exist, and anything before connect', async () => {
    const presenter = new MemoryPresenter(decks);
    const ref = { driver: 'memory', id: 'song' };
    await expect(presenter.goTo(ref, 0)).rejects.toThrow('not connected');
    await presenter.connect();
    await expect(presenter.goTo(ref, 9)).rejects.toThrow('no slide 9');
    await expect(presenter.goTo({ driver: 'memory', id: 'nope' }, 0)).rejects.toThrow('no deck nope');
    expect(presenter.commands).toEqual([]);
  });

  it('fails once on demand', async () => {
    const presenter = new MemoryPresenter(decks);
    await presenter.connect();
    const ref = { driver: 'memory', id: 'song' };
    presenter.failNext = new Error('ProPresenter is busy');
    await expect(presenter.goTo(ref, 0)).rejects.toThrow('busy');
    await expect(presenter.goTo(ref, 0)).resolves.toBeUndefined();
  });

  it('lets a test play the human: clicking a slide and opening another deck', async () => {
    const presenter = new MemoryPresenter(decks);
    await presenter.connect();
    const song = { driver: 'memory', id: 'song' };
    const sermon = { driver: 'memory', id: 'sermon' };
    presenter.operatorGoTo(2);
    expect(await presenter.currentIndex(song)).toBe(2);
    expect(presenter.commands).toEqual([]);

    presenter.operatorOpen('sermon');
    expect((await presenter.activeDeck())!.ref.id).toBe('sermon');
    expect(await presenter.currentIndex(song)).toBeNull(); // another deck is live
    expect(await presenter.currentIndex(sermon)).toBeNull(); // nothing clicked yet
    presenter.operatorOpen('song', 0);
    expect(await presenter.currentIndex(song)).toBe(0);
    expect(() => presenter.operatorGoTo(7)).toThrow('No slide 7');
    expect(() => presenter.operatorOpen('nope')).toThrow('No deck nope');
  });

  it('says what words are on screen, and nothing when no slide or a wordless one is up', async () => {
    const presenter = new MemoryPresenter([
      { id: 'song', title: 'Song', slides: [{ text: 'Amazing grace' }, { text: '  ' }] },
    ]);
    expect(await presenter.screenText()).toBeNull();
    presenter.operatorGoTo(0);
    expect(await presenter.screenText()).toBe('Amazing grace');
    presenter.operatorGoTo(1);
    expect(await presenter.screenText()).toBeNull();
  });

  it('can number its slides differently from its list, as a presenter with an arrangement may', async () => {
    const presenter = new MemoryPresenter(decks);
    await presenter.connect();
    presenter.renumber = (index) => (index === 0 ? 2 : index);
    const song = (await presenter.activeDeck())!.ref;
    await presenter.goTo(song, 0);
    // It reports the number it was given, and shows another slide.
    expect(await presenter.currentIndex(song)).toBe(0);
    expect(presenter.screen).toMatchObject({ index: 0, slide: { index: 2, text: 'Through many dangers' } });
    expect(await presenter.screenText()).toBe('Through many dangers');
  });

  it('builds decks from plan items, keeping gaps in the cue indices as disabled slides', async () => {
    const item: Item = {
      id: 'i1',
      kind: 'sermon',
      title: 'Talk',
      cues: [
        { index: 0, label: 'A', text: 'notes for a', match: 'semantic', display: 'A' },
        { index: 2, label: 'C', text: 'c words', match: 'verbatim' },
      ],
    };
    const presenter = MemoryPresenter.fromItems([item]);
    const deck = (await presenter.activeDeck())!;
    expect(deck.ref.id).toBe('i1');
    expect(deck.slides.map((slide) => [slide.text, slide.enabled])).toEqual([
      ['A', true],
      ['', false],
      ['c words', true],
    ]);
  });
});
