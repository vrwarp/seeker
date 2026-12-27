/**
 * `seeker golden`: measure the operators, and Seeker, on the songs that `seeker-golden ingest` extracted.
 *
 *   seeker golden list                                what there is and whether it can be trusted
 *   seeker golden mark SONG                           mark by hand when each slide's words begin
 *   seeker golden review SONG                         answer by ear only for the lines the machine is unsure of
 *   seeker golden check                               the machine's timing against the marks
 *   seeker golden replay --set tuning --ears perfect  Seeker follows the songs; see src/golden/replay.ts
 *   seeker golden score --set golden [RUN ...]        the operators and those runs, side by side
 *   seeker golden compare --ears perfect,RUN          followers and timekeepers against each other, in one table
 */

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildBrainFactory, buildFollowing, enginePolicy } from '../app/build.ts';
import type { Io } from '../cli.ts';
import { FOLLOWERS, loadConfig, type SeekerConfig, TIMEKEEPERS } from '../config/config.ts';
import { type Case, type Combination, compare } from '../golden/compare.ts';
import { type CaseName, CASES, type Damage, type HeardStep } from '../golden/damage.ts';
import {
  type GoldenSong,
  itemOf,
  loadSongs,
  madeOn,
  operatorScreen,
  pairUp,
  type SetName,
  sharedSongs,
  truthOf,
  unsure,
  usable,
} from '../golden/dataset.ts';
import { startChecking } from '../golden/checking.ts';
import { startMarking } from '../golden/marking.ts';
import { measureSong, percentile, SHORT_PAUSE_MS, type SongMeasure, total } from '../golden/measure.ts';
import {
  heardSteps,
  PERFECT_DELAY_MS,
  perfectSteps,
  replayLive,
  replayScripted,
  screenOf,
} from '../golden/replay.ts';
import { formatComparison, formatMissingWords, formatSpeech, formatTotals } from '../golden/report.ts';
import { JournalWriter, readJournal } from '../journal/journal.ts';

/** What Duplex 1 costs while it is connected (docs/research/gemini-live-duplex-1.md). */
const USD_PER_MINUTE = 0.09;

const OPTIONS = {
  data: { type: 'string', default: 'golden-data' },
  set: { type: 'string' },
  song: { type: 'string' },
  ears: { type: 'string' },
  name: { type: 'string' },
  config: { type: 'string', short: 'c' },
  budget: { type: 'string' },
  arrangement: { type: 'boolean' },
  all: { type: 'boolean' },
  json: { type: 'boolean' },
  port: { type: 'string', default: '8485' },
  follower: { type: 'string' },
  timekeeper: { type: 'string' },
  case: { type: 'string' },
  drop: { type: 'string' },
  garble: { type: 'string' },
  extra: { type: 'string' },
  delay: { type: 'string' },
  jitter: { type: 'string' },
  'plan-mistakes': { type: 'string' },
  'lyric-mistakes': { type: 'string' },
  'missing-sections': { type: 'string' },
  'opening-prayer': { type: 'string' },
  'closing-prayer': { type: 'string' },
  encouragement: { type: 'string' },
  seeds: { type: 'string' },
} as const;

