/**
 * `seeker golden` as it is used: the real command in a process of its own, on a folder as `seeker-golden ingest`
 * leaves it, and the marking page in a real browser with real sound.
 *
 * The last part needs the whole pipeline to have run: `seeker-golden selftest --keep DIR` with real models, and
 * then SEEKER_GOLDEN_SELFTEST=DIR. The workflow golden-pipeline.yml does both.
 */

import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Browser, loadPlaywright, type Page } from './playwright.ts';

const SEEKER = join(import.meta.dirname, '../bin/seeker.mjs');
const RATE = 16_000;
const SECONDS = 30;
const SLIDES = [
  'Amazing grace how sweet the sound\nThat saved a wretch like me',
  'I once was lost but now am found\nWas blind but now I see',
  'Twas grace that taught my heart to fear\nAnd grace my fears relieved',
];

let root: string;

function golden(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [SEEKER, 'golden', ...args], (error, out, err) =>
      resolve({ code: error ? Number(error.code ?? 1) : 0, out, err }),
    );
  });
}

async function totals(data: string, ...runs: string[]) {
  const { code, out, err } = await golden('score', ...runs, '--data', data, '--json');
  expect(err).toBe('');
  expect(code).toBe(0);
  const scored = JSON.parse(out) as { totals: { name: string; totals: Record<string, unknown> }[] };
  return Object.fromEntries(scored.totals.map((column) => [column.name, column.totals]));
}

/** Half a minute of silence: the page needs a sound it can play and jump about in, not one worth hearing. */
function silence(): Buffer {
  const data = Buffer.alloc(44 + SECONDS * RATE * 2);
  data.write('RIFF', 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(RATE, 24);
  data.writeUInt32LE(RATE * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(data.length - 44, 40);
  return data;
}

function sung(slide: number, startMs: number) {
  const words = SLIDES[slide]!.split(/\s+/).map((text, at) => {
    const t = startMs + 500 * at;
    return { t, end: t + 400, text };
  });
  const last = words.at(-1)!;
  return { slide, startMs, lastWordMs: last.t, endMs: last.end, confidence: 0.9, sure: true, words };
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'golden-e2e-'));
  const dir = join(root, 'sunday', 'grace');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(root, 'sunday', 'service.json'),
    JSON.stringify({ version: 1, id: 'sunday', set: 'golden', songs: ['grace'] }),
  );
  await writeFile(join(dir, 'audio.wav'), silence());
  await writeFile(
    join(dir, 'song.json'),
    JSON.stringify({
      version: 1,
      id: 'grace',
      title: 'Amazing Grace',
      clip: { startMs: 60_000, endMs: 60_000 + SECONDS * 1000 },
      slides: SLIDES.map((text, index) => ({ index, section: `Part ${index + 1}`, text })),
      operator: [
        { t: 1000, slide: 0 },
        { t: 9800, slide: 1 },
        { t: 15_800, slide: 2 },
      ],
      sung: [sung(0, 2000), sung(1, 9000), sung(2, 16_000)],
      doubts: [],
    }),
  );
});

afterAll(() => rm(root, { recursive: true, force: true }));

describe('the golden command', () => {
  it('lists, replays and scores a set', async () => {
    const list = await golden('list', '--data', root);
    expect(list.out).toContain('golden  sunday/grace  machine');
    expect(list.code).toBe(0);

    const replay = await golden('replay', '--ears', 'perfect', '--data', root);
    expect(replay.out).toContain('1 of 1 songs replayed as "perfect"');
    expect(replay.code).toBe(0);

    const table = await golden('score', 'perfect', '--data', root);
    expect(table.out).toMatch(/operator +perfect/);
    expect(await totals(root, 'perfect')).toMatchObject({
      operator: { changes: 3, late: 1, losses: 1, medianRecoveryMs: 300 },
      perfect: { late: 0, never: 0 },
    });
  });

  it('exits with an error for what it cannot do', async () => {
    expect((await golden('score', 'nothing', '--data', root)).code).toBe(2);
    expect((await golden('list', '--set', 'training', '--data', root)).code).toBe(2);
    expect((await golden()).err).toContain('say list, mark, review, check, replay, score or compare');
  });
});

const playwright = await loadPlaywright();

