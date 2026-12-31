/**
 * ordo presenter driver: follows a service running in ordo through its hub, as one more operator window
 * would, and puts a slide on screen with the hub's own `go` command.
 *
 * Every endpoint, message and rule used here was read in ordo's source at commit f0fdf44 (app version 0.16.0)
 * and then tried against a hub started from that source; `ordo-api.md` beside this file quotes each one with
 * its file and line, and lists what could not be confirmed. Four things are worth knowing before trusting it
 * in a service:
 *
 * - A deck is one playlist item. A slide's index is its position among that item's slide cues: hidden slides
 *   count (they come back with `enabled: false`), and a chorus the arrangement repeats counts once per
 *   repeat.
 * - ordo numbers cues across the whole playlist, and those numbers move when the operator rearranges an item
 *   mid-service. Nothing here keeps one: `goTo` finds the cue again, by playlist item and slide id, in the
 *   cue list of the moment it sends.
 * - The hub is not always the one driving the screens. When the operator PC loses the hub, or started the
 *   service without it, the PC is in charge and a command sent to the hub would fight the people at the desk.
 *   `goTo` refuses with `OrdoNotAuthoritativeError` unless the hub's own report of its screens shows them
 *   following it.
 * - The driver never moves relatively ("next"): every command names its cue, so repeating one is harmless.
 */

import { randomUUID } from 'node:crypto';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import WebSocket from 'ws';
import { z } from 'zod';
import {
  type Deck,
  type DeckRef,
  type DeckSlide,
  DeskInChargeError,
  type Presenter,
  type PresenterInfo,
} from '../core/types.ts';

const DRIVER = 'ordo';
const API_PREFIX = '/api/v1';
const PROTOCOL_VERSION = 1;
const DEFAULT_TIMEOUT_MS = 5000;
const COMMAND_PREFIX = 'seeker:';

/**
 * The ordo version `reduceCursor` below was ported from. ordo changes its version whenever its reducer
 * changes meaning, so against any other version the driver does not predict: it asks the hub for the state
 * after every change, which is always right and costs one small message. Re-check the port, then move this
 * on.
 */
const REDUCER_PORTED_FROM = '0.16.0';

/** How many decks' slide identities are remembered for `goTo`; the oldest goes first. */
const KNOWN_DECKS_MAX = 64;

/** Waits and periods, in milliseconds. The defaults follow ordo's own client; tests shorten them. */
export interface OrdoTimings {
  /** How often the hub clock is asked for. It also keeps the session alive. Default 3000. */
  pingMs: number;
  /** The socket is dropped and opened again after this long without an answer to a ping. Default 9000. */
  lostAfterMs: number;
  /** Wait before reopening a dropped socket; it doubles after each further failure. Default 500. */
  reconnectMinMs: number;
  /** Longest wait between attempts to reopen the socket. Default 5000. */
  reconnectMaxMs: number;
  /**
   * A report of the screens older than this proves nothing any more; the hub sends one a second. Default
   * 2500.
   */
  healthFreshMs: number;
  /** How long the screens must have followed the hub without a break before a slide is sent. Default 3000. */
  settleMs: number;
  /** How long a screen may still report the previous cue after the hub has moved on. Default 3000. */
  screenLagMs: number;
  /** Least time between two requests for the hub's whole state. Default 100. */
  resyncSpacingMs: number;
  /**
   * Added to the hub time of a command so every screen changes on the same frame; ordo's own GO lead. Default
   * 33.
   */
  leadMs: number;
}

const DEFAULT_TIMINGS: OrdoTimings = {
  pingMs: 3000,
  lostAfterMs: 9000,
  reconnectMinMs: 500,
  reconnectMaxMs: 5000,
  healthFreshMs: 2500,
  settleMs: 3000,
  screenLagMs: 3000,
  resyncSpacingMs: 100,
  leadMs: 33,
};

/** Where the ordo hub is and how to sign in to it. */
export interface OrdoOptions {
  /**
   * The address an operator opens, for example `http://op.localhost:8080` or `https://op.church.example`. The
   * hub only answers names it knows: the venue domain and its role hosts, `localhost` and loopback. A bare
   * LAN address is refused unless the hub lists it in `ORDO_ALLOWED_HOSTS`.
   */
  url: string;
  /** The operate PIN. The edit PIN signs in but may not show slides, so it is refused here. */
  pin: string;
  /**
   * Longest wait for one answer from the hub: a request, the handshake, a command's confirmation. Default
   * 5000.
   */
  timeoutMs?: number;
  /** Stand-in for the `ws` WebSocket class, for tests. */
  WebSocketImpl?: new (
    address: URL,
    options: WebSocket.ClientOptions,
  ) => WebSocket;
  /** Overrides of single waits; see `OrdoTimings`. */
  timings?: Partial<OrdoTimings>;
  /** Told, in plain words, when the connection or the driver's trust in the hub changes. For the log. */
  onLog?: (message: string) => void;
}

/** What `onChange` listeners are told when another slide goes live. */
export interface OrdoChange {
  /** The playlist item whose cue is live, or null when nothing is. */
  deck: DeckRef | null;
  /**
   * The live slide's index in that item, in `goTo`'s numbering; null when the live cue is not one of its
   * slides.
   */
  index: number | null;
  /**
   * The id of the command that moved the cursor, as the hub passes it on; undefined when it named none (a
   * state handed back by the operator PC, a command sent without an id). `isOwnCommand` tells this driver's
   * from the rest.
   */
  byCommandId: string | undefined;
}

/** Whether the hub is driving the screens, as far as its reports show, and if not, why. */
export interface OrdoAuthority {
  authoritative: boolean;
  /** Why `goTo` would refuse right now. Absent when it would send. */
  reason?: string;
}

/**
 * Thrown by `goTo` when the hub cannot be shown to be driving the screens: the operator PC may have taken
 * over (hub loss, a service it holds), or the screens have not confirmed that they follow the hub. Nothing
 * was sent. Seeker treats it as "the people at the desk are in charge".
 */
export class OrdoNotAuthoritativeError extends DeskInChargeError {
  override readonly name = 'OrdoNotAuthoritativeError';
  /** The reason on its own, in plain words. */
  readonly reason: string;

  constructor(reason: string) {
    super(`ordo's hub is not known to be driving the screens, so the slide was not sent: ${reason}`);
    this.reason = reason;
  }
}

/** True for the command ids this driver gives its own `go` commands, in any Seeker process. */
export function isOwnCommand(id: string | undefined): boolean {
  return typeof id === 'string' && id.startsWith(COMMAND_PREFIX);
}

/** A sign-in the hub turned down. Never retried: see `#signIn`. */
class SignInRefused extends Error {}

// ---------------------------------------------------------------------------------------------------------
// The wire, as far as the driver reads it. Unknown keys are dropped; everything else is in ordo-api.md.
// ---------------------------------------------------------------------------------------------------------

const CueSchema = z.object({
  index: z.number().int(),
  itemId: z.string(),
  itemIndex: z.number().int(),
  kind: z.string(),
  presentationId: z.string().optional(),
  sectionLabel: z.string().optional(),
  arrangementPos: z.number().optional(),
  slideId: z.string().optional(),
  hidden: z.boolean().optional(),
  skipped: z.boolean().optional(),
  autoAdvanceMs: z.number().optional(),
  onEnd: z.string().optional(),
});
type OrdoCue = z.infer<typeof CueSchema>;

const StateSchema = z.object({
  seq: z.number(),
  mode: z.enum(['idle', 'live']),
  // The reducer finds cues by position, so a list whose numbers disagree with its order is not usable.
  cues: z.array(CueSchema).refine((cues) => cues.every((cue, at) => cue.index === at)),
  live: z.number().int().min(0).optional(),
  armed: z.number().int().min(0).optional(),
  resolved: z.unknown().optional(),
});

const WelcomeSchema = z.object({ hubMs: z.number() });
const StateMessageSchema = z.object({ state: StateSchema, resolvedId: z.string().optional() });
const DeltaSchema = z.object({
  seq: z.number(),
  fromSeq: z.number(),
  event: z.object({ k: z.string() }).loose(),
  id: z.string().optional(),
  resolvedId: z.string().optional(),
});
const AckSchema = z.object({ id: z.string(), seq: z.number().optional(), rejected: z.string().optional() });
const PongSchema = z.object({ c: z.number(), s: z.number() });
const ByeSchema = z.object({ reason: z.string() });
const ScreenSchema = z.object({
  name: z.string().optional().catch(undefined),
  connected: z.boolean().catch(false),
  bus: z.string().optional().catch(undefined),
  live: z.number().optional().catch(undefined),
});
const HealthSchema = z.object({ outputs: z.record(z.string(), ScreenSchema) });
const LibraryDeltaSchema = z.object({
  changes: z.array(z.object({ kind: z.string(), id: z.string(), entity: z.unknown().optional() })),
});
const OutputsSchema = z.array(z.object({ id: z.string(), kind: z.string().optional() }));
const MeSchema = z.object({ role: z.string().nullable(), setupRequired: z.boolean(), version: z.string() });
const PinReplySchema = z.object({ role: z.string() });
const ErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string(), retryAfterS: z.number().optional() }),
});

type Screen = z.infer<typeof ScreenSchema>;
type WireEvent = { k: string; [key: string]: unknown };

