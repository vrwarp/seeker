/**
 * How well did a screen keep up with the singing?
 *
 * Two tracks go in, on one clock: what was sung, passage by passage, and what was on screen, change by change.
 * The screen may be the operator's (read off the video) or Seeker's (from a journal); both are measured by the
 * same rules, so the two can be compared.
 *
 * The rules, for a passage whose first word is sung at S:
 *
 * - The aim is to have its slide up half a second before S. Up to half a second after S is still on time. That
 *   moment, S + 0.5 s, is "the mark".
 * - Between the mark and the passage's last word its slide is the right one. The next slide is also right from
 *   half a second before its own first word. Once the last word has begun nothing is held against the screen
 *   until the next mark: nobody is still reading.
 * - A mark that was missed starts a "loss". It ends when the screen next shows the right slide for whatever is
 *   being sung by then, which may be a later passage. The time from the mark to there is the recovery.
 * - A loss that is still open at the last word of the song was never recovered. Singing that is on no slide is
 *   counted by itself, and so are the losses it had a part in, because no operator can show a slide that is not
 *   in the deck.
 * - A wrong slide is one that was up while words were sung and was not the right one at any time while it was
 *   up. A slide that was right and stayed too long is late, not wrong; one that came too soon is early.
 */

/** Something sung: the words of one slide, once through. */
export interface Passage {
  /** The slide its words are on; null when they are on no slide of the deck. */
  slide: number | null;
  /** When its first word starts, milliseconds. */
  startMs: number;
  /** When its last word starts. */
  lastWordMs: number;
  /** When its last word is over. */
  endMs: number;
  /** False when the timing is not to be trusted: the passage is kept as context and not judged. Default true. */
  sure?: boolean;
}

/** One change of the screen. Null: no slide. */
export interface ScreenChange {
  t: number;
  slide: number | null;
}

export interface Rules {
  /** How long before its first word a slide is wanted, and may take the place of the one before it. */
  aheadMs: number;
  /** How long after its first word a slide is still on time. */
  graceMs: number;
  /** A wrong slide up for less than this was passed through on the way to another, and is not counted. */
  passingMs: number;
}

export const DEFAULT_RULES: Rules = { aheadMs: 500, graceMs: 500, passingMs: 500 };

export type Arrival =
  /** Up at least `aheadMs` before the first word. */
  | 'ahead'
  /** Up between then and the mark. */
  | 'in_time'
  /** Up after the mark, while the passage was still the one being sung. */
  | 'late'
  /** Not up at all before the singing moved on. */
  | 'never'
  /** The slide was already up for the passage before: nothing had to change. */
  | 'held'
  /** The slide was up when the clip began, so nobody can take credit for it. */
  | 'given'
  /** On no slide, or its timing is not trusted: not judged. */
  | 'not_judged';

export interface PassageResult {
  passage: Passage;
  arrival: Arrival;
  /** First word minus the moment the slide came up: positive is ahead. Null when it was held, given or never up. */
  leadMs: number | null;
}

export interface Loss {
  /** Which passage's mark was missed: its place in the list. */
  passage: number;
  markMs: number;
  /** From the mark to the right slide; null when it never came. */
  recoveryMs: number | null;
  /** Singing that is on no slide came just before the loss or during it. */
  offSlide: boolean;
}

export interface WrongSlide {
  t: number;
  slide: number;
  /** How long it was up while words of another slide were being sung. */
  exposedMs: number;
}

export interface SongMeasure {
  passages: PassageResult[];
  losses: Loss[];
  wrong: WrongSlide[];
  /** Singing that is on no slide: how often, for how long, and whether the song ended that way. */
  offSlide: { count: number; ms: number; toTheEnd: boolean };
  /** What the screen showed between the marks and the last words, milliseconds. The parts add up to `sungMs`. */
  time: {
    sungMs: number;
    rightMs: number;
    lateMs: number;
    earlyMs: number;
    wrongMs: number;
    blankMs: number;
  };
}

interface Show {
  from: number;
  to: number;
  slide: number | null;
  /** It was the right slide at some time while it was up. */
  everRight: boolean;
  exposedMs: number;
}

function showsOf(screen: readonly ScreenChange[]): Show[] {
  const shows: Show[] = [];
  const add = (from: number, slide: number | null) => {
    const last = shows.at(-1);
    if (last && last.slide === slide) return; // asked for again: nothing changed on screen
    if (last) last.to = from;
    shows.push({ from, to: Number.POSITIVE_INFINITY, slide, everRight: false, exposedMs: 0 });
  };
  add(Number.NEGATIVE_INFINITY, null);
  for (const change of [...screen].sort((a, b) => a.t - b.t)) add(change.t, change.slide);
  return shows.filter((show) => show.to > show.from);
}

