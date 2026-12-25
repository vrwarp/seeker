/**
 * `seeker golden`: measure the operators, and Seeker, on the songs that `seeker-golden ingest` extracted.
 *
 *   seeker golden list                                what there is and whether it can be trusted
 *   seeker golden mark SONG                           mark by hand when each slide's words begin
 *   seeker golden check                               the machine's timing against the marks
 *   seeker golden replay --set tuning --ears perfect  Seeker follows the songs; see src/golden/replay.ts
 *   seeker golden score --set golden [RUN ...]        the operators and those runs, side by side
 */

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildBrainFactory, enginePolicy } from '../app/build.ts';
import type { ScriptStep } from '../brain/scripted.ts';
import type { Io } from '../cli.ts';
import { loadConfig, type SeekerConfig } from '../config/config.ts';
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
  usable,
} from '../golden/dataset.ts';
import { startMarking } from '../golden/marking.ts';
import { measureSong, percentile, type SongMeasure, total } from '../golden/measure.ts';
import { heardSteps, perfectSteps, replayLive, replayScripted, screenOf } from '../golden/replay.ts';
import { formatTotals } from '../golden/report.ts';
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
    case 'mark': {
      const [wanted] = positionals;
      const songs = wanted ? await loadSongs(root, { ...only, song: wanted }) : [];
      if (songs.length !== 1) {
        io.err(
          wanted
            ? `seeker golden mark: "${wanted}" fits ${songs.length} songs; it must fit one. See seeker golden list.`
            : 'seeker golden mark: name a song, or enough of its name.',
        );
        return 2;
      }
      const server = await startMarking(songs[0]!, Number(values.port));
      io.out(`Marking ${songs[0]!.title}: open ${server.url} (Ctrl+C when done)`);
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
    default:
      io.err('seeker golden: say list, mark, check, replay or score. See golden/README.md.');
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
  const minutes = songs.reduce((sum, song) => sum + song.clip.endMs - song.clip.startMs, 0) / 60_000;
  const budget = Number(values.budget ?? Number.NaN);
  if (live && !(budget > 0)) {
    io.err(
      `seeker golden replay: ${songs.length} songs are ${minutes.toFixed(0)} minutes of listening, about ` +
        `$${(minutes * USD_PER_MINUTE).toFixed(2)}, in real time. Add --budget DOLLARS to go ahead; no song is ` +
        'started that would pass it.',
    );
    return 2;
  }
  const config = await settings(values.config, live);
  if (live && config?.brain.kind !== 'duplex1') {
    io.err('seeker golden replay: --ears live needs a configuration whose brain is a model.');
    return 2;
  }
  const createBrain = live && config ? await buildBrainFactory(config.brain, { wire: false }) : null;
  const policy = config ? enginePolicy(config.engine) : {};

  let spent = 0;
  let done = 0;
  for (const song of songs) {
    const lengthMs = song.clip.endMs - song.clip.startMs;
    const cost = (lengthMs / 60_000) * USD_PER_MINUTE;
    if (live && spent + cost > budget) {
      io.err(`Stopped before ${song.id}: it would pass the budget. Spent about $${spent.toFixed(2)}.`);
      break;
    }
    let steps: ScriptStep[] = [];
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
    };
    try {
      if (createBrain) {
        const { costUsd, errors } = await replayLive(join(song.dir, 'audio.wav'), createBrain, options);
        spent += Math.max(cost, costUsd);
        if (errors.length > 0) throw new Error(errors.join('; '));
      } else await replayScripted(steps, lengthMs, options);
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
    if (live) io.out(`${song.service}/${song.id}: heard, about $${spent.toFixed(2)} so far`);
  }
  await writeFile(
    join(root, 'runs', name, 'run.json'),
    `${JSON.stringify({ ears, at: new Date().toISOString(), arrangement: values.arrangement ?? false, brain: live ? modelOf(config) : null, engine: config?.engine ?? 'defaults' }, null, 2)}\n`,
  );
  io.out(`${done} of ${songs.length} songs replayed as "${name}". Measure it: seeker golden score ${name}`);
  return done > 0 ? 0 : 1;
}

const modelOf = (config: SeekerConfig | null) =>
  config?.brain.kind === 'duplex1' ? { model: config.brain.model, profile: config.brain.profile } : null;

/** The configuration, when one is named or needed. Replays that cost nothing do not need its keys set. */
async function settings(path: string | undefined, live: boolean): Promise<SeekerConfig | null> {
  if (!path && !live) return null;
  const env = live
    ? process.env
    : new Proxy(process.env, { get: (all, name) => Reflect.get(all, name) || 'unused' });
  return loadConfig(path ?? 'seeker.config.yaml', env);
}

const journalPath = (root: string, run: string, song: GoldenSong) =>
  join(root, 'runs', run, song.service, song.id, 'events.jsonl');

/** A run's journal of a song, unless there is none or it was made before the song was extracted anew. */
async function journalOf(root: string, run: string, song: GoldenSong) {
  const path = journalPath(root, run, song);
  const on = await readFile(join(path, '..', 'made-on.json'), 'utf8').catch(() => null);
  return on === JSON.stringify(madeOn(song)) ? readJournal(path).catch(() => []) : [];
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
    if (!(await readFile(join(root, 'runs', run, 'run.json')).catch(() => null))) {
      const known = await readdir(join(root, 'runs')).catch(() => []);
      io.err(`seeker golden score: there is no run "${run}". There is ${known.join(', ') || 'none yet'}.`);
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
  io.out(
    `Truth: ${byHand} songs marked by hand, ${songs.length - byHand} timed by machine.` +
      (left > 0 ? ` Left out until somebody looks at them: ${left} (seeker golden list).` : '') +
      (before > songs.length ? ` Not in every run: ${before - songs.length}.` : ''),
  );
  return 0;
}
