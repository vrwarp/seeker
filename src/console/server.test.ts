import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScriptedBrain } from '../brain/scripted.ts';
import { ManualClock } from '../core/clock.ts';
import { AUDIO_FRAME_BYTES, type Item, type Plan, type SeekerEvent } from '../core/types.ts';
import { Engine } from '../engine/engine.ts';
import { initialService } from '../harness/records.ts';
import { MemoryPresenter } from '../presenter/memory.ts';
import { settle, TestAudio } from '../testing/fakes.ts';
import { type ConsoleDeps, ConsoleServer } from './server.ts';

const song: Item = {
  id: 'song',
  kind: 'song',
  title: 'Amazing Grace',
  deck: { driver: 'memory', id: 'song' },
  cues: [
    { index: 0, label: 'Verse 1', text: 'Amazing grace', match: 'verbatim' },
    { index: 1, label: 'Verse 1', text: 'I once was lost', match: 'verbatim' },
    { index: 2, label: 'Chorus', text: 'Through many dangers', match: 'verbatim' },
  ],
};
const talk: Item = {
  id: 'talk',
  kind: 'sermon',
  title: 'Talk',
  deck: { driver: 'memory', id: 'talk' },
  cues: [{ index: 0, label: '', text: 'Hello', match: 'semantic' }],
};
const plan: Plan = { id: 'p', title: 'Sunday', items: [song, talk] };

let dir: string;
let consoleServer: ConsoleServer;
let engine: Engine | null;
let presenter: MemoryPresenter;
let audio: TestAudio;
let stops: number;
let asked: string[];

async function start(
  options: { token?: string; deps?: Partial<ConsoleDeps>; live?: boolean } = {},
): Promise<void> {
  presenter = MemoryPresenter.fromItems(plan.items);
  audio = new TestAudio();
  engine = null;
  if (options.live !== false) {
    engine = new Engine({
      plan,
      presenter,
      audio,
      clock: new ManualClock(),
      policy: { followPresenter: false },
      createBrain: () => new ScriptedBrain([{ atMs: 100, propose: 1, reason: 'heard: lost' }]),
    });
    await engine.start();
  }
  consoleServer = await ConsoleServer.start({
    port: 0,
    staticDir: dir,
    ...(options.token ? { token: options.token } : {}),
    deps: {
      engine: () => engine,
      service: async () => ({ ...initialService(), status: 'live', planTitle: 'Sunday' }),
      records: async (limit) =>
        [{ kind: 'note' as const, t: 0, at: '2026-12-27T10:00:00.000Z', text: 'hello' }].slice(0, limit),
      stop: async () => {
        stops += 1;
      },
      info: { brain: 'scripted', presenter: 'memory' },
      ...options.deps,
    },
  });
  consoleServer.attach(engine);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'seeker-console-'));
  await writeFile(join(dir, 'index.html'), '<!doctype html><title>Seeker</title>');
  await writeFile(join(dir, 'app.js'), 'console.log("app")');
  stops = 0;
  asked = [];
});

afterEach(async () => {
  await consoleServer?.close();
  await engine?.stop().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

// biome-ignore lint/suspicious/noExplicitAny: test helper for loosely typed JSON bodies
const body = async (response: Response): Promise<any> => response.json();
const get = (path: string, headers: Record<string, string> = {}) =>
  fetch(`${consoleServer.url}${path}`, { headers, redirect: 'manual' });
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${consoleServer.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

/** Read server-sent events until `count` have arrived. */
async function readEvents(
  path: string,
  count: number,
  headers: Record<string, string> = {},
): Promise<{ id: number; event: SeekerEvent }[]> {
  const controller = new AbortController();
  const response = await fetch(`${consoleServer.url}${path}`, { headers, signal: controller.signal });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const out: { id: number; event: SeekerEvent }[] = [];
  let buffer = '';
  const deadline = Date.now() + 3000;
  while (out.length < count && Date.now() < deadline) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), 500),
      ),
    ]);
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let cut = buffer.indexOf('\n\n');
    while (cut >= 0) {
      const block = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const id = /^id: (\d+)$/m.exec(block);
      const data = /^data: (.*)$/m.exec(block);
      if (id && data) out.push({ id: Number(id[1]), event: JSON.parse(data[1]!) as SeekerEvent });
      cut = buffer.indexOf('\n\n');
    }
  }
  controller.abort();
  return out;
}