/** Measure one song. Changes at or before `startMs` (default 0) are the screen the clip began with. */
export function measureSong(
  sung: readonly Passage[],
  screen: readonly ScreenChange[],
  options: Partial<Rules> & {
    /** The first slide was put up before the clip, by nobody who is being measured. */
    given?: boolean;
    startMs?: number;
  } = {},
): SongMeasure {
  const rules: Rules = { ...DEFAULT_RULES, ...options };
  const passages = [...sung].sort((a, b) => a.startMs - b.startMs);
  const shows = showsOf(screen);
  /** The passage is the one being sung from its first word to the next passage's. */
  const until = (at: number) => passages[at + 1]?.startMs ?? Number.POSITIVE_INFINITY;
  const nextOnSlide = (at: number) => passages.slice(at + 1).find((passage) => passage.slide !== null);
  const previousOnSlide = (at: number) => passages.slice(0, at).findLast((passage) => passage.slide !== null);

  for (const show of shows) {
    show.everRight = passages.some(
      (passage, at) =>
        passage.slide !== null &&
        passage.slide === show.slide &&
        show.from < until(at) &&
        show.to > passage.startMs - rules.aheadMs,
    );
  }

  const results: PassageResult[] = [];
  const losses: Loss[] = [];
  const time: SongMeasure['time'] = { sungMs: 0, rightMs: 0, lateMs: 0, earlyMs: 0, wrongMs: 0, blankMs: 0 };
  /** Until when the loss being followed lasts; marks missed before then belong to it. */
  let lostUntil = Number.NEGATIVE_INFINITY;

  passages.forEach((passage, at) => {
    if (passage.slide === null || passage.sure === false) {
      results.push({ passage, arrival: 'not_judged', leadMs: null });
      return;
    }
    const mark = passage.startMs + rules.graceMs;

    // When did its slide come up?
    const up = shows.find(
      (show) => show.slide === passage.slide && show.to > passage.startMs && show.from < until(at),
    );
    const onTime = up !== undefined && up.from <= mark;
    const leadMs = up && Number.isFinite(up.from) ? passage.startMs - up.from : null;
    const before = previousOnSlide(at);
    let arrival: Arrival;
    if (!up) arrival = 'never';
    else if (!onTime) arrival = 'late';
    else if (options.given && !before && up.from <= (options.startMs ?? 0)) arrival = 'given';
    // Up since the passage before was sung, and right for that one too.
    else if (before?.slide === passage.slide && up.from <= before.lastWordMs) arrival = 'held';
    else arrival = leadMs !== null && leadMs >= rules.aheadMs ? 'ahead' : 'in_time';
    results.push({
      passage,
      arrival,
      leadMs: arrival === 'never' || arrival === 'held' || arrival === 'given' ? null : leadMs,
    });

    // A missed mark, unless it is part of a loss already being followed.
    if (!onTime && passage.startMs >= lostUntil) {
      const found = rightAgain(passages, shows, mark, at, rules.aheadMs);
      const recoveredAt = found ?? Number.POSITIVE_INFINITY;
      const offSlide =
        passages[at - 1]?.slide === null ||
        passages.some(
          (other) => other.slide === null && other.startMs >= mark && other.startMs < recoveredAt,
        );
      losses.push({
        passage: at,
        markMs: mark,
        recoveryMs: found === null ? null : found - mark,
        offSlide,
      });
      lostUntil = recoveredAt;
    }

    // What was on screen from the mark to the last word?
    const next = nextOnSlide(at);
    const nextFrom = next ? next.startMs - rules.aheadMs : Number.POSITIVE_INFINITY;
    for (const show of shows) {
      const from = Math.max(show.from, mark);
      const to = Math.min(show.to, passage.lastWordMs);
      if (to <= from) continue;
      time.sungMs += to - from;
      if (show.slide === passage.slide) {
        time.rightMs += to - from;
        continue;
      }
      // The next slide is right too, from half a second before its first word.
      const allowed = next && show.slide === next.slide ? Math.max(0, to - Math.max(from, nextFrom)) : 0;
      time.rightMs += allowed;
      const off = to - from - allowed;
      if (off <= 0) continue;
      if (show.slide === null) time.blankMs += off;
      else if (!show.everRight) {
        time.wrongMs += off;
        show.exposedMs += off;
      } else if (next && show.slide === next.slide && show.to > nextFrom && show.from > passage.startMs)
        time.earlyMs += off;
      else time.lateMs += off;
    }
  });

  const off = passages.filter((passage) => passage.slide === null);
  return {
    passages: results,
    losses,
    wrong: shows
      .filter((show) => show.slide !== null && show.exposedMs > 0 && show.to - show.from >= rules.passingMs)
      .map((show) => ({ t: show.from, slide: show.slide!, exposedMs: show.exposedMs })),
    offSlide: {
      count: off.length,
      ms: off.reduce((sum, passage) => sum + passage.endMs - passage.startMs, 0),
      toTheEnd: passages.at(-1)?.slide === null,
    },
    time,
  };
}

