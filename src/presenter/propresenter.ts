/**
 * ProPresenter 7 presenter driver: reads the live presentation and triggers slides over ProPresenter's HTTP
 * Network API.
 *
 * Every path and field used here was checked against Renewed Vision's OpenAPI document on 2026-12-24.
 * `propresenter-api.md`, beside this file, quotes what is relied on and lists what that document leaves open.
 * Two of the open points decide how slides are numbered below, so know them before trusting it in a service:
 *
 * - A slide's index is its position among all slides of all groups, in the order ProPresenter returns them,
 *   and disabled slides are counted. The document does not say whether a disabled slide takes an index.
 * - The document says the index "respects the selected arrangement of cues", but not whether the list of
 *   groups does. The numbering is right while a presentation plays in the order its groups are stored.
 *
 * Because neither could be tried on a real ProPresenter, the driver also answers `screenText()`: the words on
 * screen, which Seeker compares with the slide it believes is showing. A numbering that is off shows up there
 * the first time a slide comes up, including while Seeker only watches a person run the service.
 *
 * The driver never moves relatively ("next"). Every trigger names the presentation and the slide, so
 * repeating one cannot skip a slide.
 */

import type { Deck, DeckRef, DeckSlide, Presenter, PresenterInfo } from '../core/types.ts';

const DRIVER = 'propresenter';
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_TIMEOUT_MS = 2000;

/**
 * The port in the server address of the OpenAPI document. Real machines differ: the one to use is the port
 * that ProPresenter > Settings > Network shows.
 */
export const DEFAULT_PROPRESENTER_PORT = 50001;

const VERSION_PATH = '/version';
const ACTIVE_PRESENTATION_PATH = '/v1/presentation/active';
const SLIDE_INDEX_PATH = '/v1/presentation/slide_index';
const STATUS_SLIDE_PATH = '/v1/status/slide';
const CLEAR_SLIDE_PATH = '/v1/clear/layer/slide';

/**
 * Sent with every request, so that each one gets a connection of its own. Node's `fetch` otherwise keeps
 * connections open and reuses them, and a request sent on one that ProPresenter has just closed fails
 * outright. A trigger lost that way is a missed slide.
 */
const ONE_CONNECTION_EACH = { connection: 'close' };

/** Where ProPresenter's Network API listens, and how long to wait for it. */
export interface ProPresenterOptions {
  /** Default `127.0.0.1`: Seeker normally runs on the ProPresenter machine. */
  host?: string;
  /** The port shown in ProPresenter > Settings > Network. Default 50001. */
  port?: number;
  /** Default `http`, as in the server address of the OpenAPI document. */
  protocol?: 'http' | 'https';
  /** Longest wait for one complete answer, in milliseconds. Default 2000. */
  timeoutMs?: number;
  /** Stand-in for the global `fetch`, for tests. */
  fetch?: typeof fetch;
}

/**
 * What ProPresenter says is on screen: a slide of a presentation, or no slide at all (both fields null).
 *
 * `presentationId` is the presentation's UUID as ProPresenter spells it, so compare it ignoring case.
 * `index` uses the numbering that `ProPresenterPresenter.goTo` takes.
 */
export type SlideIndexChange =
  | { presentationId: string; index: number }
  | { presentationId: null; index: null };

/** Settings for `watchSlideIndex`: where ProPresenter is, and how patiently to reconnect. */
export interface WatchSlideIndexOptions extends ProPresenterOptions {
  /** Wait before the first reconnect; it doubles after each further failure. Default 250. */
  reconnectMinMs?: number;
  /** Longest wait between reconnects. Default 5000. */
  reconnectMaxMs?: number;
  /** Told why each stream ended or could not be read, for the log. The watcher carries on regardless. */
  onError?: (error: Error) => void;
}

interface Reply {
  status: number;
  statusText: string;
  body: string;
}

/** A request that got no usable answer. `connect()` turns the first two kinds into its set-up hint. */
class TransportError extends Error {
  readonly kind: 'unreachable' | 'timeout' | 'closed';
  /** The cause on its own, short enough to quote inside another message. */
  readonly reason: string;

  constructor(kind: TransportError['kind'], message: string, reason: string, cause?: unknown) {
    super(message, { cause });
    this.kind = kind;
    this.reason = reason;
  }
}

/**
 * Drives ProPresenter 7 through its Network API (ProPresenter > Settings > Network).
 *
 * Reads never change what is on screen. `goTo` is the only call that does, and after `close()` it refuses,
 * so a late proposal cannot move a slide once Seeker is shutting down.
 */
