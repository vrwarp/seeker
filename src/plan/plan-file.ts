/**
 * The service plan file: the service's parts, in order, and where each part's words come from.
 *
 * It is YAML (JSON works too, being YAML). A complete example, using every field:
 *
 *     title: Sunday Morning, 28 December
 *     language: en                  # optional: the language of every item that does not name its own (BCP-47)
 *
 *     items:
 *       # Words from the presenter: whatever deck is live when this item starts.
 *       - kind: song                # song, sermon, reading or other
 *         title: Amazing Grace
 *         slides: presenter
 *         deck: Amazing Grace   # optional: the deck to expect, by its name or id
 *         arrangement: V1, V2, C, V3, C x2, Tag      # optional: the order the sections will be sung in
 *
 *       # Words from a lyric file, when there is no deck. Paths are relative to this file.
 *       - kind: song
 *         title: All My Boast
 *         lyrics: lyrics/all-my-boast.txt
 *         arrangement: arrangements/all-my-boast.txt # a file works too; so does a list, as below
 *         linesPerSlide: 4          # optional: split longer stanzas into slides of at most this many lines
 *
 *       # Lyrics written here: several lines of text are the lyrics themselves, one line is a path.
 *       - kind: song
 *         title: Doxology
 *         language: en
 *         lyrics: |
 *           Praise God, from whom all blessings flow
 *           Praise Him, all creatures here below
 *
 *           Amen
 *         arrangement: [Verse 1, Verse 1, Verse 2]
 *
 *       # Cues written here, one per slide, in order.
 *       - kind: reading
 *         title: Scripture Reading
 *         cues:
 *           - text: For God so loved the world, that he gave his only Son.
 *             reference: John 3:16  # optional: marks the cue as scripture
 *             label: Reading        # optional: the section or group the slide belongs to
 *           - text: Now to the story of the two sons and what it says about their father.
 *             match: semantic       # optional: verbatim (read as written) or semantic (paraphrased)
 *             display: The Prodigal Father   # optional: what the slide shows, when it is not the text
 *             hint: Shown when the story of the two sons starts.   # optional: guidance for this cue
 *
 *       # A sermon: slides from the presenter, what will be said from the manuscript.
 *       - kind: sermon
 *         title: The Prodigal Father
 *         slides: presenter
 *         notes: sermon/prodigal-father.md   # .md, .txt, .docx, .yaml, .json or .xml; see notes.ts
 *         guidance: >               # optional: anything the model should know about this item
 *           He tells a story before the first point; stay on the title slide until he reads Luke 15.
 *
 *       # What belongs to a part of the service, when its name does not say so.
 *       - kind: other
 *         title: QR code
 *         slides: presenter
 *         part: offering            # offering, announcements, sermon, communion, blessing, end or special
 *
 * The rules:
 *
 * - `title` and at least one item are required. Every item needs a `kind` and a `title`.
 * - An item takes its words from exactly one of `cues`, `lyrics` and `slides: presenter`.
 * - `notes` lays a manuscript over the item's cues (see `applyNotes`). `guidance` is copied to the item's notes.
 * - `arrangement` is a list, a line of text, or the path of a text file (one line ending in a file extension).
 *   It is read by `parseArrangement`, so shorthand and repeats work in all three.
 * - An inline cue is `verbatim` when it says so, when it has a `reference`, or when the item is a song or a
 *   reading; otherwise `semantic`.
 * - A lyric sheet that writes a section out more than once is written in performance order, so without an
 *   `arrangement` its section order becomes the item's arrangement. A sheet that lists each section once says
 *   nothing about the order, and the item gets none.
 * - Item ids are the item's position and title: `01-amazing-grace`.
 * - A field the format does not know is an error, so a typo does not silently drop an arrangement.
 *
 * Items whose slides come from the presenter cannot be finished until the deck is live. They are in the plan with
 * no cues and are listed in `pending`; `resolvePending` finishes one when its deck arrives.
 */

import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import type { Cue, Deck, Item, MatchMode, Plan } from '../core/types.ts';
import { parseArrangement, resolveArrangement } from './arrangement.ts';
import { applyNotes, itemFromDeck } from './deck.ts';
import { describeIssues, inContext, PlanError } from './errors.ts';
import { parseLyrics } from './lyrics.ts';
import { loadNotes, type NoteBlock } from './notes.ts';
import { labelKey } from './sections.ts';
import { parseYaml, readText, slugify } from './text.ts';