/**
 * The first moment from `mark` on, in passage `from` or later, at which the screen shows what is being sung, before
 * the last word of the song. Null when there is none.
 */
function rightAgain(
  passages: readonly Passage[],
  shows: readonly Show[],
  mark: number,
  from: number,
  aheadMs: number,
): number | null {
  const songEnd = passages.reduce((max, passage) => Math.max(max, passage.lastWordMs), 0);
  for (let at = from; at < passages.length; at += 1) {
    const passage = passages[at]!;
    if (passage.slide === null) continue;
    const opens = Math.max(mark, at === from ? mark : passage.startMs - aheadMs);
    const closes = Math.min(passages[at + 1]?.startMs ?? Number.POSITIVE_INFINITY, songEnd);
    const show = shows.find(
      (candidate) =>
        candidate.slide === passage.slide && candidate.to > opens && Math.max(candidate.from, opens) < closes,
    );
    if (show) return Math.max(show.from, opens);
  }
  return null;
}

/** What the screen did during a stretch of words that are not on the slides, sung or spoken. */
export interface Unscripted {
  startMs: number;
  endMs: number;
  /** How many times the slide changed during it, for whatever reason. */
  changes: number;
  /**
   * How many of those were to a slide that had no business there: not the one being sung, nor, once that is over,
   * the one that is sung next. This is what the words led the screen into.
   */
  astray: number;
  /** Whether there was singing that is on a slide after it. */
  returns: boolean;
  /**
   * From when such singing goes on to the moment the right slide is up: 0 when it already was. Null when that
   * never came, or there was nothing to come back to.
   */
  backMs: number | null;
}

/** The last words of a stretch are heard a while after it is over, and may still move the screen. */
const HEARD_LATE_MS = 1000;

/**
 * Every stretch of singing that is on no slide, such as a stanza nobody put in. `measureSong` does not judge
 * these. What can be asked is whether the screen kept still, and how soon it was right once it could be.
 */
export function missingWords(
  sung: readonly Passage[],
  screen: readonly ScreenChange[],
  { aheadMs } = DEFAULT_RULES,
): Unscripted[] {
  const passages = [...sung].sort((a, b) => a.startMs - b.startMs);
  const stretches: { startMs: number; endMs: number; untilMs: number }[] = [];
  passages.forEach((passage, at) => {
    if (passage.slide !== null || passages[at - 1]?.slide === null) return;
    const after = passages.findIndex((other, place) => place > at && other.slide !== null);
    const { endMs } = passages.at(after < 0 ? -1 : after - 1)!;
    // The slide for what comes next may come up as early as it always may.
    const untilMs = after < 0 ? endMs : passages[after]!.startMs - aheadMs;
    stretches.push({ startMs: passage.startMs, endMs, untilMs });
  });
  return unscripted(passages, screen, stretches, aheadMs);
}

/** The same for speech, which may come before, between, over and after the singing. */
export function duringSpeech<T extends { startMs: number; endMs: number }>(
  sung: readonly Passage[],
  screen: readonly ScreenChange[],
  speech: readonly T[],
  { aheadMs } = DEFAULT_RULES,
): (T & Unscripted)[] {
  const passages = [...sung].sort((a, b) => a.startMs - b.startMs);
  const stretches = speech.map(({ startMs, endMs }) => ({ startMs, endMs, untilMs: endMs + HEARD_LATE_MS }));
  return unscripted(passages, screen, stretches, aheadMs).map((result, at) => ({
    ...speech[at]!,
    ...result,
  }));
}

function unscripted(
  passages: readonly Passage[],
  screen: readonly ScreenChange[],
  stretches: readonly { startMs: number; endMs: number; untilMs: number }[],
  aheadMs: number,
): Unscripted[] {
  const shows = showsOf(screen);
  const known = passages.filter((passage) => passage.slide !== null);
  const strayed = ({ from, slide }: Show) => {
    const now = known.findLast((passage) => passage.startMs <= from);
    const next = known.find((passage) => passage.startMs > from);
    const nextFrom = Math.min(
      now?.lastWordMs ?? Number.NEGATIVE_INFINITY,
      next ? next.startMs - aheadMs : Number.POSITIVE_INFINITY,
    );
    if (now?.slide === slide && from < now.lastWordMs) return false;
    return !(next?.slide === slide && from >= nextFrom);
  };
  return stretches.map(({ startMs, endMs, untilMs }) => {
    const changed = shows.filter((show) => show.from > startMs && show.from < untilMs);
    // Where the singing goes on: in the middle of a line that was spoken over, or with the next one.
    const on = passages.findIndex((passage) => passage.slide !== null && passage.lastWordMs > endMs);
    const onMs = Math.max(endMs, passages[on]?.startMs ?? 0);
    const right = on < 0 ? null : rightAgain(passages, shows, onMs, on, aheadMs);
    return {
      startMs,
      endMs,
      changes: changed.length,
      astray: changed.filter(strayed).length,
      returns: on >= 0,
      backMs: right === null ? null : right - onMs,
    };
  });
}