/** The part of the hub's live state the driver keeps: where the cursor is, and what the cues are. */
interface Mirror {
  seq: number;
  mode: 'idle' | 'live';
  cues: OrdoCue[];
  /** The cue on screen, by position in `cues`; undefined before the first GO. */
  live: number | undefined;
  /** The cue the operator's GO would take next. Only kept because `next` and `go` are defined by it. */
  armed: number | undefined;
  /**
   * The frozen copy of the live playlist as the hub sent it. Read defensively: its content is the venue's.
   */
  resolved: Record<string, unknown> | undefined;
}

interface Reply {
  status: number;
  body: string;
  bytes: Buffer;
}

interface PendingCommand {
  resolve: (seq: number | undefined) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface Waiter {
  ready: () => boolean;
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Drives ordo through its hub with an operate session.
 *
 * `connect()` signs in and opens the hub's WebSocket; from then on the driver keeps its own copy of the hub's
 * cursor and cue list, so reads cost nothing and never touch the hub. `goTo` is the only call that changes
 * what is on screen. A dropped socket is reopened in the background; a refused PIN is never sent a second
 * time.
 */
export class OrdoPresenter implements Presenter {
  readonly driver = DRIVER;
  #base: URL;
  #pin: string;
  #timeoutMs: number;
  #WebSocket: new (
    address: URL,
    options: WebSocket.ClientOptions,
  ) => WebSocket;
  #t: OrdoTimings;
  #onLog: ((message: string) => void) | undefined;

  #cookies = new Map<string, string>();
  #version = '';
  /** Output id to kind (`output` for an audience screen, `stage`), from the hub's settings. */
  #outputKinds = new Map<string, string>();
  #outputsRead = false;

  #socket: WebSocket | null = null;
  /** Hello answered and a first state applied on the current socket. */
  #up = false;
  /** No state request is outstanding: the mirror is the hub's state as of its last message. */
  #synced = false;
  #mirror: Mirror | null = null;
  /** The frozen playlist copy the hub knows this socket holds, so it can send states without it. */
  #copy: { id: string; resolved: Record<string, unknown> } | null = null;
  #bye: string | null = null;
  #socketError: string | null = null;
  #opening: { resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout } | null = null;
  #connecting: Promise<void> | null = null;
  #everConnected = false;
  #closed = false;

  /** Why signing in is over for this driver. Set once; nothing clears it but a later lockout's end. */
  #signInRefusal: { message: string; until: number } | null = null;
  /** A sign-in happened since the hub last welcomed a socket: a second one would be a loop. */
  #signedInSinceWelcome = false;

  #reconnectTimer: NodeJS.Timeout | null = null;
  #backoffMs: number;
  #pingTimer: NodeJS.Timeout | null = null;
  #burstTimers: NodeJS.Timeout[] = [];
  #stateTimer: NodeJS.Timeout | null = null;
  #askTimer: NodeJS.Timeout | null = null;
  #askedAt = 0;
  #askedWhole = false;
  #wantWhole = false;
  #helloAt = 0;
  #lastPong = 0;
  #clockSamples: { c: number; s: number; r: number }[] = [];
  #clockOffset = 0;

  /**
   * Cursor-moving commands the hub applied while a full state was awaited: `own` last of ours, `other` of
   * anyone else.
   */
  #unattributed: { own?: string; other?: { id: string | undefined } } = {};
  #lastReported: { deckId: string | null; index: number | null } = { deckId: null, index: null };
  #lastLive: number | undefined;
  #liveChangedAt = 0;
  #listeners = new Set<(change: OrdoChange) => void>();
  /**
   * Per deck, the identity of each slide as `activeDeck()` last handed it out: what an index means to the
   * caller.
   */
  #known = new Map<string, string[]>();

  #healthAt: number | null = null;
  #healthProblem: string | null = 'the hub has not reported its screens yet';
  #followingSince: number | null = null;
  #followers = new Set<string>();

  #pending = new Map<string, PendingCommand>();
  #waiters = new Set<Waiter>();
  #sendQueue: Promise<unknown> = Promise.resolve();

  constructor(options: OrdoOptions) {
    let base: URL;
    try {
      base = new URL(options.url);
    } catch (error) {
      throw new Error(`"${options.url}" is not an address: give the ordo hub as http://host:port`, {
        cause: error,
      });
    }
    if (base.protocol !== 'http:' && base.protocol !== 'https:') {
      throw new Error(`The ordo hub address must start with http:// or https://, not ${base.protocol}//`);
    }
    this.#base = new URL(base.origin);
    this.#pin = options.pin;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#WebSocket = options.WebSocketImpl ?? WebSocket;
    this.#t = { ...DEFAULT_TIMINGS, ...options.timings };
    this.#backoffMs = this.#t.reconnectMinMs;
    this.#onLog = options.onLog;
  }

  async connect(): Promise<PresenterInfo> {
    if (this.#closed) throw new Error('The ordo driver is closed');
    if (!this.#up) {
      // A person asked: this attempt replaces the wait for the next background one, and they see how it ends.
      if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
      try {
        await (this.#connecting ?? this.#startAttempt());
      } catch (error) {
        if (!(error instanceof SignInRefused)) this.#scheduleReconnect();
        throw error;
      }
    }
    return { driver: this.driver, description: `ordo hub ${this.#version}` };
  }

  async activeDeck(): Promise<Deck | null> {
    this.#assertUp();
    await this.#until(() => this.#synced, 'send its state');
    const mirror = this.#mirror;
    const cue = mirror?.live === undefined ? undefined : mirror.cues[mirror.live];
    if (!mirror || !cue) return null;
    const deck = this.#deck(mirror, cue.itemId, cue);
    this.#lastReported = this.#position(mirror);
    return deck;
  }

  async deckAfter(deck: DeckRef): Promise<Deck | null> {
    this.#assertUp();
    await this.#until(() => this.#synced, 'send its state');
    const mirror = this.#mirror;
    if (!mirror || deck.driver !== this.driver) return null;
    // By the cue list: headers have no cues, and what is skipped for this service is passed over, as ordo's Next does.
    const last = mirror.cues.findLastIndex((cue) => cue.itemId === deck.id);
    const next = last < 0 ? undefined : mirror.cues.slice(last + 1).find((cue) => cue.skipped !== true);
    return next ? this.#deck(mirror, next.itemId) : null;
  }

  async runningOrder(): Promise<Deck[]> {
    this.#assertUp();
    await this.#until(() => this.#synced, 'send its state');
    const mirror = this.#mirror;
    if (!mirror) return [];
    const items = mirror.cues.filter((cue) => cue.skipped !== true).map((cue) => cue.itemId);
    return [...new Set(items)].map((itemId) => this.#deck(mirror, itemId));
  }

  #deck(mirror: Mirror, itemId: string, live?: OrdoCue): Deck {
    const slides = itemSlides(mirror, itemId);
    const title = itemTitle(mirror, itemId);
    // From here an index into this deck means these slides, whatever ordo does to its cue numbers afterwards.
    this.#known.delete(itemId);
    this.#known.set(itemId, slideKeys(slides));
    if (this.#known.size > KNOWN_DECKS_MAX) this.#known.delete(this.#known.keys().next().value!);
    return {
      ref: { driver: this.driver, id: itemId, name: title },
      title,
      slides: slides.map((cue, index) => deckSlide(index, cue, storedSlide(mirror, cue))),
      currentIndex: live?.kind === 'slide' ? found(slides.indexOf(live)) : null,
    };
  }

  async currentIndex(deck: DeckRef): Promise<number | null> {
    if (deck.driver !== this.driver || !this.#up || !this.#mirror) return null;
    const position = this.#position(this.#mirror);
    return position.deckId === deck.id ? position.index : null;
  }

  async goTo(deck: DeckRef, index: number): Promise<void> {
    if (deck.driver !== this.driver) throw new Error(`Cannot show a "${deck.driver}" deck through ordo`);
    if (!Number.isInteger(index) || index < 0) {
      throw new RangeError(`Cannot show slide ${index}: an ordo slide index is a whole number from 0`);
    }
    if (this.#closed) throw new Error('The ordo driver is closed: the slide was not sent');
    // One command in flight at a time: the next one is worked out against the state the previous one left.
    const sent = this.#sendQueue.then(() => this.#go(deck, index));
    this.#sendQueue = sent.catch(() => undefined);
    return sent;
  }

  /**
   * Clears the slide layer, which leaves the background and the cursor where they are: ordo stays on the slide, and
   * the next `go` shows words again. Held back for the same reasons as `goTo`, and when another item is live.
   */
  async blank(deck: DeckRef): Promise<void> {
    if (this.#closed) throw new Error('The ordo driver is closed: the screen was not blanked');
    const sent = this.#sendQueue.then(() => this.#clearSlide(deck));
    this.#sendQueue = sent.catch(() => undefined);
    return sent;
  }

  /**
   * The words of the slide the hub's cursor is on, or null when no slide is live or it has no words. The
   * driver follows the cursor, not the picture: a slide the operator has cleared or blanked still reads as
   * its words.
   */
  async screenText(): Promise<string | null> {
    const mirror = this.#up ? this.#mirror : null;
    const cue = mirror?.live === undefined ? undefined : mirror.cues[mirror.live];
    const stored = mirror && cue?.kind === 'slide' ? storedSlide(mirror, cue) : undefined;
    return (stored && slideText(stored)) || null;
  }

  /**
   * The pictures ordo keeps of whole slides (`wholePicture`), by the way a screen fetches them. A slide ordo draws from
   * its parts has none. Read in ordo's source (commit 915b26f), not tried against a hub.
   */
  async slidePictures(deck: DeckRef, only?: readonly number[]): Promise<(Buffer | null)[]> {
    this.#assertUp();
    await this.#until(() => this.#synced, 'send its state');
    const mirror = this.#mirror;
    if (!mirror || deck.driver !== this.driver) return [];
    const files = itemSlides(mirror, deck.id).map((cue) => wholePicture(mirror, cue));
    const pictures: (Buffer | null)[] = [];
    for (const [at, file] of files.entries()) {
      const reply =
        file === null || (only && !only.includes(at)) ? null : await this.#request('GET', `/files/${file}`);
      pictures.push(reply?.status === 200 ? reply.bytes : null);
    }
    return pictures;
  }

  /**
   * Calls `listener` whenever another slide goes live, with the command that caused it, so the caller can
   * tell its own moves from the operator's without polling. Not part of `Presenter`. Returns a function that
   * stops the calls.
   */
  onChange(listener: (change: OrdoChange) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Whether `goTo` would send right now, and if not, why. Reads only what the driver already knows. */
  authority(): OrdoAuthority {
    const reason = this.#standDownReason(Date.now());
    return reason === null ? { authoritative: true } : { authoritative: false, reason };
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = null;
    const socket = this.#socket;
    // Let go of the socket first, so the teardown leaves it for the polite close below.
    this.#socket = null;
    this.#teardown(new Error('The ordo driver was closed'));
    if (socket) await closeSocket(socket);
  }

  // --- signing in ------------------------------------------------------------------------------------------

  /**
   * Starts one attempt and remembers it while it runs, so `connect()` and the background loop never run two.
   */
  #startAttempt(): Promise<void> {
    const attempt = this.#attempt();
    this.#connecting = attempt;
    const done = (): void => {
      if (this.#connecting === attempt) this.#connecting = null;
    };
    attempt.then(done, done);
    return attempt;
  }

  /**
   * One try at the whole way in: version, session, screens, socket. Used by `connect()` and by reconnects.
   */
  async #attempt(): Promise<void> {
    const me = await this.#getJson('/auth/me', MeSchema);
    if (this.#closed) throw new Error('The ordo driver is closed');
    this.#version = me.version;
    if (me.setupRequired) {
      throw new SignInRefused(
        `The ordo hub at ${this.#base.origin} has no PINs yet: finish its first-run setup in the operator app`,
      );
    }
    // The hub says whose session the cookie is, so the PIN is only sent when there is none (first time, or
    // expired).
    if (me.role !== 'operate') await this.#signIn();
    if (this.#closed) throw new Error('The ordo driver is closed');
    // The first reading is needed. Later ones only refresh it, and must not hold up the socket: the half of the
    // hub that answers this may be down while the half that runs the service is not.
    if (this.#outputsRead) this.#readOutputs().catch(() => undefined);
    else await this.#readOutputs();
    if (this.#closed) throw new Error('The ordo driver is closed');
    await this.#openSocket();
  }

  /**
   * Sends the PIN, once.
   *
   * The hub counts wrong PINs per client address: 5 within 15 minutes lock that address out of signing in for
   * 15 minutes (`apps/hub/src/auth.ts`, RATE_PER_IP and RATE_WINDOW_MS). Seeker usually shares its address
   * with the people at the desk, so a retry loop here would lock the volunteers out in the middle of a
   * service. A refusal is therefore final for this driver: it is remembered and thrown again without another
   * request.
   */
  async #signIn(): Promise<void> {
    const refusal = this.#signInRefusal;
    if (refusal && Date.now() < refusal.until) throw new SignInRefused(refusal.message);
    if (this.#signedInSinceWelcome) {
      throw this.#refuse(
        `The ordo hub at ${this.#base.origin} accepted the PIN and then turned away the session it had just ` +
          'issued. The PIN was not sent again.',
      );
    }
    const reply = await this.#request('POST', '/auth/pin', { pin: this.#pin, remember: true });
    if (reply.status === 401) {
      this.#cookies.clear();
      throw this.#refuse(
        `The ordo hub at ${this.#base.origin} refused the operate PIN. It was sent once and will not be sent ` +
          'again: the hub locks an address out of signing in for 15 minutes after 5 wrong PINs, and that count ' +
          'is shared with the people signing in at the desk. Correct the PIN and start the driver again.',
      );
    }
    if (reply.status === 429) {
      const waitS = hubError(reply)?.retryAfterS ?? 15 * 60;
      throw this.#refuse(
        `The ordo hub at ${this.#base.origin} has locked sign-in for this address after too many wrong PINs ` +
          `(about ${Math.ceil(waitS / 60)} more minutes). The PIN is not sent again until then.`,
        Date.now() + waitS * 1000,
      );
    }
    if (reply.status === 409) {
      throw new SignInRefused(
        `The ordo hub at ${this.#base.origin} has no PINs yet: finish its first-run setup in the operator app`,
      );
    }
    if (reply.status !== 200) throw new Error(this.#statusMessage('POST /auth/pin', reply));
    const role = parseJson(reply.body, PinReplySchema)?.role;
    if (role !== 'operate') {
      this.#cookies.clear();
      throw this.#refuse(
        `The PIN signed in to the ordo hub at ${this.#base.origin} as "${role ?? 'nobody'}": that is the edit ` +
          'PIN. Showing slides needs the operate PIN.',
      );
    }
    this.#signedInSinceWelcome = true;
  }

  #refuse(message: string, until = Number.POSITIVE_INFINITY): SignInRefused {
    this.#signInRefusal = { message, until };
    return new SignInRefused(message);
  }

  /** Which of the hub's outputs are audience screens: its health report names screens but not their kind. */
  async #readOutputs(): Promise<void> {
    const outputs = await this.#getJson('/settings/outputs', OutputsSchema);
    this.#setOutputs(outputs);
  }

  #setOutputs(outputs: z.infer<typeof OutputsSchema>): void {
    this.#outputKinds = new Map(outputs.map((output) => [output.id, output.kind ?? 'output']));
    this.#outputsRead = true;
  }

  // --- HTTP ------------------------------------------------------------------------------------------------

  async #getJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    const reply = await this.#request('GET', path);
    if (reply.status !== 200) throw new Error(this.#statusMessage(`GET ${path}`, reply));
    const value = parseJson(reply.body, schema);
    if (value === undefined) {
      throw new Error(
        `Something answered GET ${API_PREFIX}${path} at ${this.#base.origin}, but not as an ordo hub does: ` +
          `${snippet(reply.body)}`,
      );
    }
    return value;
  }

  /**
   * One request with a deadline. It carries what the hub asks for and nothing else: the session cookie, a
   * JSON body with `x-ordo: 1` on a write (required of signed-in sessions once the venue turns Phones on),
   * and no `Origin`, which the hub would have to recognise as its own.
   */
  #request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Reply> {
    const url = new URL(API_PREFIX + path, this.#base);
    const name = `${method} ${API_PREFIX}${path}`;
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers: Record<string, string> = {};
    const cookie = this.#cookieHeader();
    if (cookie !== '') headers['cookie'] = cookie;
    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(Buffer.byteLength(payload));
      headers['x-ordo'] = '1';
    }
    return new Promise<Reply>((resolve, reject) => {
      const transport = url.protocol === 'https:' ? https : http;
      // No shared agent: each request closes its connection, so nothing lingers after close().
      const request = transport.request(url, { method, headers, agent: false, lookup: localhostLookup });
      const timer = setTimeout(
        () => request.destroy(new Error(`no answer within ${this.#timeoutMs} ms`)),
        this.#timeoutMs,
      );
      const fail = (error: unknown): void => {
        clearTimeout(timer);
        reject(
          new Error(
            `The ordo hub is not reachable at ${this.#base.origin} (${name}: ${failureReason(error)})`,
            {
              cause: error,
            },
          ),
        );
      };
      request.on('error', fail);
      request.on('response', (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', fail);
        response.on('end', () => {
          clearTimeout(timer);
          this.#storeCookies(response.headers['set-cookie']);
          const bytes = Buffer.concat(chunks);
          resolve({ status: response.statusCode ?? 0, body: bytes.toString('utf8'), bytes });
        });
      });
      request.end(payload);
    });
  }

  #statusMessage(what: string, reply: Reply): string {
    const error = hubError(reply);
    const said = error ? `${error.code}: ${error.message}` : snippet(reply.body);
    const hint =
      reply.status === 421
        ? ` The hub only answers its own names: use the operator address (op.<venue domain>), localhost or 127.0.0.1.`
        : reply.status === 503
          ? ' The half of the hub that signs people in is down; a running service is not affected.'
          : '';
    return `The ordo hub at ${this.#base.origin} answered ${reply.status} to ${what} (${said}).${hint}`;
  }

  #storeCookies(lines: string[] | undefined): void {
    for (const line of lines ?? []) {
      const pair = line.split(';', 1)[0] ?? '';
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      // The hub clears a cookie by setting it empty.
      if (value === '') this.#cookies.delete(name);
      else this.#cookies.set(name, value);
    }
  }

  #cookieHeader(): string {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  // --- the socket ------------------------------------------------------------------------------------------

  /** Opens the hub's WebSocket and resolves once it has welcomed us and sent its state. */
  #openSocket(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const url = new URL('/ws', this.#base);
      url.protocol = this.#base.protocol === 'https:' ? 'wss:' : 'ws:';
      // The session travels in the upgrade's Cookie header. No Origin is sent: the hub turns away one it does
      // not know, and accepts none at all. It never compresses, so none is offered.
      const options: WebSocket.ClientOptions & { lookup: LookupFunction } = {
        headers: { cookie: this.#cookieHeader() },
        handshakeTimeout: this.#timeoutMs,
        perMessageDeflate: false,
        lookup: localhostLookup,
      };
      const socket = new this.#WebSocket(url, options);
      this.#socket = socket;
      this.#up = false;
      this.#synced = false;
      this.#bye = null;
      this.#socketError = null;
      this.#opening = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.#socketError = `the hub did not finish the handshake within ${this.#timeoutMs} ms`;
          socket.terminate();
        }, this.#timeoutMs),
      };
      socket.on('open', () => {
        this.#helloAt = Date.now();
        // The hub closes a socket whose version is not exactly its own. Naming the playlist copy still held
        // from an earlier connection lets it send its state without that copy.
        this.#sendOn(socket, {
          t: 'hello',
          role: 'operate',
          appVersion: this.#version,
          ...(this.#copy ? { resolvedId: this.#copy.id } : {}),
        });
      });
      socket.on('message', (data) => {
        if (this.#socket === socket) this.#onMessage(socket, rawText(data));
      });
      socket.on('unexpected-response', (_request, response) => {
        this.#socketError =
          response.statusCode === 421
            ? 'it does not answer this host name (HTTP 421): use the operator address, localhost or 127.0.0.1'
            : `it refused the WebSocket with HTTP ${response.statusCode}`;
        socket.terminate();
      });
      socket.on('error', (error) => {
        this.#socketError ??= failureReason(error);
      });
      socket.on('close', () => this.#onSocketClosed(socket));
    });
  }

  #sendOn(socket: WebSocket, message: Record<string, unknown>): boolean {
    if (socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({ v: PROTOCOL_VERSION, ...message }));
    return true;
  }

  #onMessage(socket: WebSocket, raw: string): void {
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isRecord(message) || typeof message.t !== 'string') return;
    switch (message.t) {
      case 'welcome': {
        const welcome = WelcomeSchema.safeParse(message);
        if (!welcome.success) return;
        const now = Date.now();
        this.#signedInSinceWelcome = false;
        this.#backoffMs = this.#t.reconnectMinMs;
        this.#lastPong = now;
        // The welcome answers the hello, so it is a first reading of the hub's clock; a few quick pings
        // refine it.
        this.#clockSamples = [];
        this.#addClockSample(this.#helloAt, welcome.data.hubMs, now);
        this.#burstTimers = [30, 60, 90].map((ms) => setTimeout(() => this.#ping(socket), ms));
        if (this.#pingTimer) clearInterval(this.#pingTimer);
        this.#pingTimer = setInterval(() => this.#keepAlive(socket), this.#t.pingMs);
        return;
      }
      case 'time.pong': {
        const pong = PongSchema.safeParse(message);
        if (!pong.success) return;
        const now = Date.now();
        this.#lastPong = now;
        this.#addClockSample(pong.data.c, pong.data.s, now);
        return;
      }
      case 'live.state':
        this.#onState(socket, message);
        return;
      case 'live.delta':
        this.#onDelta(socket, message);
        return;
      case 'live.ack': {
        const ack = AckSchema.safeParse(message);
        if (!ack.success) return;
        const pending = this.#pending.get(ack.data.id);
        if (!pending) return;
        this.#pending.delete(ack.data.id);
        clearTimeout(pending.timer);
        if (ack.data.rejected !== undefined) {
          pending.reject(new Error(`ordo refused the command: ${ack.data.rejected}`));
        } else pending.resolve(ack.data.seq);
        return;
      }
      case 'health.summary': {
        const health = HealthSchema.safeParse(message);
        if (health.success) this.#onHealth(health.data.outputs);
        return;
      }
      case 'library.delta': {
        const delta = LibraryDeltaSchema.safeParse(message);
        if (!delta.success) return;
        for (const change of delta.data.changes) {
          if (change.kind !== 'settings' || change.id !== 'outputs') continue;
          const outputs = OutputsSchema.safeParse(change.entity);
          if (outputs.success) this.#setOutputs(outputs.data);
        }
        return;
      }
      case 'bye': {
        const bye = ByeSchema.safeParse(message);
        // The hub closes the socket itself a moment later; the reason decides what happens next.
        if (bye.success) this.#bye = bye.data.reason;
        return;
      }
      default:
      // Signalling between operator windows and screens also reaches every operate socket. It is not for us.
    }
  }

  #onSocketClosed(socket: WebSocket): void {
    if (this.#socket !== socket) return;
    const opening = this.#opening !== null;
    const why = this.#closeReason();
    this.#teardown(new Error(`The connection to the ordo hub was lost (${why.text})`), why.error);
    // A socket that never got as far as a state belongs to an attempt: whoever started it hears and decides.
    if (opening || this.#closed) return;
    if (why.error instanceof SignInRefused) {
      this.#log(`${why.error.message} Not trying again.`);
      return;
    }
    this.#log(`connection to the ordo hub lost (${why.text}); opening it again`);
    this.#scheduleReconnect();
  }

  /** Why the current socket ended, as an error for whoever was waiting on it. */
  #closeReason(): { text: string; error: Error } {
    const at = this.#base.origin;
    switch (this.#bye) {
      case 'version': {
        const text = `the hub's socket turned away version "${this.#version}"`;
        return {
          text,
          error: new Error(
            `The ordo hub at ${at} turned away version "${this.#version}" on its socket although its own ` +
              '/auth/me reported it: it may be restarting into another version. Try again.',
          ),
        };
      }
      case 'forbidden':
        return {
          text: 'the hub does not take this session for an operator',
          error: this.#refuse(
            `The ordo hub at ${at} does not take this session for an operator. Showing slides needs the ` +
              'operate PIN.',
          ),
        };
      case 'unauthorized':
        // The session ended (it expired, someone signed it out, the operate PIN changed). The next attempt
        // asks the hub whose session the cookie is and signs in again, once.
        return {
          text: 'the hub ended the session',
          error: new Error(`The ordo hub at ${at} ended the session before the socket was ready. Try again.`),
        };
      default: {
        const text = this.#bye ? `the hub said "${this.#bye}"` : (this.#socketError ?? 'the socket closed');
        return { text, error: new Error(`Could not open the ordo hub's socket at ${at}: ${text}`) };
      }
    }
  }

  /**
   * Forgets the current socket and fails everything that was waiting on it; an attempt still opening it is
   * told `openingError`. The mirror stays, marked stale.
   */
  #teardown(error: Error, openingError: Error = error): void {
    const socket = this.#socket;
    this.#socket = null;
    this.#up = false;
    this.#synced = false;
    const opening = this.#opening;
    this.#opening = null;
    if (opening) {
      clearTimeout(opening.timer);
      opening.reject(openingError);
    }
    if (this.#pingTimer) clearInterval(this.#pingTimer);
    this.#pingTimer = null;
    for (const timer of this.#burstTimers) clearTimeout(timer);
    this.#burstTimers = [];
    if (this.#stateTimer) clearTimeout(this.#stateTimer);
    this.#stateTimer = null;
    if (this.#askTimer) clearTimeout(this.#askTimer);
    this.#askTimer = null;
    this.#wantWhole = false;
    this.#unattributed = {};
    // Whatever the screens said was said to the old socket: trust starts again from nothing.
    this.#healthAt = null;
    this.#healthProblem = 'the hub has not reported its screens yet';
    this.#followingSince = null;
    this.#followers = new Set();
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(
        new Error(`${error.message} before the hub confirmed the slide: it may or may not be on screen`),
      );
    }
    this.#pending.clear();
    for (const waiter of this.#waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.#waiters.clear();
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.terminate();
  }

  #scheduleReconnect(): void {
    if (this.#closed || this.#reconnectTimer || !this.#everConnected) return;
    const delay = this.#backoffMs;
    this.#backoffMs = Math.min(this.#t.reconnectMaxMs, this.#backoffMs * 2);
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      if (this.#closed || this.#connecting) return;
      this.#startAttempt().then(
        () => this.#log(`connected to ordo hub ${this.#version} again`),
        (error: unknown) => {
          if (this.#closed) return;
          // A refused sign-in ends the attempts for good: see `#signIn`. Anything else is worth another try.
          if (error instanceof SignInRefused) this.#log(`${error.message} Not trying again.`);
          else this.#scheduleReconnect();
        },
      );
    }, delay);
  }

  #keepAlive(socket: WebSocket): void {
    if (this.#socket !== socket) return;
    if (Date.now() - this.#lastPong > this.#t.lostAfterMs) {
      // A dead peer never finishes a close handshake, so the socket is dropped, not closed.
      this.#socketError = `no answer from the hub for ${this.#t.lostAfterMs} ms`;
      socket.terminate();
      return;
    }
    this.#ping(socket);
  }

  #ping(socket: WebSocket): void {
    this.#sendOn(socket, { t: 'time.ping', c: Date.now() });
  }

  /**
   * ordo's `estimateOffset` (packages/protocol/src/index.ts:368): of the last 8 exchanges, trust the
   * quickest.
   */
  #addClockSample(c: number, s: number, r: number): void {
    this.#clockSamples.push({ c, s, r });
    if (this.#clockSamples.length > 8) this.#clockSamples.shift();
    let best = this.#clockSamples[0]!;
    for (const sample of this.#clockSamples) if (sample.r - sample.c < best.r - best.c) best = sample;
    this.#clockOffset = best.s + (best.r - best.c) / 2 - best.r;
  }

  // --- the mirror ------------------------------------------------------------------------------------------

  #onState(socket: WebSocket, message: Record<string, unknown>): void {
    const parsed = StateMessageSchema.safeParse(message);
    if (!parsed.success) {
      this.#log('the ordo hub sent a live state this driver cannot read; asking for it again');
      this.#requestState(socket, true);
      return;
    }
    const { state, resolvedId } = parsed.data;
    let resolved: Record<string, unknown> | undefined;
    if (state.mode === 'live') {
      if (isResolved(state.resolved)) {
        resolved = state.resolved;
        this.#copy = resolvedId === undefined ? null : { id: resolvedId, resolved };
      } else if (resolvedId !== undefined && this.#copy?.id === resolvedId) {
        // Sent by name: the hub knows this socket already holds the playlist copy with that id.
        resolved = this.#copy.resolved;
      } else {
        this.#copy = null;
        this.#requestState(socket, true);
        return;
      }
    } else this.#copy = null;

    // Whatever was asked, or was about to be, this state is newer than the change that raised the question.
    if (this.#stateTimer) clearTimeout(this.#stateTimer);
    this.#stateTimer = null;
    if (this.#askTimer) clearTimeout(this.#askTimer);
    this.#askTimer = null;
    this.#wantWhole = false;
    this.#mirror = {
      seq: state.seq,
      mode: state.mode,
      cues: state.cues,
      live: state.live,
      armed: state.armed,
      resolved,
    };
    this.#synced = true;
    const first = !this.#up;
    this.#up = true;
    // A state nobody asked for (the operator PC handing the service back) names no command: not ours.
    const by = this.#unattributed.other ? this.#unattributed.other.id : this.#unattributed.own;
    this.#unattributed = {};
    if (first) this.#liveChangedAt = Date.now();
    if (!this.#everConnected) {
      // The very first state is where the driver starts from, not a change anyone made.
      this.#everConnected = true;
      this.#lastReported = this.#position(this.#mirror);
    }
    this.#afterChange(by);
    if (first && this.#opening) {
      clearTimeout(this.#opening.timer);
      const opening = this.#opening;
      this.#opening = null;
      opening.resolve();
    }
  }

  #onDelta(socket: WebSocket, message: Record<string, unknown>): void {
    const parsed = DeltaSchema.safeParse(message);
    if (!parsed.success) return;
    const delta = parsed.data;
    const event: WireEvent = delta.event;
    // A goLive carries the whole frozen playlist under an id: keep it, so the state asked for below can come
    // without it.
    if (event.k === 'goLive' && delta.resolvedId !== undefined && isResolved(event.resolved)) {
      this.#copy = { id: delta.resolvedId, resolved: event.resolved };
    }
    const mirror = this.#mirror;
    if (!mirror || !this.#synced) {
      // A full state is on its way and will include this event; remember only who moved.
      this.#noteMover(event.k, delta.id);
      return;
    }
    if (delta.seq <= mirror.seq) return;
    const next =
      delta.fromSeq === mirror.seq && this.#version === REDUCER_PORTED_FROM
        ? reduceCursor(mirror, event)
        : null;
    if (next === null) {
      // A gap, an event that rebuilds the cue list, one this driver does not know, or a hub whose reducer was
      // not checked against this port: only the hub can say what the state is now.
      this.#noteMover(event.k, delta.id);
      this.#requestState(socket, false);
      return;
    }
    // After End service the hub counts this socket as holding no playlist copy; neither do we.
    if (next.mode === 'idle') this.#copy = null;
    this.#mirror = next;
    this.#afterChange(delta.id);
  }

  #noteMover(kind: string, id: string | undefined): void {
    if (!movesCursor(kind)) return;
    if (isOwnCommand(id)) this.#unattributed.own = id;
    else this.#unattributed.other = { id };
  }

  /**
   * Asks the hub for its whole live state. `whole`: with the playlist copy too; otherwise the hub may leave
   * out the copy it knows we hold. Deltas are ignored until the answer arrives, as ordo's own client does.
   *
   * Questions are spaced out: the hub closes a socket that sends more than 50 messages a second, and a burst
   * of changes (pictures arriving after go-live, a held key) would otherwise be a burst of questions. One
   * answer covers everything that happened before it was sent.
   */
  #requestState(socket: WebSocket, whole: boolean): void {
    this.#synced = false;
    this.#wantWhole ||= whole;
    // Already asked for enough, or about to ask.
    if (this.#askTimer || (this.#stateTimer && (this.#askedWhole || !this.#wantWhole))) return;
    const wait = this.#askedAt + this.#t.resyncSpacingMs - Date.now();
    if (wait <= 0) {
      this.#ask(socket);
      return;
    }
    this.#askTimer = setTimeout(() => {
      this.#askTimer = null;
      if (this.#socket === socket) this.#ask(socket);
    }, wait);
  }

  #ask(socket: WebSocket): void {
    this.#askedAt = Date.now();
    this.#askedWhole = this.#wantWhole;
    this.#wantWhole = false;
    this.#sendOn(socket, {
      t: 'live.resync',
      ...(!this.#askedWhole && this.#copy ? { resolvedId: this.#copy.id } : {}),
    });
    this.#stateTimer ??= setTimeout(() => {
      this.#stateTimer = null;
      if (this.#socket !== socket) return;
      this.#socketError = `the hub did not send a usable live state within ${this.#timeoutMs} ms`;
      socket.terminate();
    }, this.#timeoutMs);
  }

  /** The mirror moved: wake whoever waited for it and tell the listeners if another slide is live. */
  #afterChange(byCommandId: string | undefined): void {
    const mirror = this.#mirror;
    if (!mirror) return;
    for (const waiter of [...this.#waiters]) {
      if (!waiter.ready()) continue;
      this.#waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
    // Screens report their cue a second or two after the hub's changes: `#onHealth` allows for that from
    // here. A rearrangement renumbers the live cue without another slide going live, so the number is what is
    // watched.
    if (mirror.live !== this.#lastLive) {
      this.#lastLive = mirror.live;
      this.#liveChangedAt = Date.now();
    }
    const position = this.#position(mirror);
    const before = this.#lastReported;
    if (position.deckId === before.deckId && position.index === before.index) return;
    this.#lastReported = position;
    const deck: DeckRef | null =
      position.deckId === null
        ? null
        : { driver: this.driver, id: position.deckId, name: itemTitle(mirror, position.deckId) };
    const change: OrdoChange = { deck, index: position.index, byCommandId };
    for (const listener of [...this.#listeners]) {
      try {
        listener(change);
      } catch {
        // A listener that throws must not stop the mirror or the other listeners.
      }
    }
  }

  /**
   * Where the cursor is, in the caller's numbering: the deck as `activeDeck()` last handed it out, when it
   * did.
   */
  #position(mirror: Mirror): { deckId: string | null; index: number | null } {
    const cue = mirror.live === undefined ? undefined : mirror.cues[mirror.live];
    if (!cue) return { deckId: null, index: null };
    if (cue.kind !== 'slide') return { deckId: cue.itemId, index: null };
    const slides = itemSlides(mirror, cue.itemId);
    const at = slides.indexOf(cue);
    const known = this.#known.get(cue.itemId);
    if (!known) return { deckId: cue.itemId, index: found(at) };
    return { deckId: cue.itemId, index: found(known.indexOf(slideKeys(slides)[at] ?? '')) };
  }

  // --- who is in charge ------------------------------------------------------------------------------------

  /**
   * Reads the hub's once-a-second report of its screens.
   *
   * ordo's authority moves: an operator PC that loses the hub for 5 s runs the service itself and its screens
   * follow it ("fallback bus"); so do the screens of a service the PC started without the hub. The hub still
   * accepts commands then, and each one raises its sequence number, which decides whose state wins when the
   * two meet again. The only thing the hub tells an operate socket about this is which side each connected
   * screen says it follows, and which cue it shows. So the rule is: at least one audience screen follows the
   * hub, no connected screen follows the PC, and none shows another cue than the hub's for longer than its
   * report can lag. With no audience screen connected the hub cannot be told apart from one that has been
   * left behind.
   */
  #onHealth(outputs: Record<string, Screen>): void {
    const now = Date.now();
    const gap = this.#healthAt === null ? Number.POSITIVE_INFINITY : now - this.#healthAt;
    this.#healthAt = now;
    const mirror = this.#mirror;
    const followers = new Set<string>();
    let problem: string | null = null;
    for (const [id, screen] of Object.entries(outputs)) {
      if (!screen.connected) continue;
      const name = `screen "${screen.name ?? id}"`;
      const kind = this.#outputKinds.get(id);
      if (screen.bus !== 'hub') {
        problem ??=
          screen.bus === 'fallback'
            ? `${name} is following the operator PC, not the hub`
            : `${name} has not said yet whether it follows the hub`;
      } else if (
        kind !== 'stage' &&
        mirror &&
        this.#synced &&
        screen.live !== mirror.live &&
        now - this.#liveChangedAt > this.#t.screenLagMs
      ) {
        problem ??= `${name} shows cue ${screen.live ?? 'none'} while the hub is on cue ${mirror.live ?? 'none'}`;
      } else if (kind === 'output') followers.add(id);
    }
    if (problem === null && followers.size === 0) {
      problem =
        'no audience screen is connected to the hub, so it cannot be told apart from a hub the screens have left';
    }
    const lostOne = [...this.#followers].some((id) => !followers.has(id));
    const was = this.#healthProblem;
    this.#followers = followers;
    this.#healthProblem = problem;
    if (problem !== null) this.#followingSince = null;
    // Trust is counted from the last break: a missed report, or a screen that stopped following the hub (a PC
    // losing the hub loses its screens one by one, moments before it takes over).
    else if (this.#followingSince === null || gap > this.#t.healthFreshMs || lostOne)
      this.#followingSince = now;
    if (problem !== was)
      this.#log(problem === null ? 'the screens follow the ordo hub' : `standing down: ${problem}`);
  }

  /**
   * Why a slide must not be sent now, or null when it may. A state request in flight is not a reason: it is
   * waited for.
   */
  #standDownReason(now: number): string | null {
    if (this.#closed) return 'the driver is closed';
    const refusal = this.#signInRefusal;
    if (!this.#up) {
      if (refusal && now < refusal.until) return `the driver is signed out (${refusal.message})`;
      return this.#everConnected
        ? 'the connection to the hub is down, so the operator PC may be running the service on its own'
        : 'the driver is not connected to the hub';
    }
    if (this.#healthAt === null || now - this.#healthAt > this.#t.healthFreshMs) {
      return 'the hub has not reported its screens lately';
    }
    if (this.#healthProblem !== null) return this.#healthProblem;
    const since = now - (this.#followingSince ?? now);
    if (since < this.#t.settleMs) {
      return `the screens have followed the hub for ${since} ms; it takes ${this.#t.settleMs} ms without a break`;
    }
    return null;
  }

  // --- showing a slide -------------------------------------------------------------------------------------

  /** Waits until the driver may send and knows where the service is; rejects when it may not. */
  async #readyToSend(): Promise<void> {
    this.#assertInCharge();
    if (this.#synced) return;
    // A state request is on its way back; nothing has been sent yet, so a failure here is still a refusal.
    await this.#until(() => this.#synced, 'send its state').catch((error: Error) => {
      throw new OrdoNotAuthoritativeError(`its state could not be read: ${error.message}`);
    });
    this.#assertInCharge();
  }

  async #clearSlide(deck: DeckRef): Promise<void> {
    await this.#readyToSend();
    const mirror = this.#mirror;
    const live = mirror?.live === undefined ? undefined : mirror.cues[mirror.live];
    if (mirror?.mode !== 'live' || live?.itemId !== deck.id) {
      throw new Error(`"${deck.name ?? deck.id}" is not what is live in ordo, so nothing was cleared`);
    }
    const at = Math.round(Date.now() + this.#clockOffset + this.#t.leadMs);
    await this.#command(COMMAND_PREFIX + randomUUID(), { k: 'clear', layer: 'slide', at });
  }

  async #go(deck: DeckRef, index: number): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      await this.#readyToSend();
      const target = this.#locate(deck, index);
      const id = COMMAND_PREFIX + randomUUID();
      // `at` is hub time: the moment every screen changes. The hub replaces one more than 500 ms behind or 2
      // s ahead of its own clock with "now + 33 ms", so a poor clock estimate costs sync, never a wrong
      // slide.
      const at = Math.round(Date.now() + this.#clockOffset + this.#t.leadMs);
      const seq = await this.#command(id, { k: 'go', cueIndex: target.cueIndex, at });
      if (seq === undefined) return;
      // The hub has applied the command. It sends the change before the acknowledgement, so the mirror
      // normally holds it already; when it cannot be read back, the acknowledgement stands.
      const readBack = await this.#until(
        () => this.#synced && (this.#mirror?.seq ?? -1) >= seq,
        'send its state',
      ).then(
        () => true,
        () => false,
      );
      const mirror = this.#mirror;
      // Someone moved after us: what is on screen now is theirs, and `onChange` reports it.
      if (!readBack || !mirror || mirror.seq > seq) return;
      const live = mirror.live === undefined ? undefined : mirror.cues[mirror.live];
      if (live && live.itemId === deck.id && keyOf(mirror, live) === target.key) return;
      // The hub takes a `go` to any cue number, even one past the end, and has no "only if the list is still
      // the one I read": a rearrangement that landed between our reading and its applying sends the command
      // to another cue. Once, the slide is found again in the new list and sent again.
      if (attempt === 1) {
        throw new Error(
          `ordo accepted the command, but slide ${index} of "${deck.name ?? deck.id}" is not what went live: ` +
            'the cue list changed twice while the command was on its way',
        );
      }
    }
  }

  /**
   * Finds the hub's current cue for slide `index` of `deck`, through the playlist item and the slide's
   * identity.
   */
  #locate(deck: DeckRef, index: number): { cueIndex: number; key: string } {
    const mirror = this.#mirror;
    const name = `"${deck.name ?? deck.id}"`;
    if (mirror?.mode !== 'live') throw new Error(`Nothing is live in ordo, so ${name} cannot be shown`);
    const items = list(isRecord(mirror.resolved?.playlist) ? mirror.resolved.playlist.items : undefined);
    if (!items.some((item) => isRecord(item) && item.id === deck.id)) {
      const playlist = isRecord(mirror.resolved?.playlist) ? text(mirror.resolved.playlist.name) : '';
      throw new Error(
        `${name} is not in the playlist that is live in ordo${playlist ? ` ("${playlist}")` : ''}`,
      );
    }
    const slides = itemSlides(mirror, deck.id);
    const keys = slideKeys(slides);
    // What `index` means is what the caller was shown. Without that, it is the item's slides as they are now.
    const known = this.#known.get(deck.id) ?? keys;
    const key = known[index];
    if (key === undefined) {
      throw new RangeError(`${name} has ${known.length} slides in ordo: there is no slide ${index}`);
    }
    const cue = slides[keys.indexOf(key)];
    if (!cue) {
      throw new Error(
        `Slide ${index} of ${name} no longer exists in ordo: the item was rearranged or edited since it was read`,
      );
    }
    return { cueIndex: cue.index, key };
  }

  /** Sends one live command and resolves with the sequence number the hub gave it. */
  #command(id: string, event: WireEvent): Promise<number | undefined> {
    return new Promise<number | undefined>((resolve, reject) => {
      const socket = this.#socket;
      if (!socket || !this.#sendOn(socket, { t: 'live.event', id, event })) {
        reject(new OrdoNotAuthoritativeError('the connection to the hub is down'));
        return;
      }
      // The hub drops a message it cannot parse without a word, so silence has to end somewhere.
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(
          new Error(
            `The ordo hub did not confirm the slide within ${this.#timeoutMs} ms: it may or may not be on screen`,
          ),
        );
      }, this.#timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
    });
  }

  #assertInCharge(): void {
    const reason = this.#standDownReason(Date.now());
    if (reason !== null) throw new OrdoNotAuthoritativeError(reason);
  }

  #assertUp(): void {
    if (this.#closed) throw new Error('The ordo driver is closed');
    if (this.#up) return;
    const refusal = this.#signInRefusal;
    throw new Error(
      refusal && Date.now() < refusal.until
        ? refusal.message
        : this.#everConnected
          ? `The connection to the ordo hub at ${this.#base.origin} is down; it is being opened again`
          : 'The ordo driver is not connected: call connect() first',
    );
  }

  /**
   * Resolves once `ready()` holds; it is looked at again whenever the mirror moves. Rejects when the socket
   * goes.
   */
  #until(ready: () => boolean, what: string): Promise<void> {
    if (ready()) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        ready,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.#waiters.delete(waiter);
          reject(new Error(`The ordo hub did not ${what} within ${this.#timeoutMs} ms`));
        }, this.#timeoutMs),
      };
      this.#waiters.add(waiter);
    });
  }

  #log(message: string): void {
    try {
      this.#onLog?.(message);
    } catch {
      // A logging hook that throws must not break the connection.
    }
  }
}

