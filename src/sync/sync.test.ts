import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EarsProcess } from '../brain/ears/process.ts';
import { main } from '../cli.ts';
import { seconds } from '../commands/sync.ts';
import { parseConfig } from '../config/config.ts';
import type { SeekerEvent } from '../core/types.ts';
import { MemoryPresenter } from '../presenter/memory.ts';
import { nameOf } from '../speaker/words.ts';
import { TestAudio, until } from '../testing/fakes.ts';
import { guideCommand, startSync, type Sync, type SyncOptions } from './app.ts';
import type { GuideAnswer, GuideOrder } from './guide.ts';

const config = parseConfig({ brain: { kind: 'scripted' }, sync: { port: 0 } }, tmpdir(), {});
const deck = (id: string, title: string, slides: string[]) => ({
  id,
  title,
  slides: slides.map((text) => ({ text })),
});

let dir: string;
let sync: Sync | null;
let audio: TestAudio;
let events: SeekerEvent[];

async function start(options: Partial<SyncOptions> = {}): Promise<Sync> {
  audio = new TestAudio();
  events = [];
  sync = await startSync({
    config,
    script: { path: '/talks/lost.txt' },
    sessionDir: dir,
    audio,
    presenter: new MemoryPresenter(),
    process: new EarsProcess<GuideOrder, GuideAnswer>({
      command: process.execPath,
      args: [join(import.meta.dirname, 'fake-guide.mjs')],
    }),
    listener: (event) => events.push(event),
    ...options,
  });
  return sync;
}

const ask = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const answer = await fetch(`${sync!.console.url}${path}`, {
    ...(body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify(body),
        }),
  });
  // biome-ignore lint/suspicious/noExplicitAny: what the page would read, taken apart in each test
  return { status: answer.status, body: (await answer.json()) as Record<string, any> };
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'seeker-sync-'));
  sync = null;
});
afterEach(async () => {
  await sync?.close();
  await rm(dir, { recursive: true, force: true });
});

describe('the script guide', () => {
  it('shows the script, and its own page with what it shares with the console', async () => {
    await start();
    expect((await ask('/api/script')).body['script'].title).toBe('/talks/lost.txt');
    const page = await (await fetch(sync!.console.url)).text();
    expect(page).toContain('Seeker Sync');
    expect((await fetch(`${sync!.console.url}/listen.js`)).status).toBe(200);
    expect((await fetch(`${sync!.console.url}/favicon.svg`)).status).toBe(200);
  });

  it('never changes a slide, whoever asks and whatever is armed', async () => {
    const presenter = new MemoryPresenter([deck('s', 'Sermon', ['a', 'b'])]);
    await start({ presenter });
    await ask('/api/arm', { armed: true });
    expect((await ask('/api/goto', { index: 0 })).body['decision'].fired).toBe(false);
    await ask('/api/blank', {});
    expect(presenter.commands).toEqual([]);
  });

  it("uses the sermon's slides and says which one is up, also while another deck is not", async () => {
    const presenter = new MemoryPresenter([
      deck('x', 'Announcements', ['news']),
      deck('s', 'Sermon', ['one', 'two']),
    ]);
    await start({ presenter });
    await until(async () => (await ask('/api/script')).body['slides'].length === 2);
    expect((await ask('/api/script')).body['script'].marks[0].slides).toEqual([0, 1]);
    expect((await ask('/api/screen')).body['slide']).toBeNull();
    presenter.operatorOpen('s', 1);
    await until(async () => (await ask('/api/screen')).body['slide'] === 1);
  });

  it('takes another script, and keeps the one it has when that cannot be read', async () => {
    await start();
    const bad = await ask('/api/script', { name: 'bad.docx', data: '' });
    expect(bad).toEqual({ status: 400, body: { error: 'only PDF and text files can be read' } });
    expect((await ask('/api/script')).body['script'].title).toBe('/talks/lost.txt');
    expect((await ask('/api/script', { name: 'new.txt', data: 'x'.repeat(200_000) })).status).toBe(200);
    expect((await ask('/api/script')).body['script'].title).toBe('new.txt');
  });

  it('does not start with a script that cannot be read', async () => {
    await expect(start({ script: { path: 'bad.docx' } })).rejects.toThrow('only PDF');
  });

  it('is told the place by a person on its own page only', async () => {
    await start();
    expect((await ask('/api/place', { word: 2 }, { origin: 'http://elsewhere.example' })).status).toBe(403);
    expect((await ask('/api/place', { word: 99 })).status).toBe(400);
    expect((await ask('/api/place', { word: 2 })).status).toBe(200);
    await until(() => sync!.guide.state?.at === 2);
    await ask('/api/pause', { on: true });
    await until(() => sync!.guide.state?.paused === true);
  });

  it('gives the journal the words and the place', async () => {
    await start({ said: [[0.05, 'one']] });
    audio.push(3);
    await until(() => events.some((event) => event.type === 'transcript' && event.text === 'one'));
    expect(events.some((event) => event.type === 'tracker')).toBe(true);
  });

  it('goes on at the last sure place when its process ends', async () => {
    await start();
    await ask('/api/place', { word: 0 });
    await until(() => sync!.guide.state?.at === 0);
    await ask('/api/place', { word: 1 }); // the stand-in dies of it
    await until(() => events.some((event) => event.type === 'brain.error'));
    await until(() => events.filter((e) => e.type === 'brain.status' && e.status === 'listening').length > 1);
    await until(() => sync!.guide.state?.at === 0);
    expect((await ask('/api/script')).body['script'].title).toBe('/talks/lost.txt');
  });
});

