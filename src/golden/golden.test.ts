import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { goldenCommand } from '../commands/golden.ts';
import { readJournal } from '../journal/journal.ts';
import { itemOf, loadSongs, pairUp, type SungPassage, truthOf } from './dataset.ts';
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
    expect(await run('replay', '--ears', 'live')).toBe(2);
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