export async function goldenCommand(argv: readonly string[], io: Io): Promise<number> {
  const [what, ...rest] = argv;
  const { values, positionals } = parseArgs({ args: [...rest], allowPositionals: true, options: OPTIONS });
  const root = values.data;
  const set = values.set as SetName | undefined;
  if (set !== undefined && set !== 'golden' && set !== 'tuning') {
    io.err('seeker golden: --set is golden or tuning.');
    return 2;
  }
  const only = { ...(set ? { set } : {}), ...(values.song ? { song: values.song } : {}) };

  switch (what) {
    case 'list': {
      const songs = await loadSongs(root, only);
      for (const song of songs) {
        const doubts = song.standing === 'doubtful' ? `: ${song.doubts.join('; ')}` : '';
        io.out(`${song.set}  ${song.service}/${song.id}  ${song.standing}${doubts}`);
      }
      const good = songs.filter(usable).length;
      io.out(
        `${songs.length} songs, ${good} of them usable, ${songs.filter((s) => s.marks).length} marked by hand`,
      );
      for (const { golden, tuning } of sharedSongs(songs))
        io.err(
          `In both sets: ${golden.service}/${golden.id} and ${tuning.service}/${tuning.id}. Tuning on one flatters the other.`,
        );
      return 0;
    }
    case 'mark':
    case 'review': {
      const [wanted] = positionals;
      const songs = wanted ? await loadSongs(root, { ...only, song: wanted }) : [];
      if (songs.length !== 1) {
        io.err(
          wanted
            ? `seeker golden ${what}: "${wanted}" fits ${songs.length} songs; it must fit one. See seeker golden list.`
            : `seeker golden ${what}: name a song, or enough of its name.`,
        );
        return 2;
      }
      const song = songs[0]!;
      if (what === 'review' && song.marks?.length) {
        io.err(`seeker golden review: ${song.title} is marked by hand, and is measured by those marks.`);
        return 2;
      }
      if (what === 'review' && !song.sung.some(unsure)) {
        io.err(`seeker golden review: the machine is unsure of nothing in ${song.title}.`);
        return 2;
      }
      const start = what === 'mark' ? startMarking : startChecking;
      const server = await start(song, Number(values.port));
      io.out(
        `${what === 'mark' ? 'Marking' : 'Checking'} ${song.title}: open ${server.url} (Ctrl+C when done)`,
      );
      await new Promise<void>((resolve) => process.once('SIGINT', () => resolve()));
      await server.close();
      return 0;
    }
    case 'check':
      return check(await loadSongs(root, only), io);
    case 'replay':
      return replay(root, await loadSongs(root, only), values, io);
    case 'score':
      return score(root, await loadSongs(root, only), positionals, values, io);
    case 'compare':
      // What is tried out here is tried on the tuning set. The golden one is for measuring, and has to be named.
      return comparison(root, await loadSongs(root, { ...only, set: set ?? 'tuning' }), values, io);
    default:
      io.err('seeker golden: say list, mark, review, check, replay, score or compare. See golden/README.md.');
      return 2;
  }
}

/** The machine's timing against the hand's. */
function check(songs: readonly GoldenSong[], io: Io): number {
  const marked = songs.filter((song) => song.marks?.length);
  if (marked.length === 0) {
    io.err('seeker golden check: no song has been marked by hand yet. Start with seeker golden mark SONG.');
    return 2;
  }
  const all: number[] = [];
  let marks = 0;
  let extra = 0;
  for (const song of marked) {
    const pairs = pairUp(song.marks!, song.sung);
    const slides = pairs.filter((pair) => pair.mark.slide !== null);
    const off = slides.map((pair) => pair.passage.startMs - pair.mark.t);
    all.push(...off);
    marks += song.marks!.length;
    extra += song.sung.length - pairs.length;
    io.out(
      `${song.service}/${song.id}: ${pairs.length} of ${song.marks!.length} marks found by the machine, ` +
        `${song.sung.length - pairs.length} it made up; ${timing(off)}`,
    );
  }
  const within = (ms: number) => all.filter((off) => Math.abs(off) <= ms).length / Math.max(1, all.length);
  io.out(`All ${marks} marks, ${extra} made up: ${timing(all)}`);
  io.out(
    `Within a quarter of a second: ${Math.round(100 * within(250))}%. Within half a second: ${Math.round(100 * within(500))}%.`,
  );
  return 0;
}

function timing(off: readonly number[]): string {
  const middle = percentile(off, 0.5);
  if (middle === null) return 'nothing to time';
  const worst = percentile(off.map(Math.abs), 0.9)!;
  return `the machine is ${Math.abs(middle)} ms ${middle < 0 ? 'early' : 'late'} at the median, nine in ten within ${worst} ms`;
}

type Values = {
  ears?: string | undefined;
  name?: string | undefined;
  config?: string | undefined;
  budget?: string | undefined;
  arrangement?: boolean | undefined;
  all?: boolean | undefined;
  json?: boolean | undefined;
  set?: string | undefined;
  follower?: string | undefined;
  timekeeper?: string | undefined;
  case?: string | undefined;
  drop?: string | undefined;
  garble?: string | undefined;
  extra?: string | undefined;
  delay?: string | undefined;
  jitter?: string | undefined;
  'plan-mistakes'?: string | undefined;
  'lyric-mistakes'?: string | undefined;
  'missing-sections'?: string | undefined;
  'opening-prayer'?: string | undefined;
  'closing-prayer'?: string | undefined;
  encouragement?: string | undefined;
  seeds?: string | undefined;
};

