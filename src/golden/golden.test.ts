import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { goldenCommand } from '../commands/golden.ts';
import { readJournal } from '../journal/journal.ts';
import { itemOf, loadSongs, pairUp, type SungPassage, truthOf } from './dataset.ts';
import { startChecking } from './checking.ts';
import { startMarking } from './marking.ts';
import { heardSteps, screenOf } from './replay.ts';

const SLIDES = [
  { index: 0, section: 'Part 1', text: 'Amazing grace how sweet the sound\nThat saved a wretch like me' },
  { index: 1, section: 'Part 1', text: 'I once was lost but now am found\nWas blind but now I see' },
  {
    index: 2,
    section: 'Part 2',
    text: 'Twas grace that taught my heart to fear\nAnd grace my fears relieved',
  },
];

/** A slide's words, half a second each, from `startMs`. */
function sing(slide: number, startMs: number): SungPassage {
  const words = SLIDES[slide]!.text.split(/\s+/).map((text, at) => {
    const t = startMs + 500 * at;
    return { t, end: t + 400, text };
  });
  return { slide, startMs, lastWordMs: words.at(-1)!.t, endMs: words.at(-1)!.end, sure: true, words };
}

let root: string;
const lines: string[] = [];
const errors: string[] = [];
const io = { out: (line: string) => lines.push(line), err: (line: string) => errors.push(line) };
const run = (...argv: string[]) => goldenCommand([...argv, '--data', root], io);

async function addSong(service: string, set: string, extra: Record<string, unknown> = {}): Promise<string> {
  const dir = join(root, service, 'grace');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(root, service, 'service.json'),
    JSON.stringify({ version: 1, id: service, set, songs: ['grace'] }),
  );
  const song = {
    version: 1,
    id: 'grace',
    title: 'Amazing Grace',
    clip: { startMs: 60_000, endMs: 90_000 },
    slides: SLIDES,
    operator: [
      { t: 1000, slide: 0 },
      { t: 9800, slide: 1 },
      { t: 15_800, slide: 2 },
      { t: 28_000, slide: null },
    ],
    sung: [sing(0, 2000), sing(1, 9000), sing(2, 16_000)],
    doubts: [],
    ...extra,
  };
  await writeFile(join(dir, 'song.json'), JSON.stringify(song));
  return dir;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'golden-'));
  lines.length = errors.length = 0;
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('the sets', () => {
  it('keeps a doubtful song out until somebody has looked at it', async () => {
    const dir = await addSong('one', 'golden', { doubts: ['4 of 5 slides shown were never heard'] });
    expect(await run('score')).toBe(2);
    await writeFile(join(dir, 'review.json'), JSON.stringify({ verdict: 'accepted' }));
    expect(await run('score')).toBe(0);
    await writeFile(join(dir, 'review.json'), JSON.stringify({ verdict: 'rejected', note: 'a duet' }));
    expect(await run('score')).toBe(2);
  });

  it('says when a song is in both', async () => {
    await addSong('one', 'golden');
    await addSong('two', 'tuning');
    await run('list');
    expect(errors.join()).toContain('In both sets: one/grace and two/grace');
  });

  it('names the file that cannot be used', async () => {
    await addSong('one', 'golden', { slides: [] });
    await expect(loadSongs(root)).rejects.toThrow(/song\.json cannot be used/);
  });
});