/** An item that waits for the presenter's deck, with what the plan file already said about it. */
export interface PendingItem {
  itemId: string;
  /** The deck the plan expects, by name or id, when it names one. See `deckMatches`. */
  deck?: string;
  /** The item's manuscript, to lay over the deck's slides. */
  notes?: NoteBlock[];
  /** The item's arrangement as written, shorthand expanded, not yet matched to the deck's labels. */
  arrangement?: string[];
}

/** A plan as far as the files can take it. */
export interface PlanDraft {
  plan: Plan;
  /** The items whose cues come from the presenter; they are in `plan` with no cues yet. */
  pending: PendingItem[];
  /**
   * Things a person should look at before the service, each naming its item and field: an arrangement entry that
   * matches no section, notes that could not be lined up with the cues. Absent when there are none.
   */
  warnings?: string[];
}

// YAML reads `title: 1984` and `deck: 12` as numbers; they are names.
const Name = z.preprocess(
  (value) => (typeof value === 'number' ? String(value) : value),
  z.string().trim().min(1),
);

const CueEntry = z.strictObject({
  text: z.string().trim().min(1),
  label: Name.optional(),
  match: z.enum(['verbatim', 'semantic']).optional(),
  reference: Name.optional(),
  display: z.string().optional(),
  hint: z.string().optional(),
});

const ItemEntry = z.strictObject({
  kind: z.enum(['song', 'sermon', 'reading', 'other']),
  title: Name,
  cues: z.array(CueEntry).min(1).optional(),
  lyrics: z.string().optional(),
  slides: z.literal('presenter').optional(),
  deck: Name.optional(),
  part: z.enum(['offering', 'announcements', 'sermon', 'communion', 'blessing', 'end', 'special']).optional(),
  notes: z.string().trim().min(1).optional(),
  arrangement: z
    .union([z.string(), z.array(Name)], {
      error: 'must be a list of sections, a line of them, or the path of a text file',
    })
    .optional(),
  language: z.string().trim().min(1).optional(),
  guidance: z.string().optional(),
  linesPerSlide: z.number().int().min(1).optional(),
});
type ItemEntry = z.infer<typeof ItemEntry>;

const PlanFile = z.strictObject({
  title: Name,
  language: z.string().trim().min(1).optional(),
  items: z.array(ItemEntry).min(1),
});

const WORDING = {
  nouns: { items: 'item', cues: 'cue' },
  fields: [
    'title',
    'language',
    'items',
    'kind',
    'cues',
    'lyrics',
    'slides',
    'deck',
    'part',
    'notes',
    'arrangement',
    'guidance',
    'linesPerSlide',
    'text',
    'label',
    'match',
    'reference',
    'display',
    'hint',
  ],
};

const SOURCES = ['cues', 'lyrics', 'slides'] as const;

