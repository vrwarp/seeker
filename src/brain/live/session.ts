/**
 * One Live Interactions session, kept alive for as long as an item is followed.
 *
 * The API's rules that shape this file (sources in `protocol.ts`):
 *
 * - Audio must never stop. Duplex 1 "advances on an unbroken 16 kHz audio stream"; a pause in
 *   `input.audio.append` stalls inference and, after 60 seconds, ends the session. So silence is sent as zeros
 *   whenever the room's audio is late.
 * - Audio must not arrive faster than time passes either, or the model would fall behind the room for good.
 *   A small credit lets a short backlog through after a reconnect; anything later than that is dropped.
 * - A connection lasts at most an hour. The server announces the end with `interaction.requires_reconnection`
 *   and closes cleanly; the client reconnects to the same interaction id. Reconnection is the client's job.
 * - Only one client may be attached to an interaction, and a detached Duplex 1 session is gone after 60 seconds,
 *   as is one whose host restarted. When reattaching fails the session reports itself `lost`; whoever owns it
 *   creates a new interaction and seeds it with where things stood.
 */

import WebSocket from 'ws';
import { type Clock, systemClock } from '../../core/clock.ts';
import { AUDIO_FRAME_BYTES, AUDIO_FRAME_MS } from '../../core/types.ts';
import { agentFor, createInteraction, LiveApiError, type LiveEndpoint } from './http.ts';
import {
  type ClientEvent,
  type CreateInteractionBody,
  decodeFrame,
  LIVE_API_REVISION,
  type LiveTool,
  type LiveUsage,
  liveSocketUrl,
  redactEvent,
  type UnknownServerEvent,
} from './protocol.ts';

export type LiveSessionState =
  | 'idle'
  | 'creating'
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'completing'
  | 'closed'
  | 'lost'
  | 'failed';

export type LiveSessionEvent =
  | { type: 'state'; state: LiveSessionState; detail?: string }
  | { type: 'function_call'; callId: string; name: string; args: Record<string, unknown> }
  /** `text` is one incremental piece. `final` false marks a guess the server may still retract. */
  | { type: 'transcript'; source: 'user' | 'model'; text: string; final: boolean; transcriptId: string }
  /** The utterance `transcriptId` is complete. */
  | { type: 'transcript_end'; source: 'user' | 'model'; transcriptId: string }
  | { type: 'usage'; usage: LiveUsage }
  | { type: 'error'; message: string; code?: string }
  /** Every frame in either direction, media payloads replaced by their size. For the debug view and journal. */
  | { type: 'wire'; direction: 'in' | 'out'; event: Record<string, unknown> };

export interface LiveSessionOptions {
  endpoint: LiveEndpoint;
  create: CreateInteractionBody;
  clock?: Clock;
  /** Send a frame of silence when no audio has gone out for this long. The docs allow 100 to 500 ms. */
  keepaliveAfterMs?: number;
  /** How much late audio may be sent in a burst, and how much is kept while the socket is down. */
  maxBurstMs?: number;
  connectTimeoutMs?: number;
  /** After the server announces a drain, how long to wait for it to close before detaching ourselves. */
  drainGraceMs?: number;
  /** Delays between attempts to reattach to the same interaction; when they run out the session is lost. */
  reattachDelaysMs?: readonly number[];
  completeTimeoutMs?: number;
  /** Whether `wire` events are emitted. They are numerous: ten a second for audio alone. */
  wire?: boolean;
}

export interface LiveSessionStats {
  interactionId: string | null;
  /** Connections opened, reconnects included. */
  legs: number;
  audioFramesSent: number;
  keepaliveFramesSent: number;
  /** Frames dropped because they arrived too late to send in real time. */
  lateFramesDropped: number;
  functionCalls: number;
  modelAudioBytes: number;
}

const SILENCE_B64 = Buffer.alloc(AUDIO_FRAME_BYTES).toString('base64');

