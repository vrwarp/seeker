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
 *
 * And the rules it sets itself, because an attached session is billed by the second:
 *
 * - Once `stop()` or `detach()` has been called nothing is ever attached again, however far `start()` had got.
 * - Reattaching is bounded. A connection that dies young does not earn a fresh run of attempts, so a server that
 *   accepts and drops cannot be hammered; when the attempts run out the session is `lost`.
 * - A connection that has stopped delivering, in either direction, is dropped and replaced rather than trusted.
 */

import WebSocket from 'ws';
import { type Clock, systemClock } from '../../core/clock.ts';
import { AUDIO_FRAME_BYTES, AUDIO_FRAME_MS } from '../../core/types.ts';
import { agentFor, createInteraction, LiveApiError, type LiveEndpoint } from './http.ts';
import { readRefusal } from './reach.ts';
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
  /**
   * Start sending silence when no audio has gone out for this long; from then on one frame every 100 ms, as the
   * docs' example does, until the room is back. The docs allow a gap of 100 to 500 ms. The default, 300 ms, sits
   * above the 200 ms after which Seeker's own audio layer fills a stalled input, so the two do not both fire.
   */
  keepaliveAfterMs?: number;
  /** How much late audio may be sent in a burst, and how much is kept while the socket is down. */
  maxBurstMs?: number;
  connectTimeoutMs?: number;
  /** After the server announces a drain, how long to wait for it to close before detaching ourselves. */
  drainGraceMs?: number;
  /** Delays between attempts to reattach to the same interaction; when they run out the session is lost. */
  reattachDelaysMs?: readonly number[];
  /** A connection that lasted at least this long earns a fresh run of `reattachDelaysMs` when it drops. */
  stableAfterMs?: number;
  /**
   * Drop and replace a connection the server has sent nothing on for this long. Duplex 1 reports usage "about
   * every 15 seconds", so 45 seconds of nothing is three missed reports, and still inside the 60 seconds after
   * which the server gives up a session it cannot hear. 0 turns the check off.
   */
  stallAfterMs?: number;
  /** Drop and replace a connection that has this many bytes waiting to be sent: it has stopped taking audio. */
  maxBufferedBytes?: number;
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
  /** Function calls the server sent a second time, which were not passed on again. */
  repeatedFunctionCalls: number;
  modelAudioBytes: number;
}

