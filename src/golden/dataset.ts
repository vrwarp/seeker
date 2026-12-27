/**
 * The golden and tuning sets on disk, as `seeker-golden ingest` writes them (see golden/README.md).
 *
 * A song holds two tracks that never touch: `operator`, what the lower third showed and when, and `sung`, what
 * was sung and when. `sung` comes from the sound alone, or from a person's marks where there are any.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Item } from '../core/types.ts';
import type { Passage, ScreenChange } from './measure.ts';

const Ms = z.number().nonnegative();
const Slide = z.number().int().nonnegative().nullable();

const ServiceFile = z.object({
  version: z.literal(1),
  id: z.string(),
  set: z.enum(['golden', 'tuning']),
  songs: z.array(z.string()),
});

const SongFile = z.object({
  version: z.literal(1),
  id: z.string(),
  title: z.string(),
  clip: z.object({ startMs: Ms, endMs: Ms }),
  slides: z.array(z.object({ index: z.number().int(), section: z.string(), text: z.string() })).min(1),
  operator: z.array(z.object({ t: Ms, slide: Slide })),
  sung: z.array(
    z.object({
      slide: Slide,
      startMs: Ms,
      lastWordMs: Ms,
      endMs: Ms,
      sure: z.boolean().optional(),
      confidence: z.number().optional(),
      heard: z.string().optional(),
      words: z.array(z.object({ t: Ms, end: Ms, text: z.string() })).optional(),
    }),
  ),
  doubts: z.array(z.string()),
});

/** `t` is when the first word of the slide is sung; `slide` null for words that are on no slide. */
export const MarksFile = z.object({
  marks: z.array(z.strictObject({ t: Ms, slide: Slide })),
  /** What the marks were made on. Extracting a service again can number its slides or cut its songs anew. */
  madeOn: z.object({ clipStartMs: Ms, slides: z.array(z.string()) }).optional(),
});
export type Mark = z.infer<typeof MarksFile>['marks'][number];

/**
 * A person's answers about the lines the machine was unsure of; see checking.ts. A line is known by the machine's
 * slide and start (`at`). `tapped` is where the person heard it begin before seeing the machine's time.
 */
const CheckSchema = z.strictObject({
  slide: z.number().int().nonnegative(),
  at: Ms,
  tapped: Ms.optional(),
  /** What is true of the line: when it begins and which slide it is, or null when it is not sung there at all. */
  answer: z.strictObject({ t: Ms, slide: z.number().int().nonnegative() }).nullable().optional(),
});
const ChecksSchema = z.strictObject({
  checks: z.array(CheckSchema),
  /** Lines the machine missed. */
  added: z.array(z.strictObject({ t: Ms, slide: z.number().int().nonnegative() })),
});
const ChecksFile = ChecksSchema.extend({
  madeOn: z.object({ clipStartMs: Ms, slides: z.array(z.string()) }),
});
export type Check = z.infer<typeof CheckSchema>;
export type Checks = z.infer<typeof ChecksSchema>;

const ReviewFile = z.strictObject({
  verdict: z.enum(['accepted', 'rejected']),
  note: z.string().optional(),
});

export type SetName = z.infer<typeof ServiceFile>['set'];
export type SungPassage = z.infer<typeof SongFile>['sung'][number];

export interface GoldenSong extends z.infer<typeof SongFile> {
  service: string;
  set: SetName;
  dir: string;
  /** First words marked by hand, when somebody has. */
  marks: Mark[] | null;
  /** What a person said about the lines the machine was unsure of, when somebody has. */
  checks: Checks | null;
  /**
   * `by_hand`: marked by a person. `accepted`: looked at by a person. `partly_checked`: a person has settled every
   * line the machine was unsure of, and nobody has looked at the rest. `machine`: nothing seemed wrong.
   * `doubtful`: something did, and nobody has looked. `rejected`: a person said not to use it.
   */
  standing: 'by_hand' | 'accepted' | 'partly_checked' | 'machine' | 'doubtful' | 'rejected';
}

/** Whether a song counts in a measurement. */
export const usable = (song: GoldenSong): boolean =>
  song.standing !== 'doubtful' && song.standing !== 'rejected';

/** Every song of the sets under `root`, services in name order and songs in the order they were sung. */
export async function loadSongs(
  root: string,
  only: { set?: SetName; song?: string } = {},
): Promise<GoldenSong[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => {
    throw new Error(`There is no data at ${root}. Make some with seeker-golden ingest (golden/README.md).`);
  });
  const songs: GoldenSong[] = [];
  for (const entry of entries.filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const home = join(root, entry.name);
    const service = await readAs(join(home, 'service.json'), ServiceFile);
    if (!service || (only.set && service.set !== only.set)) continue;
    for (const id of service.songs) {
      if (only.song && !`${service.id}/${id}`.includes(only.song)) continue;
      const dir = join(home, id);
      const song = await readAs(join(dir, 'song.json'), SongFile);
      if (!song) throw new Error(`${dir} has no song.json: run seeker-golden ingest on that service again`);
      const marks = carryOver(await readAs(join(dir, 'marks.json'), MarksFile), song, dir);
      const checks = checksNow(await readAs(join(dir, 'checks.json'), ChecksFile), song);
      const verdict = (await readAs(join(dir, 'review.json'), ReviewFile))?.verdict;
      const standing =
        verdict === 'rejected'
          ? 'rejected'
          : marks?.length
            ? 'by_hand'
            : (verdict ?? checkedStanding(song, checks));
      songs.push({ ...song, service: service.id, set: service.set, dir, marks, checks, standing });
    }
  }
  return songs;
}

