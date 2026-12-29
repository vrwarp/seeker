/**
 * Turning the service's inputs into a Plan.
 *
 * A church has slides in its presenter, lyric files, a sermon manuscript, arrangements, and a plan file that says
 * which belongs to which part of the service. Each is read by its own module and they compose:
 *
 *   plan file ─┬─ cues written inline ───────────────────────────────┐
 *              ├─ lyrics (lyrics.ts) ────────────────────────────────┼─▶ Item ─▶ Plan
 *              └─ slides from the presenter (deck.ts), at run time ───┘
 *                 + notes laid over the cues (notes.ts, applyNotes)
 *                 + arrangement matched to the labels (arrangement.ts)
 */

export { defaultArrangement, parseArrangement, resolveArrangement } from './arrangement.ts';
export { applyNotes, type DeckItemOptions, itemFromDeck, type NotesMapping } from './deck.ts';
export { PlanError } from './errors.ts';
export { type Lyrics, type LyricsOptions, parseLyrics } from './lyrics.ts';
export {
  findScriptureReference,
  loadNotes,
  type NoteBlock,
  type NotesDocument,
  parseDocxNotes,
  parseManuscriptXml,
  parseMarkdownNotes,
  parsePlainNotes,
  parseStructuredNotes,
} from './notes.ts';
export {
  deckMatches,
  loadPlanFile,
  parsePlan,
  type PendingItem,
  type PlanDraft,
  resolvePending,
} from './plan-file.ts';
export { partNamed, type RunningOrder, runningOrder } from './running-order.ts';
export {
  formatSectionName,
  isTimingGap,
  labelKey,
  parseSectionName,
  type SectionFamily,
  type SectionName,
} from './sections.ts';