describe('pages', () => {
  it('serves the console page with a strict content policy and nothing cacheable', async () => {
    await start();
    const page = await get('/');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(await page.text()).toContain('<title>Seeker</title>');
    expect((await get('/app.js')).headers.get('content-type')).toBe('text/javascript; charset=utf-8');
  });

  it('serves its own pages, and everything those pages ask it for', async () => {
    // The real folder this time, not the test's stand-in: a page that names a missing file fails here.
    const real = await ConsoleServer.start({ port: 0, deps: { engine: () => null } });
    try {
      const fetched = new Map<string, { type: string | null; text: string }>();
      const load = async (path: string) => {
        const response = await fetch(`${real.url}${path}`);
        expect(response.status, path).toBe(200);
        fetched.set(path, { type: response.headers.get('content-type'), text: await response.text() });
      };
      for (const page of ['/', '/screen']) {
        await load(page);
        expect(fetched.get(page)?.type).toBe('text/html; charset=utf-8');
        for (const [, asked] of fetched.get(page)!.text.matchAll(/(?:href|src)="(\/[^"#?]*)"/g)) {
          if (asked !== '/' && asked !== '/screen') await load(asked!);
        }
      }
      expect([...fetched.keys()].sort()).toEqual([
        '/',
        '/app.js',
        '/favicon.svg',
        '/screen',
        '/screen.js',
        '/style.css',
      ]);
      expect(fetched.get('/favicon.svg')).toMatchObject({ type: 'image/svg+xml' });
      expect(fetched.get('/favicon.svg')?.text).toContain('<svg');
      // Browsers ask for this one whatever the page says.
      await load('/favicon.ico');
      expect(fetched.get('/favicon.ico')?.type).toBe('image/svg+xml');
    } finally {
      await real.close();
    }
  });

  it('answers 404 for anything else, files outside the page included', async () => {
    await start();
    expect((await get('/../../etc/passwd')).status).toBe(404);
    expect((await get('/nope')).status).toBe(404);
    expect((await get('/screen')).status).toBe(404); // not in this test's static folder
    expect((await get('/api/nope')).status).toBe(405);
  });
});

describe('reading', () => {
  it('reports the status of the live service', async () => {
    await start({ deps: { screen: () => ({ index: 0, slide: null, deckTitle: 'Amazing Grace' }) } });
    const status = await body(await get('/api/status'));
    expect(status).toMatchObject({
      live: true,
      engine: { state: 'following', armed: false, item: { id: 'song' }, plan: { title: 'Sunday' } },
      service: { status: 'live', planTitle: 'Sunday' },
      copilot: false,
      screen: { index: 0, deckTitle: 'Amazing Grace' },
      info: { brain: 'scripted', presenter: 'memory' },
    });
  });

  it('reports plainly when nothing is live', async () => {
    await start({ live: false });
    expect(await body(await get('/api/status'))).toMatchObject({ live: false, engine: null });
    expect(await body(await get('/api/plan'))).toEqual({ plan: null });
    expect((await post('/api/arm', { armed: true })).status).toBe(409);
  });

  it('returns the plan with its slides, and the durable record', async () => {
    await start();
    const { plan: served } = await body(await get('/api/plan'));
    expect(served.items.map((item: Item) => item.cues.length)).toEqual([3, 1]);
    expect(await body(await get('/api/records?limit=5'))).toEqual({
      records: [{ kind: 'note', t: 0, at: '2026-12-27T10:00:00.000Z', text: 'hello' }],
    });
  });

  it('streams events: the recent past first, then live, resumable by id, wire frames only on request', async () => {
    await start();
    engine!.arm('test');
    audio.push(3);
    await settle();
    const first = await readEvents('/api/events', 4);
    expect(first.length).toBeGreaterThanOrEqual(4);
    expect(first.map((entry) => entry.id)).toEqual([...first.map((entry) => entry.id)].sort((a, b) => a - b));
    const types = first.map((entry) => entry.event.type);
    expect(types).toContain('engine.armed');
    expect(types).toContain('decision');
    expect(types).not.toContain('audio.level');

    // A browser that reconnects asks for what it missed.
    const last = first.at(-1)!.id;
    const pending = readEvents('/api/events', 1, { 'last-event-id': String(last) });
    await settle();
    engine!.disarm('test');
    const next = await pending;
    expect(next[0]!.id).toBeGreaterThan(last);
    expect(next[0]!.event).toMatchObject({ type: 'engine.armed', armed: false });
    expect((await readEvents(`/api/events?since=${last}`, 1))[0]!.event.type).toBe('engine.armed');
  });
});

describe('listening along', () => {
  it('passes on the sound as Seeker takes it in, from the moment somebody listens', async () => {
    await start();
    const response = await get('/api/sound');
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    audio.push(1);
    const { value } = await reader.read();
    expect(value).toHaveLength(AUDIO_FRAME_BYTES);
    await reader.cancel();
  });

  it('is not for pages of other sites, nor without the token', async () => {
    await start({ token: 'secret' });
    expect((await get('/api/sound')).status).toBe(401);
    const key = { authorization: 'Bearer secret' };
    expect((await get('/api/sound', { ...key, origin: 'http://evil.example' })).status).toBe(403);
    expect((await get('/api/sound', { ...key, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  });
});

describe('controls', () => {
  it('arms and disarms', async () => {
    await start();
    expect(await body(await post('/api/arm', { armed: true }))).toEqual({ armed: true });
    expect(engine!.armed).toBe(true);
    expect(await body(await post('/api/arm', { armed: false }))).toEqual({ armed: false });
    expect((await post('/api/arm', { armed: 'yes' })).status).toBe(400);
  });

  it('shows a slide and steps, through the arbiter, as the operator', async () => {
    await start();
    const shown = await body(await post('/api/goto', { index: 2 }));
    expect(shown.decision).toMatchObject({ fired: true, proposal: { source: 'operator', index: 2 } });
    expect(presenter.commands).toEqual([{ deckId: 'song', index: 2 }]);
    const back = await body(await post('/api/step', { delta: -1 }));
    expect(back.decision).toMatchObject({ fired: true, currentIndex: 1 });
    const bad = await body(await post('/api/goto', { index: 99 }));
    expect(bad.decision).toMatchObject({ fired: false, reason: 'out_of_range' });
    expect((await post('/api/goto', { index: 'two' })).status).toBe(400);
    expect((await post('/api/step', { delta: 5 })).status).toBe(400);
  });

  it('blanks the screen and brings the slide back', async () => {
    await start();
    await post('/api/goto', { index: 2 });
    expect((await body(await post('/api/blank', {}))).result).toMatchObject({ fired: true, currentIndex: 2 });
    expect(presenter.screen.slide).toBeNull();
    await post('/api/goto', { index: 2 });
    expect(presenter.screen.slide).not.toBeNull();
  });

  it('switches item, and says so when there is no such item', async () => {
    await start();
    expect((await post('/api/item', { id: 'talk' })).status).toBe(200);
    expect(engine!.status().item).toMatchObject({ id: 'talk' });
    expect((await post('/api/item', { id: 'nope' })).status).toBe(404);
    expect((await post('/api/item', {})).status).toBe(400);
  });

  it('stops the service through the host', async () => {
    await start();
    expect((await post('/api/stop', {})).status).toBe(202);
    await settle();
    expect(stops).toBe(1);
  });

  it('passes questions to the copilot when there is one', async () => {
    await start();
    expect((await post('/api/ask', { question: 'hello' })).status).toBe(409);
    await consoleServer.close();
    await start({
      deps: {
        ask: async (question) => {
          asked.push(question);
          if (question === 'boom') throw new Error('The copilot did not answer: model error');
          return 'Slide 2 is up.';
        },
      },
    });
    expect(await body(await post('/api/ask', { question: ' where are we? ' }))).toEqual({
      answer: 'Slide 2 is up.',
    });
    expect(asked).toEqual(['where are we?']);
    expect((await post('/api/ask', { question: '  ' })).status).toBe(400);
    const failed = await post('/api/ask', { question: 'boom' });
    expect(failed.status).toBe(502);
    expect(await body(failed)).toEqual({ error: 'The copilot did not answer: model error' });
    expect((await body(await get('/api/status'))).copilot).toBe(true);
  });
});

describe('guarding the controls', () => {
  it('refuses writes from another site, and anything that is not JSON', async () => {
    await start();
    expect((await post('/api/arm', { armed: true }, { origin: 'https://evil.example' })).status).toBe(403);
    expect(engine!.armed).toBe(false);
    const form = await fetch(`${consoleServer.url}/api/arm`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{"armed":true}',
    });
    expect(form.status).toBe(415);
    const own = await post('/api/arm', { armed: true }, { origin: consoleServer.url });
    expect(own.status).toBe(200);
    expect((await post('/api/arm', '[1]' as never)).status).toBe(400);
  });

  it('answers only to its own host name when it has no token', async () => {
    await start();
    // A page elsewhere that points a name of its own at 127.0.0.1 sends that name as Host.
    const rebound = await new Promise<number>((resolve, reject) => {
      import('node:http').then(({ default: http }) => {
        const request = http.request(
          {
            host: '127.0.0.1',
            port: consoleServer.port,
            path: '/api/status',
            headers: { host: 'evil.example' },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
          },
        );
        request.on('error', reject);
        request.end();
      });
    });
    expect(rebound).toBe(421);
  });

  it('requires the token everywhere once one is set, by header, by cookie or once in the address', async () => {
    await start({ token: 's3cret' });
    expect((await get('/api/status')).status).toBe(401);
    expect((await get('/')).status).toBe(401);
    expect((await get('/api/status', { authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await get('/api/status', { authorization: 'Bearer s3cret' })).status).toBe(200);
    expect((await get('/api/status?token=s3cret')).status).toBe(200);

    // Opening the page with the token moves it into a cookie and out of the address bar.
    const landing = await get('/?token=s3cret');
    expect(landing.status).toBe(303);
    expect(landing.headers.get('location')).toBe('/');
    const cookie = landing.headers.get('set-cookie')!;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect((await get('/api/status', { cookie: cookie.split(';')[0]! })).status).toBe(200);
    expect((await post('/api/arm', { armed: true })).status).toBe(401);
    expect((await post('/api/arm', { armed: true }, { authorization: 'Bearer s3cret' })).status).toBe(200);
  });
});