/** Below this the machine is unsure of a line: SURE in golden/seeker_golden/extract.py. */
const SURE = 0.2;

/** Whether the machine was unsure of a line. `confidence` is rounded to two places, so 0.2 may be just under. */
export const unsure = (passage: SungPassage): boolean =>
  passage.slide !== null && (passage.sure === false || (passage.confidence ?? 1) <= SURE);

export const checkOf = (checks: Checks | null, passage: SungPassage): Check | undefined =>
  checks?.checks.find((check) => check.slide === passage.slide && Math.abs(check.at - passage.startMs) <= 1);

/** Checks settle one kind of doubt: that lines are uncertain. Anything else still needs somebody to look. */
function checkedStanding(
  song: z.infer<typeof SongFile>,
  checks: Checks | null,
): 'partly_checked' | 'machine' | 'doubtful' {
  const lines = song.sung.filter(unsure);
  const settled = lines.length > 0 && lines.every((line) => checkOf(checks, line)?.answer !== undefined);
  const left = song.doubts.filter((doubt) => !(settled && /passages are uncertain$/.test(doubt)));
  return left.length > 0 ? 'doubtful' : settled ? 'partly_checked' : 'machine';
}

/**
 * Checks in the song's present numbers and on its present clock. What was said about a slide whose text has changed
 * is left out, and so has no say: the line is then uncertain again.
 */
function checksNow(file: z.infer<typeof ChecksFile> | null, song: z.infer<typeof SongFile>): Checks | null {
  if (!file) return null;
  const { clipStartMs, slides } = file.madeOn;
  const now = new Map(song.slides.map((slide) => [slide.text, slide.index]));
  const slideNow = (slide: number) => now.get(slides[slide] ?? '');
  const timeNow = (t: number) => Math.max(0, t + clipStartMs - song.clip.startMs);
  const place = (line: { t: number; slide: number }) => {
    const slide = slideNow(line.slide);
    return slide === undefined ? [] : [{ t: timeNow(line.t), slide }];
  };
  return {
    checks: file.checks.flatMap(({ slide: old, at, tapped, answer }) => {
      const slide = slideNow(old);
      const placed = answer ? place(answer)[0] : answer;
      if (slide === undefined || (answer && !placed)) return [];
      return [
        {
          slide,
          at: timeNow(at),
          ...(tapped === undefined ? {} : { tapped: timeNow(tapped) }),
          ...(placed === undefined ? {} : { answer: placed }),
        },
      ];
    }),
    added: file.added.flatMap(place),
  };
}

/** Marks in the song's present numbers and on its present clock. */
function carryOver(
  file: z.infer<typeof MarksFile> | null,
  song: z.infer<typeof SongFile>,
  dir: string,
): Mark[] | null {
  if (!file?.madeOn) return file?.marks ?? null;
  const { clipStartMs, slides } = file.madeOn;
  const now = new Map(song.slides.map((slide) => [slide.text, slide.index]));
  return file.marks.map(({ t, slide }) => {
    const index = slide === null ? null : now.get(slides[slide] ?? '');
    if (index === undefined)
      throw new Error(
        `${dir}: slide ${slide! + 1} was marked and its text has changed since. Mark the song again.`,
      );
    return { t: Math.max(0, t + clipStartMs - song.clip.startMs), slide: index };
  });
}

/** What a song's slide numbers and times refer to; stored with whatever uses them. */
export const madeOn = (song: Pick<GoldenSong, 'clip' | 'slides'>) => ({
  clipStartMs: song.clip.startMs,
  slides: song.slides.map((slide) => slide.text),
});

async function readAs<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return null;
  }
  try {
    return schema.parse(JSON.parse(text));
  } catch (error) {
    throw new Error(`${path} cannot be used: ${(error as Error).message}`);
  }
}

/** A mark and the machine's passage for the same words. */
export interface Pair {
  mark: Mark;
  passage: SungPassage;
}