async function replay(root: string, found: readonly GoldenSong[], values: Values, io: Io): Promise<number> {
  const songs = found.filter((song) => values.all || usable(song));
  const { ears, name = ears } = values;
  if (!ears || !name) {
    io.err('seeker golden replay: say --ears perfect, --ears live, or the name of an earlier run.');
    return 2;
  }
  if (!/^[\w.-]+$/.test(name) || /^\.+$/.test(name)) {
    io.err('seeker golden replay: --name is letters, digits, dots and dashes.');
    return 2;
  }
  if (name === ears && ears !== 'perfect' && ears !== 'live') {
    io.err(
      'seeker golden replay: give the new run a --name of its own, so that the one it hears from is kept.',
    );
    return 2;
  }
  if (songs.length === 0) {
    io.err('seeker golden replay: no usable songs there. See seeker golden list.');
    return 2;
  }
  const live = ears === 'live';
  // Which brain it is decides whether it costs anything. The cost is told before a key is asked for.
  const brain = live ? await brainKind(values.config) : null;
  if (brain === 'scripted') {
    io.err('seeker golden replay: --ears live needs a configuration whose brain listens.');
    return 2;
  }
  const billed = live && brain !== 'ears';
  const minutes = songs.reduce((sum, song) => sum + song.clip.endMs - song.clip.startMs, 0) / 60_000;
  const budget = Number(values.budget ?? Number.NaN);
  if (billed && !(budget > 0)) {
    io.err(
      `seeker golden replay: ${songs.length} songs are ${minutes.toFixed(0)} minutes of listening, about ` +
        `$${(minutes * USD_PER_MINUTE).toFixed(2)}, in real time. Add --budget DOLLARS to go ahead; no song is ` +
        'started that would pass it.',
    );
    return 2;
  }
  const config = await settings(values.config, live);
  const createBrain = live && config ? await buildBrainFactory(config.brain, { wire: false }) : null;
  const policy = config ? enginePolicy(config.engine) : {};
  const parts = config ? buildFollowing(config) : {};

  let spent = 0;
  let done = 0;
  for (const song of songs) {
    const lengthMs = song.clip.endMs - song.clip.startMs;
    const cost = billed ? (lengthMs / 60_000) * USD_PER_MINUTE : 0;
    if (billed && spent + cost > budget) {
      io.err(`Stopped before ${song.id}: it would pass the budget. Spent about $${spent.toFixed(2)}.`);
      break;
    }
    let steps: HeardStep[] = [];
    if (ears === 'perfect') steps = perfectSteps(song);
    else if (!live) {
      const earlier = await journalOf(root, ears, song);
      if (earlier.length === 0) {
        io.err(`${song.service}/${song.id}: run "${ears}" did not hear it; left out.`);
        continue;
      }
      steps = heardSteps(earlier);
    }
    const path = journalPath(root, name, song);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, ''); // a journal is appended to; this run starts its own
    const journal = await JournalWriter.open(path);
    const options = {
      item: itemOf(song, { arrangement: values.arrangement ?? false }),
      policy,
      onEvent: journal.write,
      ...parts,
    };
    try {
      if (createBrain) {
        const { costUsd, errors } = await replayLive(join(song.dir, 'audio.wav'), createBrain, options);
        spent += Math.max(cost, costUsd);
        if (errors.length > 0) throw new Error(errors.join('; '));
      } else {
        const delay = ears === 'perfect' ? { delayMs: PERFECT_DELAY_MS } : {};
        await replayScripted(steps, lengthMs, { ...options, ...delay });
      }
    } catch (error) {
      // Half a song heard would be measured as Seeker being lost, which it was not.
      await journal.close();
      await writeFile(path, '');
      io.err(`${song.service}/${song.id}: ${(error as Error).message}`);
      if (live) return 1;
      continue;
    }
    await journal.close();
    await writeFile(join(path, '..', 'made-on.json'), JSON.stringify(madeOn(song)));
    done += 1;
    if (live)
      io.out(`${song.service}/${song.id}: heard${billed ? `, about $${spent.toFixed(2)} so far` : ''}`);
  }
  await writeFile(
    join(root, 'runs', name, 'run.json'),
    `${JSON.stringify({ ears, at: new Date().toISOString(), arrangement: values.arrangement ?? false, brain: live ? modelOf(config) : null, follower: config?.follower ?? FOLLOWERS[0], timekeeper: config?.timekeeper ?? TIMEKEEPERS[0], engine: config?.engine ?? 'defaults' }, null, 2)}\n`,
  );
  io.out(`${done} of ${songs.length} songs replayed as "${name}". Measure it: seeker golden score ${name}`);
  return done > 0 ? 0 : 1;
}