/** The measures over any number of songs. */
export interface Totals {
  songs: number;
  /** Marks that needed the slide to change, which is what the arrival counts are out of. */
  changes: number;
  ahead: number;
  inTime: number;
  late: number;
  never: number;
  /** First word minus arrival, over every slide that came up: positive is ahead. */
  medianLeadMs: number | null;
  /** Nine in ten slides had at least this much lead (negative: were at most this late). */
  worstTenthLeadMs: number | null;
  wrongSlides: number;
  losses: number;
  recovered: number;
  medianRecoveryMs: number | null;
  worstTenthRecoveryMs: number | null;
  /** Never recovered, though the words were on the slides. */
  neverRecovered: number;
  /** Never recovered, with singing that is on no slide just before or during the loss. */
  neverRecoveredOffSlide: number;
  offSlide: { count: number; ms: number; songsEndingSo: number };
  time: SongMeasure['time'];
  notJudged: number;
}

export function total(songs: readonly SongMeasure[]): Totals {
  const results = songs.flatMap((song) => song.passages);
  const count = (...arrivals: Arrival[]) =>
    results.filter((result) => arrivals.includes(result.arrival)).length;
  const leads = results.flatMap((result) => (result.leadMs === null ? [] : [result.leadMs]));
  const losses = songs.flatMap((song) => song.losses);
  const recoveries = losses.flatMap((loss) => (loss.recoveryMs === null ? [] : [loss.recoveryMs]));
  const lost = losses.filter((loss) => loss.recoveryMs === null);
  const sum = (pick: (song: SongMeasure) => number) => songs.reduce((all, song) => all + pick(song), 0);
  return {
    songs: songs.length,
    changes: count('ahead', 'in_time', 'late', 'never'),
    ahead: count('ahead'),
    inTime: count('in_time'),
    late: count('late'),
    never: count('never'),
    medianLeadMs: percentile(leads, 0.5),
    worstTenthLeadMs: percentile(leads, 0.1),
    wrongSlides: sum((song) => song.wrong.length),
    losses: losses.length,
    recovered: recoveries.length,
    medianRecoveryMs: percentile(recoveries, 0.5),
    worstTenthRecoveryMs: percentile(recoveries, 0.9),
    neverRecovered: lost.filter((loss) => !loss.offSlide).length,
    neverRecoveredOffSlide: lost.filter((loss) => loss.offSlide).length,
    offSlide: {
      count: sum((song) => song.offSlide.count),
      ms: sum((song) => song.offSlide.ms),
      songsEndingSo: songs.filter((song) => song.offSlide.toTheEnd).length,
    },
    time: {
      sungMs: sum((song) => song.time.sungMs),
      rightMs: sum((song) => song.time.rightMs),
      lateMs: sum((song) => song.time.lateMs),
      earlyMs: sum((song) => song.time.earlyMs),
      wrongMs: sum((song) => song.time.wrongMs),
      blankMs: sum((song) => song.time.blankMs),
    },
    notJudged: count('not_judged') - sum((song) => song.offSlide.count),
  };
}

/** A pause this short leaves no time to hear that a slide is over and still be on time with the next. */
export const SHORT_PAUSE_MS = 800;

/**
 * The arrivals after a short pause: less than `underMs` between the end of the slide before's last word and the
 * first word of this one. Only where both are slides and the timing of both can be trusted.
 */
export function shortPauses(
  songs: readonly SongMeasure[],
  underMs = SHORT_PAUSE_MS,
): { changes: number; late: number; never: number } {
  const after = songs.flatMap((song) =>
    song.passages.filter((result, at) => {
      const before = song.passages[at - 1]?.passage;
      if (!before || before.slide === null || before.sure === false) return false;
      return result.passage.startMs - before.endMs < underMs;
    }),
  );
  const count = (...arrivals: Arrival[]) =>
    after.filter((result) => arrivals.includes(result.arrival)).length;
  return {
    changes: count('ahead', 'in_time', 'late', 'never'),
    late: count('late'),
    never: count('never'),
  };
}

/** The value a share `q` of the list is at or below, by nearest rank. */
export function percentile(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))] ?? null;
}