describe.skipIf(playwright === null)('marking a song in a browser', () => {
  let browser: Browser;
  let page: Page;
  let marking: ChildProcess;
  const complaints: string[] = [];

  const marks = async () =>
    JSON.parse(await readFile(join(root, 'sunday/grace/marks.json'), 'utf8')).marks as {
      t: number;
      slide: number | null;
    }[];
  const saved = async (count: number) => {
    await expect.poll(() => page.locator('#marks li').count()).toBe(count);
    await expect.poll(() => page.locator('#state').textContent()).toBe('Saved.');
    // The word may still be about the save before; the file is what counts.
    await expect.poll(async () => (await marks()).length).toBe(count);
  };
  const jump = async (seconds: number) => {
    await page.evaluate(
      `new Promise((done) => { const a = document.getElementById('audio'); a.onseeked = done; a.currentTime = ${seconds}; })`,
    );
  };

  beforeAll(async () => {
    marking = spawn(process.execPath, [SEEKER, 'golden', 'mark', 'grace', '--port', '0', '--data', root], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let said = '';
    marking.stdout!.on('data', (chunk) => {
      said += String(chunk);
    });
    await vi.waitFor(() => expect(said).toMatch(/open http/), 15_000);
    browser = await playwright!.chromium.launch();
    page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (error) => complaints.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 400 && !response.url().endsWith('/favicon.ico'))
        complaints.push(`${response.status()}: ${response.url()}`);
    });
    await page.goto(/http\S+/.exec(said)![0]);
    await vi.waitFor(async () => {
      expect(await page.locator('#title').textContent()).toBe('Amazing Grace');
      expect(await page.evaluate(`document.getElementById('audio').readyState`)).toBe(4);
    }, 10_000);
  }, 30_000);

  afterAll(async () => {
    await browser?.close();
    marking?.kill();
  });

  it('marks slide after slide with one key, where the sound is', async () => {
    const outlined = () => page.locator('.slide.next').textContent();
    expect(await outlined()).toContain('Amazing grace');
    await jump(2);
    await page.keyboard.press(' ');
    await saved(1);
    expect(await outlined()).toContain('I once was lost');
    await jump(9.1);
    await page.keyboard.press(' ');
    await saved(2);
    expect(await marks()).toEqual([
      { t: 2000, slide: 0 },
      { t: 9100, slide: 1 },
    ]);
  });

  it('marks words on no slide, a slide out of turn, and takes a mark away', async () => {
    await jump(25);
    await page.keyboard.press('n');
    await saved(3);
    await jump(16);
    await page.locator('#slides .slide').nth(2).click();
    await saved(4);
    expect((await marks()).map((mark) => mark.slide)).toEqual([0, 1, 2, null]);
    await page.locator('#marks li').nth(3).locator('button[title="Remove this mark"]').click();
    await saved(3);
    expect((await marks()).map((mark) => mark.slide)).toEqual([0, 1, 2]);
  });

  it('moves a mark, and the next Space is still a mark', async () => {
    const later = page.locator('#marks li').nth(0).locator('button[title="50 ms later"]');
    await later.click();
    await expect.poll(async () => (await marks())[0]!.t).toBe(2050);
    await jump(28);
    await page.keyboard.press(' ');
    await saved(4);
    expect((await marks())[0]!.t).toBe(2050);
    await page.locator('#marks li').nth(3).locator('button[title="Remove this mark"]').click();
    await saved(3);
    await page.evaluate(`document.getElementById('audio').pause()`);
  });

  it('plays, pauses and goes back', async () => {
    const at = () => page.evaluate<number>(`document.getElementById('audio').currentTime`);
    const paused = () => page.evaluate<boolean>(`document.getElementById('audio').paused`);
    await jump(10);
    await page.keyboard.press('k');
    await expect.poll(at).toBeGreaterThan(10.2);
    await page.keyboard.press('k');
    await expect.poll(paused).toBe(true);
    const before = await at();
    await page.keyboard.press('j');
    expect(await at()).toBeCloseTo(before - 3, 1);
  });

  it('plays from a mark again when it is moved, to hear whether it is right now', async () => {
    const sound = <T>(what: string) => page.evaluate<T>(`document.getElementById('audio').${what}`);
    const before = await marks();
    await page.evaluate(`document.getElementById('audio').pause()`);
    await jump(25);
    const row = page.locator('#marks li').first();
    const t = before[0]!.t;

    await row.locator('button[title="50 ms later"]').click();
    await expect.poll(() => sound<boolean>('paused')).toBe(false);
    await expect.poll(async () => (await marks())[0]!.t).toBe(t + 50);
    expect(await sound<number>('currentTime')).toBeGreaterThanOrEqual((t + 50) / 1000);
    expect(await sound<number>('currentTime')).toBeLessThan((t + 50) / 1000 + 3);

    await jump(25);
    await page.locator('#marks li').first().locator('button[title="50 ms earlier"]').click();
    await expect.poll(() => sound<number>('currentTime')).toBeLessThan(t / 1000 + 3);
    await expect.poll(async () => await marks()).toEqual(before);
    await page.evaluate(`document.getElementById('audio').pause()`);
  });

  it('stops with Ctrl+C, and the marks are then the truth', async () => {
    expect(complaints).toEqual([]);
    marking.kill('SIGINT');
    expect((await once(marking, 'exit'))[0]).toBe(0);

    const check = await golden('check', '--data', root);
    expect(check.out).toContain('3 of 3 marks found by the machine, 0 it made up');
    expect(check.out).toContain('the machine is 50 ms early at the median');
    expect((await golden('list', '--data', root)).out).toContain('1 marked by hand');
    // The operator's second slide came at 9.8 s: 0.7 s after the hand's 9.1, not 0.8 after the machine's 9.0.
    const { operator } = await totals(root);
    expect(operator).toMatchObject({ late: 1, medianRecoveryMs: 200 });
  });
});

