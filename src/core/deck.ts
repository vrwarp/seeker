/**
 * Deck identity.
 *
 * A deck id is whatever its presenter calls the deck, and is compared exactly, with one exception: a UUID. The
 * same UUID is the same deck however its letters are cased, and ProPresenter spells its UUIDs in capitals while
 * people and other tools write them in lower case.
 */

import type { DeckRef } from './types.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether two deck ids name the same deck. */
export function sameDeckId(a: string, b: string): boolean {
  if (a === b) return true;
  return UUID.test(a) && UUID.test(b) && a.toLowerCase() === b.toLowerCase();
}

/** Whether two references name the same deck. Either may be missing, which is never a match. */
export function sameDeck(a: DeckRef | null | undefined, b: DeckRef | null | undefined): boolean {
  return !!a && !!b && sameDeckId(a.id, b.id);
}