/** Match marks to the machine's passages: the same slide, the nearest in time, five seconds apart at most. */
export function pairUp(marks: readonly Mark[], sung: readonly SungPassage[]): Pair[] {
  const free = new Set(sung);
  const pairs: Pair[] = [];
  const candidates = marks
    .flatMap((mark) => sung.map((passage) => ({ mark, passage, apart: Math.abs(passage.startMs - mark.t) })))
    .filter(({ mark, passage, apart }) => mark.slide === passage.slide && apart <= 5000)
    .sort((a, b) => a.apart - b.apart);
  const used = new Set<Mark>();
  for (const { mark, passage } of candidates) {
    if (used.has(mark) || !free.has(passage)) continue;
    used.add(mark);
    free.delete(passage);
    pairs.push({ mark, passage });
  }
  return pairs.sort((a, b) => a.mark.t - b.mark.t);
}

/** The machine's passages, with a person's answers about the uncertain ones in their place. */
function corrected(song: GoldenSong, checks: Checks): Passage[] {
  const lines = song.sung.flatMap((passage): { passage: Passage; ends: boolean }[] => {
    const answer = checkOf(checks, passage)?.answer;
    if (answer === undefined) return [{ passage, ends: true }];
    if (answer === null) return [];
    return [{ passage: { ...passage, slide: answer.slide, startMs: answer.t, sure: true }, ends: true }];
  });
  for (const { t, slide } of checks.added)
    lines.push({ passage: { slide, startMs: t, lastWordMs: t, endMs: t }, ends: false });
  lines.sort((a, b) => a.passage.startMs - b.passage.startMs);
  return lines.map(({ passage, ends }, at) => {
    const { startMs } = passage;
    const next = lines[at + 1]?.passage.startMs ?? Number.POSITIVE_INFINITY;
    // As for marks: where the machine has no idea when the words end, a second before the next line at most.
    const last = ends ? passage.lastWordMs : Math.min(next - 1000, startMs + 8000);
    const lastWordMs = Math.max(startMs, Math.min(last, next));
    const end = ends ? passage.endMs : lastWordMs + 1000;
    return { ...passage, lastWordMs, endMs: Math.max(lastWordMs, Math.min(end, next)) };
  });
}

/** What was sung, by the best evidence there is: the hand's marks for when a slide's words begin, if any. */
export function truthOf(song: GoldenSong): Passage[] {
  if (!song.marks?.length) return song.checks ? corrected(song, song.checks) : song.sung;
  const marks = [...song.marks].sort((a, b) => a.t - b.t);
  const found = new Map(pairUp(marks, song.sung).map(({ mark, passage }) => [mark, passage]));
  return marks.map((mark, at) => {
    const machine = found.get(mark);
    const next = marks[at + 1]?.t ?? Number.POSITIVE_INFINITY;
    // Marks say when words begin. The machine says when they end; where it has no idea, a second before the
    // next passage, or eight seconds at most.
    const last = machine ? machine.lastWordMs : Math.min(next - 1000, mark.t + 8000);
    const lastWordMs = Math.max(mark.t, Math.min(last, next));
    return {
      slide: mark.slide,
      startMs: mark.t,
      lastWordMs,
      endMs: Math.max(lastWordMs, Math.min(machine?.endMs ?? lastWordMs + 1000, next)),
    };
  });
}

export function operatorScreen(song: GoldenSong): ScreenChange[] {
  return song.operator;
}

/**
 * The song as Seeker is given it: the slides the lower third showed. The video does not say how sections are
 * called or in which order they were planned, so the labels are guesses from what followed what, and the
 * arrangement, the order the sections were really sung in, is only given when asked for.
 */
export function itemOf(song: GoldenSong, options: { arrangement?: boolean } = {}): Item {
  const item: Item = {
    id: `${song.service}/${song.id}`,
    kind: 'song',
    title: song.title,
    deck: { driver: 'memory', id: song.id },
    cues: song.slides.map((slide) => ({
      index: slide.index,
      label: slide.section,
      text: slide.text,
      match: 'verbatim',
    })),
  };
  if (options.arrangement) {
    const label = new Map(song.slides.map((slide) => [slide.index, slide.section]));
    const order: string[] = [];
    let before: number | null = null;
    for (const { slide } of truthOf(song)) {
      if (slide === null) continue;
      const section = label.get(slide) ?? '';
      // A new section, or the same one from its beginning again.
      if (section !== order.at(-1) || (before !== null && slide <= before)) order.push(section);
      before = slide;
    }
    item.arrangement = order;
  }
  return item;
}

/** Songs that are in both sets, by their words: whatever was tuned on one would flatter the other. */
export function sharedSongs(songs: readonly GoldenSong[]): { golden: GoldenSong; tuning: GoldenSong }[] {
  const words = (song: GoldenSong) =>
    new Set(song.slides.map((slide) => slide.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')));
  const tuning = songs.filter((song) => song.set === 'tuning').map((song) => ({ song, slides: words(song) }));
  return songs
    .filter((song) => song.set === 'golden')
    .flatMap((golden) => {
      const slides = words(golden);
      const twin = tuning.find((other) => {
        const common = [...slides].filter((text) => other.slides.has(text)).length;
        return common >= 0.5 * Math.min(slides.size, other.slides.size);
      });
      return twin ? [{ golden, tuning: twin.song }] : [];
    });
}