const modelOf = (config: SeekerConfig | null) =>
  config?.brain.kind === 'duplex1'
    ? { model: config.brain.model, profile: config.brain.profile }
    : config?.brain.kind === 'ears'
      ? { model: 'ears' }
      : null;

/** The environment, for looking at a configuration whose keys are not used. */
const anyKeys = () => new Proxy(process.env, { get: (all, name) => Reflect.get(all, name) || 'unused' });

/** The configuration, when one is named or needed. Replays that hear nothing do not need its keys set. */
async function settings(path: string | undefined, live: boolean): Promise<SeekerConfig | null> {
  if (!path && !live) return null;
  return loadConfig(path ?? 'seeker.config.yaml', live ? process.env : anyKeys());
}

/** What would listen. Null when the configuration cannot be read, which is said once it is needed. */
async function brainKind(path: string | undefined): Promise<SeekerConfig['brain']['kind'] | null> {
  const config = await loadConfig(path ?? 'seeker.config.yaml', anyKeys()).catch(() => null);
  return config?.brain.kind ?? null;
}

const journalPath = (root: string, run: string, song: GoldenSong) =>
  join(root, 'runs', run, song.service, song.id, 'events.jsonl');

/** A run's journal of a song, unless there is none or it was made before the song was extracted anew. */
async function journalOf(root: string, run: string, song: GoldenSong) {
  const path = journalPath(root, run, song);
  const on = await readFile(join(path, '..', 'made-on.json'), 'utf8').catch(() => null);
  return on === JSON.stringify(madeOn(song)) ? readJournal(path).catch(() => []) : [];
}

/** What to say when there is no run of that name; null when there is one. */
async function noSuchRun(root: string, run: string): Promise<string | null> {
  if (await readFile(join(root, 'runs', run, 'run.json')).catch(() => null)) return null;
  const known = await readdir(join(root, 'runs')).catch(() => []);
  return `there is no run "${run}". There is ${known.join(', ') || 'none yet'}.`;
}

/** Every combination of the ears, followers and timekeepers named, over the same songs. Saves nothing. */
async function comparison(
  root: string,
  found: readonly GoldenSong[],
  values: Values,
  io: Io,
): Promise<number> {
  const refuse = (why: string) => {
    io.err(`seeker golden compare: ${why}`);
    return 2;
  };
  const config = await settings(values.config, false);
  const arrangement = values.arrangement ?? false;
  const ears = listed(values.ears ?? 'perfect');
  let parts: ReturnType<typeof partsOf>;
  let cases: Case[];
  try {
    parts = partsOf(values, config);
    cases = casesOf(values);
  } catch (error) {
    return refuse((error as Error).message);
  }
  if (!arrangement && cases.some((one) => one.damage.planMistakes))
    return refuse('mistakes in the planned order need one to be given: add --arrangement.');

  let songs = found.filter((song) => values.all || usable(song));
  const heard = new Map<string, Map<GoldenSong, HeardStep[]>>();
  for (const name of ears) {
    if (name === 'perfect') {
      heard.set(name, new Map(songs.map((song) => [song, perfectSteps(song)])));
      continue;
    }
    // Also for `live`: here that can only be a run that was saved under that name.
    const missing = await noSuchRun(root, name);
    if (missing)
      return refuse(
        `${missing} The ears are "perfect" or a run made with seeker golden replay: this command never listens to a model.`,
      );
    const heardBy = new Map<GoldenSong, HeardStep[]>();
    for (const song of songs) {
      const events = await journalOf(root, name, song);
      if (events.length > 0) heardBy.set(song, heardSteps(events));
      else io.err(`${song.service}/${song.id}: run "${name}" did not hear it; left out of every line.`);
    }
    heard.set(name, heardBy);
  }
  // The lines only compare when they are about the same songs.
  songs = songs.filter((song) => ears.every((name) => heard.get(name)!.has(song)));
  if (songs.length === 0) return refuse('no usable songs to compare on. See seeker golden list.');

  const combinations = ears.flatMap((name) =>
    parts.map(
      (pair): Combination => ({
        ...pair,
        ears: name,
        parts: buildFollowing(pair),
        heard: (song) => heard.get(name)!.get(song)!,
        ...(name === 'perfect' ? { delayMs: PERFECT_DELAY_MS } : {}),
      }),
    ),
  );
  const policy = config ? enginePolicy(config.engine) : {};
  const rows = await compare(songs, cases, combinations, { arrangement, policy });
  if (values.json) {
    io.out(JSON.stringify({ songs: songs.length, arrangement, cases, rows }, null, 2));
    return 0;
  }
  io.out(formatComparison(rows));
  for (const table of [formatMissingWords(rows), formatSpeech(rows)]) if (table) io.out(`\n${table}`);
  io.out('');
  io.out(
    `${songs.length} songs, ${arrangement ? 'given the order they were sung in' : 'without a planned order'}. ` +
      `Short pauses: under ${SHORT_PAUSE_MS / 1000} s from the last word of a slide to the first of the next.`,
  );
  for (const { name, damage, times } of cases)
    if (damaged(damage)) io.out(`${name}: ${describeDamage(damage)}. Every song ${times} times.`);
  const off = rows.reduce((sum, row) => sum + row.totals.neverRecoveredOffSlide, 0);
  if (off > 0) io.out(`Not under "never recovered": ${off} losses that words on no slide had a part in.`);
  return 0;
}

