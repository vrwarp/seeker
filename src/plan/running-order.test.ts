import { describe, expect, it } from 'vitest';
import type { Deck, Item } from '../core/types.ts';
import { itemFromDeck } from './deck.ts';
import { partNamed, runningOrder } from './running-order.ts';

const deck = (title: string, slides: { text: string; label?: string }[], id = title): Deck => ({
  ref: { driver: 'memory', id },
  title,
  currentIndex: null,
  slides: slides.map((slide, index) => ({ index, label: '', enabled: true, ...slide })),
});
const song = (title: string, id?: string) =>
  deck(title, [{ text: `${title} is sung`, label: 'Verse 1' }], id);
const other = (title: string, slides = 1) =>
  deck(
    title,
    Array.from({ length: slides }, (_, at) => ({ text: `${title} ${at}` })),
  );
const titles = (order: ReturnType<typeof runningOrder>) => order.songs.map(({ item }) => item.title);

describe('the running order of a service', () => {
  it('knows its songs, what comes before the sermon, and whose slides are whose', () => {
    const order = runningOrder(
      [
        song('One'),
        other('Offering Slide (Animated)'),
        song('Two'),
        other('Announcements', 5),
        other('Sermon', 20),
        other('Communion'),
        song('Three'),
        other('Benediction'),
      ],
      itemFromDeck,
    );
    expect(titles(order)).toEqual(['One', 'Two', 'Three']);
    expect(order.beforeSermon).toBe(2);
    expect(order.announcements).toBe(true);
    expect([...order.parts].map(([part, { title }]) => [part, title])).toEqual([
      ['offering', 'Offering Slide (Animated)'],
      ['announcements', 'Announcements'],
      ['sermon', 'Sermon'],
      ['communion', 'Communion'],
      ['blessing', 'Benediction'],
    ]);
    expect(order.notes).toEqual([]);
  });

  it('takes the longest deck without a telling name for the sermon, and says so', () => {
    const order = runningOrder(
      [other('Countdown', 40), song('One'), other('Lights'), other('Kingdom Hope', 12), song('Two')],
      itemFromDeck,
    );
    expect(order.parts.get('sermon')?.title).toBe('Kingdom Hope');
    expect(order.beforeSermon).toBe(1);
    expect(order.notes).toEqual([expect.stringContaining('"Kingdom Hope" is taken for the sermon')]);
  });

  it('says when there is no sermon to be found', () => {
    const order = runningOrder([song('One'), song('Two')], itemFromDeck);
    expect(order.beforeSermon).toBe(2);
    expect(order.notes).toEqual([expect.stringContaining('No item is the sermon')]);
  });

  it('believes the plan before any name', () => {
    const itemFor = (found: Deck): Item => ({
      ...itemFromDeck(found),
      ...(found.title === 'QR code' ? { part: 'offering' as const } : {}),
      ...(found.title === 'Luke 15' ? { kind: 'sermon' as const } : {}),
    });
    const order = runningOrder([song('One'), other('QR code'), other('Luke 15'), song('Two')], itemFor);
    expect(order.parts.get('offering')?.title).toBe('QR code');
    expect(order.parts.get('sermon')?.title).toBe('Luke 15');
  });

  it('takes a song for a song, whatever it is called', () => {
    const order = runningOrder([song('Blessing and Honour'), other('Sermon')], itemFromDeck);
    expect(titles(order)).toEqual(['Blessing and Honour']);
    expect(order.parts.has('blessing')).toBe(false);
  });

  it('leaves a welcome before the first song to people', () => {
    const order = runningOrder([other('Welcome'), song('One'), other('Sermon')], itemFromDeck);
    expect(order.announcements).toBe(false);
    expect(order.parts.has('announcements')).toBe(false);
  });

  it('keeps a song that is sung twice apart', () => {
    const order = runningOrder([song('One'), other('Sermon'), song('One', 'again')], itemFromDeck);
    expect(order.songs.map(({ item }) => item.id)).toEqual(['one', 'one-2']);
  });

  it('knows names', () => {
    expect(partNamed("The Lord's Table")).toBe('communion');
    expect(partNamed('Thanksgiving picnic')).toBeNull();
  });
});