// ---------------------------------------------------------------------------------------------------------
// The cursor, as ordo's reducer moves it (packages/live-state/src/index.ts at f0fdf44)
// ---------------------------------------------------------------------------------------------------------

/** Events that never move the cursor, whatever else they change (layers, timers, messages, pictures). */
const CURSOR_STAYS = new Set([
  'select',
  'clear',
  'blankText',
  'logo',
  'lowerThird',
  'media.play',
  'media.pause',
  'media.restart',
  'audio.stop',
  'audio.ended',
  'timer.start',
  'timer.stop',
  'timer.reset',
  'message.send',
  'message.dismiss',
  'message.clear',
  'prerender.add',
  'prerender.use',
]);

/** Events that rebuild the cue list from the playlist copy. They renumber cues but keep the live slide. */
const LIST_CHANGES = new Set(['item.skip', 'item.arrange', 'item.hideSlides', 'slide.editText']);

/** Whether an event of this kind can put another cue on screen. One this driver does not know is taken to. */
function movesCursor(kind: string): boolean {
  return !CURSOR_STAYS.has(kind) && !LIST_CHANGES.has(kind);
}

/**
 * A cue sequential navigation stops on: neither a hidden slide nor part of a skipped item (cues.ts:365-372).
 */
function shown(cue: OrdoCue | undefined): boolean {
  return cue !== undefined && cue.hidden !== true && cue.skipped !== true;
}