describe('marks made by hand', () => {
  it('pairs each with the nearest passage of the same slide, once', () => {
    const sung = [sing(0, 2000), sing(1, 9000), sing(0, 16_000)];
    const marks = [
      { t: 1900, slide: 0 },
      { t: 9200, slide: 1 },
      { t: 15_000, slide: 2 },
      { t: 30_000, slide: 0 },
    ];
    expect(pairUp(marks, sung).map(({ mark, passage }) => [mark.t, passage.startMs])).toEqual([
      [1900, 2000],
      [9200, 9000],
    ]);
  });

  it('are the truth from then on, with the machine saying only when the words end', async () => {
    const dir = await addSong('one', 'golden');
    const marks = [
      { t: 1900, slide: 0 },
      { t: 9250, slide: 1 },
      { t: 15_000, slide: null },
    ];
    await writeFile(join(dir, 'marks.json'), JSON.stringify({ marks }));
    const [song] = await loadSongs(root);
    expect(song!.standing).toBe('by_hand');
    const truth = truthOf(song!);
    expect(truth.map((passage) => [passage.slide, passage.startMs])).toEqual([
      [0, 1900],
      [1, 9250],
      [null, 15_000],
    ]);
    expect(truth[0]!.lastWordMs).toBe(song!.sung[0]!.lastWordMs);
    // The machine has this slide's words going on past the next mark; the mark wins.
    expect(truth[1]!.lastWordMs).toBeLessThanOrEqual(15_000);
    expect(await run('check')).toBe(0);
    expect(lines.join('\n')).toContain('2 of 3 marks found by the machine, 1 it made up');
  });
});

describe('a service extracted again', () => {
  const again = (extra: Record<string, unknown>) => addSong('one', 'golden', extra);
  const numbered = (...order: number[]) => order.map((old, index) => ({ ...SLIDES[old]!, index }));

  it('keeps its marks on the right slides and moments', async () => {
    await again({});
    const server = await startMarking((await loadSongs(root))[0]!, 0);
    await fetch(`${server.url}/marks`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ marks: [{ t: 9000, slide: 1 }] }),
    });
    await server.close();
    await again({ slides: numbered(1, 0, 2), clip: { startMs: 58_000, endMs: 90_000 } });
    expect((await loadSongs(root))[0]!.marks).toEqual([{ t: 11_000, slide: 0 }]);
    await again({ slides: numbered(0, 2) });
    await expect(loadSongs(root)).rejects.toThrow(/Mark the song again/);
  });

  it('is not measured by a replay of what it was before', async () => {
    await again({});
    await run('replay', '--ears', 'perfect');
    expect(await run('score', 'perfect')).toBe(0);
    await again({ slides: numbered(1, 0, 2) });
    expect(await run('score', 'perfect')).toBe(2);
  });
});

describe('a replay', () => {
  it('has Seeker follow the song, and is measured beside the operator', async () => {
    await addSong('one', 'tuning');
    expect(await run('replay', '--ears', 'perfect')).toBe(0);
    const journal = await readJournal(join(root, 'runs/perfect/one/grace/events.jsonl'));
    expect(screenOf(journal).map((change) => change.slide)).toEqual([0, 1, 2]);
    // The last word of a slide is over 7 s in at the soonest and heard 0.4 s after; the next begins at 9 s.
    expect(screenOf(journal)[1]!.t).toBeLessThan(9000);

    lines.length = 0;
    expect(await run('score', 'perfect', '--json')).toBe(0);
    const { totals } = JSON.parse(lines.join('\n'));
    expect(totals[0]).toMatchObject({
      name: 'operator',
      totals: { changes: 3, late: 1, losses: 1, medianRecoveryMs: 300 },
    });
    expect(totals[1]).toMatchObject({ name: 'perfect', totals: { changes: 2, late: 0, never: 0 } });
  });

  it('can hear what an earlier run heard, at the same moments, without paying again', async () => {
    await addSong('one', 'tuning');
    await run('replay', '--ears', 'perfect', '--name', 'first');
    expect(await run('replay', '--ears', 'first', '--name', 'second')).toBe(0);
    const [first, second] = await Promise.all(
      ['first', 'second'].map((name) => readJournal(join(root, `runs/${name}/one/grace/events.jsonl`))),
    );
    expect(heardSteps(second!)).toEqual(heardSteps(first!));
    expect(screenOf(second!)).toEqual(screenOf(first!));
    expect(await run('replay', '--ears', 'first')).toBe(2); // would overwrite what it hears from
  });

  it('asks for a budget before anything is billed, and stays in the folder of runs', async () => {
    await addSong('one', 'tuning');
    const config = join(root, 'paid.yaml'); // not whatever this computer is set up with
    await writeFile(
      config,
      'brain:\n  kind: duplex1\n  apiKey: x\npresenter:\n  kind: memory\naudio:\n  kind: stdin\n',
    );
    expect(await run('replay', '--ears', 'live', '--config', config)).toBe(2);
    expect(errors.join()).toContain('--budget');
    expect(await run('replay', '--ears', 'perfect', '--name', '../out')).toBe(2);
  });

  it('is only given the order of the sections when asked', async () => {
    await addSong('one', 'tuning', { sung: [sing(0, 0), sing(1, 9000), sing(0, 16_000), sing(2, 25_000)] });
    const [song] = await loadSongs(root);
    expect(itemOf(song!).arrangement).toBeUndefined();
    expect(itemOf(song!, { arrangement: true }).arrangement).toEqual(['Part 1', 'Part 1', 'Part 2']);
  });
});