export class ProPresenterPresenter implements Presenter {
  readonly driver = DRIVER;
  #base: string;
  #timeoutMs: number;
  #fetch: typeof fetch;
  #inFlight = new Set<AbortController>();
  #closed = false;

  constructor(options: ProPresenterOptions = {}) {
    this.#base = baseUrl(options);
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#fetch = options.fetch ?? fetch;
  }

  async connect(): Promise<PresenterInfo> {
    let version: unknown;
    try {
      version = await this.#getJson(
        VERSION_PATH,
        'the Network API is off in ProPresenter > Settings > Network, or another program uses this port',
      );
    } catch (error) {
      if (error instanceof TransportError && error.kind !== 'closed') {
        throw new Error(
          `ProPresenter is not reachable at ${this.#base}: ` +
            `enable the Network API in ProPresenter > Settings > Network (${error.reason})`,
          { cause: error },
        );
      }
      throw error;
    }
    const fields = isRecord(version) ? version : {};
    const product = text(fields.host_description).trim();
    const api = text(fields.api_version).trim();
    // The document promises both fields for every version, so without them something else answered.
    if (product === '' && api === '') {
      throw new Error(
        `Something answered GET ${VERSION_PATH} at ${this.#base}, but not with ProPresenter's version ` +
          'details: is another program using this port?',
      );
    }
    const machine = text(fields.name).trim();
    return {
      driver: this.driver,
      description: (product || `ProPresenter (API ${api})`) + (machine ? ` on ${machine}` : ''),
    };
  }

  async activeDeck(): Promise<Deck | null> {
    // Asked together so the slide index describes the same moment as the presentation.
    const [body, position] = await Promise.all([this.#getJson(ACTIVE_PRESENTATION_PATH), this.#position()]);
    const presentation = isRecord(body) ? body.presentation : undefined;
    // The document does not describe the answer when nothing is active. Its sibling `presentation_index` is
    // declared nullable and `presentation` is not a required key, so null and absent both mean "none".
    if (presentation === null || presentation === undefined) return null;
    if (!isRecord(presentation)) {
      throw new Error(
        `ProPresenter answered GET ${ACTIVE_PRESENTATION_PATH} with a presentation that is not an object`,
      );
    }
    const id = isRecord(presentation.id) ? presentation.id : {};
    const uuid = text(id.uuid).trim();
    if (uuid === '') {
      throw new Error("ProPresenter's active presentation has no UUID, so its slides cannot be triggered");
    }
    // The document lists a top-level `name` as required but only defines `id.name`; accept either.
    const name = text(id.name) || text(presentation.name);

    const slides: DeckSlide[] = [];
    for (const group of list(presentation.groups)) {
      const groupFields = isRecord(group) ? group : {};
      const label = text(groupFields.name);
      for (const entry of list(groupFields.slides)) {
        const fields = isRecord(entry) ? entry : {};
        // Every entry takes the next index, enabled or not, readable or not: skipping one would shift every
        // later slide away from the index ProPresenter triggers it by.
        const slide: DeckSlide = {
          index: slides.length,
          text: text(fields.text),
          label,
          enabled: fields.enabled !== false,
        };
        const notes = text(fields.notes);
        if (notes.trim() !== '') slide.notes = notes;
        slides.push(slide);
      }
    }

    return {
      ref: name === '' ? { driver: this.driver, id: uuid } : { driver: this.driver, id: uuid, name },
      title: name,
      slides,
      currentIndex: position !== null && sameId(position.presentationId, uuid) ? position.index : null,
    };
  }

  async currentIndex(deck: DeckRef): Promise<number | null> {
    if (deck.driver !== this.driver) return null;
    const position = await this.#position();
    return position !== null && sameId(position.presentationId, deck.id) ? position.index : null;
  }

  async goTo(deck: DeckRef, index: number): Promise<void> {
    if (deck.driver !== this.driver) {
      throw new Error(`Cannot trigger a "${deck.driver}" deck through ProPresenter`);
    }
    if (deck.id.trim() === '') {
      throw new Error('Cannot trigger a ProPresenter slide without a presentation UUID');
    }
    if (!Number.isInteger(index) || index < 0) {
      throw new RangeError(`Cannot trigger slide ${index}: ProPresenter numbers slides 0, 1, 2 and so on`);
    }
    const path = `/v1/presentation/${encodeURIComponent(deck.id.trim())}/${index}/trigger`;
    const reply = await this.#send(path);
    if (!isSuccess(reply.status)) {
      throw statusError(path, reply, 'no such presentation or slide index, or the Network API is off');
    }
  }

  /**
   * Clears the slide layer. The media layer, where a background runs, is another one and stays. The layer belongs to
   * the screen and not to a presentation, so what is up is looked at first: another deck's words are not Seeker's to
   * take off. When ProPresenter does not say what is up, as after a clear, the request is sent.
   */
  async blank(deck: DeckRef): Promise<void> {
    if (deck.driver !== this.driver) {
      throw new Error(`Cannot clear a "${deck.driver}" deck through ProPresenter`);
    }
    const position = await this.#position();
    if (position !== null && !sameId(position.presentationId, deck.id)) {
      throw new Error('Another presentation is on screen in ProPresenter, so nothing was cleared');
    }
    const reply = await this.#send(CLEAR_SLIDE_PATH);
    if (!isSuccess(reply.status)) throw statusError(CLEAR_SLIDE_PATH, reply, 'the Network API is off');
  }

  /**
   * The words of the slide on screen, from `GET /v1/status/slide` ("the current/next slide text"). That answer
   * carries no slide number, which is the point: it is the one statement about the screen that does not depend
   * on how slides are counted, so Seeker can hold it against the slide it believes is showing and notice when
   * the numbering here is not ProPresenter's. Null when no text is reported or the question fails.
   */
  async screenText(): Promise<string | null> {
    try {
      const body = await this.#getJson(STATUS_SLIDE_PATH);
      const current = isRecord(body) && isRecord(body.current) ? body.current : {};
      const words = text(current.text);
      return words.trim() === '' ? null : words;
    } catch {
      return null;
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const controller of this.#inFlight) controller.abort();
  }

  /** The slide ProPresenter reports on screen. Null when it reports none or cannot be read: callers poll. */
  async #position(): Promise<{ presentationId: string; index: number } | null> {
    try {
      const position = readSlideIndex(await this.#getJson(SLIDE_INDEX_PATH));
      return position === undefined || position.presentationId === null ? null : position;
    } catch {
      return null;
    }
  }

  async #getJson(path: string, hint404?: string): Promise<unknown> {
    const reply = await this.#send(path);
    if (!isSuccess(reply.status)) throw statusError(path, reply, hint404);
    if (reply.body.trim() === '') return undefined;
    try {
      return JSON.parse(reply.body);
    } catch (error) {
      const problem = `with a body that is not JSON: ${snippet(reply.body)}`;
      throw new Error(`ProPresenter answered GET ${path} ${problem}`, { cause: error });
    }
  }

  /** One GET with a deadline. Every failure comes back as a `TransportError` that names the request. */
  async #send(path: string): Promise<Reply> {
    const request = `GET ${path}`;
    if (this.#closed) {
      throw new TransportError(
        'closed',
        `ProPresenter driver is closed: ${request} was not sent`,
        'driver closed',
      );
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.#timeoutMs);
    this.#inFlight.add(controller);
    // Called as a plain function: a `fetch` handed in from elsewhere may not accept this object as `this`.
    const send = this.#fetch;
    try {
      const response = await send(this.#base + path, {
        signal: controller.signal,
        headers: ONE_CONNECTION_EACH,
      });
      // The deadline still runs while the body arrives: an answer that stalls halfway is no answer.
      return { status: response.status, statusText: response.statusText, body: await response.text() };
    } catch (error) {
      if (this.#closed) {
        throw new TransportError(
          'closed',
          `ProPresenter driver was closed before ${request} finished`,
          'driver closed',
          error,
        );
      }
      if (timedOut) {
        const reason = `no answer within ${this.#timeoutMs} ms`;
        throw new TransportError(
          'timeout',
          `ProPresenter did not answer ${request} within ${this.#timeoutMs} ms (${this.#base})`,
          reason,
          error,
        );
      }
      const reason = failureReason(error);
      throw new TransportError(
        'unreachable',
        `ProPresenter is not reachable at ${this.#base} (${request}: ${reason})`,
        reason,
        error,
      );
    } finally {
      clearTimeout(timer);
      this.#inFlight.delete(controller);
    }
  }
}