/** What only makes sense between fields: one source of words, and options that belong to a source. */
function crossFieldProblems(entry: ItemEntry): string[] {
  const problems: string[] = [];
  const given = SOURCES.filter((source) => entry[source] !== undefined);
  if (given.length === 0) {
    problems.push('needs `cues`, `lyrics` or `slides: presenter`, to say where its words come from');
  } else if (given.length > 1) {
    problems.push(
      `has ${given.map((source) => `\`${source}\``).join(' and ')}; an item takes its words from exactly one of them`,
    );
  }
  if (entry.deck !== undefined && entry.slides === undefined) {
    problems.push('deck: only applies with `slides: presenter`');
  }
  if (entry.linesPerSlide !== undefined && entry.lyrics === undefined) {
    problems.push('linesPerSlide: only applies with `lyrics`');
  }
  return problems;
}

/** Run one field's loading, so that whatever goes wrong names the field. */
async function field<T>(fieldName: string, load: () => T | Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    throw inContext(fieldName, error);
  }
}

// One line, no list punctuation, ending in an extension: "arrangements/all-my-boast.txt".
const FILE_NAME = /^[^,;|>\r\n]+\.[A-Za-z][A-Za-z0-9]{0,7}$/;

async function readArrangement(value: string | string[], baseDir: string): Promise<string[]> {
  if (Array.isArray(value)) return parseArrangement(value.join('\n'));
  const line = value.trim();
  if (!FILE_NAME.test(line)) return parseArrangement(value);
  if (/\.pdf$/i.test(line)) {
    throw new PlanError(
      'a PDF cannot be read; type the arrangement into the plan, or save it as a text file',
    );
  }
  return parseArrangement(await readText(resolve(baseDir, line)));
}

function hasRepeat(sections: readonly string[]): boolean {
  return new Set(sections.map(labelKey)).size < sections.length;
}

interface Built {
  item: Item;
  pending?: PendingItem;
  warnings: string[];
}

async function buildItem(
  entry: ItemEntry,
  at: number,
  language: string | undefined,
  baseDir: string,
): Promise<Built> {
  const id = `${String(at + 1).padStart(2, '0')}-${slugify(entry.title) || 'item'}`;
  let item: Item = { id, kind: entry.kind, title: entry.title, cues: [] };
  const spoken = entry.language ?? language;
  if (spoken) item.language = spoken;
  if (entry.part) item.part = entry.part;
  if (entry.guidance?.trim()) item.notes = entry.guidance.trim();

  const arrangement =
    entry.arrangement === undefined
      ? undefined
      : await field('arrangement', () => readArrangement(entry.arrangement ?? [], baseDir));
  const notes =
    entry.notes === undefined
      ? undefined
      : (await field('notes', () => loadNotes(resolve(baseDir, entry.notes ?? '')))).blocks;

  if (entry.slides !== undefined) {
    const pending: PendingItem = { itemId: id };
    if (entry.deck !== undefined) pending.deck = entry.deck;
    if (notes) pending.notes = notes;
    if (arrangement && arrangement.length > 0) pending.arrangement = arrangement;
    return { item, pending, warnings: [] };
  }

  // Sections the words themselves name, wordless ones included: an arrangement may point at any of them.
  let sections: string[] = [];
  if (entry.cues !== undefined) {
    item.cues = entry.cues.map((cue, index) => inlineCue(cue, index, entry.kind));
  } else {
    const lyrics = await field('lyrics', () => readLyrics(entry, baseDir));
    item.cues = lyrics.cues;
    sections = lyrics.sections;
    if (hasRepeat(sections)) item.arrangement = sections;
  }

  const warnings: string[] = [];
  if (notes) {
    const applied = applyNotes(item, notes);
    item = applied.item;
    if (applied.mapping === 'attached' && notes.length > 0) {
      warnings.push(
        `notes: ${count(notes.length, 'block')} cannot be lined up with ${count(item.cues.length, 'cue')}, ` +
          'so they are attached to the item as guidance instead',
      );
    }
  }
  if (arrangement && arrangement.length > 0) {
    const labels = [...item.cues.map((cue) => cue.label), ...sections];
    const resolved = resolveArrangement(arrangement, labels);
    item.arrangement = resolved.arrangement;
    if (resolved.unmatched.length > 0) {
      const known = [...new Set(labels.filter(Boolean))];
      warnings.push(
        `arrangement: ${resolved.unmatched.map((entry) => `"${entry}"`).join(', ')} ` +
          `${resolved.unmatched.length === 1 ? 'matches' : 'match'} no section of this item` +
          (known.length > 0 ? ` (it has ${known.join(', ')})` : ''),
      );
    }
  }
  return { item, warnings };
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function inlineCue(entry: z.infer<typeof CueEntry>, index: number, kind: Item['kind']): Cue {
  const read = kind === 'song' || kind === 'reading' || entry.reference !== undefined;
  const match: MatchMode = entry.match ?? (read ? 'verbatim' : 'semantic');
  const cue: Cue = { index, label: entry.label ?? '', text: entry.text, match };
  if (entry.reference !== undefined) cue.reference = entry.reference;
  if (entry.display !== undefined) cue.display = entry.display.trim();
  if (entry.hint?.trim()) cue.hint = entry.hint.trim();
  return cue;
}

async function readLyrics(entry: ItemEntry, baseDir: string): Promise<ReturnType<typeof parseLyrics>> {
  const source = entry.lyrics ?? '';
  if (!source.trim())
    throw new PlanError('is empty; give the path of a lyric file, or the lyrics themselves');
  // A block of text is the lyrics; a single line is where to find them.
  const inline = /[\r\n]/.test(source);
  const path = resolve(baseDir, source.trim());
  const lyrics = parseLyrics(inline ? source : await readText(path), {
    title: entry.title,
    maxLinesPerSlide: entry.linesPerSlide,
  });
  if (lyrics.cues.length === 0)
    throw new PlanError(inline ? 'there are no lyrics in it' : `there are no lyrics in ${path}`);
  return lyrics;
}

/**
 * Build a plan from the plan file's data, already parsed from YAML or JSON. Lyric, notes and arrangement files are
 * read now, relative to `baseDir`, so a missing file is found before the service and not during it.
 *
 * Throws a `PlanError` listing every problem found, each naming its item and field.
 */
export async function parsePlan(data: unknown, baseDir: string): Promise<PlanDraft> {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new PlanError(
      data === null || data === undefined
        ? 'the plan is empty; it needs a `title` and a list of `items`'
        : 'the plan must be a set of named fields: a `title` and a list of `items`',
    );
  }
  const result = PlanFile.safeParse(data);
  if (!result.success) throw new PlanError(describeIssues(result.error.issues, data, WORDING));
  const file = result.data;

  const items: Item[] = [];
  const pending: PendingItem[] = [];
  const warnings: string[] = [];
  const problems: string[] = [];
  for (const [at, entry] of file.items.entries()) {
    const where = `item ${at + 1} "${entry.title}"`;
    const wrong = crossFieldProblems(entry);
    if (wrong.length > 0) {
      problems.push(...wrong.map((problem) => `${where}: ${problem}`));
      continue;
    }
    try {
      const built = await buildItem(entry, at, file.language, baseDir);
      items.push(built.item);
      if (built.pending) pending.push(built.pending);
      warnings.push(...built.warnings.map((warning) => `${where}: ${warning}`));
    } catch (error) {
      if (!(error instanceof PlanError)) throw error;
      problems.push(...error.problems.map((problem) => `${where}: ${problem}`));
    }
  }
  if (problems.length > 0) throw new PlanError(problems);

  const draft: PlanDraft = { plan: { id: slugify(file.title) || 'plan', title: file.title, items }, pending };
  if (warnings.length > 0) draft.warnings = warnings;
  return draft;
}

/** Load a plan file. Paths inside it are relative to the folder it is in. Every problem names the file. */
export async function loadPlanFile(path: string): Promise<PlanDraft> {
  const text = await readText(path);
  try {
    return await parsePlan(parseYaml(text), dirname(resolve(path)));
  } catch (error) {
    throw inContext(path, error);
  }
}

/**
 * Whether a live deck is the one a plan item asked for with `deck:`. The name or the id may be given, in any case
 * and punctuation: "amazing grace" is the deck "Amazing Grace".
 */
export function deckMatches(wanted: string, deck: Deck): boolean {
  const key = labelKey(wanted);
  if (!key) return false;
  return [deck.ref.id, deck.ref.name ?? '', deck.title].some((candidate) => labelKey(candidate) === key);
}

/**
 * Finish a pending item now that its deck is live: cues from the deck's slides (`itemFromDeck`), the plan's
 * manuscript laid over them (`applyNotes`), and the plan's arrangement matched to the deck's labels
 * (`resolveArrangement`). The draft is not changed; the caller puts the item in its plan.
 *
 * The deck is taken as given: use `deckMatches` first to decide whether it is the deck the item expects. Entries
 * of the arrangement that match no label stay as written; `resolveArrangement(item.arrangement, labels)` names
 * them again.
 *
 * Throws a `PlanError` when the draft has no pending item with that id.
 */
export function resolvePending(draft: PlanDraft, itemId: string, deck: Deck): Item {
  const pending = draft.pending.find((entry) => entry.itemId === itemId);
  const planned = draft.plan.items.find((entry) => entry.id === itemId);
  if (!pending || !planned)
    throw new PlanError(`no item "${itemId}" is waiting for slides from the presenter`);

  let item = itemFromDeck(deck, { id: planned.id, kind: planned.kind, title: planned.title });
  if (planned.language) item.language = planned.language;
  if (planned.notes) item.notes = planned.notes;
  if (planned.part) item.part = planned.part;
  // The labels of the slides that will be shown: a section whose slides are all disabled is not there to sing.
  const labels = item.cues.map((cue) => cue.label);
  if (pending.notes) item = applyNotes(item, pending.notes).item;
  if (pending.arrangement) item.arrangement = resolveArrangement(pending.arrangement, labels).arrangement;
  return item;
}
