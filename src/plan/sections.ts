/**
 * What counts as the name of a song section.
 *
 * Lyric sheets, arrangement sheets and presenter decks all name the parts of a song, each in its own spelling:
 * "VERSE 1", "V1", "Pre Chorus", "PC2", "Bridge 2a". This module reads those spellings into one shape, so the
 * other plan modules can tell that two of them mean the same section. English names only.
 */

/** A kind of song section. */
export type SectionFamily =
  | 'verse'
  | 'chorus'
  | 'pre-chorus'
  | 'post-chorus'
  | 'bridge'
  | 'tag'
  | 'refrain'
  | 'vamp'
  | 'coda'
  | 'misc'
  | 'intro'
  | 'outro'
  | 'ending'
  | 'interlude'
  | 'instrumental'
  | 'turnaround';

/** A section name read into its parts: "Bridge 2a" is the bridge family, number 2, suffix "a". */
export interface SectionName {
  family: SectionFamily;
  number?: number;
  /** A letter straight after the number, as written: the "a" of "Bridge 2a". */
  suffix?: string;
  /** True when the name was written short ("V1", "PC") rather than in full. */
  abbreviated: boolean;
}

interface Family {
  family: SectionFamily;
  /** The spelling Seeker writes. */
  name: string;
  /** Full spellings, lowercase letters only: "Pre-Chorus", "Pre Chorus" and "PRECHORUS" are all `prechorus`. */
  words: readonly string[];
  abbreviations: readonly string[];
  /** True for the parts of a song that usually have no words, and so no slide. */
  gap: boolean;
}

const FAMILIES: readonly Family[] = [
  { family: 'verse', name: 'Verse', words: ['verse'], abbreviations: ['v', 'vs'], gap: false },
  { family: 'chorus', name: 'Chorus', words: ['chorus'], abbreviations: ['c', 'ch'], gap: false },
  {
    family: 'pre-chorus',
    name: 'Pre-Chorus',
    words: ['prechorus'],
    abbreviations: ['pc', 'pre'],
    gap: false,
  },
  { family: 'post-chorus', name: 'Post-Chorus', words: ['postchorus'], abbreviations: [], gap: false },
  { family: 'bridge', name: 'Bridge', words: ['bridge'], abbreviations: ['b', 'br'], gap: false },
  { family: 'tag', name: 'Tag', words: ['tag'], abbreviations: ['t'], gap: false },
  { family: 'refrain', name: 'Refrain', words: ['refrain'], abbreviations: ['r', 'ref'], gap: false },
  { family: 'vamp', name: 'Vamp', words: ['vamp'], abbreviations: [], gap: false },
  { family: 'coda', name: 'Coda', words: ['coda'], abbreviations: [], gap: false },
  { family: 'misc', name: 'Misc', words: ['misc'], abbreviations: [], gap: false },
  { family: 'intro', name: 'Intro', words: ['intro', 'introduction'], abbreviations: ['i'], gap: true },
  { family: 'outro', name: 'Outro', words: ['outro'], abbreviations: ['o'], gap: true },
  { family: 'ending', name: 'Ending', words: ['ending'], abbreviations: ['e', 'end'], gap: true },
  { family: 'interlude', name: 'Interlude', words: ['interlude'], abbreviations: ['inter'], gap: true },
  {
    family: 'instrumental',
    name: 'Instrumental',
    words: ['instrumental'],
    abbreviations: ['inst', 'instr'],
    gap: true,
  },
  {
    family: 'turnaround',
    name: 'Turnaround',
    words: ['turnaround'],
    abbreviations: ['ta', 'turn'],
    gap: true,
  },
];

const BY_FAMILY = new Map(FAMILIES.map((family) => [family.family, family]));
const BY_WORD = new Map(FAMILIES.flatMap((family) => family.words.map((word) => [word, family] as const)));
const BY_ABBREVIATION = new Map(
  FAMILIES.flatMap((family) => family.abbreviations.map((short) => [short, family] as const)),
);

// A name in letters, then optionally a number with at most one letter stuck to it: "Verse 1", "V1", "Bridge 2a".
// The letter is never an x: "Tag 2x" is the tag sung twice, which is for the caller to read, not a "Tag 2x".
const SHAPE = /^([A-Za-z][A-Za-z .'-]*?)\s*(?:(\d{1,3})([A-WYZa-wyz])?)?$/;

/**
 * Read a section name, or null when the text is not one.
 *
 * Abbreviations are off unless asked for. A lyric sheet is often a chord chart, where "C", "B" and "E" are
 * chords; an arrangement sheet is where "C" means the chorus.
 */
export function parseSectionName(
  text: string,
  options: { abbreviations?: boolean } = {},
): SectionName | null {
  const match = SHAPE.exec(text.trim().replace(/[.:,;]+$/, ''));
  if (!match) return null;
  const word = (match[1] ?? '').toLowerCase().replace(/[^a-z]/g, '');
  const full = BY_WORD.get(word);
  const family = full ?? (options.abbreviations ? BY_ABBREVIATION.get(word) : undefined);
  if (!family) return null;
  const name: SectionName = { family: family.family, abbreviated: !full };
  if (match[2] !== undefined) {
    name.number = Number(match[2]);
    if (match[3] !== undefined) name.suffix = match[3];
  }
  return name;
}

/** The section name in Seeker's spelling: "Verse 1", "Pre-Chorus", "Bridge 2a". */
export function formatSectionName(name: Pick<SectionName, 'family' | 'number' | 'suffix'>): string {
  const family = BY_FAMILY.get(name.family);
  const title = family ? family.name : name.family;
  return name.number === undefined ? title : `${title} ${name.number}${name.suffix ?? ''}`;
}

/** True for the families that are usually played, not sung: an intro, an instrumental, a turnaround. */
export function isTimingGap(family: SectionFamily): boolean {
  return BY_FAMILY.get(family)?.gap ?? false;
}

/**
 * A label reduced to what identifies it: letters and digits, lowercase, accents folded. "Pre-Chorus 2",
 * "pre chorus 2:" and "PRECHORUS2" all give `prechorus2`.
 */
export function labelKey(label: string): string {
  return label
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}
