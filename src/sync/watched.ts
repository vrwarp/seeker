/**
 * The presenter as the script guide has it: to look at, and never to touch. Whatever asks for a slide is turned away here,
 * so nothing in the program around it can change what is on the screen.
 */

import { sameDeck } from '../core/deck.ts';
import { type Deck, DeskInChargeError, type Presenter, type PresenterInfo } from '../core/types.ts';
import { itemFromDeck } from '../plan/deck.ts';
import { runningOrder } from '../plan/running-order.ts';

export class WatchedPresenter implements Presenter {
  readonly driver = 'watched';
  readonly #real: Presenter | null;

  constructor(real: Presenter | null) {
    this.#real = real;
  }

  /** For their pictures. */
  get real(): Pick<Presenter, 'driver' | 'slidePictures'> {
    return this.#real ?? { driver: this.driver };
  }

  async connect(): Promise<PresenterInfo> {
    if (!this.#real) return { driver: this.driver, description: 'none: slides are not looked at' };
    const { description } = await this.#real.connect();
    return { driver: this.driver, description: `${description}, only watched` };
  }

  /** The engine follows the script, not a deck. The slides are looked at with `sermon` and `shown`. */
  async activeDeck(): Promise<Deck | null> {
    return null;
  }

  async currentIndex(): Promise<number | null> {
    return null;
  }

  async goTo(): Promise<void> {
    throw new DeskInChargeError('The script guide changes no slides.');
  }

  async close(): Promise<void> {
    await this.#real?.close();
  }

  /** The sermon's deck: by the running order, or else what is up now. */
  async sermon(): Promise<Deck | null> {
    if (!this.#real) return null;
    const decks = (await this.#real.runningOrder?.()) ?? [];
    const words = (deck: Deck) => deck.slides.some((slide) => slide.text.trim() !== '');
    const planned = runningOrder(decks, (deck) => (words(deck) ? itemFromDeck(deck) : null)).parts.get(
      'sermon',
    );
    return planned ?? this.#real.activeDeck();
  }

  /** Which slide of that deck is up, by its place; null when something else is. */
  async shown(deck: Deck): Promise<number | null> {
    const live = await this.#real?.activeDeck();
    if (!live || !sameDeck(live.ref, deck.ref) || live.currentIndex === null) return null;
    const at = deck.slides.findIndex((slide) => slide.index === live.currentIndex);
    return at < 0 ? null : at;
  }
}