/** `nextShownCue`, cues.ts:378. */
function nextShown(cues: readonly OrdoCue[], from: number): number | undefined {
  for (let at = Math.max(0, from + 1); at < cues.length; at += 1) if (shown(cues[at])) return at;
  return undefined;
}

/** `prevShownCue`, cues.ts:385. */
function prevShown(cues: readonly OrdoCue[], from: number): number | undefined {
  for (let at = Math.min(from, cues.length) - 1; at >= 0; at -= 1) if (shown(cues[at])) return at;
  return undefined;
}

function firstShownOf(cues: readonly OrdoCue[], itemIndex: number): number | undefined {
  return found(cues.findIndex((cue) => cue.itemIndex === itemIndex && shown(cue))) ?? undefined;
}

/** `nextManualCue`, index.ts:272: a loop item (its slides advance by themselves) is one step. */
function nextManual(cues: readonly OrdoCue[], from: number): number | undefined {
  const current = cues[from];
  if (current?.autoAdvanceMs === undefined) return nextShown(cues, from);
  for (let at = from + 1; at < cues.length; at += 1) {
    const cue = cues[at]!;
    if (cue.itemIndex > current.itemIndex && shown(cue)) return at;
  }
  return undefined;
}

/**
 * `prevManualCue`, index.ts:290: stepping back out of, or into, a loop item lands on an item's first slide.
 */