describe.skipIf(playwright === null)('checking the uncertain lines in a browser', () => {
  let data: string;
  let browser: Browser;
  let page: Page;
  let checking: ChildProcess;
  const complaints: string[] = [];
  const jump = (seconds: number) =>
    page.evaluate(
      `new Promise((done) => { const a = document.getElementById('audio'); a.pause(); a.onseeked = done; a.currentTime = ${seconds}; })`,
    );
  const title = () => page.locator('#title').textContent();
  const line = () => page.locator('#line').textContent();
  const press = (text: string) => page.locator(`#line button:has-text("${text}")`).first().click();

  beforeAll(async () => {
    data = await mkdtemp(join(tmpdir(), 'golden-check-'));
    const dir = join(data, 'sunday', 'grace');
    await mkdir(dir, { recursive: true });
    await cp(join(root, 'sunday', 'service.json'), join(data, 'sunday', 'service.json'));
    await cp(join(root, 'sunday', 'grace', 'audio.wav'), join(dir, 'audio.wav'));
    const song = JSON.parse(await readFile(join(root, 'sunday', 'grace', 'song.json'), 'utf8'));
    for (const at of [1, 2]) Object.assign(song.sung[at], { confidence: 0.05, sure: false });
    song.doubts = ['2 of 3 passages are uncertain'];
    await writeFile(join(dir, 'song.json'), JSON.stringify(song));

    checking = spawn(process.execPath, [SEEKER, 'golden', 'review', 'grace', '--port', '0', '--data', data], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let said = '';
    checking.stdout!.on('data', (chunk) => {
      said += String(chunk);
    });
    await vi.waitFor(() => expect(said).toMatch(/open http/), 15_000);
    browser = await playwright!.chromium.launch();
    page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (error) => complaints.push(error.message));
    await page.goto(/http\S+/.exec(said)![0]);
    await vi.waitFor(async () => {
      expect(await title()).toContain('0 of 2 uncertain lines checked');
      expect(await page.evaluate(`document.getElementById('audio').readyState`)).toBe(4);
    }, 10_000);
  }, 30_000);

  afterAll(async () => {
    await browser?.close();
    checking?.kill();
    await rm(data, { recursive: true, force: true });
  });

  it('shows the time of the software after the tap, not before', async () => {
    expect(await line()).toContain('I once was lost');
    expect(await line()).not.toContain('0:09.00');
    await jump(9.4);
    await page.keyboard.press(' ');
    await expect.poll(line).toContain('0:09.00');
    expect(await line()).toContain('0:09.40');
  });

  it('goes from line to line until all are settled, and the song then counts', async () => {
    await press('−50');
    await press('Move it');
    await expect.poll(title).toContain('1 of 2');
    await expect.poll(line).toContain('Twas grace');
    await jump(16.2);
    await page.keyboard.press(' ');
    await expect.poll(line).toContain('0:16.00');
    await press('Right');
    await expect.poll(title).toContain('2 of 2');
    expect(await line()).toContain('All checked');

    const kept = JSON.parse(await readFile(join(data, 'sunday/grace/checks.json'), 'utf8'));
    expect(kept.checks).toEqual([
      { slide: 1, at: 9000, tapped: 9400, answer: { t: 9350, slide: 1 } },
      { slide: 2, at: 16_000, tapped: 16_200, answer: { t: 16_000, slide: 2 } },
    ]);
    expect((await golden('list', '--data', data)).out).toContain('sunday/grace  partly_checked');
    expect(complaints).toEqual([]);
  });

  it('adds a line that was missed', async () => {
    await jump(25);
    await press('Add a line it missed');
    await page.locator('#pick button').first().click();
    await expect.poll(() => page.locator('#added li').count()).toBe(1);
    const kept = JSON.parse(await readFile(join(data, 'sunday/grace/checks.json'), 'utf8'));
    expect(kept.added).toEqual([{ t: 25_000, slide: 0 }]);
  });
});

const selftest = process.env.SEEKER_GOLDEN_SELFTEST;

describe.skipIf(!selftest)('a service extracted with the real models', () => {
  it('shows the mistakes its operator was made to make, and has Seeker follow it', async () => {
    const data = join(root, 'selftest');
    await cp(join(selftest!, 'data'), data, { recursive: true });
    const list = await golden('list', '--data', data);
    expect(list.out).toContain('2 songs, 2 of them usable');

    for (const extra of [[], ['--arrangement', '--name', 'planned']])
      expect((await golden('replay', '--ears', 'perfect', ...extra, '--data', data)).code).toBe(0);
    const { operator, perfect, planned } = await totals(data, 'perfect', 'planned');
    // Late once; a wrong slide, so late again; and never on the last. The words on no slide are not a loss.
    expect(operator).toMatchObject({
      changes: 10,
      late: 2,
      never: 1,
      wrongSlides: 1,
      losses: 3,
      neverRecovered: 1,
      offSlide: { count: 1, songsEndingSo: 0 },
      notJudged: 0,
    });
    expect(perfect).toMatchObject({ never: 0, neverRecovered: 0 });
    expect(planned).toMatchObject({ never: 0, neverRecovered: 0, wrongSlides: 0 });
    expect(planned!.late).toBeLessThan(perfect!.late as number);
  });
});