describe('a guide to the shorthand', () => {
  const guides = { of: async () => [{ short: 'ppl', means: ['people'] }] };
  const title = async () => (await ask('/api/script')).body['script'].title;
  const asking = () =>
    parseConfig({ brain: { kind: 'scripted' }, sync: { port: 0, explainShorthand: {} } }, dir, {});

  it('is not asked for unless the configuration says so', async () => {
    const of = vi.fn(guides.of);
    await start({ guides: { of } });
    await ask('/api/script', { name: 'new.txt', data: 'x' });
    expect(of).not.toHaveBeenCalled();
  });

  it('is given to the follower for every script, and again when its process was started again', async () => {
    await start({ config: asking(), guides });
    await until(async () => (await title()) === '/talks/lost.txt + ppl');
    await ask('/api/script', { name: 'new.txt', data: 'x' });
    await until(async () => (await title()) === 'new.txt + ppl');
    await ask('/api/place', { word: 1 }); // the stand-in dies of it
    await until(() => events.filter((e) => e.type === 'brain.status' && e.status === 'listening').length > 1);
    await until(async () => (await title()) === 'new.txt + ppl');
  });

  it('is done without when it cannot be had, and that is said', async () => {
    await start({ config: asking(), guides: { of: () => Promise.reject(new Error('no key')) } });
    await until(() => events.some((e) => e.type === 'note' && e.text.includes('not explained: no key')));
    expect(await title()).toBe('/talks/lost.txt');
  });
});

describe('its command', () => {
  it('reads times', () => {
    expect([seconds('75'), seconds('1:15'), seconds('1:02:03')]).toEqual([75, 75, 3723]);
    expect(() => seconds('soon')).toThrow('no time');
  });

  it('takes one kind of sound', async () => {
    const said: string[] = [];
    const io = { out: () => undefined, err: (line: string) => said.push(line) };
    expect(await main(['sync', '--device', '1', '--recording', 'x.mp4'], io)).toBe(1);
    expect(said.join()).toContain('Name one of');
  });

  it('starts the process with what the configuration says', async () => {
    await writeFile(join(dir, 'speaker.yaml'), '');
    const own = parseConfig(
      { brain: { kind: 'scripted' }, sync: { speaker: 'speaker.yaml', python: 'python3' }, data: 'd' },
      dir,
      {},
    );
    expect(guideCommand(own, true)).toEqual({
      command: 'python3',
      args: [
        ...['-m', 'seeker_sync.serve', '--library', join(dir, 'd', 'shorthand')],
        ...['--speaker', join(dir, 'speaker.yaml'), '--no-model'],
      ],
    });
  });
});

describe('slides as a folder of pictures', () => {
  it('needs leave to have them read, and says so before anything starts', async () => {
    await expect(start({ pictures: dir })).rejects.toThrow('needs `sync.readPictures`');
  });

  it('says when there are none', async () => {
    const reading = parseConfig(
      { brain: { kind: 'scripted' }, sync: { port: 0, readPictures: {} }, data: dir },
      dir,
      {},
    );
    await expect(start({ config: reading, pictures: dir })).rejects.toThrow('no pictures in');
  });

  it('uses what was read off them before, without asking again', async () => {
    const reading = parseConfig(
      { brain: { kind: 'scripted' }, sync: { port: 0, readPictures: { keyEnv: 'NO_SUCH_KEY' } }, data: dir },
      dir,
      {},
    );
    const folder = join(dir, 'pictures');
    await mkdir(folder);
    await mkdir(join(dir, 'slide-words'));
    for (const [name, words] of [
      ['Slide10.png', 'the last'],
      ['Slide2.png', 'the first'],
    ] as const) {
      const picture = Buffer.from(name);
      await writeFile(join(folder, name), picture);
      await writeFile(join(dir, 'slide-words', `${nameOf(picture)}.json`), JSON.stringify({ words }));
    }
    await start({ config: reading, pictures: folder });
    expect((await ask('/api/script')).body['slides']).toEqual(['the first', 'the last']);
  });
});