function prevManual(cues: readonly OrdoCue[], from: number): number | undefined {
  const current = cues[from];
  if (!current) return undefined;
  let prev: number | undefined;
  if (current.autoAdvanceMs !== undefined) {
    prev = prevShown(
      cues,
      cues.findIndex((cue) => cue.itemIndex === current.itemIndex),
    );
    if (prev === undefined) return firstShownOf(cues, current.itemIndex);
  } else {
    prev = prevShown(cues, from);
    if (prev === undefined) return undefined;
  }
  const before = cues[prev]!;
  return before.autoAdvanceMs === undefined ? prev : (firstShownOf(cues, before.itemIndex) ?? prev);
}

/**
 * `sectionsOfItem(...)[sectionIndex].entry`, cues.ts:417: where a jump to the nth section of the item around
 * `from` lands: its first slide that is not hidden, else its first slide.
 */
function sectionEntry(cues: readonly OrdoCue[], from: number, sectionIndex: number): number | undefined {
  const around = cues[from];
  if (!around) return undefined;
  const sections: { position: number; entry: number }[] = [];
  cues.forEach((cue, at) => {
    if (cue.itemIndex !== around.itemIndex || cue.arrangementPos === undefined) return;
    const section = sections.find((candidate) => candidate.position === cue.arrangementPos);
    if (!section) sections.push({ position: cue.arrangementPos, entry: at });
    else if (cues[section.entry]?.hidden === true && cue.hidden !== true) section.entry = at;
  });
  return sections[sectionIndex]?.entry;
}

