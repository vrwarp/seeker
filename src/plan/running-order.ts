/**
 * What a service consists of, read off the presenter's running order: its songs, which of them come before the sermon,
 * and which deck belongs to the offering, the announcements, the sermon, communion, the blessing and the end.
 *
 * A plan file may say it with `part`. Otherwise an item's name does, and a deck without a telling name between the
 * songs is taken for the sermon.
 */

import { sameDeck } from '../core/deck.ts';
import type { Deck, Item, Plan, ServicePart } from '../core/types.ts';

export interface RunningOrder {
  songs: { item: Item; deck: Deck }[];
  /** How many of the songs come before the sermon. */
  beforeSermon: number;
  /** The deck that belongs to a part of the service. */
  parts: Map<ServicePart, Deck>;
  /** Whether announcements are made between the last song before the sermon and the sermon. */
  announcements: boolean;
  /** Whether something special comes between that song and the announcements. */
  special: boolean;
  /** Whether something special, or communion, comes between the last song of all and the blessing. */
  late: boolean;
  /** What was guessed, and what could not be told: for people to read before the service. */
  notes: string[];
}

const NAMES: [ServicePart, RegExp][] = [
  ['offering', /\b(offerings?|offertory|tithes?|giving)\b/i],
  ['announcements', /\b(announcements?|welcome)\b/i],
  ['communion', /\b(communion|lord['\u2019]s (supper|table)|eucharist)\b/i],
  ['sermon', /\b(sermon|message|preaching|homily)\b/i],
  ['blessing', /\b(benediction|blessing)\b/i],
  ['end', /\b(end of service|closing slide|dismissal|goodbye)\b/i],
];

/** Which part of the service something is, by its name. */
export function partNamed(title: string): ServicePart | null {
  return NAMES.find(([, name]) => name.test(title))?.[0] ?? null;
}

/** `itemFor`: the plan's item for a deck, or one made from it; null when the deck has nothing to follow. */
export function runningOrder(decks: readonly Deck[], itemFor: (deck: Deck) => Item | null): RunningOrder {
  const entries = decks.map((deck) => {
    const item = itemFor(deck);
    const song = item?.kind === 'song' && item.cues.length > 0 ? item : null;
    const part = item?.part ?? (item?.kind === 'sermon' ? 'sermon' : null);
    // "Blessing and Honour" is a song, whatever its name says.
    return { deck, song: part ? null : song, part: part ?? (song ? null : partNamed(deck.title)) };
  });
  const notes: string[] = [];
  const songsIn = (some: typeof entries) => some.filter((entry) => entry.song).length;
  const songs = songsIn(entries);

  if (!entries.some((entry) => entry.part === 'sermon')) {
    const between = entries.filter((entry, at) => {
      if (entry.song || entry.part || entry.deck.slides.length === 0) return false;
      return songsIn(entries.slice(0, at)) > 0;
    });
    const most = Math.max(0, ...between.map((entry) => entry.deck.slides.length));
    const longest = between.find((entry) => entry.deck.slides.length === most);
    if (longest) {
      longest.part = 'sermon';
      notes.push(
        `"${longest.deck.title}" is taken for the sermon. If it is not, say which item is with \`part: sermon\` in the plan`,
      );
    } else {
      notes.push('No item is the sermon: every song is taken to come before it');
    }
  }

  const parts = new Map<ServicePart, Deck>();
  for (const { part, deck } of entries)
    if (part && part !== 'special' && !parts.has(part)) parts.set(part, deck);
  const sermon = entries.findIndex((entry) => entry.part === 'sermon');
  const beforeSermon = sermon < 0 ? songs : songsIn(entries.slice(0, sermon));
  // Announcements at another place are opened by hand, as before.
  const announced = entries.findIndex((entry) => entry.part === 'announcements');
  const announcements =
    announced >= 0 &&
    announced < sermon &&
    beforeSermon > 0 &&
    songsIn(entries.slice(0, announced)) === beforeSermon;
  if (!announcements) parts.delete('announcements');

  const after = (at: number, count: number) => songsIn(entries.slice(0, at)) === count;
  const inFirst = entries.filter((_, at) => announcements && at < announced && after(at, beforeSermon));
  const ending = entries.findIndex(({ part }, at) => at > sermon && (part === 'blessing' || part === 'end'));
  const inLast = entries.filter(
    (_, at) => sermon >= 0 && at > sermon && (ending < 0 || at < ending) && songs > 0 && after(at, songs),
  );
  const unmarked = (some: typeof entries, before: string) => {
    for (const { song, part, deck } of some)
      if (!song && !part)
        notes.push(
          `"${deck.title}" stands between the last song and ${before}. If people do something there that takes a while, ` +
            'say so with `part: special` in the plan',
        );
  };
  unmarked(inFirst, 'the announcements');
  unmarked(inLast, 'the blessing');
  return {
    songs: withOwnIds(entries.flatMap(({ song, deck }) => (song ? [{ item: song, deck }] : []))),
    beforeSermon,
    parts,
    announcements,
    special: inFirst.some(({ part }) => part === 'special'),
    late: inLast.some(({ part }) => part === 'special' || part === 'communion'),
    notes,
  };
}

/** A song that is sung twice in a service is two items. */
function withOwnIds(songs: RunningOrder['songs']): RunningOrder['songs'] {
  const seen = new Map<string, number>();
  return songs.map(({ item, deck }) => {
    const times = (seen.get(item.id) ?? 0) + 1;
    seen.set(item.id, times);
    return { item: times > 1 ? { ...item, id: `${item.id}-${times}` } : item, deck };
  });
}

/** How the item that belongs to a deck is found: `EngineOptions` has the same three. */
export interface DeckItems {
  /** The id of the item that asks for this deck by name. */
  matchDeck?: (deck: Deck) => string | null;
  /** Makes an item of a deck the plan does not mention. */
  adoptDeck?: (deck: Deck) => Item | null;
  /** Gives an item without slides those of its deck. */
  resolveItem?: (item: Item, deck: Deck) => Item;
}

/** The item of the plan that a deck belongs to, or one made from the deck. `filled`: with the deck's slides in it. */
export function itemForDeck(plan: Plan, deck: Deck, how: DeckItems, filled = false): Item | null {
  const named = how.matchDeck?.(deck);
  const title = deck.title.trim().toLowerCase();
  const item =
    (named ? plan.items.find((candidate) => candidate.id === named) : undefined) ??
    plan.items.find((candidate) => sameDeck(candidate.deck, deck.ref)) ??
    plan.items.find((candidate) => !candidate.deck && candidate.title.trim().toLowerCase() === title) ??
    how.adoptDeck?.(deck) ??
    null;
  if (!item || !filled) return item;
  const resolved = item.cues.length === 0 && how.resolveItem ? how.resolveItem(item, deck) : item;
  return { ...resolved, deck: deck.ref };
}

/** In a line or two, for people. */
export function describeOrder(order: RunningOrder): string {
  const titles = order.songs.map(({ item }) => `"${item.title}"`);
  const parts = [...order.parts].map(([part, deck]) => `${part} "${deck.title}"`);
  return (
    `Before the sermon: ${titles.slice(0, order.beforeSermon).join(', ') || 'no song'}. ` +
    `After it: ${titles.slice(order.beforeSermon).join(', ') || 'no song'}. ` +
    `Slides for: ${parts.join(', ') || 'no other part'}`
  );
}