describe('a comparison', () => {
  const rows = () => lines.join('\n').split('\n');

  it('puts every combination asked for in one table, and saves nothing', async () => {
    await addSong('one', 'tuning');
    await run('replay', '--ears', 'perfect', '--name', 'first');
    const runs = await readdir(join(root, 'runs'));
    lines.length = 0;
    expect(await run('compare', '--ears', 'perfect,first')).toBe(0);
    expect(rows().filter((row) => /tracker +at-slide-end/.test(row))).toHaveLength(2);
    expect(rows().find((row) => row.includes('operator'))).toContain('33% of 3');
    expect(await readdir(join(root, 'runs'))).toEqual(runs);
  });

  it('gives what replay and score give for the same ears', async () => {
    await addSong('one', 'tuning');
    await run('replay', '--ears', 'perfect');
    lines.length = 0;
    await run('score', 'perfect', '--json');
    const { totals } = JSON.parse(lines.join('\n'));
    lines.length = 0;
    await run('compare', '--json');
    const compared = JSON.parse(lines.join('\n'));
    expect(compared.rows.map((row: { ears: string }) => row.ears)).toEqual(['operator', 'perfect']);
    expect(compared.rows.map((row: { totals: unknown }) => row.totals)).toEqual(
      totals.map((column: { totals: unknown }) => column.totals),
    );
    expect(compared.rows[1]).toMatchObject({
      follower: 'tracker',
      timekeeper: 'at-slide-end',
      shortPauses: { changes: 1, late: 0, never: 0 },
    });
  });

  it('keeps to the tuning set unless the golden one is named', async () => {
    await addSong('one', 'golden');
    expect(await run('compare')).toBe(2);
    expect(errors.join()).toContain('no usable songs');
    expect(await run('compare', '--set', 'golden')).toBe(0);
  });

  it('never listens to a model: live is only ever the name of a run', async () => {
    await addSong('one', 'tuning');
    expect(await run('compare', '--ears', 'live')).toBe(2);
    expect(errors.join()).toContain('never listens');
    await run('replay', '--ears', 'perfect', '--name', 'live');
    expect(await run('compare', '--ears', 'live')).toBe(0);
  });

  it('measures only songs that every run has heard', async () => {
    await addSong('one', 'tuning');
    await run('replay', '--ears', 'perfect', '--name', 'first');
    await addSong('two', 'tuning');
    lines.length = 0;
    expect(await run('compare', '--ears', 'perfect,first', '--json')).toBe(0);
    const { rows: compared } = JSON.parse(lines.join('\n'));
    expect(compared.map((row: { totals: { songs: number } }) => row.totals.songs)).toEqual([1, 1, 1]);
    expect(errors.join()).toContain('two/grace');
  });

  it('names what there is when asked for what there is not', async () => {
    await addSong('one', 'tuning');
    expect(await run('compare', '--follower', 'crystal-ball')).toBe(2);
    expect(errors.join()).toContain('there is no follower "crystal-ball"; there is tracker');
    expect(await run('compare', '--timekeeper', 'metronome')).toBe(2);
    expect(errors.join()).toContain('there is no timekeeper "metronome"; there is at-slide-end');
    expect(await run('compare', '--ears', 'nobody')).toBe(2);
    expect(errors.join()).toContain('there is no run "nobody"');
  });

  it('can damage what is heard, the same way every time, and says so', async () => {
    await addSong('one', 'tuning');
    const twice = [];
    for (let time = 0; time < 2; time += 1) {
      lines.length = 0;
      expect(await run('compare', '--drop', '30', '--garble', '30', '--jitter', '200', '--seeds', '3')).toBe(
        0,
      );
      twice.push(lines.join('\n'));
    }
    expect(twice[0]).toBe(twice[1]);
    expect(twice[0]).toContain('30% of words dropped, 30% of words garbled');
    expect(twice[0]).toContain('3 times');
    lines.length = 0;
    await run('compare', '--drop', '100', '--json');
    // Nothing heard: the first slide stays up, and both changes are missed each of the four times.
    expect(JSON.parse(lines.join('\n')).rows[1].totals).toMatchObject({ songs: 4, changes: 8, never: 8 });
  });

  it('has a name for each thing that goes wrong in services', async () => {
    await addSong('one', 'tuning');
    const all = ['--case', 'clean,lyrics,order,missing', '--seeds', '2'];
    expect(await run('compare', ...all)).toBe(2); // an order has to be given before it can be wrong
    expect(await run('compare', ...all, '--arrangement')).toBe(0);
    const first = rows().map((row) => row.split(/ {2,}/)[0]);
    expect(first.slice(0, 6)).toEqual(['case', 'as it was', 'clean', 'lyrics', 'order', 'missing']);
    expect(first).toContain('words on no slide');
    expect(await run('compare', '--case', 'flood')).toBe(2);
    expect(errors.join()).toContain('there is clean, lyrics, order, missing, opening-prayer');
  });

  it('takes a stanza off the slides and not out of the singing, and does not call it late', async () => {
    await addSong('one', 'tuning', { sung: [sing(0, 0), sing(1, 7000), sing(2, 14_000), sing(0, 21_000)] });
    expect(await run('compare', '--case', 'missing', '--arrangement', '--seeds', '1', '--json')).toBe(0);
    const row = JSON.parse(lines.join('\n')).rows[1];
    // Part 2 is the only one that can be missing. Slide 1 and slide 0 again are what is left to change to.
    expect(row.totals).toMatchObject({ changes: 2, offSlide: { count: 1 } });
    expect(row.missingWords).toEqual([
      expect.objectContaining({ startMs: 14_000, returns: true, backMs: expect.any(Number) }),
    ]);
  });

  it('counts what speech did to the screen apart from what was late', async () => {
    await addSong('one', 'tuning');
    const speech = 'opening-prayer,closing-prayer,encouragement';
    expect(await run('compare', '--case', speech, '--seeds', '2')).toBe(0);
    const text = lines.join('\n');
    expect(text).toContain('during speech');
    expect(text).toContain('opening-prayer: 30 s of prayer before the first line');
    lines.length = 0;
    await run('compare', '--case', speech, '--seeds', '2', '--json');
    const [operator, opening, closing] = JSON.parse(lines.join('\n')).rows;
    expect(operator.speech).toEqual([]);
    expect(opening.speech).toHaveLength(2);
    expect(opening.speech[0]).toMatchObject({ kind: 'opening-prayer', returns: true });
    expect(closing.speech[0]).toMatchObject({ kind: 'closing-prayer', returns: false });
    lines.length = 0;
    await run('compare', '--encouragement', '100', '--seeds', '1', '--json');
    expect(JSON.parse(lines.join('\n')).rows[1].speech).toHaveLength(2); // one for each slide after the first
  });

  it('refuses damage that makes no sense', async () => {
    await addSong('one', 'tuning');
    expect(await run('compare', '--drop', '130')).toBe(2);
    expect(await run('compare', '--jitter', 'much')).toBe(2);
    expect(await run('compare', '--seeds', '0', '--drop', '1')).toBe(2);
    errors.length = 0;
    expect(await run('compare', '--plan-mistakes', '1')).toBe(2);
    expect(errors.join()).toContain('--arrangement');
    expect(await run('compare', '--plan-mistakes', '1', '--arrangement')).toBe(0);
  });
});