/**
 * `goTo`, index.ts:509, as far as the cursor goes. A cue that does not exist changes nothing. Null for a cue
 * of a skipped item: the hub unskips the item, which rebuilds the cue list.
 */
function goCue(state: Mirror, at: number): Mirror | null {
  const cue = state.cues[at];
  if (!cue) return state;
  if (cue.skipped === true) return null;
  const previous = state.live === undefined ? undefined : state.cues[state.live];
  // Inside a loop item the operator's choice of what comes after the loop survives its slides advancing.
  const keepArmed =
    cue.autoAdvanceMs !== undefined &&
    previous?.itemIndex === cue.itemIndex &&
    state.armed !== undefined &&
    state.armed !== at &&
    shown(state.cues[state.armed]);
  return { ...state, live: at, armed: keepArmed ? state.armed : nextManual(state.cues, at) };
}

/**
 * ordo's `reduce` (index.ts:58), cut down to what moves the cursor: the state after `event`, or null when
 * only the hub can tell (the cue list is rebuilt, or the event is not one of 0.16.0's). Every event takes a
 * sequence number, even one that changes nothing.
 */
function reduceCursor(before: Mirror, event: WireEvent): Mirror | null {
  const state: Mirror = { ...before, seq: before.seq + 1 };
  const { cues, live } = state;
  const cueIndex = typeof event.cueIndex === 'number' ? event.cueIndex : undefined;
  switch (event.k) {
    case 'select':
      return cueIndex !== undefined && cues[cueIndex] ? { ...state, armed: cueIndex } : state;
    case 'go':
      return cueIndex === undefined ? null : goCue(state, cueIndex);
    case 'next': {
      let target: number | undefined;
      // Before the first GO, and while a loop runs, Next takes the armed cue; otherwise the next one shown.
      if (live === undefined) target = state.armed ?? nextShown(cues, -1);
      else if (
        cues[live]?.autoAdvanceMs !== undefined &&
        state.armed !== undefined &&
        shown(cues[state.armed])
      ) {
        target = state.armed;
      } else target = nextManual(cues, live);
      return target === undefined ? state : goCue(state, target);
    }
    case 'prev': {
      const target = live === undefined ? undefined : prevManual(cues, live);
      return target === undefined ? state : goCue(state, target);
    }
    case 'nextItem': {
      const current = live === undefined ? undefined : cues[live]?.itemIndex;
      const target = cues.findIndex(
        (cue) => (current === undefined || cue.itemIndex > current) && shown(cue),
      );
      return target < 0 ? state : goCue(state, target);
    }
    case 'prevItem': {
      const current = live === undefined ? undefined : cues[live]?.itemIndex;
      if (current === undefined) return state;
      const before = prevShown(
        cues,
        cues.findIndex((cue) => cue.itemIndex === current),
      );
      const target = firstShownOf(cues, before === undefined ? current : cues[before]!.itemIndex);
      return target === undefined ? state : goCue(state, target);
    }
    case 'goToSection': {
      const from = live ?? state.armed;
      if (typeof event.sectionIndex !== 'number') return null;
      const target = from === undefined ? undefined : sectionEntry(cues, from, event.sectionIndex);
      return target === undefined ? state : goCue(state, target);
    }
    case 'media.ended':
      // A clip set to "advance" moves the cursor when it ends, if the hub's media layer still holds it. That
      // layer is not mirrored here, so in the one case where it matters the hub is asked.
      return cueIndex !== undefined && live === cueIndex && cues[cueIndex]?.onEnd === 'advance'
        ? null
        : state;
    case 'endService':
      return {
        seq: state.seq,
        mode: 'idle',
        cues: [],
        live: undefined,
        armed: undefined,
        resolved: undefined,
      };
    default:
      return CURSOR_STAYS.has(event.k) ? state : null;
  }
}