export class LiveSession {
  readonly #options: Required<Omit<LiveSessionOptions, 'endpoint' | 'create' | 'clock'>>;
  readonly #endpoint: LiveEndpoint;
  readonly #create: CreateInteractionBody;
  readonly #clock: Clock;
  readonly #listeners = new Set<(event: LiveSessionEvent) => void>();
  #state: LiveSessionState = 'idle';
  #interactionId: string | null = null;
  #socket: WebSocket | null = null;
  /** Bumped for every connection so that callbacks of a dead socket can tell they are stale. */
  #leg = 0;
  #usage: LiveUsage = {};
  readonly #transcriptSources = new Map<string, 'user' | 'model'>();
  /** Frames waiting to go out, oldest first. */
  #queue: Buffer[] = [];
  /** Milliseconds of audio that may be sent right now without outrunning the clock. */
  #credit = 0;
  #creditAt = 0;
  #lastSendAt = 0;
  #pumpAbort: AbortController | null = null;
  #drainTimer: AbortController | null = null;
  #terminal: { resolve: () => void } | null = null;
  #stopping = false;
  readonly #stats: LiveSessionStats = {
    interactionId: null,
    legs: 0,
    audioFramesSent: 0,
    keepaliveFramesSent: 0,
    lateFramesDropped: 0,
    functionCalls: 0,
    modelAudioBytes: 0,
  };

  constructor(options: LiveSessionOptions) {
    this.#endpoint = options.endpoint;
    this.#create = options.create;
    this.#clock = options.clock ?? systemClock;
    this.#options = {
      keepaliveAfterMs: options.keepaliveAfterMs ?? 200,
      maxBurstMs: options.maxBurstMs ?? 1500,
      connectTimeoutMs: options.connectTimeoutMs ?? 10_000,
      drainGraceMs: options.drainGraceMs ?? 10_000,
      reattachDelaysMs: options.reattachDelaysMs ?? [0, 250, 500, 1000, 2000, 4000],
      completeTimeoutMs: options.completeTimeoutMs ?? 5000,
      wire: options.wire ?? false,
    };
  }

  get state(): LiveSessionState {
    return this.#state;
  }

  get interactionId(): string | null {
    return this.#interactionId;
  }

  get usage(): LiveUsage {
    return { ...this.#usage };
  }

  get stats(): LiveSessionStats {
    return { ...this.#stats, interactionId: this.#interactionId };
  }

  on(listener: (event: LiveSessionEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Create the interaction and attach to it. With `resumeId`, attach to an interaction that already exists
   * instead: the way back after a crash, while the server still holds it. Rejects when the API refuses.
   */
  async start(resumeId?: string): Promise<void> {
    if (this.#state !== 'idle') throw new Error(`LiveSession.start() in state ${this.#state}`);
    try {
      if (resumeId) {
        this.#interactionId = resumeId;
      } else {
        this.#setState('creating');
        this.#interactionId = await createInteraction(this.#endpoint, this.#create);
      }
      this.#setState('connecting');
      await this.#attach();
    } catch (error) {
      this.#setState('failed', (error as Error).message);
      this.#stopPump();
      throw error;
    }
    this.#startPump();
  }

  /** Queue one frame of room audio. Never blocks and never throws. */
  pushAudio(pcm: Buffer): void {
    if (this.#state === 'closed' || this.#state === 'lost' || this.#state === 'failed' || this.#stopping)
      return;
    this.#queue.push(pcm);
    const keep = Math.max(1, Math.floor(this.#options.maxBurstMs / AUDIO_FRAME_MS));
    while (this.#queue.length > keep) {
      this.#queue.shift();
      this.#stats.lateFramesDropped += 1;
    }
    this.#pump();
  }

  /** Answer a function call. Dropped silently when the session is not attached: the model has moved on. */
  sendFunctionResult(callId: string, name: string, result: unknown, isError = false): boolean {
    return this.#send({ event_type: 'function_result', call_id: callId, name, is_error: isError, result });
  }

  /** Replace the custom functions mid-session. Duplex 1 accepts tools-only updates on API-key sessions. */
  updateTools(tools: LiveTool[]): boolean {
    return this.#send({ event_type: 'interaction.update', tools });
  }

  /**
   * End the interaction on the server and close. Resolves with the final usage, which the terminal event carries;
   * when the server does not answer in time, with the last usage it reported.
   */
  async stop(): Promise<LiveUsage> {
    if (
      this.#state === 'closed' ||
      this.#state === 'lost' ||
      this.#state === 'failed' ||
      this.#state === 'idle'
    ) {
      this.#stopPump();
      if (this.#state === 'idle') this.#setState('closed');
      return this.usage;
    }
    this.#stopping = true;
    this.#stopPump();
    const attached = this.#state === 'live' && this.#socket?.readyState === WebSocket.OPEN;
    this.#setState('completing');
    if (attached) {
      const done = new Promise<void>((resolve) => {
        this.#terminal = { resolve };
      });
      this.#send({ event_type: 'interaction.complete' });
      await Promise.race([done, this.#clock.sleep(this.#options.completeTimeoutMs)]);
    }
    this.#closeSocket(1000);
    this.#setState('closed');
    return this.usage;
  }

  /**
   * Let go of the connection but leave the interaction alive on the server, so that another process can attach
   * to it with `start(resumeId)`. Duplex 1 keeps a detached interaction for 60 seconds.
   */
  detach(): string | null {
    this.#stopping = true;
    this.#stopPump();
    this.#send({ event_type: 'interaction.disconnect' });
    this.#closeSocket(1000);
    this.#setState('closed');
    return this.#interactionId;
  }

  // -----------------------------------------------------------------------------------------------------
  // Connection
  // -----------------------------------------------------------------------------------------------------

  /** Open a socket, attach to the interaction and resolve once the server confirms. */
  #attach(): Promise<void> {
    const id = this.#interactionId;
    if (!id) return Promise.reject(new Error('No interaction to attach to'));
    const leg = ++this.#leg;
    this.#stats.legs += 1;
    const url = liveSocketUrl(
      this.#endpoint.baseUrl ?? 'https://generativelanguage.googleapis.com',
      this.#endpoint.apiVersion,
    );
    const socket = new WebSocket(url, {
      agent: agentFor(this.#endpoint),
      headers: { 'x-goog-api-key': this.#endpoint.apiKey, 'api-revision': LIVE_API_REVISION },
      handshakeTimeout: this.#options.connectTimeoutMs,
    });
    this.#socket = socket;

    return new Promise<void>((resolve, reject) => {
      let confirmed = false;
      let refusal: LiveApiError | null = null;
      const timer = setTimeout(() => {
        if (confirmed) return;
        refusal = new LiveApiError('The Live API did not confirm the connection in time', 0);
        socket.terminate();
      }, this.#options.connectTimeoutMs);

      socket.on('open', () => {
        if (leg !== this.#leg) return;
        this.#sendOn(socket, { event_type: 'interaction.connect', id });
      });
      socket.on('unexpected-response', (_request, response) => {
        refusal = new LiveApiError(
          `The Live API refused the WebSocket upgrade with HTTP ${response.statusCode}`,
          response.statusCode ?? 0,
        );
        response.resume();
        socket.terminate();
      });
      socket.on('message', (data) => {
        if (leg !== this.#leg) return;
        let events: UnknownServerEvent[];
        try {
          events = decodeFrame(data.toString());
        } catch (error) {
          this.#emit({ type: 'error', message: (error as Error).message, code: 'protocol' });
          return;
        }
        for (const event of events) {
          if (this.#options.wire) this.#emit({ type: 'wire', direction: 'in', event: redactEvent(event) });
          if (!confirmed) {
            if (event.event_type === 'interaction.connected' || event.event_type === 'interaction.created') {
              confirmed = true;
              clearTimeout(timer);
              this.#resetCredit();
              this.#setState('live');
              resolve();
              continue;
            }
            if (event.event_type === 'error') {
              const detail = errorOf(event);
              refusal = new LiveApiError(detail.message, 0, detail.code);
              continue;
            }
          }
          this.#handle(event);
        }
      });
      socket.on('error', (error) => {
        if (!confirmed && !refusal)
          refusal = new LiveApiError(`The Live API connection failed: ${error.message}`, 0);
      });
      socket.on('close', (code) => {
        clearTimeout(timer);
        if (leg !== this.#leg) return;
        this.#socket = null;
        if (!confirmed) {
          reject(
            refusal ??
              new LiveApiError(
                `The Live API closed the connection with code ${code} before confirming it`,
                0,
              ),
          );
          return;
        }
        this.#onClose(code);
      });
    });
  }

  /** The attached socket closed. Decide between finished, reattach and lost. */
  #onClose(code: number): void {
    this.#drainTimer?.abort();
    this.#drainTimer = null;
    if (this.#terminal) {
      this.#terminal.resolve();
      this.#terminal = null;
      return;
    }
    if (this.#stopping || this.#state === 'closed' || this.#state === 'completing') return;
    void this.#reattach(`connection closed with code ${code}`);
  }

  /** Reconnect to the same interaction. Runs the configured delays out before giving the session up. */
  async #reattach(reason: string): Promise<void> {
    this.#setState('reconnecting', reason);
    let last = reason;
    for (const delay of this.#options.reattachDelaysMs) {
      if (delay > 0) await this.#clock.sleep(delay).catch(() => undefined);
      if (this.#stopping) return;
      try {
        await this.#attach();
        this.#pump();
        return;
      } catch (error) {
        last = (error as Error).message;
        if (this.#stopping) return;
      }
    }
    this.#stopPump();
    this.#queue = [];
    this.#setState('lost', last);
  }

  #closeSocket(code: number): void {
    const socket = this.#socket;
    this.#socket = null;
    this.#leg += 1; // whatever the old socket still reports is stale
    this.#drainTimer?.abort();
    this.#drainTimer = null;
    if (!socket) return;
    try {
      if (socket.readyState === WebSocket.OPEN) socket.close(code);
      else socket.terminate();
    } catch {
      // Nothing useful can be done about a socket that fails to close.
    }
  }

  // -----------------------------------------------------------------------------------------------------
  // Server events
  // -----------------------------------------------------------------------------------------------------

  #handle(event: UnknownServerEvent): void {
    switch (event.event_type) {
      case 'function_call': {
        const callId = typeof event['call_id'] === 'string' ? event['call_id'] : '';
        const name = typeof event['name'] === 'string' ? event['name'] : '';
        const args = isObject(event['arguments']) ? event['arguments'] : {};
        this.#stats.functionCalls += 1;
        this.#emit({ type: 'function_call', callId, name, args });
        return;
      }
      case 'output.transcript.start': {
        const id = typeof event['transcript_id'] === 'string' ? event['transcript_id'] : '';
        this.#transcriptSources.set(id, event['source'] === 'user' ? 'user' : 'model');
        return;
      }
      case 'output.transcript.delta': {
        const id = typeof event['transcript_id'] === 'string' ? event['transcript_id'] : '';
        const text = typeof event['text'] === 'string' ? event['text'] : '';
        this.#emit({
          type: 'transcript',
          source: this.#transcriptSources.get(id) ?? 'model',
          text,
          final: event['transcription_type'] !== 'interim',
          transcriptId: id,
        });
        return;
      }
      case 'output.transcript.stop': {
        const id = typeof event['transcript_id'] === 'string' ? event['transcript_id'] : '';
        const source = this.#transcriptSources.get(id) ?? 'model';
        this.#transcriptSources.delete(id);
        this.#emit({ type: 'transcript_end', source, transcriptId: id });
        return;
      }
      case 'output.audio.append': {
        // The model's voice. Seeker never plays it; only its size is kept.
        const data = typeof event['data'] === 'string' ? event['data'] : '';
        this.#stats.modelAudioBytes += Buffer.byteLength(data, 'base64');
        return;
      }
      case 'interaction.status_update': {
        this.#adoptUsage(event['usage']);
        return;
      }
      case 'interaction.requires_reconnection': {
        // The server will close cleanly; `#onClose` reattaches. Should the close not come, detach ourselves.
        const guard = new AbortController();
        this.#drainTimer = guard;
        const leg = this.#leg;
        void this.#clock
          .sleep(this.#options.drainGraceMs, guard.signal)
          .then(() => {
            if (leg !== this.#leg || this.#stopping) return;
            this.#send({ event_type: 'interaction.disconnect' });
            this.#closeSocket(1000);
            void this.#reattach('server asked for reconnection');
          })
          .catch(() => undefined);
        return;
      }
      case 'interaction.completed':
      case 'interaction.cancelled': {
        this.#adoptUsage(event['usage']);
        if (this.#terminal) {
          this.#terminal.resolve();
          this.#terminal = null;
          return;
        }
        // The server ended the interaction without being asked: nothing is left to reattach to.
        this.#stopping = true;
        this.#stopPump();
        this.#closeSocket(1000);
        this.#setState('lost', `the server ended the interaction (${event.event_type})`);
        return;
      }
      case 'error': {
        const detail = errorOf(event);
        this.#emit({ type: 'error', message: detail.message, code: detail.code });
        return;
      }
      default:
        // `output.audio.start/stop`, `step.*`, `media.*` and anything new: nothing to do.
        return;
    }
  }

  #adoptUsage(usage: unknown): void {
    if (!isObject(usage)) return;
    const next: LiveUsage = { ...this.#usage };
    for (const key of USAGE_KEYS) {
      const value = usage[key];
      if (typeof value === 'number' && Number.isFinite(value)) next[key] = value;
    }
    this.#usage = next;
    this.#emit({ type: 'usage', usage: { ...next } });
  }

  // -----------------------------------------------------------------------------------------------------
  // Audio out
  // -----------------------------------------------------------------------------------------------------

  #resetCredit(): void {
    this.#credit = this.#options.maxBurstMs;
    this.#creditAt = this.#clock.now();
    this.#lastSendAt = this.#clock.now();
  }

  /** Send what the credit allows; then, if the room has been quiet too long, one frame of silence. */
  #pump(): void {
    if (this.#state !== 'live') return;
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const now = this.#clock.now();
    this.#credit = Math.min(this.#options.maxBurstMs, this.#credit + (now - this.#creditAt));
    this.#creditAt = now;
    while (this.#queue.length > 0 && this.#credit >= AUDIO_FRAME_MS) {
      const pcm = this.#queue.shift()!;
      this.#sendOn(socket, { event_type: 'input.audio.append', data: pcm.toString('base64') });
      this.#credit -= AUDIO_FRAME_MS;
      this.#lastSendAt = now;
      this.#stats.audioFramesSent += 1;
    }
    if (
      this.#queue.length === 0 &&
      now - this.#lastSendAt >= this.#options.keepaliveAfterMs &&
      this.#credit >= AUDIO_FRAME_MS
    ) {
      this.#sendOn(socket, { event_type: 'input.audio.append', data: SILENCE_B64 });
      this.#credit -= AUDIO_FRAME_MS;
      this.#lastSendAt = now;
      this.#stats.keepaliveFramesSent += 1;
    }
  }

  /** A steady tick, so that silence goes out even when nobody calls `pushAudio`. */
  #startPump(): void {
    const abort = new AbortController();
    this.#pumpAbort = abort;
    const tick = Math.max(20, Math.floor(AUDIO_FRAME_MS / 2));
    void (async () => {
      while (!abort.signal.aborted) {
        try {
          await this.#clock.sleep(tick, abort.signal);
        } catch {
          return;
        }
        this.#pump();
      }
    })();
  }

  #stopPump(): void {
    this.#pumpAbort?.abort();
    this.#pumpAbort = null;
  }

  // -----------------------------------------------------------------------------------------------------
  // Plumbing
  // -----------------------------------------------------------------------------------------------------

  #send(event: ClientEvent): boolean {
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    this.#sendOn(socket, event);
    return true;
  }

  #sendOn(socket: WebSocket, event: ClientEvent): void {
    try {
      socket.send(JSON.stringify(event));
    } catch {
      return; // the close handler deals with a socket that died under us
    }
    if (this.#options.wire) this.#emit({ type: 'wire', direction: 'out', event: redactEvent(event) });
  }

  #setState(state: LiveSessionState, detail?: string): void {
    if (this.#state === state) return;
    this.#state = state;
    this.#emit({ type: 'state', state, detail });
  }

  #emit(event: LiveSessionEvent): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // A listener's failure must not take the session down with it.
      }
    }
  }
}

const USAGE_KEYS = [
  'total_audio_seconds',
  'total_audio_video_seconds',
  'total_standby_seconds',
  'total_input_tokens',
  'total_cached_tokens',
  'total_output_tokens',
  'total_thought_tokens',
  'total_tokens',
] as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorOf(event: UnknownServerEvent): { message: string; code: string | undefined } {
  const error = isObject(event['error']) ? event['error'] : {};
  return {
    message: typeof error['message'] === 'string' ? error['message'] : 'The Live API reported an error',
    code: typeof error['code'] === 'string' ? error['code'] : undefined,
  };
}
