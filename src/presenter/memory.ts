/**
 * A presenter that lives in memory: the lightweight stand-in for ProPresenter.
 *
 * It holds decks, shows one slide at a time and records everything it was asked to do. Tests use it to play the
 * human operator (`operatorGoTo`, `operatorOpen`) and to break on demand; the console can draw its screen, which
 * makes a whole rehearsal possible on a laptop with nothing else installed.
 */

import type { Deck, DeckRef, DeckSlide, Item, Presenter, PresenterInfo } from '../core/types.ts';

export interface MemoryDeck {
  id: string;
  title: string;
  slides: { text: string; label?: string; enabled?: boolean; notes?: string }[];
}

export interface MemoryScreen {
  deck: DeckRef | null;
  index: number | null;
  /** Null when nothing with words is showing, a blanked slide included. */
  slide: DeckSlide | null;
}

export class MemoryPresenter implements Presenter {
  readonly driver = 'memory';
  readonly #decks = new Map<string, Deck>();
  readonly #listeners = new Set<(screen: MemoryScreen) => void>();
  #activeId: string | null = null;
  #connected = false;
  /** Every `goTo` received, in order. */
  readonly commands: { deckId: string; index: number }[] = [];
  /** How often `blank` took words off. */
  blanks = 0;
  #blanked = false;
  /** When set, the next `goTo` rejects with this error, once. */
  failNext: Error | null = null;
  /** Simulated delay of every call, milliseconds, to exercise slow presenters. */
  latencyMs = 0;
  /**
   * When set, the slide that really appears for a slide number: a presenter that numbers its slides differently
   * from the list it hands out, as ProPresenter may with an arrangement selected. The number it reports back is
   * still the one it was given.
   */
  renumber: ((index: number) => number) | null = null;

  constructor(decks: readonly MemoryDeck[] = []) {
    for (const deck of decks) this.addDeck(deck);
    this.#activeId = decks[0]?.id ?? null;
  }

  /** A deck whose slides are an item's cues: the quickest way to rehearse a plan without a real presenter. */
  static fromItems(items: readonly Item[]): MemoryPresenter {
    return new MemoryPresenter(
      items.map((item) => {
        const last = item.cues.reduce((max, cue) => Math.max(max, cue.index), -1);
        const slides: MemoryDeck['slides'] = [];
        for (let index = 0; index <= last; index += 1) {
          const cue = item.cues.find((candidate) => candidate.index === index);
          slides.push(
            cue
              ? { text: cue.display ?? cue.text, label: cue.label }
              : { text: '', label: '', enabled: false }, // a gap in the cue indices is a slide the deck skips
          );
        }
        return { id: item.deck?.id ?? item.id, title: item.title, slides };
      }),
    );
  }

  addDeck(deck: MemoryDeck): DeckRef {
    const ref: DeckRef = { driver: this.driver, id: deck.id, name: deck.title };
    this.#decks.set(deck.id, {
      ref,
      title: deck.title,
      currentIndex: null,
      slides: deck.slides.map((slide, index) => ({
        index,
        text: slide.text,
        label: slide.label ?? '',
        enabled: slide.enabled !== false,
        ...(slide.notes ? { notes: slide.notes } : {}),
      })),
    });
    return ref;
  }

  async connect(): Promise<PresenterInfo> {
    await this.#delay();
    this.#connected = true;
    return { driver: this.driver, description: 'in-memory presenter' };
  }

  async activeDeck(): Promise<Deck | null> {
    await this.#delay();
    const deck = this.#activeId === null ? undefined : this.#decks.get(this.#activeId);
    return deck ? { ...deck, slides: deck.slides.map((slide) => ({ ...slide })) } : null;
  }

  async deckAfter(deck: DeckRef): Promise<Deck | null> {
    await this.#delay();
    const all = [...this.#decks.values()];
    const next = all[all.findIndex((candidate) => candidate.ref.id === deck.id) + 1];
    return next ? { ...next, slides: next.slides.map((slide) => ({ ...slide })) } : null;
  }

  async runningOrder(): Promise<Deck[]> {
    await this.#delay();
    return [...this.#decks.values()].map((deck) => ({
      ...deck,
      slides: deck.slides.map((slide) => ({ ...slide })),
    }));
  }

  async currentIndex(deck: DeckRef): Promise<number | null> {
    await this.#delay();
    if (deck.id !== this.#activeId) return null;
    return this.#decks.get(deck.id)?.currentIndex ?? null;
  }

  async goTo(deck: DeckRef, index: number): Promise<void> {
    await this.#delay();
    if (!this.#connected) throw new Error('The in-memory presenter is not connected');
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
    const target = this.#decks.get(deck.id);
    if (!target) throw new Error(`The in-memory presenter has no deck ${deck.id}`);
    if (!target.slides[index]) throw new Error(`Deck ${deck.id} has no slide ${index}`);
    this.commands.push({ deckId: deck.id, index });
    this.#activeId = deck.id;
    target.currentIndex = index;
    this.#blanked = false;
    this.#notify();
  }

  async blank(deck: DeckRef): Promise<void> {
    await this.#delay();
    if (!this.#connected) throw new Error('The in-memory presenter is not connected');
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
    if (deck.id !== this.#activeId) throw new Error(`Deck ${deck.id} is not the one on screen`);
    this.blanks += 1;
    this.#blanked = true;
    this.#notify();
  }

  async screenText(): Promise<string | null> {
    await this.#delay();
    const words = this.screen.slide?.text ?? '';
    return words.trim() === '' ? null : words;
  }

  async close(): Promise<void> {
    this.#connected = false;
  }

  // --- the human at the desk ---------------------------------------------------------------------------

  /** A person clicks a slide. Not recorded in `commands`: Seeker did not ask for it. */
  operatorGoTo(index: number): void {
    const deck = this.#activeId === null ? undefined : this.#decks.get(this.#activeId);
    if (!deck?.slides[index]) throw new Error(`No slide ${index} in the active deck`);
    deck.currentIndex = index;
    this.#blanked = false;
    this.#notify();
  }

  /** A person opens another deck, as when the next song starts. Nothing is on screen until a slide is clicked. */
  operatorOpen(deckId: string, index: number | null = null): void {
    const deck = this.#decks.get(deckId);
    if (!deck) throw new Error(`No deck ${deckId}`);
    this.#activeId = deckId;
    deck.currentIndex = index;
    this.#blanked = false;
    this.#notify();
  }

  /** What the room sees. */
  get screen(): MemoryScreen {
    const deck = this.#activeId === null ? undefined : this.#decks.get(this.#activeId);
    if (!deck) return { deck: null, index: null, slide: null };
    const shown =
      deck.currentIndex === null ? null : (this.renumber?.(deck.currentIndex) ?? deck.currentIndex);
    const slide = shown === null || this.#blanked ? null : (deck.slides[shown] ?? null);
    return { deck: deck.ref, index: deck.currentIndex, slide: slide ? { ...slide } : null };
  }

  onScreen(listener: (screen: MemoryScreen) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(): void {
    const screen = this.screen;
    for (const listener of [...this.#listeners]) listener(screen);
  }

  #delay(): Promise<void> {
    return this.latencyMs > 0
      ? new Promise((resolve) => setTimeout(resolve, this.latencyMs))
      : Promise.resolve();
  }
}