// ---------------------------------------------------------------------------------------------------------
// Decks: a playlist item's slide cues, with the words from the frozen playlist copy
// ---------------------------------------------------------------------------------------------------------

function itemSlides(mirror: Mirror, itemId: string): OrdoCue[] {
  // Media, timer and action cues are positions too, but not slides: they take no index in a deck.
  return mirror.cues.filter((cue) => cue.itemId === itemId && cue.kind === 'slide');
}

/**
 * What stays true of a slide when ordo renumbers its cues: its id, and which of the arrangement's repeats of
 * it this is ("the second time the chorus comes").
 */
function slideKeys(slides: readonly OrdoCue[]): string[] {
  const seen = new Map<string, number>();
  return slides.map((cue) => {
    const id = cue.slideId ?? '';
    const nth = seen.get(id) ?? 0;
    seen.set(id, nth + 1);
    return `${nth}:${id}`;
  });
}

function keyOf(mirror: Mirror, cue: OrdoCue): string | undefined {
  if (cue.kind !== 'slide') return undefined;
  const slides = itemSlides(mirror, cue.itemId);
  return slideKeys(slides)[slides.indexOf(cue)];
}

function playlistItem(mirror: Mirror, itemId: string): Record<string, unknown> | undefined {
  const playlist = mirror.resolved?.playlist;
  return list(isRecord(playlist) ? playlist.items : undefined).find(
    (item): item is Record<string, unknown> => isRecord(item) && item.id === itemId,
  );
}

/**
 * The name a person would know the playlist item by: the song or deck's title, the clip's name, the timer's
 * label.
 */
