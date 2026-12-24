/**
 * An in-process stand-in for the Live Interactions API, for tests and for running Seeker without a key.
 *
 * It speaks the documented wire protocol (see `protocol.ts` for the sources): the REST create call, the WebSocket
 * at `/v1beta/interactions/live`, `interaction.connect`, audio appends, function calls and results, completion,
 * `interaction.requires_reconnection`, the single-client rule and the idle timeout. `mock-server.test.ts` connects
 * Google's own `@google/genai` SDK to it, which pins the framing to what the real client expects.
 *
 * What it cannot do is listen: the "model" does only what a test scripts. Behaviour the documentation does not
 * specify is marked ASSUMED below; Seeker's client must not depend on those details.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { type WebSocket, WebSocketServer } from 'ws';
import {
  type CreateInteractionBody,
  DUPLEX_1,
  decodeFrame,
  isRecord,
  LIVE_1,
  type LiveTool,
  type LiveUsage,
  type UnknownServerEvent,
} from './protocol.ts';

export interface MockLiveServerOptions {
  /** The key the mock accepts. Default `test-key`. */
  apiKey?: string;
  /** Documented as 60 s for Duplex 1; tests shorten it. */
  idleTimeoutMs?: number;
  /** Documented as "about every 15 seconds". 0 disables the periodic update. */
  statusIntervalMs?: number;
  /**
   * How frames are sent. Probes of the real endpoint on 2026-12-24 received its JSON in binary WebSocket frames,
   * so that is the default; a client must decode bytes either way.
   */
  frames?: 'binary' | 'text';
}

type InteractionState = 'created' | 'connected' | 'detached' | 'completed' | 'cancelled' | 'terminated';

/** One live interaction inside the mock, with handles for a test to play the model. */
export class MockInteraction {
  readonly id: string;
  readonly body: CreateInteractionBody;
  state: InteractionState = 'created';
  /** Every non-audio client event received, in order. */
  readonly received: Record<string, unknown>[] = [];
  readonly functionResults: { call_id: string; name: string; is_error: boolean; result: unknown }[] = [];
  audioBytes = 0;
  audioChunks = 0;
  /** How many WebSocket connections have attached over the interaction's life. */
  connections = 0;
  tools: LiveTool[];
  #socket: WebSocket | null = null;
  #listeners = new Set<(event: Record<string, unknown>) => void>();
  #connectedMs = 0;
  #connectedAt: number | null = null;
  #idleTimer: NodeJS.Timeout | null = null;
  #statusTimer: NodeJS.Timeout | null = null;
  #transcripts = 0;
  #calls = 0;
  readonly #options: Required<MockLiveServerOptions>;

  constructor(id: string, body: CreateInteractionBody, options: Required<MockLiveServerOptions>) {
    this.id = id;
    this.body = body;
    this.tools = body.tools ?? [];
    this.#options = options;
    // Created but never connected: the same idle rule applies.
    this.#armIdle();
  }

  get attached(): boolean {
    return this.#socket !== null;
  }