/** How many answers to function calls are kept while the socket is down. */
const MAX_PENDING_RESULTS = 32;
/** How many function call ids are remembered, to recognise one the server sends again. */
const MAX_REMEMBERED_CALLS = 256;
/** Statuses of `interaction.status_update` after which the interaction is over. */
const ENDED_STATUSES = new Set(['completed', 'failed', 'cancelled', 'canceled']);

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
  /** True while silence is being sent in place of a room that has gone quiet. */
  #silent = false;
  #lastReceivedAt = 0;
  /** When the current connection was confirmed; null while there is none. */
  #liveSince: number | null = null;
  /** How far down `reattachDelaysMs` the current run of reattachments has got. */
  #attempt = 0;
  #reattaching = false;
  /** Why this side dropped the connection, when it did, for the state's detail. */
  #dropReason: string | null = null;
  /** Answers to function calls that could not be sent yet. */
  #pendingResults: ClientEvent[] = [];
  readonly #seenCalls = new Set<string>();
  #pumpAbort: AbortController | null = null;
  #drainTimer: AbortController | null = null;
  /** Aborted by `stop()` and `detach()`: ends every wait this session is in. */
  readonly #lifetime = new AbortController();
  #terminal: { resolve: () => void } | null = null;
  #stopping = false;
  #stopped: Promise<LiveUsage> | null = null;
  readonly #stats: LiveSessionStats = {
    interactionId: null,
    legs: 0,
    audioFramesSent: 0,
    keepaliveFramesSent: 0,
    lateFramesDropped: 0,
    functionCalls: 0,
    repeatedFunctionCalls: 0,
    modelAudioBytes: 0,
  };

  constructor(options: LiveSessionOptions) {
    this.#endpoint = options.endpoint;
    this.#create = options.create;
    this.#clock = options.clock ?? systemClock;
    this.#options = {
      keepaliveAfterMs: options.keepaliveAfterMs ?? 300,
      maxBurstMs: options.maxBurstMs ?? 1500,
      connectTimeoutMs: options.connectTimeoutMs ?? 10_000,
      drainGraceMs: options.drainGraceMs ?? 10_000,
      reattachDelaysMs: options.reattachDelaysMs ?? [0, 250, 500, 1000, 2000, 4000],
      stableAfterMs: options.stableAfterMs ?? 5000,
      stallAfterMs: options.stallAfterMs ?? 45_000,
      maxBufferedBytes: options.maxBufferedBytes ?? 256 * 1024,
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
        const id = await createInteraction(this.#endpoint, this.#create);
        // Stopped while the interaction was being created: it is never attached to, so nothing is billed, and
        // the server lets go of it after its idle timeout.
        if (this.#stopping) throw new LiveApiError(STOPPED_WHILE_STARTING, 0);
        this.#interactionId = id;
      }
      this.#setState('connecting');
      await this.#attach();
    } catch (error) {
      this.#stopPump();
      // `stop()` and `detach()` have already said how this session ended.
      if (this.#stopping) throw new LiveApiError(STOPPED_WHILE_STARTING, 0);
      this.#setState('failed', (error as Error).message);
      throw error;
    }
    // Read through the getter: the compiler still believes the state is the `idle` it was on entry.
    if (this.state === 'live') this.#startPump();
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

  /**
   * Answer a function call. A call belongs to the interaction, not to the connection it arrived on, so an answer
   * that cannot be sent because the connection is being replaced is kept and sent as soon as it is back. Returns
   * whether it went out now.
   */
  sendFunctionResult(callId: string, name: string, result: unknown, isError = false): boolean {
    const event: ClientEvent = {
      event_type: 'function_result',
      call_id: callId,
      name,
      is_error: isError,
      result,
    };
    if (this.#state === 'live' && this.#send(event)) return true;
    const waiting = this.#state === 'reconnecting' || this.#state === 'live' || this.#state === 'connecting';
    if (waiting && !this.#stopping) {
      this.#pendingResults.push(event);
      if (this.#pendingResults.length > MAX_PENDING_RESULTS) this.#pendingResults.shift();
    }
    return false;
  }

  /** Replace the custom functions mid-session. Duplex 1 accepts tools-only updates on API-key sessions. */
  updateTools(tools: LiveTool[]): boolean {
    return this.#send({ event_type: 'interaction.update', tools });
  }

  /**
   * End the interaction on the server and close. Resolves with the final usage, which the terminal event carries;
   * when the server does not answer in time, with the last usage it reported.
   */
  stop(): Promise<LiveUsage> {
    // Asked twice, it is still one stop: a second one must not close the socket under the first.
    this.#stopped ??= this.#stop();
    return this.#stopped;
  }

  async #stop(): Promise<LiveUsage> {
    if (
      this.#state === 'closed' ||
      this.#state === 'lost' ||
      this.#state === 'failed' ||
      this.#state === 'idle'
    ) {
      this.#stopping = true;
      this.#stopPump();
      this.#lifetime.abort();
      if (this.#state === 'idle') this.#setState('closed');
      return this.usage;
    }
    this.#stopping = true;
    this.#stopPump();
    this.#lifetime.abort();
    this.#pendingResults = [];
    const attached = this.#state === 'live' && this.#socket?.readyState === WebSocket.OPEN;
    this.#setState('completing');
    if (attached) {
      const done = new Promise<void>((resolve) => {
        this.#terminal = { resolve };
      });
      this.#send({ event_type: 'interaction.complete' });
      const wait = new AbortController();
      await Promise.race([
        done,
        this.#clock.sleep(this.#options.completeTimeoutMs, wait.signal).catch(() => undefined),
      ]);
      wait.abort();
      this.#terminal = null;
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
    this.#lifetime.abort();
    this.#pendingResults = [];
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
    if (this.#stopping) return Promise.reject(new LiveApiError(STOPPED_WHILE_STARTING, 0));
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
        // Keep what the server said, if it said anything before going quiet.
        refusal ??= new LiveApiError('The Live API did not confirm the connection in time', 0);
        socket.terminate();
      }, this.#options.connectTimeoutMs);

      socket.on('open', () => {
        if (leg !== this.#leg) return;
        this.#sendOn(socket, { event_type: 'interaction.connect', id });
      });
      socket.on('unexpected-response', (_request, response) => {
        // Not a WebSocket after all. What the server says in the body is the useful part.
        readRefusal(response, (error) => {
          refusal ??= error;
          socket.terminate();
        });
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
        this.#lastReceivedAt = this.#clock.now();
        for (const event of events) {
          if (this.#options.wire) this.#emit({ type: 'wire', direction: 'in', event: redactEvent(event) });
          if (!confirmed) {
            if (event.event_type === 'error') {
              const detail = errorOf(event);
              refusal = new LiveApiError(detail.message, 0, detail.code);
              continue;
            }
            // `interaction.connected` is the documented confirmation. Anything else that is not an error also
            // shows the server treating this socket as the interaction's client (Google's own SDK does not wait
            // for the confirmation at all), so it counts, and is then handled like any other event.
            confirmed = true;
            clearTimeout(timer);
            this.#resetCredit();
            this.#liveSince = this.#clock.now();
            this.#setState('live');
            this.#flushResults(socket);
            resolve();
            if (event.event_type === 'interaction.connected' || event.event_type === 'interaction.created') {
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
        const current = leg === this.#leg;
        if (current) this.#socket = null;
        if (!confirmed) {
          // Settled whether or not this socket is still the current one: `stop()` during the handshake makes it
          // stale, and whoever awaits the attachment must still hear that it did not happen.
          reject(
            refusal ??
              new LiveApiError(
                `The Live API closed the connection with code ${code} before confirming it`,
                0,
              ),
          );
          return;
        }
        if (current) this.#onClose(code);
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
    const reason = this.#dropReason ?? `connection closed with code ${code}`;
    this.#dropReason = null;
    void this.#reattach(reason);
  }

  /**
   * Reconnect to the same interaction, working down the configured delays; when they run out the session is
   * lost. A connection that held for `stableAfterMs` starts the delays afresh. One that died sooner carries on
   * where the last attempt left off, so a server that accepts a connection and drops it at once is given up on
   * after the same few attempts as one that refuses.
   */
  async #reattach(reason: string): Promise<void> {
    if (this.#reattaching || this.#stopping) return;
    this.#reattaching = true;
    try {
      const held = this.#liveSince === null ? 0 : this.#clock.now() - this.#liveSince;
      if (held >= this.#options.stableAfterMs) this.#attempt = 0;
      this.#liveSince = null;
      this.#setState('reconnecting', reason);
      let last = reason;
      while (this.#attempt < this.#options.reattachDelaysMs.length) {
        const delay = this.#options.reattachDelaysMs[this.#attempt] ?? 0;
        this.#attempt += 1;
        if (delay > 0) await this.#clock.sleep(delay, this.#lifetime.signal).catch(() => undefined);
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
      this.#lose(last);
    } finally {
      this.#reattaching = false;
    }
  }

  /** Nothing is left to reattach to. Whoever owns the session decides what comes next. */
  #lose(reason: string): void {
    this.#stopping = true;
    this.#stopPump();
    this.#lifetime.abort();
    this.#queue = [];
    this.#pendingResults = [];
    this.#closeSocket(1000);
    this.#setState('lost', reason);
  }

  /** Drop a connection that cannot be trusted any more; the close that follows starts the reattachment. */
  #drop(socket: WebSocket, reason: string): void {
    this.#dropReason = reason;
    socket.terminate();
  }

  #flushResults(socket: WebSocket): void {
    const pending = this.#pendingResults;
    this.#pendingResults = [];
    for (const event of pending) this.#sendOn(socket, event);
  }

  /** Let go of the current socket. Resolves once it has closed, or after a second if it does not. */
  #closeSocket(code: number): Promise<void> {
    const socket = this.#socket;
    this.#socket = null;
    this.#leg += 1; // whatever the old socket still reports is stale
    this.#liveSince = null;
    this.#drainTimer?.abort();
    this.#drainTimer = null;
    if (!socket || socket.readyState === WebSocket.CLOSED) return Promise.resolve();
    const closed = new Promise<void>((resolve) => {
      const giveUp = setTimeout(resolve, 1000);
      socket.once('close', () => {
        clearTimeout(giveUp);
        resolve();
      });
    });
    try {
      if (socket.readyState === WebSocket.OPEN) socket.close(code);
      else socket.terminate();
    } catch {
      // Nothing useful can be done about a socket that fails to close.
    }
    return closed;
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
        // Google's SDK notes that a reconnection may replay events. A call already passed on is not passed on
        // again: it would be proposed, and answered, twice.
        if (callId !== '' && this.#seenCalls.has(callId)) {
          this.#stats.repeatedFunctionCalls += 1;
          return;
        }
        this.#seenCalls.add(callId);
        if (this.#seenCalls.size > MAX_REMEMBERED_CALLS) {
          for (const oldest of this.#seenCalls) {
            this.#seenCalls.delete(oldest);
            break;
          }
        }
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
          source: this.#transcriptSources.get(id) ?? ORPHAN_SOURCE,
          text,
          final: event['transcription_type'] !== 'interim',
          transcriptId: id,
        });
        return;
      }
      case 'output.transcript.stop': {
        const id = typeof event['transcript_id'] === 'string' ? event['transcript_id'] : '';
        const source = this.#transcriptSources.get(id) ?? ORPHAN_SOURCE;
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
        // The same event reports the end of the interaction, and it is the only place a failure is reported:
        // there is no `interaction.failed` event.
        const status = typeof event['status'] === 'string' ? event['status'] : '';
        if (ENDED_STATUSES.has(status)) this.#ended(`its status became ${status}`);
        return;
      }
      case 'interaction.requires_reconnection': {
        // The server will close cleanly; `#onClose` reattaches. Should the close not come, detach ourselves:
        // after the grace period, or sooner when the server says how long is left.
        const guard = new AbortController();
        this.#drainTimer?.abort();
        this.#drainTimer = guard;
        const leg = this.#leg;
        const left = durationMs(event['time_left']);
        const grace =
          left === null ? this.#options.drainGraceMs : Math.min(this.#options.drainGraceMs, left / 2);
        void this.#clock
          .sleep(grace, guard.signal)
          .then(async () => {
            if (leg !== this.#leg || this.#stopping) return;
            this.#send({ event_type: 'interaction.disconnect' });
            // One client at a time: let the old connection finish closing before the new one asks to attach.
            await this.#closeSocket(1000);
            void this.#reattach('server asked for reconnection');
          })
          .catch(() => undefined);
        return;
      }
      case 'interaction.completed':
      case 'interaction.cancelled':
      // Both spellings are terminal in Google's SDKs.
      case 'interaction.canceled': {
        this.#adoptUsage(event['usage']);
        this.#ended(event.event_type);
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

  /** The server says the interaction is over. Expected after `stop()`; otherwise nothing is left to reattach to. */
  #ended(how: string): void {
    if (this.#terminal) {
      this.#terminal.resolve();
      this.#terminal = null;
      return;
    }
    if (this.#stopping) return;
    this.#lose(`the server ended the interaction (${how})`);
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
    this.#lastReceivedAt = this.#clock.now();
    this.#silent = false;
  }

  /** Send what the credit allows; then, while the room is quiet, silence at the pace of the clock. */
  #pump(): void {
    if (this.#state !== 'live' || this.#stopping) return;
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const now = this.#clock.now();
    if (this.#stalled(socket, now)) return;
    this.#credit = Math.min(this.#options.maxBurstMs, this.#credit + (now - this.#creditAt));
    this.#creditAt = now;
    while (this.#queue.length > 0 && this.#credit >= AUDIO_FRAME_MS) {
      const pcm = this.#queue.shift()!;
      this.#sendOn(socket, { event_type: 'input.audio.append', data: pcm.toString('base64') });
      this.#credit -= AUDIO_FRAME_MS;
      this.#lastSendAt = now;
      this.#silent = false;
      this.#stats.audioFramesSent += 1;
    }
    if (this.#queue.length > 0) return;
    if (!this.#silent && now - this.#lastSendAt >= this.#options.keepaliveAfterMs) {
      // The room has gone quiet. From here one frame of silence goes out for every 100 ms that passes, so the
      // model's clock keeps the room's pace; the gap that led here is not made up.
      this.#silent = true;
      this.#lastSendAt = now - AUDIO_FRAME_MS;
    }
    while (this.#silent && this.#credit >= AUDIO_FRAME_MS && now - this.#lastSendAt >= AUDIO_FRAME_MS) {
      this.#sendOn(socket, { event_type: 'input.audio.append', data: SILENCE_B64 });
      this.#credit -= AUDIO_FRAME_MS;
      this.#lastSendAt += AUDIO_FRAME_MS;
      this.#stats.keepaliveFramesSent += 1;
    }
  }

  /**
   * Whether the connection has stopped delivering, in which case it is dropped. Nothing received for too long, or
   * audio piling up unsent: either way the server is no longer hearing the room, and after 60 seconds of that it
   * ends the session while this side would go on believing in it.
   */
  #stalled(socket: WebSocket, now: number): boolean {
    const { stallAfterMs, maxBufferedBytes } = this.#options;
    if (stallAfterMs > 0 && now - this.#lastReceivedAt > stallAfterMs) {
      this.#drop(socket, `nothing came from the server for ${Math.round(stallAfterMs / 1000)} seconds`);
      return true;
    }
    if (socket.bufferedAmount > maxBufferedBytes) {
      this.#drop(socket, 'the connection stopped taking audio');
      return true;
    }
    return false;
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

const STOPPED_WHILE_STARTING = 'The session was stopped while it was starting';

/**
 * Whose words a transcript is taken to be when its start was never seen (it came while the connection was being
 * replaced). The room's: taken as the model's, a preacher saying "slide two" would count as the model asking for
 * a slide. Google's samples drop such fragments; Seeker keeps them for the lyric tracker, which is where the
 * room's words go and where the model's few words do no harm.
 */
const ORPHAN_SOURCE = 'user';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A duration as Google writes them ("30s", "1.5s"), or a number of seconds, in milliseconds. Null if neither. */
function durationMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value * 1000;
  if (typeof value !== 'string') return null;
  const match = /^(\d+(?:\.\d+)?)s$/.exec(value.trim());
  return match ? Number(match[1]) * 1000 : null;
}

function errorOf(event: UnknownServerEvent): { message: string; code: string | undefined } {
  const error = isObject(event['error']) ? event['error'] : {};
  return {
    message: typeof error['message'] === 'string' ? error['message'] : 'The Live API reported an error',
    code: typeof error['code'] === 'string' ? error['code'] : undefined,
  };
}