const listed = (names: string) => [
  ...new Set(
    names
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean),
  ),
];

/** The names in a list off the command line, or an error that says which there are. */
function named<T extends string>(what: string, given: string, known: readonly T[]): T[] {
  return listed(given).map((name) => {
    const found = known.find((candidate) => candidate === name);
    if (!found) throw new Error(`there is no ${what} "${name}"; there is ${known.join(', ')}.`);
    return found;
  });
}

/** Every follower asked for with every timekeeper asked for. */
function partsOf(values: Values, config: SeekerConfig | null) {
  const followers = named('follower', values.follower ?? config?.follower ?? FOLLOWERS[0], FOLLOWERS);
  const timekeepers = named(
    'timekeeper',
    values.timekeeper ?? config?.timekeeper ?? TIMEKEEPERS[0],
    TIMEKEEPERS,
  );
  return followers.flatMap((follower) => timekeepers.map((timekeeper) => ({ follower, timekeeper })));
}

/** The cases named, each with whatever other mistakes were asked for on top of it. */
function casesOf(values: Values): Case[] {
  const percent = (option: 'drop' | 'garble' | 'extra' | 'lyric-mistakes' | 'encouragement') =>
    amount(option, values[option], { most: 100 }) / 100;
  const asked: Damage = {
    drop: percent('drop'),
    garble: percent('garble'),
    extra: percent('extra'),
    delayMs: amount('delay', values.delay),
    jitterMs: amount('jitter', values.jitter),
    planMistakes: amount('plan-mistakes', values['plan-mistakes'], { whole: true }),
    lyrics: percent('lyric-mistakes'),
    missingSections: amount('missing-sections', values['missing-sections'], { whole: true }),
    openingPrayerMs: 1000 * amount('opening-prayer', values['opening-prayer']),
    closingPrayerMs: 1000 * amount('closing-prayer', values['closing-prayer']),
    encouragement: percent('encouragement'),
  };
  const more = Object.fromEntries(Object.entries(asked).filter(([, much]) => much > 0));
  // One singing says little about mistakes made at random; without any, every singing is the same.
  const times = amount('seeds', values.seeds ?? '4', { least: 1, whole: true });
  return named('case', values.case ?? 'clean', Object.keys(CASES) as CaseName[]).map((name) => {
    const damage: Damage = { ...CASES[name], ...more };
    const label = name === 'clean' && damaged(damage) ? 'as asked' : name;
    return { name: label, damage, times: damaged(damage) ? times : 1 };
  });
}

/** A number off the command line, 0 when it was not given, or an error that says what was wrong with it. */
function amount(
  option: string,
  given: string | undefined,
  { least = 0, most = Number.MAX_SAFE_INTEGER, whole = false } = {},
): number {
  if (given === undefined) return 0;
  const number = given.trim() === '' ? Number.NaN : Number(given);
  if (!(number >= least && number <= most) || (whole && !Number.isInteger(number)))
    throw new Error(
      `--${option} is a ${whole ? 'whole ' : ''}number ${most < Number.MAX_SAFE_INTEGER ? `from ${least} to ${most}` : `of ${least} or more`}, not "${given}".`,
    );
  return number;
}