describe('checking only the lines the machine was unsure of', () => {
  const DOUBT = '2 of 4 passages are uncertain';
  const unsureOf = (passage: SungPassage, confidence = 0.02) => ({ ...passage, confidence, sure: false });
  const doubtful = (extra: Record<string, unknown> = {}) =>
    addSong('one', 'tuning', {
      // The last one is 0.199, rounded: the machine counted it as uncertain and wrote that it is sure.
      sung: [
        sing(0, 2000),
        unsureOf(sing(1, 9000)),
        { ...sing(2, 16_000), confidence: 0.2 },
        sing(0, 23_000),
      ],
      doubts: [DOUBT],
      ...extra,
    });
  const song = async () => (await loadSongs(root))[0]!;
  const open = async () => {
    const server = await startChecking(await song(), 0);
    const lines = async () =>
      (await (await fetch(`${server.url}/lines`)).json()) as {
        lines: { slide: number; playFrom: number; tapped?: number; machine?: number }[];
      };
    const act = (body: unknown) =>
      fetch(`${server.url}/act`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    return { server, lines, act };
  };
  const starts = async () => truthOf(await song()).map((passage) => [passage.slide, passage.startMs]);

  it('says when the machine has a line only once the person has tapped, and keeps the first tap', async () => {
    await doubtful();
    const { server, lines, act } = await open();
    try {
      const hidden = await lines();
      expect(hidden.lines.map((line) => line.slide)).toEqual([1, 2]);
      for (const line of hidden.lines)
        expect(Object.keys(line).sort()).toEqual(['before', 'playFrom', 'slide']);
      // A lead that never changed would give the time away.
      expect(9000 - hidden.lines[0]!.playFrom).not.toBe(16_000 - hidden.lines[1]!.playFrom);

      expect((await act({ act: 'right', line: 0 })).status).toBe(400);
      expect((await act({ act: 'tap', line: 0, t: 9300 })).status).toBe(200);
      await act({ act: 'tap', line: 0, t: 9001 });
      const shown = await lines();
      expect(shown.lines[0]).toMatchObject({ tapped: 9300, machine: 9000 });
      expect(shown.lines[1]!.machine).toBeUndefined();

      expect((await act({ act: 'move', line: 0, t: 1, slide: 99 })).status).toBe(400);
      expect((await act({ act: 'right', line: 7 })).status).toBe(400);
      const status = await new Promise((resolve) =>
        http.get(`${server.url}/lines`, { headers: { host: 'evil.example' } }, (reply) =>
          resolve(reply.statusCode),
        ),
      );
      expect(status).toBe(421);
    } finally {
      await server.close();
    }
  });

  it('lets the song count once every such line is settled, and leaves the others alone', async () => {
    await doubtful();
    const { server, act } = await open();
    try {
      await act({ act: 'tap', line: 0, t: 9400 });
      await act({ act: 'move', line: 0, t: 9350, slide: 1 });
      expect((await song()).standing).toBe('doubtful');
      expect(await run('score')).toBe(2);

      await act({ act: 'not-sung', line: 1 });
      await act({ act: 'add', t: 18_000, slide: 1 });
      expect((await song()).standing).toBe('partly_checked');
      expect(await starts()).toEqual([
        [0, 2000],
        [1, 9350],
        [1, 18_000],
        [0, 23_000],
      ]);
      const [first, moved, added] = truthOf(await song());
      expect(first).toEqual((await song()).sung[0]);
      expect(moved!.sure).toBe(true);
      expect(added!.endMs).toBeLessThanOrEqual(23_000);
      expect(await run('score')).toBe(0);
      expect(lines.join('\n')).toContain('1 timed by machine (1 of them partly checked)');

      await act({ act: 'undo', line: 1 });
      expect((await song()).standing).toBe('doubtful');
    } finally {
      await server.close();
    }
  });

  it('does not settle any other doubt', async () => {
    await doubtful({ doubts: [DOUBT, 'much of the singing is on no slide'] });
    const { server, act } = await open();
    await act({ act: 'not-sung', line: 0 });
    await act({ act: 'not-sung', line: 1 });
    await server.close();
    expect((await song()).standing).toBe('doubtful');
  });

  it('keeps the answers when the service is extracted again, if the slide has the same words', async () => {
    await doubtful();
    const { server, act } = await open();
    await act({ act: 'tap', line: 0, t: 9400 });
    await act({ act: 'move', line: 0, t: 9350, slide: 1 });
    await act({ act: 'not-sung', line: 1 });
    await server.close();
    const later = [sing(0, 4000), unsureOf(sing(1, 11_000)), unsureOf(sing(2, 18_000))];
    await doubtful({ clip: { startMs: 58_000, endMs: 90_000 }, sung: later });
    expect(await starts()).toEqual([
      [0, 4000],
      [1, 11_350],
    ]);
    // Heard somewhere else now: that answer was about another moment.
    await doubtful({ sung: [sing(0, 2000), unsureOf(sing(1, 12_000)), unsureOf(sing(2, 16_000))] });
    expect((await song()).standing).toBe('doubtful');
  });

  it('is not for a song without such lines, or one marked by hand', async () => {
    const dir = await addSong('one', 'tuning');
    expect(await run('review', 'grace')).toBe(2);
    expect(errors.join()).toContain('unsure of nothing');
    await writeFile(join(dir, 'marks.json'), JSON.stringify({ marks: [{ t: 2000, slide: 0 }] }));
    expect(await run('review', 'grace')).toBe(2);
    expect(errors.join()).toContain('marked by hand');
  });
});

describe('the marking page', () => {
  it('serves the song without the machine’s timing, saves marks, and refuses other hosts', async () => {
    const dir = await addSong('one', 'golden');
    await writeFile(join(dir, 'audio.wav'), Buffer.alloc(1000, 7));
    const [song] = await loadSongs(root);
    const server = await startMarking(song!, 0);
    try {
      const shown = (await (await fetch(`${server.url}/song`)).json()) as object;
      expect(Object.keys(shown).sort()).toEqual(['marks', 'slides', 'title']);

      const part = await fetch(`${server.url}/audio.wav`, { headers: { range: 'bytes=100-199' } });
      expect([part.status, (await part.arrayBuffer()).byteLength]).toEqual([206, 100]);

      const put = (body: unknown) =>
        fetch(`${server.url}/marks`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      expect((await put({ marks: [{ t: 5, slide: 99 }] })).status).toBe(400);
      const marks = [
        { t: 9000, slide: 1 },
        { t: 2000, slide: 0 },
      ];
      expect((await put({ marks })).status).toBe(200);
      expect(JSON.parse(await readFile(join(dir, 'marks.json'), 'utf8')).marks[0].t).toBe(2000);

      const status = await new Promise((resolve) =>
        http.get(`${server.url}/song`, { headers: { host: 'evil.example' } }, (reply) =>
          resolve(reply.statusCode),
        ),
      );
      expect(status).toBe(421);
    } finally {
      await server.close();
    }
  });
});