/**
 * Cuts ProPresenter's chunked status stream back into whole JSON objects.
 *
 * With `?chunked=true` ProPresenter keeps the response open and writes its usual JSON answer again on every
 * change. The network delivers those answers in any pieces it likes: one object over several reads, or
 * several objects in one. The document names no separator for a single endpoint's stream, so objects are
 * found by their braces, and whatever sits between them (the CR LF pairs of the aggregated stream) is
 * ignored.
 */
export class JsonObjectSplitter {
  #decoder = new TextDecoder();
  #partial = '';
  #depth = 0;
  #inString = false;
  #escaped = false;
  #maxChars: number;

  /** `maxChars` bounds one unfinished object, so a brace that never closes cannot use up the memory. */
  constructor(maxChars = 4 * 1024 * 1024) {
    this.#maxChars = maxChars;
  }

  /**
   * Takes the next piece of the stream, as bytes or text, and returns the text of every object it completes,
   * in order. Throws, and starts afresh, when an unfinished object outgrows the limit.
   */
  push(chunk: Uint8Array | string): string[] {
    // Streaming decode: a character cut in two by the network is held back until its other half arrives.
    const piece = typeof chunk === 'string' ? chunk : this.#decoder.decode(chunk, { stream: true });
    const complete: string[] = [];
    // Where the unfinished object begins in `piece`: at its start when the object began in an earlier piece.
    let from = this.#depth > 0 ? 0 : -1;
    for (let at = 0; at < piece.length; at += 1) {
      const char = piece[at];
      if (this.#inString) {
        // Braces inside a string are slide text, not structure.
        if (this.#escaped) this.#escaped = false;
        else if (char === '\\') this.#escaped = true;
        else if (char === '"') this.#inString = false;
      } else if (char === '"') {
        this.#inString = true;
      } else if (char === '{') {
        if (this.#depth === 0) from = at;
        this.#depth += 1;
      } else if (char === '}' && this.#depth > 0) {
        this.#depth -= 1;
        if (this.#depth === 0) {
          complete.push(this.#partial + piece.slice(from, at + 1));
          this.#partial = '';
          from = -1;
        }
      }
    }
    if (this.#depth > 0) {
      this.#partial += piece.slice(from);
      if (this.#partial.length > this.#maxChars) {
        this.#partial = '';
        this.#depth = 0;
        this.#inString = false;
        this.#escaped = false;
        throw new Error(`A JSON object in ProPresenter's stream is larger than ${this.#maxChars} characters`);
      }
    }
    return complete;
  }
}

/**
 * Follows the slide on screen through ProPresenter's push stream instead of polling:
 * `GET /v1/presentation/slide_index?chunked=true`.
 *
 * Keeps one streaming request open and calls `onChange` when the reported slide differs from the last one
 * reported; the first report always counts. When the stream drops it reconnects, waiting twice as long
 * after each failure in a row. Resolves once `signal` aborts and never rejects.
 *
 * `timeoutMs` is not used: a stream that says nothing for minutes is normal, and the document does not say
 * whether ProPresenter answers at all before the first slide change. Node's own `fetch` ends a response
 * that has been silent for five minutes; that is treated as a routine reconnect, not a failure. Keep
 * polling `currentIndex` as the baseline: this only makes changes arrive sooner.
 */
export async function watchSlideIndex(
  options: WatchSlideIndexOptions,
  onChange: (change: SlideIndexChange) => void,
  signal: AbortSignal,
): Promise<void> {
  const url = `${baseUrl(options)}${SLIDE_INDEX_PATH}?chunked=true`;
  const fetchImpl = options.fetch ?? fetch;
  const minDelay = Math.max(0, options.reconnectMinMs ?? 250);
  const maxDelay = Math.max(minDelay, options.reconnectMaxMs ?? 5000);
  let lastReported: string | undefined;
  let wait = minDelay;

  const report = (error: unknown): void => {
    try {
      options.onError?.(error instanceof Error ? error : new Error(String(error)));
    } catch {
      // A logging hook that throws must not end the watch.
    }
  };

  /** Hands one stream object to the listener, unless it repeats the last report. */
  const deliver = (frame: string): void => {
    let change: SlideIndexChange | undefined;
    try {
      change = readSlideIndex(JSON.parse(frame));
    } catch {
      change = undefined;
    }
    if (change === undefined) {
      report(new Error(`ProPresenter sent a slide-index update that cannot be read: ${snippet(frame)}`));
      return;
    }
    const key =
      change.presentationId === null ? '' : `${change.presentationId.toLowerCase()}#${change.index}`;
    if (key === lastReported) return;
    lastReported = key;
    try {
      onChange(change);
    } catch (error) {
      report(error);
    }
  };

  while (!signal.aborted) {
    const openedAt = performance.now();
    try {
      await readStream(url, fetchImpl, signal, deliver);
      if (signal.aborted) break;
      report(new Error(`ProPresenter closed the slide-index stream (${url})`));
    } catch (error) {
      if (signal.aborted) break;
      // Silence is normal on this stream, so fetch giving up on a silent one says nothing about ProPresenter.
      if (isQuietTimeout(error)) wait = minDelay;
      else {
        const reason = failureReason(error);
        report(new Error(`ProPresenter's slide-index stream failed (${url}): ${reason}`, { cause: error }));
      }
    }
    // A stream that stayed open longer than the longest wait was a working connection, so the waits start
    // over. A shorter one counts as one more failure in a row even if it reported a slide: a ProPresenter
    // that answers once and hangs up would otherwise be asked again several times a second.
    if (performance.now() - openedAt >= maxDelay) wait = minDelay;
    await pause(wait, signal);
    wait = Math.min(wait * 2, maxDelay);
  }
}

/** Reads one streaming response to its end, passing on each whole JSON object. Rejects when it breaks. */
async function readStream(
  url: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  onFrame: (frame: string) => void,
): Promise<void> {
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const response = await fetchImpl(url, { signal: controller.signal, headers: ONE_CONNECTION_EACH });
    if (!response.ok || response.body === null) {
      throw new Error(`ProPresenter answered ${response.status} ${response.statusText}`.trim());
    }
    const reader = response.body.getReader();
    const splitter = new JsonObjectSplitter();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      for (const frame of splitter.push(value)) onFrame(frame);
    }
  } finally {
    signal.removeEventListener('abort', stop);
    // Frees the connection on every way out, including an answer that was refused above.
    controller.abort();
  }
}

/** Resolves after `ms`, or at once when `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

function baseUrl(options: ProPresenterOptions): string {
  const host = options.host ?? DEFAULT_HOST;
  // A bare IPv6 address needs brackets to share a URL with a port.
  const authority = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${options.protocol ?? 'http'}://${authority}:${options.port ?? DEFAULT_PROPRESENTER_PORT}`;
}

/**
 * Reads the answer of `GET /v1/presentation/slide_index`, which is
 * `{ "presentation_index": { "index": 3, "presentation_id": { "uuid": "…" } } }`, with `null` in place of
 * the inner object when no slide is live. Returns undefined for anything else.
 */
function readSlideIndex(body: unknown): SlideIndexChange | undefined {
  if (!isRecord(body) || !('presentation_index' in body)) return undefined;
  const position = body.presentation_index;
  if (position === null) return { presentationId: null, index: null };
  if (!isRecord(position)) return undefined;
  const index = position.index;
  const presentationId = isRecord(position.presentation_id) ? text(position.presentation_id.uuid).trim() : '';
  const usable = typeof index === 'number' && Number.isInteger(index) && index >= 0 && presentationId !== '';
  return usable ? { presentationId, index } : undefined;
}

/** ProPresenter writes UUIDs in capitals; plans and logs may not. */
function sameId(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

function statusError(path: string, reply: Reply, hint404?: string): Error {
  const status = `${reply.status} ${reply.statusText}`.trim();
  const body = reply.body.trim() === '' ? '' : `: ${snippet(reply.body)}`;
  const hint = reply.status === 404 && hint404 ? ` (${hint404})` : '';
  return new Error(`ProPresenter answered ${status} to GET ${path}${body}${hint}`);
}

/** The error at the bottom of a `cause` chain, where Node's `fetch` keeps the reason for "fetch failed". */
function rootCause(error: unknown): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error && current.cause instanceof Error; depth += 1) {
    current = current.cause;
  }
  return current;
}

function failureReason(error: unknown): string {
  let cause = rootCause(error);
  // A host with several addresses fails as one AggregateError with an empty message of its own.
  if (cause instanceof AggregateError && cause.errors[0] instanceof Error) cause = cause.errors[0];
  if (!(cause instanceof Error)) return String(cause);
  return cause.message || (cause as NodeJS.ErrnoException).code || cause.name;
}

/** True for the error Node's `fetch` raises after five minutes without a byte of response body. */
function isQuietTimeout(error: unknown): boolean {
  const cause = rootCause(error);
  return cause instanceof Error && (cause as NodeJS.ErrnoException).code === 'UND_ERR_BODY_TIMEOUT';
}

function snippet(value: string): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > 200 ? `${flat.slice(0, 200)}…` : flat;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