const damaged = (damage: Damage) => Object.values(damage).some((much) => much > 0);

function describeDamage(damage: Damage): string {
  const { drop, garble, extra, delayMs, jitterMs, planMistakes, lyrics, missingSections } = damage;
  const { openingPrayerMs, closingPrayerMs, encouragement } = damage;
  const percent = (share: number) => `${Number((100 * share).toFixed(1))}%`;
  const parts = [
    ...(drop ? [`${percent(drop)} of words dropped`] : []),
    ...(garble ? [`${percent(garble)} of words garbled`] : []),
    ...(extra ? [`${percent(extra)} more words that nobody sang`] : []),
    ...(delayMs ? [`every word ${delayMs} ms later`] : []),
    ...(jitterMs ? [`each up to ${jitterMs} ms early or late`] : []),
    ...(planMistakes ? [`mistakes in the planned order: ${planMistakes}`] : []),
    ...(lyrics ? [`${percent(lyrics)} of the words on the slides not quite what is sung`] : []),
    ...(missingSections ? [`sections sung that are on no slide: ${missingSections}`] : []),
    ...(openingPrayerMs ? [`${openingPrayerMs / 1000} s of prayer before the first line`] : []),
    ...(closingPrayerMs ? [`${closingPrayerMs / 1000} s of prayer after the last line`] : []),
    ...(encouragement ? [`words called out at ${percent(encouragement)} of the slides`] : []),
  ];
  return parts.join(', ');
}

async function score(
  root: string,
  found: readonly GoldenSong[],
  runs: readonly string[],
  values: Values,
  io: Io,
): Promise<number> {
  let songs = found.filter((song) => values.all || usable(song));
  const left = found.length - songs.length;
  const journals = new Map<string, Map<GoldenSong, Awaited<ReturnType<typeof readJournal>>>>();
  for (const run of runs) {
    const missing = await noSuchRun(root, run);
    if (missing) {
      io.err(`seeker golden score: ${missing}`);
      return 2;
    }
    const heard = new Map<GoldenSong, Awaited<ReturnType<typeof readJournal>>>();
    for (const song of songs) {
      const events = await journalOf(root, run, song);
      if (events.length > 0) heard.set(song, events);
    }
    journals.set(run, heard);
  }
  // The columns only compare when they are about the same songs.
  const before = songs.length;
  songs = songs.filter((song) => runs.every((run) => journals.get(run)!.has(song)));
  if (songs.length === 0) {
    io.err('seeker golden score: no usable songs to measure. See seeker golden list.');
    return 2;
  }
  const columns: { name: string; songs: SongMeasure[] }[] = [
    { name: 'operator', songs: songs.map((song) => measureSong(truthOf(song), operatorScreen(song))) },
    ...runs.map((run) => ({
      name: run,
      songs: songs.map((song) =>
        measureSong(truthOf(song), screenOf(journals.get(run)!.get(song)!), { given: true }),
      ),
    })),
  ];
  const totals = columns.map((column) => ({ name: column.name, totals: total(column.songs) }));
  if (values.json) {
    const each = songs.map((song, at) => ({
      song: `${song.service}/${song.id}`,
      standing: song.standing,
      measures: Object.fromEntries(columns.map((column) => [column.name, column.songs[at]])),
    }));
    io.out(JSON.stringify({ totals, songs: each }, null, 2));
    return 0;
  }
  io.out(formatTotals(totals));
  const { offSlide, notJudged } = totals[0]!.totals;
  io.out('');
  io.out(
    `Singing on no slide: ${offSlide.count} stretches, ${(offSlide.ms / 1000).toFixed(0)} s; ${offSlide.songsEndingSo} songs ended that way.`,
  );
  if (notJudged > 0) io.out(`Not judged: ${notJudged} passages whose timing is uncertain.`);
  const byHand = songs.filter((song) => song.standing === 'by_hand').length;
  const partly = songs.filter((song) => song.standing === 'partly_checked').length;
  io.out(
    `Truth: ${byHand} songs marked by hand, ${songs.length - byHand} timed by machine${partly > 0 ? ` (${partly} of them partly checked)` : ''}.` +
      (left > 0 ? ` Left out until somebody looks at them: ${left} (seeker golden list).` : '') +
      (before > songs.length ? ` Not in every run: ${before - songs.length}.` : ''),
  );
  return 0;
}