  get usage(): LiveUsage {
    const live = this.#connectedAt === null ? 0 : Date.now() - this.#connectedAt;
    return { total_audio_seconds: Math.floor((this.#connectedMs + live) / 1000) };
  }

  /** Send any event to the attached client. Returns false when nobody is attached. */
  emit(event: Record<string, unknown>): boolean {
    if (!this.#socket) return false;
    sendFrame(this.#socket, event, this.#options.frames);
    return true;
  }

  /** Several events in one frame, as the real server may batch them. */
  emitBatch(events: Record<string, unknown>[]): boolean {
    if (!this.#socket) return false;
    sendFrame(this.#socket, { events }, this.#options.frames);
    return true;
  }

  /** The model calls a tool. Returns the call id to match the client's `function_result` against. */
  functionCall(name: string, args: Record<string, unknown>): string {
    this.#calls += 1;
    const callId = `call_${this.#calls}`;
    this.emit({ event_type: 'function_call', call_id: callId, name, arguments: args });
    return callId;
  }

  /** A complete transcript line: start, deltas (optionally with interim guesses first), stop. */
  transcript(source: 'user' | 'model', text: string, options: { interim?: string[] } = {}): string {
    const id = `tr_${this.#transcripts}`;
    this.#transcripts += 1;
    this.emit({ event_type: 'output.transcript.start', transcript_id: id, source });
    for (const guess of options.interim ?? []) {
      this.emit({
        event_type: 'output.transcript.delta',
        transcript_id: id,
        transcription_type: 'interim',
        text: guess,
      });
    }
    this.emit({
      event_type: 'output.transcript.delta',
      transcript_id: id,
      transcription_type: 'final',
      text,
    });
    this.emit({ event_type: 'output.transcript.stop', transcript_id: id });
    return id;
  }

  /** The model speaks: its transcript plus some 24 kHz audio. */
  say(text: string): void {
    this.emit({ event_type: 'output.audio.start', mime_type: 'audio/pcm;rate=24000' });
    this.emit({ event_type: 'output.audio.append', data: Buffer.alloc(4800).toString('base64') });
    this.transcript('model', text);
    this.emit({ event_type: 'output.audio.stop' });
  }

  statusUpdate(status = 'in_progress'): void {
    this.emit({
      event_type: 'interaction.status_update',
      interaction_id: this.id,
      status,
      usage: this.usage,
    });
  }

  /** The server drains this connection: the notice, then a clean close. The interaction stays alive. */
  requireReconnection(): void {
    this.emit({ event_type: 'interaction.requires_reconnection' });
    const socket = this.#socket;
    this.#detach();
    socket?.close(1000, 'reconnect');
  }

  /** The network drops: no notice, no close frame. */
  drop(): void {
    const socket = this.#socket;
    this.#detach();
    socket?.terminate();
  }

  /** The host restarts: the in-memory session is gone and later connects fail. */
  terminate(reason = 'The interaction is no longer available.'): void {
    const socket = this.#socket;
    this.#detach();
    this.state = 'terminated';
    this.#clearTimers();
    if (socket) {
      // ASSUMED: how the real server words an expired session is not documented.
      sendFrame(
        socket,
        { event_type: 'error', error: { code: 'not_found', message: reason } },
        this.#options.frames,
      );
      socket.close(1011, reason.slice(0, 100));
    }
  }

  onClientEvent(listener: (event: Record<string, unknown>) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Resolves with the first client event (already received or yet to come) that matches. */
  waitFor(
    predicate: (event: Record<string, unknown>) => boolean,
    timeoutMs = 2000,
  ): Promise<Record<string, unknown>> {
    const seen = this.received.find(predicate);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`mock interaction ${this.id}: no matching client event within ${timeoutMs} ms`));
      }, timeoutMs);
      const off = this.onClientEvent((event) => {
        if (!predicate(event)) return;
        clearTimeout(timer);
        off();
        resolve(event);
      });
    });
  }

  /** @internal Attach a client. False when another is attached: one transport at a time. */
  attach(socket: WebSocket): boolean {
    if (this.#socket) return false;
    this.#socket = socket;
    this.connections += 1;
    this.state = 'connected';
    this.#connectedAt = Date.now();
    this.#armIdle();
    if (this.#options.statusIntervalMs > 0) {
      this.#statusTimer = setInterval(() => this.statusUpdate(), this.#options.statusIntervalMs);
    }
    sendFrame(socket, { event_type: 'interaction.connected' }, this.#options.frames);
    return true;
  }

  /** @internal Keep the `interaction.connect` that attached a client, so tests can assert on it. */
  noteConnect(event: UnknownServerEvent): void {
    this.received.push(event);
    for (const listener of [...this.#listeners]) listener(event);
  }

  /** @internal The attached socket closed by itself. */
  socketClosed(socket: WebSocket): void {
    if (this.#socket !== socket) return;
    this.#detach();
  }

  /** @internal One event from the attached client. */
  handle(event: UnknownServerEvent): void {
    const type = event.event_type;
    if (type === 'input.audio.append') {
      const data = typeof event['data'] === 'string' ? event['data'] : '';
      this.audioBytes += Buffer.from(data, 'base64').length;
      this.audioChunks += 1;
      this.#armIdle();
      return;
    }
    this.received.push(event);
    for (const listener of [...this.#listeners]) listener(event);
    const duplex = this.body.model === DUPLEX_1;
    switch (type) {
      case 'function_result': {
        this.functionResults.push({
          call_id: String(event['call_id'] ?? ''),
          name: String(event['name'] ?? ''),
          is_error: event['is_error'] === true,
          result: event['result'],
        });
        return;
      }
      case 'interaction.update': {
        if (duplex && (event['system_instruction'] !== undefined || hasSearch(event['tools']))) {
          // Documented: Duplex 1 rejects system_instruction and google_search updates. ASSUMED: the error shape.
          this.emit({
            event_type: 'error',
            error: {
              code: 'invalid_request',
              message: 'gemini-live-duplex-1 accepts custom-function tools-only updates mid-session.',
            },
          });
          return;
        }
        if (Array.isArray(event['tools'])) this.tools = event['tools'] as LiveTool[];
        return;
      }
      case 'input': {
        if (duplex) {
          // Documented: no mid-session discrete text turns on Duplex 1. ASSUMED: the error shape.
          this.emit({
            event_type: 'error',
            error: {
              code: 'invalid_request',
              message: 'gemini-live-duplex-1 does not accept mid-session discrete text turns.',
            },
          });
        }
        return;
      }
      case 'interaction.complete': {
        const socket = this.#socket;
        this.#detach();
        this.state = 'completed';
        this.#clearTimers();
        if (socket)
          sendFrame(socket, { event_type: 'interaction.completed', usage: this.usage }, this.#options.frames);
        socket?.close(1000, 'completed');
        return;
      }
      case 'interaction.cancel': {
        const socket = this.#socket;
        this.#detach();
        this.state = 'cancelled';
        this.#clearTimers();
        if (socket)
          sendFrame(socket, { event_type: 'interaction.cancelled', usage: this.usage }, this.#options.frames);
        socket?.close(1000, 'cancelled');
        return;
      }
      case 'interaction.disconnect': {
        const socket = this.#socket;
        this.#detach();
        socket?.close(1000, 'detached');
        return;
      }
      default:
        return;
    }
  }

  #detach(): void {
    if (this.#connectedAt !== null) {
      this.#connectedMs += Date.now() - this.#connectedAt;
      this.#connectedAt = null;
    }
    this.#socket = null;
    if (this.#statusTimer) clearInterval(this.#statusTimer);
    this.#statusTimer = null;
    if (this.state === 'connected') {
      this.state = 'detached';
      this.#armIdle();
    }
  }

  /** Documented: idle or detached Duplex 1 sessions terminate after the idle timeout. */
  #armIdle(): void {
    if (this.#idleTimer) clearTimeout(this.#idleTimer);
    this.#idleTimer = setTimeout(() => {
      if (this.state === 'completed' || this.state === 'cancelled' || this.state === 'terminated') return;
      this.terminate('Session terminated after session_idle_timeout.');
    }, this.#options.idleTimeoutMs);
    this.#idleTimer.unref();
  }

  #clearTimers(): void {
    if (this.#idleTimer) clearTimeout(this.#idleTimer);
    if (this.#statusTimer) clearInterval(this.#statusTimer);
    this.#idleTimer = null;
    this.#statusTimer = null;
  }

  /** @internal */
  dispose(): void {
    this.#clearTimers();
    this.#socket?.terminate();
    this.#socket = null;
  }
}

function hasSearch(tools: unknown): boolean {
  return Array.isArray(tools) && tools.some((tool) => isRecord(tool) && tool['type'] === 'google_search');
}

/** The mock API: an HTTP server for the REST calls and the WebSocket endpoint on the same port. */
export class MockLiveServer {
  readonly interactions = new Map<string, MockInteraction>();
  readonly authTokens = new Map<string, string>();
  /** REST requests seen, for assertions about headers and bodies. */
  readonly requests: { method: string; path: string; apiKey: string | undefined; body: unknown }[] = [];
  /** `api-revision` headers seen on WebSocket upgrades. */
  readonly revisions: (string | undefined)[] = [];
  readonly #options: Required<MockLiveServerOptions>;
  readonly #http: http.Server;
  readonly #wss: WebSocketServer;
  #onInteraction: ((interaction: MockInteraction) => void) | null = null;
  #failNextCreate: { status: number; code: string; message: string } | null = null;

  private constructor(options: Required<MockLiveServerOptions>) {
    this.#options = options;
    this.#http = http.createServer((request, response) => this.#rest(request, response));
    this.#wss = new WebSocketServer({ noServer: true });
    this.#http.on('upgrade', (request, socket, head) => {
      const url = new URL(request.url ?? '/', 'http://mock');
      if (url.pathname !== '/v1beta/interactions/live') {
        socket.destroy();
        return;
      }
      this.#wss.handleUpgrade(request, socket, head, (ws) => this.#live(ws, request, url));
    });
  }

  static async start(options: MockLiveServerOptions = {}): Promise<MockLiveServer> {
    const server = new MockLiveServer({
      apiKey: options.apiKey ?? 'test-key',
      idleTimeoutMs: options.idleTimeoutMs ?? 60_000,
      statusIntervalMs: options.statusIntervalMs ?? 15_000,
      frames: options.frames ?? 'binary',
    });
    await new Promise<void>((resolve) => server.#http.listen(0, '127.0.0.1', resolve));
    return server;
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${(this.#http.address() as AddressInfo).port}`;
  }

  /** Called for every interaction as it is created: the place to script the model. */
  onInteraction(handler: (interaction: MockInteraction) => void): void {
    this.#onInteraction = handler;
  }

  /** The most recently created interaction. */
  get last(): MockInteraction {
    const all = [...this.interactions.values()];
    const last = all[all.length - 1];
    if (!last) throw new Error('mock server: no interaction was created');
    return last;
  }

  /** Make the next create call fail, as capacity or quota errors do. */
  failNextCreate(status: number, code: string, message: string): void {
    this.#failNextCreate = { status, code, message };
  }

  async close(): Promise<void> {
    for (const interaction of this.interactions.values()) interaction.dispose();
    for (const client of this.#wss.clients) client.terminate();
    this.#wss.close();
    this.#http.closeAllConnections();
    await new Promise<void>((resolve) => this.#http.close(() => resolve()));
  }

  #rest(request: http.IncomingMessage, response: http.ServerResponse): void {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const url = new URL(request.url ?? '/', 'http://mock');
      const apiKey = request.headers['x-goog-api-key'];
      let body: unknown;
      try {
        body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      } catch {
        fail(response, 400, 'INVALID_ARGUMENT', 'Invalid JSON payload received.');
        return;
      }
      this.requests.push({
        method: request.method ?? '',
        path: url.pathname,
        apiKey: typeof apiKey === 'string' ? apiKey : undefined,
        body,
      });
      // Both error bodies below were observed on the real endpoint on 2026-12-24.
      if (apiKey === undefined) {
        fail(response, 403, 'PERMISSION_DENIED', 'Permission denied on the service.');
        return;
      }
      if (apiKey !== this.#options.apiKey) {
        fail(response, 400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.');
        return;
      }
      if (request.method === 'POST' && url.pathname === '/v1beta/interactions') {
        this.#create(body, response);
        return;
      }
      const token = /^\/v1beta\/interactions\/([^/]+)\/auth_tokens$/.exec(url.pathname);
      if (request.method === 'POST' && token) {
        const id = decodeURIComponent(token[1]!);
        if (!this.interactions.has(id)) {
          fail(response, 404, 'NOT_FOUND', 'Interaction not found.');
          return;
        }
        const authToken = `auth_tokens/${randomBytes(32).toString('hex')}`;
        this.authTokens.set(authToken, id);
        const expires =
          isRecord(body) && typeof body['expire_time'] === 'string' ? body['expire_time'] : undefined;
        json(response, 200, {
          auth_token: authToken,
          expires_at: expires ?? new Date(Date.now() + 30 * 60_000).toISOString(),
        });
        return;
      }
      fail(response, 404, 'NOT_FOUND', `No such method: ${request.method} ${url.pathname}`);
    });
  }

  #create(body: unknown, response: http.ServerResponse): void {
    if (this.#failNextCreate) {
      const failure = this.#failNextCreate;
      this.#failNextCreate = null;
      fail(response, failure.status, failure.code, failure.message);
      return;
    }
    if (!isRecord(body)) {
      fail(response, 400, 'INVALID_ARGUMENT', 'Request body must be an object.');
      return;
    }
    const model = body['model'];
    // ASSUMED: the wording of these validation errors. The rules themselves are documented.
    if (model !== DUPLEX_1 && model !== LIVE_1) {
      fail(response, 404, 'NOT_FOUND', `Model ${String(model)} is not a Live Interactions model.`);
      return;
    }
    if (body['store'] !== false) {
      fail(response, 400, 'INVALID_ARGUMENT', 'Live Interactions sessions require "store": false.');
      return;
    }
    const config = isRecord(body['generation_config']) ? body['generation_config'] : {};
    if (model === DUPLEX_1 && config['thinking_level'] === 'minimal') {
      fail(
        response,
        400,
        'INVALID_ARGUMENT',
        'thinking_level "minimal" is not supported on gemini-live-duplex-1.',
      );
      return;
    }
    if (body['input'] !== undefined && body['input_mode'] !== 'silent') {
      fail(
        response,
        400,
        'INVALID_ARGUMENT',
        'Live sessions take create-time input only with input_mode "silent".',
      );
      return;
    }
    const id = `v1_${randomUUID().replace(/-/g, '')}`;
    const interaction = new MockInteraction(id, body as unknown as CreateInteractionBody, this.#options);
    this.interactions.set(id, interaction);
    this.#onInteraction?.(interaction);
    json(response, 200, { id, status: 'in_progress', model });
  }

  #live(socket: WebSocket, request: http.IncomingMessage, url: URL): void {
    const header = request.headers['x-goog-api-key'];
    const queryToken = url.searchParams.get('auth_token');
    const revision = request.headers['api-revision'];
    this.revisions.push(typeof revision === 'string' ? revision : undefined);
    const tokenInteraction =
      (queryToken && this.authTokens.get(queryToken)) ||
      (typeof header === 'string' && this.authTokens.get(header)) ||
      null;
    if (header !== this.#options.apiKey && !tokenInteraction) {
      // Observed on the real endpoint on 2026-12-24, close code included.
      const message = 'API key not valid. Please pass a valid API key.';
      sendFrame(
        socket,
        { error: { message, code: 'invalid_request' }, event_type: 'error' },
        this.#options.frames,
      );
      socket.close(1007, message);
      return;
    }
    let interaction: MockInteraction | null = null;
    socket.on('message', (data) => {
      let events: UnknownServerEvent[];
      try {
        events = decodeFrame(data.toString());
      } catch (error) {
        sendFrame(
          socket,
          { event_type: 'error', error: { code: 'invalid_request', message: (error as Error).message } },
          this.#options.frames,
        );
        socket.close(1007, 'invalid frame');
        return;
      }
      for (const event of events) {
        if (interaction) {
          interaction.handle(event);
          continue;
        }
        if (event.event_type !== 'interaction.connect') {
          refuse(
            socket,
            'invalid_request',
            'The first event must be interaction.connect.',
            this.#options.frames,
          );
          return;
        }
        const id = String(event['id'] ?? '');
        const found = this.interactions.get(id);
        if (tokenInteraction && tokenInteraction !== id) {
          refuse(
            socket,
            'permission_denied',
            'This auth token is scoped to another interaction.',
            this.#options.frames,
          );
          return;
        }
        // ASSUMED: the codes and wording of these three refusals.
        if (
          !found ||
          found.state === 'terminated' ||
          found.state === 'completed' ||
          found.state === 'cancelled'
        ) {
          refuse(socket, 'not_found', `Interaction ${id} is not available.`, this.#options.frames);
          return;
        }
        if (!found.attach(socket)) {
          refuse(
            socket,
            'failed_precondition',
            'Another client is attached to this interaction.',
            this.#options.frames,
          );
          return;
        }
        interaction = found;
        found.noteConnect(event);
      }
    });
    socket.on('close', () => interaction?.socketClosed(socket));
    socket.on('error', () => interaction?.socketClosed(socket));
  }
}

function refuse(socket: WebSocket, code: string, message: string, frames: 'binary' | 'text'): void {
  sendFrame(socket, { event_type: 'error', error: { code, message } }, frames);
  socket.close(1008, message.slice(0, 100));
}

/** One JSON payload as a WebSocket frame of the configured kind. */
function sendFrame(socket: WebSocket, payload: unknown, frames: 'binary' | 'text'): void {
  const text = JSON.stringify(payload);
  if (frames === 'binary') socket.send(Buffer.from(text, 'utf8'), { binary: true });
  else socket.send(text);
}

function json(response: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
  });
  response.end(text);
}

/** The error envelope as the real endpoint sends it: a one-element array. */
function fail(response: http.ServerResponse, status: number, code: string, message: string): void {
  json(response, status, [{ error: { code: status, message, status: code } }]);
}
