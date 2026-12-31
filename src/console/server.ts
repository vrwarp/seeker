/**
 * The operator console's server: Seeker in a browser tab on the desk machine (or a tablet on the same network).
 *
 * It serves one page and a small JSON API: what Seeker is doing, a live stream of everything that happens, the
 * controls (arm, disarm, show a slide, stop) and the copilot. It holds no state of its own beyond a buffer of
 * recent events, so it can be restarted or left out without touching the service.
 *
 * The API can change the slides, so it is guarded: it listens on the loopback address unless told otherwise,
 * refuses requests whose Host or Origin is not its own (a web page elsewhere must not be able to reach it), and
 * requires a token as soon as it is opened to the network.
 */

import { readFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import type { AudioFrame, DeckSlide, Plan, SeekerEvent } from '../core/types.ts';
import type { Engine, EngineStatus } from '../engine/engine.ts';
import type { RecordData, ServiceState } from '../harness/records.ts';

/** A listener this far behind (two seconds of sound, in bytes) misses some rather than hear it ever later. */
const SOUND_BACKLOG = 2 * 32_000;

/** What the console needs from the program around it. Everything is optional except the engine accessor. */
export interface ConsoleDeps {
  engine(): Engine | null;
  service?(): Promise<ServiceState>;
  records?(limit: number): Promise<RecordData[]>;
  /** The copilot, when one is configured. */
  ask?(question: string): Promise<string>;
  /** What the in-memory presenter is showing, when that is the presenter in use. */
  screen?(): { index: number | null; slide: DeckSlide | null; deckTitle: string | null } | null;
  /** End the service. */
  stop?(): Promise<void>;
  /** Shown in the page's footer: what is plugged in. */
  info?: Record<string, string>;
}

/** Something a page of its own asks the program for, beside what every console has. */
export interface ConsoleAction {
  /** What came is a JSON object; what is answered is sent as JSON. Rejects with what a person should read. */
  run(body: Record<string, unknown>): Promise<unknown>;
  /** The largest request, in bytes. Default: 64 KiB. */
  largest?: number;
}

export interface ConsoleOptions {
  host?: string;
  port?: number;
  /** When set, every request must carry it (header, cookie or `?token=`). */
  token?: string;
  deps: ConsoleDeps;
  /** Where the page's files are. Default: the `static` folder beside this file. */
  staticDir?: string;
  /** By method and path, such as `POST /api/place`. A POST is guarded as the console's own are. */
  actions?: Record<string, ConsoleAction>;
  /** How many events are kept for a browser that connects late. */
  keep?: number;
}

export interface ConsoleStatus {
  live: boolean;
  engine: EngineStatus | null;
  service: ServiceState | null;
  copilot: boolean;
  screen: ReturnType<NonNullable<ConsoleDeps['screen']>>;
  info: Record<string, string>;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const PAGES: Record<string, string> = {
  '/': 'index.html',
  '/screen': 'screen.html',
  '/app.js': 'app.js',
  '/screen.js': 'screen.js',
  '/listen.js': 'listen.js',
  '/style.css': 'style.css',
  '/favicon.svg': 'favicon.svg',
  // Browsers ask for this one unprompted; the pages point at the SVG, and this keeps the others quiet.
  '/favicon.ico': 'favicon.svg',
};

/** The same for every page, so a page in a folder of its own has them from here. */
const SHARED = new Set(['listen.js', 'favicon.svg']);

export class ConsoleServer {
  readonly #options: ConsoleOptions;
  readonly #server: http.Server;
  readonly #staticDir: string;
  readonly #clients = new Set<{ response: http.ServerResponse; wire: boolean }>();
  /** Recent events under the console's own numbering, which keeps counting across engines. */
  readonly #recent: { id: number; event: SeekerEvent }[] = [];
  /** Browsers listening along. */
  readonly #ears = new Set<http.ServerResponse>();
  #nextId = 1;
  #detach: (() => void) | null = null;
  #heartbeat: NodeJS.Timeout | null = null;

  private constructor(options: ConsoleOptions) {
    this.#options = options;
    this.#staticDir = options.staticDir ?? join(import.meta.dirname, 'static');
    this.#server = http.createServer((request, response) => {
      this.#handle(request, response).catch((error) => {
        if (!response.headersSent) sendJson(response, 500, { error: (error as Error).message });
        else response.end();
      });
    });
  }

  static async start(options: ConsoleOptions): Promise<ConsoleServer> {
    const server = new ConsoleServer(options);
    await new Promise<void>((resolve, reject) => {
      server.#server.once('error', reject);
      server.#server.listen(options.port ?? 8484, options.host ?? '127.0.0.1', () => resolve());
    });
    server.#heartbeat = setInterval(() => {
      for (const client of server.#clients) client.response.write(': ping\n\n');
    }, 15_000);
    server.#heartbeat.unref();
    return server;
  }

  get port(): number {
    return (this.#server.address() as AddressInfo).port;
  }

  get url(): string {
    const host = this.#options.host ?? '127.0.0.1';
    return `http://${host.includes(':') ? `[${host}]` : host}:${this.port}`;
  }

  /** Follow an engine's events. Called whenever a service starts or resumes; null when it ends. */
  attach(engine: Engine | null): void {
    this.#detach?.();
    this.#detach = null;
    if (!engine) return;
    // What the engine did before the console was listening still belongs on the screen.
    for (const event of engine.log.recent()) this.#publish(event);
    const events = engine.on((event) => this.#publish(event));
    const sound = engine.onSound((frame) => this.#play(frame));
    this.#detach = () => {
      events();
      sound();
    };
  }

  async close(): Promise<void> {
    this.#detach?.();
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    for (const client of this.#clients) client.response.end();
    this.#clients.clear();
    for (const response of this.#ears) response.end();
    this.#ears.clear();
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #play(frame: AudioFrame): void {
    for (const response of this.#ears) {
      if (response.writableLength < SOUND_BACKLOG) response.write(frame.pcm);
    }
  }

  #publish(event: SeekerEvent): void {
    const id = this.#nextId;
    this.#nextId += 1;
    const wire = event.type === 'brain.wire';
    if (!wire && event.type !== 'audio.level') {
      this.#recent.push({ id, event });
      const keep = this.#options.keep ?? 1000;
      if (this.#recent.length > keep) this.#recent.splice(0, this.#recent.length - keep);
    }
    const frame = `id: ${id}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of this.#clients) {
      if (wire && !client.wire) continue;
      client.response.write(frame);
    }
  }

  // -----------------------------------------------------------------------------------------------------

  async #handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://console');
    const method = request.method ?? 'GET';
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('cache-control', 'no-store');

    if (!this.#hostAllowed(request)) {
      sendJson(response, 421, { error: 'This console does not answer to that host name.' });
      return;
    }
    const auth = this.#authorise(request, url);
    if (!auth.ok) {
      sendJson(response, 401, { error: 'A token is required. Open the console with ?token=...' });
      return;
    }
    if (auth.setCookie) {
      // The token arrived in the address bar: keep it in a cookie and get it out of the URL.
      response.setHeader(
        'set-cookie',
        `seeker_token=${encodeURIComponent(auth.setCookie)}; HttpOnly; SameSite=Strict; Path=/`,
      );
      if (method === 'GET' && !url.pathname.startsWith('/api/')) {
        url.searchParams.delete('token');
        response.writeHead(303, { location: `${url.pathname}${url.search}` });
        response.end();
        return;
      }
    }

    if (method === 'GET' && PAGES[url.pathname]) {
      await this.#static(PAGES[url.pathname]!, response);
      return;
    }
    if (!url.pathname.startsWith('/api/')) {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }

    const deps = this.#options.deps;
    const route = `${method} ${url.pathname}`;
    if (route === 'GET /api/status') {
      sendJson(response, 200, await this.#status());
      return;
    }
    if (route === 'GET /api/plan') {
      const plan: Plan | null = deps.engine()?.plan ?? null;
      sendJson(response, 200, { plan });
      return;
    }
    if (route === 'GET /api/records') {
      const limit = clampInt(url.searchParams.get('limit'), 1, 500, 50);
      sendJson(response, 200, { records: deps.records ? await deps.records(limit) : [] });
      return;
    }
    if (route === 'GET /api/events') {
      this.#stream(request, response, url);
      return;
    }
    if (route === 'GET /api/sound') {
      // It is what the microphones in the room pick up: for the console's own page, not for one elsewhere.
      if (!sameOrigin(request) || request.headers['sec-fetch-site'] === 'cross-site') {
        sendJson(response, 403, { error: 'Requests from other sites are refused.' });
        return;
      }
      // Raw sound from this moment on: 16 kHz, one channel, 16 bits, little-endian.
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'x-accel-buffering': 'no' });
      response.flushHeaders();
      this.#ears.add(response);
      response.on('close', () => this.#ears.delete(response));
      return;
    }

    const action = this.#options.actions?.[route];
    if (action && method === 'GET') {
      sendJson(response, 200, await action.run({}));
      return;
    }

    if (method !== 'POST') {
      sendJson(response, 405, { error: 'Method not allowed' });
      return;
    }
    // Writes: only from the console's own page, and only as JSON, which a cross-site form cannot send.
    if (!sameOrigin(request)) {
      sendJson(response, 403, { error: 'Requests from other sites are refused.' });
      return;
    }
    if (!(request.headers['content-type'] ?? '').startsWith('application/json')) {
      sendJson(response, 415, { error: 'Send JSON.' });
      return;
    }
    let body: Record<string, unknown>;
    try {
      body = await readJson(request, action?.largest);
    } catch (error) {
      sendJson(response, 400, { error: (error as Error).message });
      return;
    }

    if (action) {
      try {
        sendJson(response, 200, (await action.run(body)) ?? { ok: true });
      } catch (error) {
        sendJson(response, 400, { error: (error as Error).message });
      }
      return;
    }
    if (route === 'POST /api/ask') {
      if (!deps.ask) {
        sendJson(response, 409, { error: 'The copilot is not configured.' });
        return;
      }
      const question = typeof body['question'] === 'string' ? body['question'].trim() : '';
      if (question === '') {
        sendJson(response, 400, { error: 'Ask a question.' });
        return;
      }
      try {
        sendJson(response, 200, { answer: await deps.ask(question) });
      } catch (error) {
        sendJson(response, 502, { error: (error as Error).message });
      }
      return;
    }
    if (route === 'POST /api/stop') {
      if (!deps.stop) {
        sendJson(response, 409, { error: 'Stopping from the console is not available.' });
        return;
      }
      sendJson(response, 202, { ok: true });
      void deps.stop();
      return;
    }

    const engine = deps.engine();
    if (!engine) {
      sendJson(response, 409, { error: 'Seeker is not following a service right now.' });
      return;
    }
    switch (route) {
      case 'POST /api/arm': {
        if (typeof body['armed'] !== 'boolean') {
          sendJson(response, 400, { error: 'armed must be true or false.' });
          return;
        }
        if (body['armed']) engine.arm('console');
        else engine.disarm('console');
        sendJson(response, 200, { armed: engine.armed });
        return;
      }
      case 'POST /api/goto': {
        if (typeof body['index'] !== 'number' || !Number.isInteger(body['index'])) {
          sendJson(response, 400, { error: 'index must be a whole number.' });
          return;
        }
        sendJson(response, 200, { decision: await engine.goTo(body['index']) });
        return;
      }
      case 'POST /api/blank': {
        sendJson(response, 200, { result: await engine.blank() });
        return;
      }
      case 'POST /api/step': {
        if (body['delta'] !== 1 && body['delta'] !== -1) {
          sendJson(response, 400, { error: 'delta must be 1 or -1.' });
          return;
        }
        sendJson(response, 200, { decision: await engine.step(body['delta']) });
        return;
      }
      case 'POST /api/item': {
        if (typeof body['id'] !== 'string') {
          sendJson(response, 400, { error: 'id must name an item of the plan.' });
          return;
        }
        try {
          await engine.selectItem(body['id']);
          sendJson(response, 200, { ok: true });
        } catch (error) {
          sendJson(response, 404, { error: (error as Error).message });
        }
        return;
      }
      default:
        sendJson(response, 404, { error: 'Not found' });
    }
  }

  async #status(): Promise<ConsoleStatus> {
    const deps = this.#options.deps;
    const engine = deps.engine();
    return {
      live: engine !== null && engine.state === 'following',
      engine: engine ? engine.status() : null,
      service: deps.service ? await deps.service().catch(() => null) : null,
      copilot: deps.ask !== undefined,
      screen: deps.screen?.() ?? null,
      info: deps.info ?? {},
    };
  }

  /** Server-sent events: what the browser missed since `since`, then everything as it happens. */
  #stream(request: http.IncomingMessage, response: http.ServerResponse, url: URL): void {
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    const header = request.headers['last-event-id'];
    const since = clampInt(
      typeof header === 'string' ? header : url.searchParams.get('since'),
      0,
      Number.MAX_SAFE_INTEGER,
      0,
    );
    for (const { id, event } of this.#recent) {
      if (id > since) response.write(`id: ${id}\ndata: ${JSON.stringify(event)}\n\n`);
    }
    const client = { response, wire: url.searchParams.get('wire') === '1' };
    this.#clients.add(client);
    request.on('close', () => this.#clients.delete(client));
  }

  async #static(name: string, response: http.ServerResponse): Promise<void> {
    try {
      const folder = SHARED.has(name) ? join(import.meta.dirname, 'static') : this.#staticDir;
      const body = await readFile(join(folder, name));
      response.writeHead(200, {
        'content-type': TYPES[extname(name)] ?? 'application/octet-stream',
        // The page talks to this server and nobody else.
        'content-security-policy':
          "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      });
      response.end(body);
    } catch {
      sendJson(response, 404, { error: `The console page is missing (${name}).` });
    }
  }

  /**
   * On the loopback address the Host header must be a loopback name: otherwise a page on another site could
   * point a name of its own at 127.0.0.1 and talk to the console (DNS rebinding). With a token, any name may
   * be used, because then the token is what protects.
   */
  #hostAllowed(request: http.IncomingMessage): boolean {
    if (this.#options.token) return true;
    const host = (request.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '[::1]' ||
      host === (this.#options.host ?? '').toLowerCase()
    );
  }

  #authorise(request: http.IncomingMessage, url: URL): { ok: boolean; setCookie?: string } {
    const token = this.#options.token;
    if (!token) return { ok: true };
    const header = request.headers.authorization;
    if (header === `Bearer ${token}`) return { ok: true };
    const cookie = /(?:^|;\s*)seeker_token=([^;]+)/.exec(request.headers.cookie ?? '');
    if (cookie && decodeURIComponent(cookie[1]!) === token) return { ok: true };
    if (url.searchParams.get('token') === token) return { ok: true, setCookie: token };
    return { ok: false };
  }
}

/** A browser sends Origin on cross-site requests; one that differs from our own Host is another site. */
function sameOrigin(request: http.IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (origin === undefined) return true; // not a browser, or a same-origin request from an older one
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

function readJson(request: http.IncomingMessage, largest = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > largest) {
        reject(new Error('The request is too large.'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('error', reject);
    request.on('end', () => {
      try {
        const parsed: unknown = chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          reject(new Error('Send a JSON object.'));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error('The request is not valid JSON.'));
      }
    });
  });
}

function sendJson(response: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
  });
  response.end(text);
}

function clampInt(raw: string | null, min: number, max: number, fallback: number): number {
  const value = raw === null ? Number.NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}