function itemTitle(mirror: Mirror, itemId: string): string {
  const item = playlistItem(mirror, itemId);
  if (!item) return itemId;
  const within = (collection: unknown, id: unknown): Record<string, unknown> => {
    const entry = isRecord(collection) && typeof id === 'string' ? collection[id] : undefined;
    return isRecord(entry) ? entry : {};
  };
  let title = '';
  if (item.kind === 'presentation')
    title = text(within(mirror.resolved?.presentations, item.presentationId).title);
  else if (item.kind === 'media') title = text(within(mirror.resolved?.media, item.mediaId).name);
  else if (item.kind === 'timer')
    title = text(isRecord(item.timer) ? item.timer.label : undefined) || 'Timer';
  else if (item.kind === 'action') title = text(item.action);
  return title.trim() || itemId;
}

/** A slide cue's slide in the frozen playlist copy: where its words and notes are. */
function storedSlide(mirror: Mirror, cue: OrdoCue): Record<string, unknown> | undefined {
  const presentations = mirror.resolved?.presentations;
  const presentation = isRecord(presentations) ? presentations[cue.presentationId ?? ''] : undefined;
  for (const section of list(isRecord(presentation) ? presentation.sections : undefined)) {
    for (const slide of list(isRecord(section) ? section.slides : undefined)) {
      if (isRecord(slide) && slide.id === cue.slideId) return slide;
    }
  }
  return undefined;
}

/**
 * The file of a picture that shows the whole of a slide, or null. As ordo draws it (`slideContent`,
 * packages/domain/src/content.ts): the PowerPoint picture it is set to show, else its imported page. Before that, the
 * picture ordo made ahead of a heavy slide (`ResolvedPlaylist.prerenders`), and last a slide that is nothing but one
 * picture over all of it, with or without words. What is written on top comes with the slide's words.
 */
function wholePicture(mirror: Mirror, cue: OrdoCue): string | null {
  const slide = storedSlide(mirror, cue);
  if (!slide) return null;
  const pptx = isRecord(slide.pptx) ? slide.pptx : {};
  if (pptx.show === 'picture' && text(pptx.refMediaId) !== '')
    return pictureFile(mirror, text(pptx.refMediaId));
  if (isRecord(slide.prerender)) {
    const made = list(mirror.resolved?.prerenders).filter(
      (one): one is Record<string, unknown> =>
        isRecord(one) && one.presentationId === cue.presentationId && one.slideId === cue.slideId,
    );
    const smallest = made.sort((a, b) => number(a.size) - number(b.size))[0];
    if (smallest && CONTENT_HASH.test(text(smallest.file))) return text(smallest.file);
  }
  if (isRecord(slide.imported)) return pictureFile(mirror, text(slide.imported.imageMediaId));
  const parts = list(slide.objects).filter(isRecord);
  const pictures = parts.filter((part) => part.type !== 'text');
  const only = pictures.length === 1 ? pictures[0] : undefined;
  return only?.type === 'image' && coversSlide(only) ? pictureFile(mirror, text(only.mediaId)) : null;
}

const CONTENT_HASH = /^[0-9a-f]{64}$/;

/** A slide is 1920 by 1080. */
function coversSlide(image: Record<string, unknown>): boolean {
  const box = isRecord(image.box) ? image.box : {};
  const [x, y, w, h] = [number(box.x), number(box.y), number(box.w), number(box.h)];
  return x <= 20 && y <= 20 && x + w >= 1900 && y + h >= 1060 && number(box.rotation) === 0;
}

/** A media item's own picture, or a clip's still. */
function pictureFile(mirror: Mirror, mediaId: string): string | null {
  const all = mirror.resolved?.media;
  const media = isRecord(all) && isRecord(all[mediaId]) ? all[mediaId] : {};
  const file = media.kind === 'image' ? (media.delivery ?? media.original) : media.poster;
  if (!isRecord(file) || !text(file.mime).startsWith('image/')) return null;
  return CONTENT_HASH.test(text(file.hash)) ? text(file.hash) : null;
}

function deckSlide(index: number, cue: OrdoCue, stored: Record<string, unknown> | undefined): DeckSlide {
  const slide: DeckSlide = {
    index,
    text: stored ? slideText(stored) : '',
    label: cue.sectionLabel ?? '',
    // Hidden for good (a hidden PowerPoint slide) or for this service: ordo's Next steps over it either way.
    enabled: cue.hidden !== true,
  };
  const notes = stored ? text(stored.notes) : '';
  if (notes.trim() !== '') slide.notes = notes;
  return slide;
}

/**
 * The words on a slide: its text boxes, top to bottom and left to right. A slide that is only a picture of an
 * imported page has none of its own; then the scripture passage it was made from, or the text ordo read out
 * of the picture, stands in (the order of ordo's stage display, apps/stage/src/model.ts:274).
 */
function slideText(slide: Record<string, unknown>): string {
  const boxes: { x: number; y: number; h: number; text: string }[] = [];
  for (const object of list(slide.objects)) {
    if (!isRecord(object) || object.type !== 'text') continue;
    const words = text(object.text).trim();
    if (words === '') continue;
    const box = isRecord(object.box) ? object.box : {};
    boxes.push({ x: number(box.x), y: number(box.y), h: number(box.h), text: words });
  }
  if (boxes.length > 0) {
    boxes.sort((a, b) => a.y - b.y || a.x - b.x);
    const rows: (typeof boxes)[] = [];
    for (const box of boxes) {
      const row = rows.at(-1);
      // Boxes that start within half the height of a row's first box sit side by side: read them left to
      // right.
      if (row && box.y - row[0]!.y < row[0]!.h / 2) row.push(box);
      else rows.push([box]);
    }
    return rows.flatMap((row) => row.sort((a, b) => a.x - b.x).map((box) => box.text)).join('\n');
  }
  if (isRecord(slide.scripture) && text(slide.scripture.text).trim() !== '')
    return text(slide.scripture.text).trim();
  return importedText(slide);
}

/**
 * ordo's `importedText` (packages/domain/src/cues.ts:459): the text of a slide that is a picture, when it is
 * trusted.
 */
function importedText(slide: Record<string, unknown>): string {
  const imported = isRecord(slide.imported) ? slide.imported : undefined;
  // Only boxes ordo matched to this very page; older imports matched by list position and can hold a
  // neighbour's text.
  if (imported?.textAligned === true) {
    const lines = list(imported.textBoxes)
      .map((box) => (isRecord(box) ? text(box.text).trim() : ''))
      .filter((line) => line !== '');
    if (lines.length > 0) return lines.join('\n');
  }
  const pptx = isRecord(slide.pptx) ? slide.pptx : undefined;
  const drawnAsPicture =
    pptx?.class === 'hybrid' ||
    pptx?.class === 'picture' ||
    list(slide.objects).some(
      (object) => isRecord(object) && isRecord(object.origin) && object.origin.role === 'raster',
    );
  return pptx && drawnAsPicture ? text(pptx.artText).trim() : '';
}

// ---------------------------------------------------------------------------------------------------------
// Small things
// ---------------------------------------------------------------------------------------------------------

/**
 * Node does not resolve names under `.localhost` (`op.localhost`, ordo's operator address on a dev machine or
 * the venue PC); browsers do, to this machine. Other names go to the system resolver as usual.
 */
const localhostLookup: LookupFunction = (hostname, options, callback) => {
  if (!hostname.toLowerCase().endsWith('.localhost')) {
    dns.lookup(hostname, options, callback);
    return;
  }
  if (options.all) {
    callback(null, [
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 },
    ]);
  } else if (options.family === 6) callback(null, '::1', 6);
  else callback(null, '127.0.0.1', 4);
};

/** Closes a socket politely, and drops it if the other side does not finish the handshake within a second. */
function closeSocket(socket: WebSocket): Promise<void> {
  return new Promise<void>((resolve) => {
    if (socket.readyState === WebSocket.CLOSED) {
      resolve();
      return;
    }
    const timer = setTimeout(() => socket.terminate(), 1000);
    socket.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
    // The hub's end may already be gone: an error here still ends in 'close'.
    socket.on('error', () => undefined);
    if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
    else socket.close(1000);
  });
}

function rawText(data: WebSocket.RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data).toString('utf8');
}

function parseJson<T>(body: string, schema: z.ZodType<T>): T | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(body));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The hub's error body: `{ "error": { "code", "message", ... } }`. */
function hubError(reply: Reply): z.infer<typeof ErrorSchema>['error'] | undefined {
  return parseJson(reply.body, ErrorSchema)?.error;
}

/**
 * The frozen playlist copy, as far as the driver must be able to walk it (ordo's own check, index.ts:1046).
 */
function isResolved(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    isRecord(value.playlist) &&
    Array.isArray(value.playlist.items) &&
    isRecord(value.presentations)
  );
}

/** The useful part of a failed connection: Node keeps the reason in `cause`, sometimes several deep. */
function failureReason(error: unknown): string {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error && current.cause instanceof Error; depth += 1) {
    current = current.cause;
  }
  // A host with several addresses fails as one AggregateError with an empty message of its own.
  if (current instanceof AggregateError && current.errors[0] instanceof Error) current = current.errors[0];
  if (!(current instanceof Error)) return String(current);
  return current.message || (current as NodeJS.ErrnoException).code || current.name;
}

function snippet(value: string): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > 200 ? `${flat.slice(0, 200)}…` : flat || 'an empty answer';
}

/** `indexOf`'s "not there" as null. */
function found(at: number): number | null {
  return at < 0 ? null : at;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
