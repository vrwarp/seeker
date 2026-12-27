/**
 * From the presenter's deck to an item Seeker can follow, and laying a manuscript over an item's cues.
 *
 * The deck defines the cue indices: the presenter is addressed by its own slide numbers, so a cue keeps the number
 * its slide has in the deck even when slides before it are left out. An item's cue indices can therefore have
 * holes; nothing may assume they run 0, 1, 2.
 */

import type { Cue, Deck, Item, ItemKind, MatchMode } from '../core/types.ts';
import type { NoteBlock } from './notes.ts';
import { parseSectionName } from './sections.ts';
import { slugify } from './text.ts';

/** What the plan already knows about the item a deck belongs to. */
export interface DeckItemOptions {
  /** Default: a slug of the title. */
  id?: string;
  /** Default: guessed from the slide labels. */
  kind?: ItemKind;
  /** Default: the deck's title. */
  title?: string;
  /** Section labels in performance order, kept as given. */
  arrangement?: string[];
}

/**
 * A song when at least half of the labelled slides carry a song section's name ("Verse 1", "Chorus", "Bridge"),
 * otherwise `other`. Counted per slide, so one "Intro" and one "Ending" around forty sermon points do not make a
 * song.
 */
function guessKind(labels: readonly string[]): ItemKind {
  const named = labels.filter((label) => label.trim() !== '');
  const sections = named.filter((label) => parseSectionName(label) !== null);
  return named.length > 0 && sections.length * 2 >= named.length ? 'song' : 'other';
}

/**
 * Build an item from a deck: one cue per slide the presenter will show, in deck order, each keeping the slide's
 * real index.
 *
 * - Disabled slides are left out, and so are slides with nothing to hear. The indices of the others do not shift.
 * - Songs and readings are `verbatim`; sermons and everything else are `semantic`.
 * - Outside songs, a slide's speaker notes are what is heard, so they become the cue's `text` and the slide's own
 *   words move to `display`. A slide that has notes but shows no words still gets a cue. In a song the notes are
 *   ignored: what is sung is what is on the slide.
 *
 * The item gets no arrangement unless one is given: deck order is not a plan of the performance.
 */
export function itemFromDeck(deck: Deck, options: DeckItemOptions = {}): Item {
  const slides = deck.slides.filter((slide) => slide.enabled);
  const kind = options.kind ?? guessKind(slides.map((slide) => slide.label));
  const match: MatchMode = kind === 'song' || kind === 'reading' ? 'verbatim' : 'semantic';

  const cues: Cue[] = [];
  for (const slide of slides) {
    const shown = slide.text.trim();
    const spoken = kind === 'song' ? '' : (slide.notes ?? '').trim();
    if (!shown && !spoken) continue;
    const cue: Cue = { index: slide.index, label: slide.label.trim(), text: spoken || shown, match };
    if (spoken && spoken !== shown) cue.display = shown;
    cues.push(cue);
  }

  const title = options.title ?? deck.title;
  const item: Item = { id: options.id ?? (slugify(title) || 'item'), kind, title, cues, deck: deck.ref };
  const empty = slides.filter((slide) => slide.text.trim() === '').map((slide) => slide.index);
  if (kind === 'song' && empty.length > 0) item.empty = empty;
  if (options.arrangement) item.arrangement = [...options.arrangement];
  return item;
}

/** How a manuscript's blocks were laid over an item's cues. */
export type NotesMapping = 'one-to-one' | 'by-index' | 'attached';

/**
 * Lay a manuscript over an item's cues. The item given is not changed; the result is a copy.
 *
 * - `by-index`: when blocks say which slide they are for, each goes to the cue with that index. Blocks that name
 *   no slide, or a slide the item does not have, are attached as notes (below), so nothing is lost.
 * - `one-to-one`: otherwise, when there are exactly as many blocks as cues, they pair up in order.
 * - `attached`: otherwise the cues are left alone, and the blocks are added to `item.notes`, numbered and after
 *   any guidance already there, so a language model can still use them.
 *
 * Where a block lands on a cue, its text becomes the cue's `text` and what the slide shows moves to `display`;
 * `match` and `reference` come from the block. A block with only a heading leaves the cue's words alone. The
 * block's title names a cue that has no label. Two blocks for one slide are joined, and the cue is `verbatim`
 * only if both are.
 */
export function applyNotes(item: Item, blocks: NoteBlock[]): { item: Item; mapping: NotesMapping } {
  const cues = item.cues.map((cue) => ({ ...cue }));
  const landed: Landed = { rewritten: new Set(), referenced: new Set() };
  const loose: NoteBlock[] = [];
  let mapping: NotesMapping = 'attached';

  if (blocks.some((block) => block.index !== undefined)) {
    for (const block of blocks) {
      const cue =
        block.index === undefined ? undefined : cues.find((candidate) => candidate.index === block.index);
      if (!cue) {
        loose.push(block);
        continue;
      }
      overlay(cue, block, landed);
      mapping = 'by-index';
    }
  } else if (blocks.length > 0 && blocks.length === cues.length) {
    cues.forEach((cue, at) => {
      const block = blocks[at];
      if (block) overlay(cue, block, landed);
    });
    mapping = 'one-to-one';
  } else {
    loose.push(...blocks);
  }

  const result: Item = { ...item, cues };
  const attached = renderNotes(loose, mapping !== 'attached');
  if (attached) result.notes = item.notes ? `${item.notes}\n\n${attached}` : attached;
  return { item: result, mapping };
}

/** Which cues a block has already given words or a reference to, so a second block adds to the first. */
interface Landed {
  rewritten: Set<Cue>;
  referenced: Set<Cue>;
}

function overlay(cue: Cue, block: NoteBlock, landed: Landed): void {
  if (block.text) {
    if (landed.rewritten.has(cue)) {
      cue.text = `${cue.text}\n\n${block.text}`;
      if (block.match === 'semantic') cue.match = 'semantic';
    } else {
      const shown = cue.display ?? cue.text;
      cue.text = block.text;
      cue.match = block.match;
      if (shown === cue.text) delete cue.display;
      else cue.display = shown;
      landed.rewritten.add(cue);
    }
  }
  if (block.reference && !landed.referenced.has(cue)) {
    cue.reference = block.reference;
    landed.referenced.add(cue);
  }
  if (block.title && !cue.label) cue.label = block.title;
}

/** Blocks as a passage of guidance: a line saying what they are, then each block under its number. */
function renderNotes(blocks: readonly NoteBlock[], leftover: boolean): string {
  const parts = blocks
    .filter((block) => block.text || block.title)
    .map((block, at) => {
      const about = [
        block.title,
        block.reference && !block.title?.includes(block.reference) ? block.reference : '',
        block.match === 'verbatim' ? 'read as written' : '',
        block.index === undefined
          ? ''
          : `written for slide index ${block.index}, which this item does not have`,
      ].filter(Boolean);
      return `[${at + 1}]${about.length > 0 ? ` ${about.join(' \u00b7 ')}` : ''}\n${block.text}`.trimEnd();
    });
  if (parts.length === 0) return '';
  const heading = leftover
    ? `Speaker notes that belong to no slide (${parts.length}):`
    : `Speaker notes, not matched to individual slides (${parts.length}):`;
  return [heading, ...parts].join('\n\n');
}
