/**
 * The ordo driver against a fake hub.
 *
 * The fake speaks the hub's protocol as ordo's source does at commit f0fdf44 (0.16.0); each part names the
 * file and line it mirrors. Two things keep it honest. The cue list it builds for the fixture playlist is
 * compared with the list a real hub built for the same playlist (`REAL_CUES`), and the cursor tests replay
 * event sequences whose outcomes were recorded from a real hub (`RECORDED`, `RECORDED_LOOP`): the fake hands
 * the driver the events, the real hub's answers are what the driver must arrive at by itself.
 * `test/live/ordo.live.test.ts` runs the same driver against a real hub.
 */

import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { earsSong } from '../brain/ears/song.ts';
import { type DeckRef, DeskInChargeError } from '../core/types.ts';
import { itemFromDeck } from '../plan/deck.ts';
import {
  isOwnCommand,
  type OrdoChange,
  OrdoNotAuthoritativeError,
  type OrdoOptions,
  OrdoPresenter,
} from './ordo.ts';

// ---------------------------------------------------------------------------------------------------------
// The fixture: the playlist a real hub was given, in the shapes it sent back
// ---------------------------------------------------------------------------------------------------------

type Json = Record<string, unknown>;

interface FakeCue extends Json {
  index: number;
  itemId: string;
  itemIndex: number;
  kind: 'slide' | 'media' | 'timer' | 'action';
  slideId?: string;
  hidden?: true;
  skipped?: true;
  autoAdvanceMs?: number;
}

interface FakeSlide extends Json {
  id: string;
  objects: (Json & { id: string; type: string; text: string })[];
  lyricObjectId: string;
  hidden?: boolean;
  notes?: string;
}

interface FakePresentation extends Json {
  id: string;
  title: string;
  kind: 'song' | 'slides' | 'loop';
  sections: { id: string; label: string; short: string; slides: FakeSlide[] }[];
  arrangements: { id: string; name: string; sectionIds: string[] }[];
  loop?: { defaultSlideMs: number };
}

interface FakeItem extends Json {
  id: string;
  kind: 'presentation' | 'media' | 'timer' | 'action';
  presentationId?: string;
  mediaId?: string;
  sections?: string[];
  hiddenSlides?: string[];
  skipped?: boolean;
}

interface Resolved extends Json {
  playlist: { id: string; rev: number; name: string; items: FakeItem[] };
  presentations: Record<string, FakePresentation>;
  media: Record<string, { id: string; name: string; kind: string; loop: boolean }>;
}

/** A text box as the songselect import makes it (the style is cut down: the driver never reads it). */
function textBox(id: string, text: string, y = 140, h = 800): FakeSlide['objects'][number] {
  return {
    id,
    type: 'text',
    box: { x: 120, y, w: 1680, h, rotation: 0 },
    text,
    style: { fontFamily: 'Inter' },
    opacity: 1,
  };
}

function slide(id: string, text: string, extra: Partial<FakeSlide> = {}): FakeSlide {
  return { id, objects: [textBox(`${id}-lyric`, text)], lyricObjectId: `${id}-lyric`, ...extra };
}

function song(
  id: string,
  title: string,
  sections: [id: string, label: string, short: string, slides: FakeSlide[]][],
  arrangement?: string[],
): FakePresentation {
  return {
    id,
    rev: 1,
    title,
    kind: 'song',
    meta: { tags: [] },
    themeId: 'theme-default',
    sections: sections.map(([sectionId, label, short, slides]) => ({ id: sectionId, label, short, slides })),
    arrangements: arrangement ? [{ id: `${id}-arr`, name: 'Default', sectionIds: arrangement }] : [],
    archived: false,
  };
}

function songA(): FakePresentation {
  return song('song-a', 'Song A', [
    ['a-v1', 'Verse 1', 'V1', [slide('a-v1-1', 'A verse one')]],
    ['a-c', 'Chorus', 'C', [slide('a-c-1', 'A chorus')]],
  ]);
}

/** Notes on the first slide, a title box above the chorus lyric, a hidden bridge, and a chorus sung twice. */
function songB(): FakePresentation {
  const chorus = slide('b-c-1', 'B chorus line');
  // Stored after the lyric, drawn above it: reading order is by position, not by storage order.
  chorus.objects.push(textBox('b-c-1-title', 'CHORUS TITLE', 20, 100));
  return song(
    'song-b',
    'Song B',
    [
      [
        'b-v1',
        'Verse 1',
        'V1',
        [
          slide('b-v1-1', 'B verse one line one\nB verse one line two', {
            notes: 'Band enters softly\n- watch the drummer',
          }),
        ],
      ],
      ['b-c', 'Chorus', 'C', [chorus]],
      ['b-v2', 'Verse 2', 'V2', [slide('b-v2-1', 'B verse two')]],
      ['b-br', 'Bridge', 'B', [slide('b-br-1', 'B bridge', { hidden: true })]],
    ],
    ['b-v1', 'b-c', 'b-v2', 'b-c', 'b-br'],
  );
}

/** Song A, a picture, song B, a timer and an action: a media cue sits between the slides of the two songs. */
function sundayService(): Resolved {
  return {
    playlist: {
      id: 'pl-sunday',
      rev: 1,
      name: 'Sunday service',
      items: [
        { id: 'item-a', kind: 'presentation', presentationId: 'song-a' },
        { id: 'item-pic', kind: 'media', mediaId: 'media-pic', onEnd: 'hold' },
        { id: 'item-b', kind: 'presentation', presentationId: 'song-b' },
        { id: 'item-timer', kind: 'timer', timer: { kind: 'elapsed', label: 'Sermon' } },
        { id: 'item-action', kind: 'action', action: 'clearSlide' },
      ],
    },
    presentations: { 'song-a': songA(), 'song-b': songB() },
    media: { 'media-pic': { id: 'media-pic', name: 'pic', kind: 'image', loop: false } },
    fonts: [],
    looks: [],
    files: [],
    manifestId: 'acae17c28a716536edfc8ec6',
  };
}

/** Song A, a loop of notices whose slides advance by themselves (one of them hidden), song B. */
function loopService(): Resolved {
  const notices: FakePresentation = {
    ...song('loop-n', 'Notices', [
      [
        'n-1',
        'Notices',
        'N',
        [slide('n-1-1', 'Welcome'), slide('n-1-2', 'Coffee', { hidden: true }), slide('n-1-3', 'Next week')],
      ],
    ]),
    kind: 'loop',
    loop: { defaultSlideMs: 3_600_000 },
  };
  return {
    playlist: {
      id: 'pl-loop',
      rev: 1,
      name: 'Loop service',
      items: [
        { id: 'item-a', kind: 'presentation', presentationId: 'song-a' },
        { id: 'item-loop', kind: 'presentation', presentationId: 'loop-n' },
        { id: 'item-b', kind: 'presentation', presentationId: 'song-b' },
      ],
    },
    presentations: { 'song-a': songA(), 'loop-n': notices, 'song-b': songB() },
    media: {},
    fonts: [],
    looks: [],
    files: [],
    manifestId: 'loop',
  };
}

/**
 * `expandCues`, packages/domain/src/cues.ts:56-194, for what the fixture uses: a presentation item gives one
 * slide cue per slide of its sections in arrangement order (the item's own `sections` first, else the first
 * arrangement, else authoring order; repeats included), a media, timer or action item one cue.
 */
function expandCues(resolved: Resolved): FakeCue[] {
  const cues: FakeCue[] = [];
  resolved.playlist.items.forEach((item, itemIndex) => {
    const skipped = item.skipped === true ? { skipped: true as const } : {};
    const base = { index: 0, itemId: item.id, itemIndex };
    if (item.kind === 'presentation') {
      const p = resolved.presentations[item.presentationId ?? ''];
      if (!p) return;
      const order = item.sections ?? p.arrangements[0]?.sectionIds ?? p.sections.map((section) => section.id);
      const sections = order.flatMap((id) => p.sections.filter((section) => section.id === id));
      const hidden = new Set(item.hiddenSlides ?? []);
      sections.forEach((section, arrangementPos) => {
        section.slides.forEach((s, slideIndexInSection) => {
          const lyric = s.objects.find((object) => object.id === s.lyricObjectId)?.text ?? '';
          cues.push({
            ...base,
            index: cues.length,
            kind: 'slide',
            label: lyric.replace(/\n/g, ' / '),
            presentationId: p.id,
            sectionId: section.id,
            sectionLabel: section.label,
            sectionShort: section.short,
            arrangementPos,
            slideId: s.id,
            slideIndexInSection,
            clearOnEntry: true,
            ...(p.kind === 'loop' ? { autoAdvanceMs: p.loop?.defaultSlideMs ?? 8000 } : {}),
            ...(s.hidden === true || hidden.has(s.id) ? { hidden: true as const } : {}),
            ...skipped,
          });
        });
      });
    } else if (item.kind === 'media') {
      const m = resolved.media[item.mediaId ?? ''];
      if (!m) return;
      cues.push({
        ...base,
        index: cues.length,
        kind: 'media',
        label: m.name,
        mediaId: m.id,
        mediaKind: m.kind,
        loop: m.loop,
        onEnd: item.onEnd ?? 'hold',
        ...skipped,
      });
    } else if (item.kind === 'timer') {
      const timer = item.timer as { label: string };
      cues.push({
        ...base,
        index: cues.length,
        kind: 'timer',
        label: timer.label,
        timerId: item.id,
        timer,
        ...skipped,
      });
    } else {
      cues.push({
        ...base,
        index: cues.length,
        kind: 'action',
        label: item.action,
        action: item.action,
        ...skipped,
      });
    }
  });
  return cues;
}

const REAL_MEDIA = { mediaId: 'media-pic', mediaKind: 'image', loop: false, onEnd: 'hold' };
const REAL_TIMER = { timerId: 'item-timer', timer: { kind: 'elapsed', label: 'Sermon' } };

/** One slide cue with every key a real hub sent for it; each of these slides is the first of its section. */
function realSlide(
  index: number,
  itemId: string,
  itemIndex: number,
  presentationId: string,
  label: string,
  [sectionId, sectionLabel, sectionShort, arrangementPos]: [string, string, string, number],
  slideId: string,
): Json {
  const section = { sectionId, sectionLabel, sectionShort, arrangementPos };
  const base = { index, itemId, itemIndex, kind: 'slide', label, presentationId };
  return { ...base, ...section, slideId, slideIndexInSection: 0, clearOnEntry: true };
}

/**
 * `state.cues` as a real hub (0.16.0, started from source) sent it for `sundayService()` after goLive, key
 * for key. Only the media id differs: the hub made its own for the uploaded picture.
 */
const REAL_CUES: Json[] = [
  realSlide(0, 'item-a', 0, 'song-a', 'A verse one', ['a-v1', 'Verse 1', 'V1', 0], 'a-v1-1'),
  realSlide(1, 'item-a', 0, 'song-a', 'A chorus', ['a-c', 'Chorus', 'C', 1], 'a-c-1'),
  { index: 2, itemId: 'item-pic', itemIndex: 1, kind: 'media', label: 'pic', ...REAL_MEDIA },
  realSlide(
    3,
    'item-b',
    2,
    'song-b',
    'B verse one line one / B verse one line two',
    ['b-v1', 'Verse 1', 'V1', 0],
    'b-v1-1',
  ),
  realSlide(4, 'item-b', 2, 'song-b', 'B chorus line', ['b-c', 'Chorus', 'C', 1], 'b-c-1'),
  realSlide(5, 'item-b', 2, 'song-b', 'B verse two', ['b-v2', 'Verse 2', 'V2', 2], 'b-v2-1'),
  realSlide(6, 'item-b', 2, 'song-b', 'B chorus line', ['b-c', 'Chorus', 'C', 3], 'b-c-1'),
  { ...realSlide(7, 'item-b', 2, 'song-b', 'B bridge', ['b-br', 'Bridge', 'B', 4], 'b-br-1'), hidden: true },
  { index: 8, itemId: 'item-timer', itemIndex: 3, kind: 'timer', label: 'Sermon', ...REAL_TIMER },
  {
    index: 9,
    itemId: 'item-action',
    itemIndex: 4,
    kind: 'action',
    label: 'clearSlide',
    action: 'clearSlide',
  },
];

type Step = [event: Json, live: number | null, armed: number | null];

/**
 * What a real hub's cursor did: each event was sent to it (POST /live/events) and `state.live` and
 * `state.armed` read back (GET /live). Played on `sundayService()` right after goLive, in this order.
 */
const RECORDED: Step[] = [
  [{ k: 'go', cueIndex: 3 }, 3, 4],
  // One more cue in front of the live item: every later cue number, the live one included, moves up by one.
  [{ k: 'item.arrange', itemId: 'item-a', sections: ['a-v1', 'a-c', 'a-c'] }, 4, 5],
  // The live item cannot be rearranged: nothing changes, but the event still takes a sequence number.
  [{ k: 'item.arrange', itemId: 'item-b', sections: ['b-v1'] }, 4, 5],
  [{ k: 'item.hideSlides', itemId: 'item-b', hiddenSlides: ['b-v2-1'] }, 4, 5],
  [{ k: 'next' }, 5, 7],
  [{ k: 'next' }, 7, 9],
  [{ k: 'next' }, 9, 10],
  [{ k: 'next' }, 10, null],
  [{ k: 'next' }, 10, null],
  [{ k: 'prev' }, 9, 10],
  [{ k: 'prev' }, 7, 9],
  [{ k: 'goToSection', sectionIndex: 2 }, 6, 7],
  [{ k: 'goToSection', sectionIndex: 9 }, 6, 7],
  [{ k: 'item.skip', itemId: 'item-a', skipped: true }, 6, 7],
  [{ k: 'prevItem' }, 3, 4],
  [{ k: 'prevItem' }, 3, 4],
  [{ k: 'nextItem' }, 4, 5],
  // A GO into a skipped item unskips it.
  [{ k: 'go', cueIndex: 1 }, 1, 2],
  [
    {
      k: 'slide.editText',
      presentationId: 'song-b',
      slideId: 'b-v1-1',
      objectId: 'b-v1-1-lyric',
      text: 'B verse one FIXED',
    },
    1,
    2,
  ],
  [{ k: 'select', cueIndex: 5 }, 1, 5],
  [{ k: 'select', cueIndex: 99 }, 1, 5],
  [{ k: 'clear', layer: 'all' }, 1, 5],
  [{ k: 'blankText' }, 1, 5],
  // Next ignores what `select` armed once something is live.
  [{ k: 'next' }, 2, 3],
  [{ k: 'blankText' }, 2, 3],
  [{ k: 'logo' }, 2, 3],
  [{ k: 'go', cueIndex: 3 }, 3, 4],
  [{ k: 'media.ended', cueIndex: 3 }, 3, 4],
  [{ k: 'go', cueIndex: 9 }, 9, 10],
  [{ k: 'go', cueIndex: 10 }, 10, null],
  [{ k: 'next' }, 10, null],
  // A cue number past the end is accepted and changes nothing.
  [{ k: 'go', cueIndex: 42 }, 10, null],
  [{ k: 'nextItem' }, 10, null],
  [{ k: 'prevItem' }, 9, 10],
  [{ k: 'item.hideSlides', itemId: 'item-b', hiddenSlides: [] }, 9, 10],
  [{ k: 'go', cueIndex: 8 }, 8, 9],
  [{ k: 'next' }, 9, 10],
  [{ k: 'prev' }, 7, 9],
  [{ k: 'endService' }, null, null],
];

/** The same, played on `loopService()`: cues 2 to 4 are the loop (3 hidden), 5 to 9 song B. */
const RECORDED_LOOP: Step[] = [
  [{ k: 'next' }, 0, 1],
  [{ k: 'next' }, 1, 2],
  [{ k: 'next' }, 2, 5],
  // A loop is one step: Next leaves it for the next item.
  [{ k: 'next' }, 5, 6],
  [{ k: 'prev' }, 2, 5],
  [{ k: 'go', cueIndex: 4 }, 4, 5],
  [{ k: 'select', cueIndex: 7 }, 4, 7],
  // Moving inside the loop keeps what the operator armed, and Next then takes it.
  [{ k: 'go', cueIndex: 2 }, 2, 7],
  [{ k: 'next' }, 7, 8],
  [{ k: 'prevItem' }, 2, 5],
  [{ k: 'go', cueIndex: 3 }, 3, 5],
  [{ k: 'prev' }, 1, 2],
  [{ k: 'nextItem' }, 2, 5],
  // A hidden cue armed while the loop runs is not taken.
  [{ k: 'select', cueIndex: 3 }, 2, 3],
  [{ k: 'next' }, 5, 6],
  [{ k: 'prev' }, 2, 5],
  [{ k: 'prev' }, 1, 2],
  [{ k: 'prev' }, 0, 1],
  [{ k: 'endService' }, null, null],
];

/** The events that edit the live playlist (ADR 0015; packages/live-state/src/index.ts:314-497). */
const EDITS = new Set(['item.skip', 'item.arrange', 'item.hideSlides', 'slide.editText']);

/** Events that carry no time (packages/domain/src/live.ts:293-351). */
const TIMELESS = new Set([
  'select',
  'item.skip',
  'item.arrange',
  'item.hideSlides',
  'slide.editText',
  'goLive',
]);

// ---------------------------------------------------------------------------------------------------------
// The fake hub
// ---------------------------------------------------------------------------------------------------------

interface FakeState {
  seq: number;
  mode: 'idle' | 'live';
  resolved?: Resolved;
  cues: FakeCue[];
  live?: number;
  armed?: number;
}

interface FakeClient {
  ws: WebSocket;
  session: string | null;
  role?: 'operate' | 'edit';
  /** The playlist copy the hub takes this socket to hold (ws.ts:62-66). */
  holds?: string;
}

interface FakeScreen {
  connected: boolean;
  /** What the window says it follows; absent until its first report (ws.ts:502-505, EMPTY_HEALTH). */
  bus?: 'hub' | 'fallback';
  /** The cue the window shows: the hub's (`'hub'`, a healthy window), or one of its own. */
  shows?: 'hub' | number;
}

interface SeenRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

/** initialState's layers, packages/live-state/src/index.ts:29-46. The fake never changes them. */
const EMPTY_LAYER = { content: null, at: 0, seq: 0 };
const EMPTY_HEALTH = {
  presented: 0,
  missed: 0,
  longTasks: 0,
  lateFlips: 0,
  cache: { ready: 0, total: 0 },
  gpuLost: 0,
  videoDropped: 0,
};

class FakeHub {
  /** APP_VERSION, packages/protocol/src/index.ts:7: what a hello must say. */
  version = '0.16.0';
  /** What GET /auth/me reports instead, for a test that wants the two to disagree. */
  advertised: string | undefined;
  operatePin = '246810';
  editPin = '018642';
  /** Added to this machine's clock to make the hub's. */
  clockSkewMs = 0;
  /** The next command fails as a write that could not be saved does (live.ts:1294-1300). */
  rejectNext: string | undefined;
  /** Commands vanish without an answer, as a message that fails its parse does (ws.ts:444-455). */
  swallowCommands = false;
  /** Runs once, just before the next command is applied: something else got there first. */
  beforeCommand: (() => void) | undefined;
  /** The hub cannot be reached: connections are cut before anything is read. */
  down = false;
  /** The hub's sockets stay open but it reads nothing: a hung process. */
  deaf = false;

  state: FakeState = { seq: 0, mode: 'idle', cues: [] };
  outputs = [
    {
      id: 'out-1',
      name: 'Audience 1',
      kind: 'output',
      hostIndex: 1,
      lookId: 'look-main',
      enabled: true,
      audioMaster: true,
      token: 'token-1',
    },
    {
      id: 'out-2',
      name: 'Audience 2',
      kind: 'output',
      hostIndex: 2,
      lookId: 'look-main',
      enabled: true,
      audioMaster: false,
      token: 'token-2',
    },
    {
      id: 'out-stage',
      name: 'Stage',
      kind: 'stage',
      hostIndex: 0,
      lookId: 'look-stage',
      enabled: true,
      audioMaster: false,
      token: 'token-s',
    },
  ];
  screens = new Map<string, FakeScreen>([['out-1', { connected: true, bus: 'hub', shows: 'hub' }]]);

  /** The content store: bytes by hash. */
  files = new Map<string, Buffer>();
  requests: SeenRequest[] = [];
  upgrades: http.IncomingHttpHeaders[] = [];
  /** Every message a socket sent, parsed, in order. */
  received: Json[] = [];
  url = '';
  port = 0;

  #server = http.createServer((req, res) => this.#onRequest(req, res));
  #wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  #clients = new Set<FakeClient>();
  #sessions = new Map<string, 'operate' | 'edit'>();
  #failures: number[] = [];
  #recentCmds = new Map<string, number>();
  #healthTimer: NodeJS.Timeout | undefined;
  #healthIntervalMs: number;

  constructor(healthIntervalMs = 20) {
    this.#healthIntervalMs = healthIntervalMs;
    this.#server.on('upgrade', (req, socket, head) => this.#onUpgrade(req, socket, head));
  }

  listen(): Promise<this> {
    return this.listenOn(0);
  }

  async listenOn(port: number): Promise<this> {
    await new Promise<void>((resolve) => this.#server.listen(port, '127.0.0.1', resolve));
    this.port = (this.#server.address() as AddressInfo).port;
    // The operator's address on the venue PC: a role host under `.localhost`, which the hub accepts
    // (net.ts:115).
    this.url = `http://op.localhost:${this.port}`;
    this.#healthTimer = setInterval(() => this.#sendHealth(), this.#healthIntervalMs);
    return this;
  }

  async stop(): Promise<void> {
    clearInterval(this.#healthTimer);
    for (const client of this.#clients) client.ws.terminate();
    this.#wss.close();
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  now(): number {
    return Date.now() + this.clockSkewMs;
  }

  stopReporting(): void {
    clearInterval(this.#healthTimer);
  }

  /** The outputs were saved in Settings: operate sockets get them whole (library.ts:443, ws.ts:655-692). */
  tellSettings(): void {
    const frame = {
      t: 'library.delta',
      v: 1,
      changes: [{ kind: 'settings', id: 'outputs', entity: this.outputs }],
    };
    for (const client of this.#clients) if (client.role === 'operate') this.#send(client, frame);
  }

  get sockets(): number {
    return this.#clients.size;
  }

  /** Requests for one route, in order. */
  seen(method: string, path: string): SeenRequest[] {
    return this.requests.filter((request) => request.method === method && request.path === `/api/v1${path}`);
  }

  /** Socket messages of one type, in order. */
  got(type: string): Json[] {
    return this.received.filter((message) => message.t === type);
  }

  // --- HTTP: apps/hub/src/http.ts:142-202 (checks), :219-225 (error shape), routes.ts (handlers)
  // -------------

  #onRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (this.down) {
      req.socket.destroy();
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      const text = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try {
        body = text === '' ? undefined : JSON.parse(text);
      } catch {
        body = text;
      }
      this.requests.push({ method: req.method ?? '', path, headers: req.headers, body });
      const send = (status: number, payload: unknown, headers: http.OutgoingHttpHeaders = {}): void => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
        res.end(JSON.stringify(payload));
      };
      const fail = (status: number, code: string, message: string, extra: Json = {}, headers = {}): void =>
        send(status, { error: { code, message, ...extra } }, headers);

      // http.ts:150: the Host allow-list comes first.
      if (!hostAllowed(req.headers.host)) {
        fail(421, 'misdirected', `This hub does not serve ${req.headers.host ?? 'an empty Host'}`);
        return;
      }
      const role = this.#sessions.get(cookieOf(req.headers.cookie, 'ordo_session') ?? '') ?? null;
      // http.ts:188-193: a write with an Origin the hub does not know is refused; none at all is fine.
      if (req.method !== 'GET' && req.headers.origin !== undefined) {
        fail(403, 'origin', 'This request came from another site');
        return;
      }

      if (req.method === 'GET' && path === '/api/v1/auth/me') {
        // routes.ts:506-518
        send(200, {
          role,
          setupRequired: false,
          version: this.advertised ?? this.version,
          domain: 'localhost',
          caps: ['full', 'light', 'view'],
        });
        return;
      }
      if (req.method === 'POST' && path === '/api/v1/auth/pin') {
        this.#signIn(body, send, fail);
        return;
      }
      if (req.method === 'GET' && path === '/api/v1/settings/outputs') {
        // routes.ts:1424-1431: any session may read it; only an operate session sees the tokens.
        if (role === null) fail(401, 'unauthorized', 'Sign in first');
        else
          send(
            200,
            role === 'operate' ? this.outputs : this.outputs.map(({ token: _token, ...output }) => output),
          );
        return;
      }
      const file = /^\/api\/v1\/files\/([0-9a-f]{64})$/.exec(path)?.[1];
      if (req.method === 'GET' && file) {
        // routes-files.ts:52: any signed-in session, by the hash of the bytes.
        const bytes = this.files.get(file);
        if (role === null) fail(401, 'unauthorized', 'Sign in first');
        else if (!bytes) fail(404, 'not_found', 'No such file');
        else {
          res.writeHead(200, { 'content-type': 'image/png' });
          res.end(bytes);
        }
        return;
      }
      fail(404, 'not_found', 'Unknown API route');
    });
  }

  /**
   * routes.ts:728-750 with the attempt counting of auth.ts:158-200 (5 failures per address per 15 minutes).
   */
  #signIn(
    body: unknown,
    send: (status: number, payload: unknown, headers?: http.OutgoingHttpHeaders) => void,
    fail: (status: number, code: string, message: string, extra?: Json, headers?: Json) => void,
  ): void {
    const now = Date.now();
    const windowMs = 15 * 60_000;
    this.#failures = this.#failures.filter((at) => now - at < windowMs);
    if (this.#failures.length >= 5) {
      const retryAfterS = Math.ceil((Math.max(...this.#failures) + windowMs - now) / 1000);
      fail(
        429,
        'locked_out',
        `Too many wrong PINs. Try again in ${Math.ceil(retryAfterS / 60)} minutes.`,
        { retryAfterS, scope: 'network' },
        { 'retry-after': String(retryAfterS) },
      );
      return;
    }
    // Counted as a failure before the PIN is looked at, and taken back when it turns out right or malformed.
    this.#failures.push(now);
    const keys = isJson(body) ? Object.keys(body) : [];
    const strict = keys.every((key) => ['pin', 'remember', 'cap'].includes(key));
    if (!isJson(body) || typeof body.pin !== 'string' || !strict) {
      this.#failures.pop();
      fail(400, 'invalid', 'Invalid body');
      return;
    }
    const role = body.pin === this.operatePin ? 'operate' : body.pin === this.editPin ? 'edit' : null;
    if (role === null) {
      fail(401, 'wrong_pin', 'Wrong PIN');
      return;
    }
    this.#failures.pop();
    const token = randomBytes(32).toString('base64url');
    this.#sessions.set(token, role);
    // routes.ts:602-634: the device cookie first (only when remembered), then the session; 12 hours when
    // remembered.
    const cookies = [
      ...(body.remember === true
        ? [
            `ordo_device=${randomBytes(32).toString('base64url')}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`,
          ]
        : []),
      `ordo_session=${token}; Max-Age=${body.remember === true ? 43200 : 3600}; Path=/; HttpOnly; SameSite=Lax`,
    ];
    send(200, { role }, { 'set-cookie': cookies });
  }

  // --- the socket: apps/hub/src/hub.ts:349-358 (host), ws.ts:219-241 (upgrade), :442-594 (messages)
  // ---------

  #onUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    if (this.down) {
      socket.destroy();
      return;
    }
    this.upgrades.push(req.headers);
    const refusal = !hostAllowed(req.headers.host)
      ? '421 Misdirected Request'
      : new URL(req.url ?? '/', 'http://x').pathname !== '/ws'
        ? '404 Not Found'
        : req.headers.origin !== undefined
          ? '403 Forbidden'
          : undefined;
    if (refusal !== undefined) {
      socket.write(`HTTP/1.1 ${refusal}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
      return;
    }
    const token = cookieOf(req.headers.cookie, 'ordo_session') ?? '';
    this.#wss.handleUpgrade(req, socket, head, (ws) => {
      const client: FakeClient = { ws, session: this.#sessions.has(token) ? token : null };
      this.#clients.add(client);
      ws.on('message', (data) => this.#onMessage(client, data.toString()));
      ws.on('close', () => this.#clients.delete(client));
      ws.on('error', () => ws.terminate());
    });
  }

  #onMessage(client: FakeClient, raw: string): void {
    if (this.deaf) return;
    let m: Json;
    try {
      m = JSON.parse(raw) as Json;
    } catch {
      return;
    }
    this.received.push(m);
    // ws.ts:291-297: a socket without a session is told so on its first message.
    if (client.session === null) {
      this.#bye(client, 'unauthorized');
      return;
    }
    if (m.t === 'hello') {
      // ws.ts:445-452 and :465: a hello that is malformed or names another version.
      if (m.v !== 1 || typeof m.role !== 'string' || m.appVersion !== this.version) {
        this.#bye(client, 'version');
        return;
      }
      const session = this.#sessions.get(client.session);
      // ws.ts:473-475
      if (m.role === 'operate' && session === 'operate') client.role = 'operate';
      else if (m.role === 'edit') client.role = 'edit';
      else {
        this.#bye(client, 'forbidden');
        return;
      }
      client.holds = typeof m.resolvedId === 'string' ? m.resolvedId : undefined;
      // ws.ts:492-501: welcome, then the state, then (operate) the screens.
      this.#send(client, {
        t: 'welcome',
        v: 1,
        hubMs: this.now(),
        seq: this.state.seq,
        role: client.role,
        appVersion: this.version,
      });
      if (client.role !== 'edit') this.#sendState(client);
      if (client.role === 'operate') this.#sendHealth(client);
      return;
    }
    if (!client.role) return; // ws.ts:456
    if (m.v !== 1) return;
    if (m.t === 'time.ping' && typeof m.c === 'number') {
      this.#send(client, { t: 'time.pong', v: 1, c: m.c, s: this.now() }); // ws.ts:508-509
    } else if (m.t === 'live.resync') {
      // ws.ts:510-514: a resync says what the socket holds now: nothing, when it does not say.
      client.holds = typeof m.resolvedId === 'string' ? m.resolvedId : undefined;
      if (client.role !== 'edit') this.#sendState(client);
    } else if (m.t === 'live.event' && typeof m.id === 'string') {
      this.#onCommand(client, m.id, m.event);
    }
  }

  /** ws.ts:515-557. Only `go` and clearing the slide are understood: they are all the driver may send. */
  #onCommand(client: FakeClient, id: string, event: unknown): void {
    // packages/domain/src/live.ts:281-297: strict, so one unknown key fails the parse, and the message is
    // dropped.
    const valid =
      isJson(event) &&
      ((event.k === 'go' &&
        Object.keys(event).sort().join() === 'at,cueIndex,k' &&
        Number.isInteger(event.cueIndex) &&
        (event.cueIndex as number) >= 0) ||
        (event.k === 'clear' &&
          Object.keys(event).sort().join() === 'at,k,layer' &&
          event.layer === 'slide')) &&
      typeof event.at === 'number' &&
      Number.isFinite(event.at) &&
      event.at >= 0;
    if (!valid || this.swallowCommands) return;
    if (client.role === 'edit') {
      this.#send(client, { t: 'live.ack', v: 1, id, rejected: 'forbidden: edit role' });
      return;
    }
    const duplicate = this.#recentCmds.get(id);
    if (duplicate !== undefined) {
      this.#send(client, { t: 'live.ack', v: 1, id, seq: duplicate });
      return;
    }
    const before = this.beforeCommand;
    this.beforeCommand = undefined;
    before?.();
    if (this.rejectNext !== undefined) {
      const rejected = this.rejectNext;
      this.rejectNext = undefined;
      this.#send(client, { t: 'live.ack', v: 1, id, rejected });
      return;
    }
    // live.ts:888-897: a time far from the hub's clock is replaced, never refused.
    const at = event.at as number;
    const clamped =
      at >= this.now() - 500 && at <= this.now() + 2000 ? event : { ...event, at: this.now() + 33 };
    const seq = this.apply(clamped, id);
    this.#recentCmds.set(id, seq);
    this.#send(client, { t: 'live.ack', v: 1, id, seq });
  }

  #bye(client: FakeClient, reason: string): void {
    // ws.ts:365-368
    this.#send(client, { t: 'bye', v: 1, reason });
    setTimeout(() => client.ws.close(4000, reason), 20);
  }

  #send(client: FakeClient, message: Json | string): void {
    if (client.ws.readyState === WebSocket.OPEN)
      client.ws.send(typeof message === 'string' ? message : JSON.stringify(message));
  }

  /** The id of the playlist copy: the SHA-256 of its bytes (live.ts:1235-1243). */
  #copyId(): string | undefined {
    const resolved = this.state.mode === 'live' ? this.state.resolved : undefined;
    return resolved && createHash('sha256').update(JSON.stringify(resolved)).digest('hex');
  }

  /** ws.ts:401-432: whole for a socket that does not hold the copy (and then it does), else by name. */
  #sendState(client: FakeClient): void {
    const { resolved, cues, ...rest } = this.state;
    const id = this.#copyId();
    const byName = id !== undefined && client.holds === id;
    if (id !== undefined) client.holds = id;
    const state = {
      seq: rest.seq,
      mode: rest.mode,
      layers: { background: EMPTY_LAYER, slide: EMPTY_LAYER, lowerThird: EMPTY_LAYER, media: EMPTY_LAYER },
      props: { logo: false, at: 0, seq: 0 },
      audio: EMPTY_LAYER,
      timers: {},
      messages: [],
      black: false,
      armed: rest.armed,
      live: rest.live,
      cues,
      ...(resolved && !byName ? { resolved } : {}),
    };
    this.#send(client, {
      t: 'live.state',
      v: 1,
      seq: this.state.seq,
      state,
      ...(id === undefined ? {} : { resolvedId: id }),
    });
  }

  /** ws.ts:600-645 */
  #broadcastDelta(fromSeq: number, event: Json, id: string | undefined): void {
    const copyId = event.k === 'goLive' ? this.#copyId() : undefined;
    const frame = JSON.stringify(
      copyId === undefined
        ? { t: 'live.delta', v: 1, seq: this.state.seq, fromSeq, event, id }
        : { t: 'live.delta', v: 1, seq: this.state.seq, fromSeq, id, resolvedId: copyId, event },
    );
    for (const client of this.#clients) {
      if (!client.role || client.role === 'edit') continue;
      if (copyId !== undefined) client.holds = copyId;
      else if (event.k === 'endService') client.holds = undefined;
      this.#send(client, frame);
    }
  }

  /** ws.ts:708-735: every configured output, with whether its window is connected. */
  #sendHealth(only?: FakeClient): void {
    const outputs: Json = {};
    for (const output of this.outputs) {
      const screen = this.screens.get(output.id);
      const reported = screen?.connected && screen.bus !== undefined;
      outputs[output.id] = {
        ...EMPTY_HEALTH,
        ...(reported
          ? { bus: screen.bus, live: screen.shows === 'hub' ? this.state.live : screen.shows }
          : {}),
        outputId: output.id,
        name: output.name,
        lastSeen: screen?.connected ? Date.now() : 0,
        connected: screen?.connected === true,
      };
    }
    const frame = JSON.stringify({ t: 'health.summary', v: 1, outputs });
    for (const client of only ? [only] : this.#clients)
      if (client.role === 'operate') this.#send(client, frame);
  }

  // --- the live state: apply = reduce, then tell every socket (live.ts:1264-1304)
  // ----------------------------

  /**
   * Applies one event. The fake works out what an absolute `go`, End service and the four events that edit
   * the playlist do (packages/live-state/src/index.ts:314-497, :509-549); where a relative event moves the
   * cursor is taken from `cursor`, which the tests fill with what a real hub did.
   */
  apply(event: Json, id: string | undefined, cursor?: { live: number | null; armed: number | null }): number {
    const s = this.state;
    const fromSeq = s.seq;
    s.seq += 1;
    const nextShown = (from: number): number | undefined => {
      for (let at = from + 1; at < s.cues.length; at += 1)
        if (!s.cues[at]!.hidden && !s.cues[at]!.skipped) return at;
      return undefined;
    };
    const item = s.resolved?.playlist.items.find((candidate) => candidate.id === event.itemId);
    const itemIndex = item && s.resolved ? s.resolved.playlist.items.indexOf(item) : -1;
    // `isItemActive`, index.ts:258, as far as the fake has layers: the item the cursor is in.
    const active = s.live !== undefined && s.cues[s.live]?.itemIndex === itemIndex;
    switch (event.k) {
      case 'go': {
        const cue = s.cues[event.cueIndex as number];
        if (!cue) break;
        if (cue.skipped && s.resolved) {
          delete s.resolved.playlist.items[cue.itemIndex]!.skipped;
          s.cues = expandCues(s.resolved);
        }
        s.live = cue.index;
        s.armed = nextShown(cue.index);
        break;
      }
      case 'select':
        if (s.cues[event.cueIndex as number]) s.armed = event.cueIndex as number;
        break;
      case 'endService':
        this.state = { seq: s.seq, mode: 'idle', cues: [] };
        break;
      case 'item.skip':
        if (!item || !s.resolved || (event.skipped === true && active)) break;
        if (event.skipped === true) item.skipped = true;
        else delete item.skipped;
        s.cues = expandCues(s.resolved);
        break;
      case 'item.arrange': {
        if (!item || !s.resolved || item.kind !== 'presentation' || active) break;
        const before = s.cues.filter((cue) => cue.itemIndex === itemIndex).length;
        if (event.sections === null) delete item.sections;
        else item.sections = [...(event.sections as string[])];
        const old = s.cues;
        s.cues = expandCues(s.resolved);
        // index.ts:359-374: cues after the item move by the change in its length; the cursor moves with them.
        const shift = s.cues.filter((cue) => cue.itemIndex === itemIndex).length - before;
        const remap = (at: number | undefined): number | undefined =>
          at === undefined || (old[at]?.itemIndex ?? -1) < itemIndex ? at : at + shift;
        s.live = remap(s.live);
        s.armed = remap(s.armed);
        break;
      }
      case 'item.hideSlides':
        if (!item || !s.resolved || item.kind !== 'presentation') break;
        if ((event.hiddenSlides as string[]).length > 0)
          item.hiddenSlides = [...(event.hiddenSlides as string[])];
        else delete item.hiddenSlides;
        s.cues = expandCues(s.resolved);
        break;
      case 'slide.editText': {
        const live = s.live === undefined ? undefined : s.cues[s.live];
        if (!s.resolved || live?.slideId === event.slideId) break; // index.ts:441-452: never the slide on air
        for (const section of s.resolved.presentations[event.presentationId as string]?.sections ?? []) {
          for (const stored of section.slides) {
            const box =
              stored.id === event.slideId && stored.objects.find((object) => object.id === event.objectId);
            if (box) box.text = event.text as string;
          }
        }
        s.cues = expandCues(s.resolved);
        break;
      }
      default:
      // Relative moves and everything that leaves the cursor alone: see `cursor`.
    }
    if (cursor && this.state.mode === 'live') {
      this.state.live = cursor.live ?? undefined;
      this.state.armed = cursor.armed ?? undefined;
    }
    this.#broadcastDelta(fromSeq, event, id);
    return this.state.seq;
  }

  /**
   * The hub resolves a playlist and goes live with it (index.ts:62-66): nothing on screen, the first cue
   * armed.
   */
  goLive(resolved: Resolved, id = operatorId()): void {
    const fromSeq = this.state.seq;
    const cues = expandCues(resolved);
    const armed = cues.findIndex((cue) => !cue.hidden && !cue.skipped);
    this.state = { seq: fromSeq + 1, mode: 'live', resolved, cues, ...(armed < 0 ? {} : { armed }) };
    this.#broadcastDelta(fromSeq, { k: 'goLive', resolved }, id);
  }

  /**
   * A person at the desk: an event from another operator window, under the kind of id the operator app gives
   * (a bare ULID), or under none (`id: null`, the HTTP bridge without one).
   */
  operator(
    event: Json,
    options: { id?: string | null; cursor?: { live: number | null; armed: number | null } } = {},
  ): string | undefined {
    const id = options.id === null ? undefined : (options.id ?? operatorId());
    this.apply(
      TIMELESS.has(event.k as string) ? event : { ...event, at: this.now() + 33 },
      id,
      options.cursor,
    );
    return id;
  }

  /**
   * The operator PC hands its state back after running the service itself (`live.adopt`, live.ts:1311-1352):
   * the hub takes the state under a higher sequence number and sends it whole to every socket, asked or not.
   */
  handBack(change: (state: FakeState) => void): void {
    change(this.state);
    this.state.seq += 1;
    for (const client of this.#clients) if (client.role && client.role !== 'edit') this.#sendState(client);
  }

  /** The network between the hub and everyone goes away for a moment. */
  dropSockets(): void {
    for (const client of this.#clients) client.ws.terminate();
  }

  /**
   * Every session ends (expiry, sign-out, a changed PIN): ws.ts:338-348 tells the sockets and closes them.
   */
  endSessions(): void {
    this.#sessions.clear();
    for (const client of this.#clients) {
      client.session = null;
      this.#bye(client, 'unauthorized');
    }
  }
}

/** `hostAllowed`, apps/hub/src/net.ts:111-118, for the domain `localhost`. */
function hostAllowed(host: string | undefined): boolean {
  const hostname = (host ?? '').toLowerCase().replace(/:\d+$/, '');
  return hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1';
}

function cookieOf(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const [key, value] = part.trim().split('=');
    if (key === name) return value;
  }
  return undefined;
}

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An id as the operator app makes them: a bare ULID (26 characters of Crockford base 32). */
function operatorId(): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  return `01${Array.from(randomBytes(24), (byte) => alphabet[byte % 32]).join('')}`;
}

// ---------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------

/** Short waits, so a test takes milliseconds. `settleMs` is 0: the tests about settling set it themselves. */
const FAST = {
  pingMs: 40,
  lostAfterMs: 500,
  reconnectMinMs: 20,
  reconnectMaxMs: 60,
  healthFreshMs: 400,
  settleMs: 0,
  screenLagMs: 120,
  resyncSpacingMs: 0,
};

const DECK_A: DeckRef = { driver: 'ordo', id: 'item-a', name: 'Song A' };
const DECK_B: DeckRef = { driver: 'ordo', id: 'item-b', name: 'Song B' };

const hubs: FakeHub[] = [];
const drivers: OrdoPresenter[] = [];

afterEach(async () => {
  await Promise.all(drivers.splice(0).map((driver) => driver.close()));
  await Promise.all(hubs.splice(0).map((hub) => hub.stop()));
});

async function startHub(resolved: Resolved | null = sundayService()): Promise<FakeHub> {
  const hub = await new FakeHub().listen();
  hubs.push(hub);
  if (resolved) hub.goLive(resolved);
  return hub;
}

function makeDriver(hub: FakeHub, options: Partial<OrdoOptions> = {}): OrdoPresenter {
  const driver = new OrdoPresenter({
    url: hub.url,
    pin: hub.operatePin,
    timeoutMs: 1000,
    ...options,
    timings: { ...FAST, ...options.timings },
  });
  drivers.push(driver);
  return driver;
}

/** A hub with the Sunday service live and a connected driver the hub's screens vouch for. */
async function connected(
  options: Partial<OrdoOptions> = {},
): Promise<{ hub: FakeHub; driver: OrdoPresenter }> {
  const hub = await startHub();
  const driver = makeDriver(hub, options);
  await driver.connect();
  await inCharge(driver);
  return { hub, driver };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(
  check: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

function inCharge(driver: OrdoPresenter): Promise<void> {
  return waitFor(() => driver.authority().authoritative, 'the driver to trust the hub');
}

function standingDown(driver: OrdoPresenter, because: RegExp): Promise<void> {
  return waitFor(
    () => because.test(driver.authority().reason ?? ''),
    `the driver to stand down for ${because}`,
  );
}

/**
 * Where a cue number of the fake hub is, in the driver's terms: the playlist item, and the slide's index in
 * it.
 */
function place(hub: FakeHub, live: number | null): { deck: DeckRef | null; index: number | null } {
  const cue = live === null ? undefined : hub.state.cues[live];
  if (!cue) return { deck: null, index: null };
  const slides = hub.state.cues.filter((other) => other.itemId === cue.itemId && other.kind === 'slide');
  return {
    deck: { driver: 'ordo', id: cue.itemId },
    index: cue.kind === 'slide' ? slides.indexOf(cue) : null,
  };
}

/**
 * Plays a recorded sequence through the fake hub and checks the driver ends each step where the real hub did.
 */
async function replay(hub: FakeHub, driver: OrdoPresenter, steps: Step[]): Promise<void> {
  const changes: OrdoChange[] = [];
  driver.onChange((change) => changes.push(change));
  for (const [at, [event, live, armed]] of steps.entries()) {
    const step = `step ${at} ${JSON.stringify(event)}`;
    // An edit of the playlist, or a GO into a skipped item (which unskips it), rebuilds the hub's cue list.
    const rebuilds =
      EDITS.has(event.k as string) || (event.k === 'go' && hub.state.cues[event.cueIndex as number]?.skipped);
    const asked = hub.got('live.resync').length;
    hub.operator(event, { cursor: { live, armed } });
    if (rebuilds) await waitFor(() => hub.got('live.resync').length === asked + 1, `${step} to be read back`);
    const expected = place(hub, live);
    await waitFor(
      async () => {
        const last = changes.at(-1);
        // Before the first change the driver has reported nothing: nothing is live.
        const deckId = last ? (last.deck?.id ?? null) : null;
        const index = last ? last.index : null;
        if (deckId !== (expected.deck?.id ?? null) || index !== expected.index) return false;
        return expected.deck === null || (await driver.currentIndex(expected.deck)) === expected.index;
      },
      `${step} to put the driver on cue ${live} (it reports ${JSON.stringify(changes.at(-1))})`,
    );
  }
}

// ---------------------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------------------

describe('the fake hub', () => {
  it('builds the cue list a real hub built for the same playlist', () => {
    expect(expandCues(sundayService())).toEqual(REAL_CUES);
  });
});

describe('OrdoPresenter: signing in', () => {
  it('reads the version, signs in once with the operate PIN and completes the hello', async () => {
    const hub = await startHub();
    const driver = makeDriver(hub);

    expect(await driver.connect()).toEqual({ driver: 'ordo', description: 'ordo hub 0.16.0' });

    // The version comes from /auth/me, asked before there is a session.
    const me = hub.seen('GET', '/auth/me');
    expect(me).toHaveLength(1);
    expect(me[0]!.headers.cookie).toBeUndefined();
    // One sign-in, with what the hub asks of a write and nothing it would refuse.
    const pins = hub.seen('POST', '/auth/pin');
    expect(pins).toHaveLength(1);
    expect(pins[0]!.body).toEqual({ pin: '246810', remember: true });
    expect(pins[0]!.headers).toMatchObject({
      host: `op.localhost:${hub.port}`,
      'content-type': 'application/json',
      'x-ordo': '1',
    });
    expect(pins[0]!.headers.origin).toBeUndefined();
    // The session cookie goes with every later request and with the socket's upgrade; no Origin there either.
    expect(hub.seen('GET', '/settings/outputs')[0]!.headers.cookie).toMatch(/ordo_session=[\w-]{43}/);
    expect(hub.upgrades).toHaveLength(1);
    expect(hub.upgrades[0]!.cookie).toMatch(/ordo_session=[\w-]{43}/);
    expect(hub.upgrades[0]!.cookie).toMatch(/ordo_device=/);
    expect(hub.upgrades[0]!.host).toBe(`op.localhost:${hub.port}`);
    expect(hub.upgrades[0]!.origin).toBeUndefined();
    // The hello echoes the hub's own version and asks for the operate role.
    expect(hub.received[0]).toEqual({ t: 'hello', v: 1, role: 'operate', appVersion: '0.16.0' });

    // Connecting again is free: nothing is asked twice.
    await driver.connect();
    expect(hub.seen('POST', '/auth/pin')).toHaveLength(1);
    expect(hub.upgrades).toHaveLength(1);
  });

  it('sends a wrong PIN once and never again', async () => {
    const hub = await startHub();
    const logs: string[] = [];
    const driver = makeDriver(hub, { pin: '000000', onLog: (message) => logs.push(message) });

    const refusal = await driver.connect().catch((error: Error) => error);
    expect(refusal).toBeInstanceOf(Error);
    const message = (refusal as Error).message;
    expect(message).toMatch(/refused the operate PIN/);
    // The reason it is not retried is in the message: the lockout is shared with the people at the desk.
    expect(message).toMatch(/15 minutes after 5 wrong PINs/);
    expect(message).toMatch(/shared with the people signing in at the desk/);
    expect(hub.seen('POST', '/auth/pin')).toHaveLength(1);
    expect(hub.upgrades).toHaveLength(0);

    // Not in the background, and not when the caller tries again either.
    await sleep(250);
    await expect(driver.connect()).rejects.toThrow(/refused the operate PIN/);
    await expect(driver.connect()).rejects.toThrow(/refused the operate PIN/);
    expect(hub.seen('POST', '/auth/pin')).toHaveLength(1);
    expect(driver.authority()).toMatchObject({ authoritative: false });
    await expect(driver.goTo(DECK_B, 0)).rejects.toBeInstanceOf(OrdoNotAuthoritativeError);
  });

  it('refuses the edit PIN, which signs in but may not show slides', async () => {
    const hub = await startHub();
    const driver = makeDriver(hub, { pin: hub.editPin });

    await expect(driver.connect()).rejects.toThrow(
      /that is the edit PIN\. Showing slides needs the operate PIN/,
    );
    await expect(driver.connect()).rejects.toThrow(/edit PIN/);
    expect(hub.seen('POST', '/auth/pin')).toHaveLength(1);
    expect(hub.upgrades).toHaveLength(0);
  });

  it('respects a lockout: the PIN is not sent while the hub says the address is locked', async () => {
    const hub = await startHub();
    // Five wrong PINs from this address, by somebody else.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await fetch(`http://127.0.0.1:${hub.port}/api/v1/auth/pin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pin: '111111' }),
      });
    }
    const driver = makeDriver(hub);

    await expect(driver.connect()).rejects.toThrow(/locked sign-in for this address .* 15 more minutes/);
    await expect(driver.connect()).rejects.toThrow(/locked sign-in/);
    expect(hub.seen('POST', '/auth/pin')).toHaveLength(6);
  });

  it('fails clearly when the socket turns away the version /auth/me reported, without trying again', async () => {
    const hub = await startHub();
    hub.advertised = '0.15.2';
    const driver = makeDriver(hub);

    await expect(driver.connect()).rejects.toThrow(/turned away version "0\.15\.2" on its socket/);
    expect(hub.got('hello')).toEqual([{ t: 'hello', v: 1, role: 'operate', appVersion: '0.15.2' }]);
    await sleep(200);
    expect(hub.upgrades).toHaveLength(1);
    expect(hub.seen('POST', '/auth/pin')).toHaveLength(1);
  });

  it('says so when nothing answers at the address', async () => {
    const hub = await startHub();
    const driver = makeDriver(hub, { url: `http://op.localhost:${hub.port}` });
    await hub.stop();
    hubs.splice(hubs.indexOf(hub), 1);

    await expect(driver.connect()).rejects.toThrow(
      /not reachable at http:\/\/op\.localhost:\d+ \(GET \/api\/v1\/auth\/me: /,
    );
    expect(() => new OrdoPresenter({ url: 'op.localhost:8080', pin: '1' })).toThrow(/must start with http/);
  });

  it('opens its socket with the class it is given', async () => {
    const hub = await startHub();
    const opened: { url: string; options: WebSocket.ClientOptions }[] = [];
    class Recording extends WebSocket {
      constructor(address: string | URL, options?: WebSocket.ClientOptions) {
        super(address, options);
        opened.push({ url: String(address), options: options ?? {} });
      }
    }
    const driver = makeDriver(hub, { WebSocketImpl: Recording });

    await driver.connect();
    expect(opened).toHaveLength(1);
    expect(opened[0]!.url).toBe(`ws://op.localhost:${hub.port}/ws`);
    expect(opened[0]!.options.headers).toEqual({ cookie: expect.stringMatching(/ordo_session=/) });
    expect(opened[0]!.options.origin).toBeUndefined();
  });
});

describe('OrdoPresenter: reading the service', () => {
  it('has no deck before the first GO and none when nothing is live', async () => {
    const { hub, driver } = await connected();
    expect(await driver.activeDeck()).toBeNull();
    expect(await driver.currentIndex(DECK_B)).toBeNull();

    hub.operator({ k: 'go', cueIndex: 3 });
    await waitFor(async () => (await driver.currentIndex(DECK_B)) === 0, 'the first GO');
    hub.operator({ k: 'endService' });
    await waitFor(async () => (await driver.currentIndex(DECK_B)) === null, 'End service');
    expect(await driver.activeDeck()).toBeNull();
  });

  it('reads the live item as a deck: section labels, a hidden slide, notes, text in reading order', async () => {
    const { hub, driver } = await connected();
    // Song B comes after song A's two slides and a picture: its first slide is the hub's cue 3.
    hub.operator({ k: 'go', cueIndex: 4 });
    await waitFor(async () => (await driver.currentIndex(DECK_B)) === 1, 'the chorus of song B');

    expect(await driver.activeDeck()).toEqual({
      ref: { driver: 'ordo', id: 'item-b', name: 'Song B' },
      title: 'Song B',
      currentIndex: 1,
      slides: [
        {
          index: 0,
          label: 'Verse 1',
          text: 'B verse one line one\nB verse one line two',
          enabled: true,
          notes: 'Band enters softly\n- watch the drummer',
        },
        // The title box is stored after the lyric but sits above it.
        { index: 1, label: 'Chorus', text: 'CHORUS TITLE\nB chorus line', enabled: true },
        { index: 2, label: 'Verse 2', text: 'B verse two', enabled: true },
        // The arrangement repeats the chorus: the same slide takes a second index.
        { index: 3, label: 'Chorus', text: 'CHORUS TITLE\nB chorus line', enabled: true },
        { index: 4, label: 'Bridge', text: 'B bridge', enabled: false },
      ],
    });
  });

  it('counts only slides: a picture, a timer and an action are items without any', async () => {
    const { hub, driver } = await connected();

    hub.operator({ k: 'go', cueIndex: 2 });
    await waitFor(async () => (await driver.activeDeck())?.ref.id === 'item-pic', 'the picture');
    expect(await driver.activeDeck()).toEqual({
      ref: { driver: 'ordo', id: 'item-pic', name: 'pic' },
      title: 'pic',
      slides: [],
      currentIndex: null,
    });
    expect(await driver.currentIndex({ driver: 'ordo', id: 'item-pic' })).toBeNull();

    hub.operator({ k: 'go', cueIndex: 8 });
    await waitFor(async () => (await driver.activeDeck())?.title === 'Sermon', 'the timer');
    hub.operator({ k: 'go', cueIndex: 9 });
    await waitFor(async () => (await driver.activeDeck())?.title === 'clearSlide', 'the action');

    // The picture's cue does not shift song A's or song B's numbering.
    hub.operator({ k: 'go', cueIndex: 1 });
    await waitFor(async () => (await driver.currentIndex(DECK_A)) === 1, 'song A');
    expect((await driver.activeDeck())?.slides.map((s) => s.text)).toEqual(['A verse one', 'A chorus']);
    hub.operator({ k: 'go', cueIndex: 3 });
    await waitFor(async () => (await driver.currentIndex(DECK_B)) === 0, 'song B');
  });

  it('reports the index of the live slide for its own deck only', async () => {
    const { hub, driver } = await connected();
    hub.operator({ k: 'go', cueIndex: 6 });
    await waitFor(async () => (await driver.currentIndex(DECK_B)) === 3, 'the second chorus');

    expect(await driver.currentIndex(DECK_A)).toBeNull();
    expect(await driver.currentIndex({ driver: 'propresenter', id: 'item-b' })).toBeNull();
    expect(await driver.currentIndex({ driver: 'ordo', id: 'no-such-item' })).toBeNull();
    // The hidden bridge is a slide like any other once someone shows it.
    hub.operator({ k: 'go', cueIndex: 7 });
    await waitFor(async () => (await driver.currentIndex(DECK_B)) === 4, 'the hidden bridge');
  });

  it('says which words the live slide has, for checking that a number means the slide it should', async () => {
    const { hub, driver } = await connected();
    expect(await driver.screenText()).toBeNull();

    hub.operator({ k: 'go', cueIndex: 4 });
    await waitFor(async () => (await driver.currentIndex(DECK_B)) === 1, 'the chorus of song B');
    const deck = (await driver.activeDeck())!;
    expect(await driver.screenText()).toBe('CHORUS TITLE\nB chorus line');
    expect(await driver.screenText()).toBe(deck.slides[deck.currentIndex!]!.text);

    // A picture has no words; neither has a service that ended.
    hub.operator({ k: 'go', cueIndex: 2 });
    await waitFor(async () => (await driver.activeDeck())?.ref.id === 'item-pic', 'the picture');
    expect(await driver.screenText()).toBeNull();
    hub.operator({ k: 'go', cueIndex: 0 });
    await waitFor(async () => (await driver.screenText()) === 'A verse one', 'song A');
    hub.operator({ k: 'endService' });
    await waitFor(async () => (await driver.screenText()) === null, 'End service');
  });

  it('falls back to the words ordo read out of a picture slide, and to a scripture passage', async () => {
    const service = sundayService();
    const [verse, chorus] = service.presentations['song-a']!.sections.map((section) => section.slides[0]!);
    Object.assign(verse!, {
      objects: [],
      imported: { textAligned: true, textBoxes: [{ text: ' Page one ' }, { text: 'second box' }] },
    });
    Object.assign(chorus!, { objects: [], scripture: { text: 'For God so loved the world' } });
    const hub = await startHub(service);
    const driver = makeDriver(hub);
    await driver.connect();

    hub.operator({ k: 'go', cueIndex: 0 });
    await waitFor(async () => (await driver.currentIndex(DECK_A)) === 0, 'song A');
    expect((await driver.activeDeck())?.slides.map((s) => s.text)).toEqual([
      'Page one\nsecond box',
      'For God so loved the world',
    ]);
  });
});

describe('OrdoPresenter: pictures of the slides', () => {
  const hash = (digit: string) => digit.repeat(64);
  const media = (id: string, file: string, more: Json = {}) => ({
    ...{ id, name: id, kind: 'image', loop: false },
    original: { hash: hash(file), bytes: 3, mime: 'image/png', path: 'x' },
    ...more,
  });
  const picture = (mediaId: string, box: Json) => ({ id: mediaId, type: 'image', mediaId, box, text: '' });
  const whole = { x: 0, y: 0, w: 1920, h: 1080, rotation: 0 };

  it('gives what ordo shows whole, slide by slide, and nothing where it draws the parts itself', async () => {
    const bare = (id: string, extra: Partial<FakeSlide>) => slide(id, '', { objects: [], ...extra });
    const service = sundayService();
    service.presentations['song-a'] = song('song-a', 'News', [
      [
        'news',
        'News',
        'N',
        [
          bare('page', { imported: { imageMediaId: 'm-page' } }),
          slide('drawn', 'Only words'),
          bare('ppt', {
            imported: { imageMediaId: 'm-page' },
            pptx: { show: 'picture', refMediaId: 'm-ppt' },
          }),
          bare('heavy', { prerender: { why: 'big' } }),
          bare('photo', { objects: [picture('m-photo', whole)] }),
          bare('corner', { objects: [picture('m-photo', { ...whole, w: 400, h: 300 })] }),
          bare('gone', { imported: { imageMediaId: 'm-gone' } }),
        ],
      ],
    ]);
    Object.assign(service.media, {
      'm-page': media('m-page', 'a'),
      'm-ppt': media('m-ppt', 'b'),
      'm-photo': media('m-photo', 'c', {
        delivery: { hash: hash('d'), bytes: 3, mime: 'image/webp', path: 'x' },
      }),
      'm-gone': media('m-gone', 'f'),
    });
    service.prerenders = [
      { presentationId: 'song-a', slideId: 'heavy', key: 'k', size: 3840, file: hash('9') },
      { presentationId: 'song-a', slideId: 'heavy', key: 'k', size: 1920, file: hash('e') },
    ];
    const hub = await startHub(service);
    for (const digit of ['a', 'b', 'c', 'd', 'e', '9'])
      hub.files.set(hash(digit), Buffer.from([0xff, 0xd8, 0, 1]));
    const driver = makeDriver(hub);
    await driver.connect();

    const pictures = await driver.slidePictures(DECK_A);
    expect(pictures.map((one) => one !== null)).toEqual([true, false, true, true, true, false, false]);
    expect(pictures[0]).toEqual(Buffer.from([0xff, 0xd8, 0, 1])); // bytes, not text
    const asked = hub.requests.filter(({ path }) => path.includes('/files/'));
    expect(asked.map(({ path }) => path.at(-1))).toEqual(['a', 'b', 'e', 'd', 'f']);
    expect(pictures).toHaveLength((await driver.runningOrder())[0]!.slides.length);

    const some = await driver.slidePictures(DECK_A, [1, 2]);
    expect(some.map((one) => one !== null)).toEqual([false, false, true, false, false, false, false]);
    expect(hub.requests.filter(({ path }) => path.includes('/files/'))).toHaveLength(asked.length + 1);
  });
});

describe('OrdoPresenter: what comes next', () => {
  it('gives the item after a deck without changing anything, and goTo takes it', async () => {
    const { hub, driver } = await connected();
    const next = await driver.deckAfter(DECK_A);
    expect(next).toMatchObject({ title: 'pic', slides: [] }); // a picture has no slides
    const after = await driver.deckAfter(next!.ref);
    expect(after).toMatchObject({ ref: DECK_B, currentIndex: null });
    expect(after!.slides.length).toBeGreaterThan(1);
    expect(hub.got('live.event')).toEqual([]);
    await driver.goTo(after!.ref, 0);
    expect(await driver.currentIndex(DECK_B)).toBe(0);
  });

  it('gives the whole running order, each item once', async () => {
    const { hub, driver } = await connected();
    const order = await driver.runningOrder();
    const ids = order.map((deck) => deck.ref.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.indexOf(DECK_A.id)).toBeLessThan(ids.indexOf(DECK_B.id));
    expect(order.find((deck) => deck.title === 'pic')?.slides).toEqual([]);
    expect(hub.got('live.event')).toEqual([]);
    await driver.goTo(DECK_B, 0);
    expect(await driver.currentIndex(DECK_B)).toBe(0);
  });

  it('hands over a song as it is arranged, which the listener takes for planned', async () => {
    const { driver } = await connected();
    const songs = (await driver.runningOrder())
      .map((deck) => itemFromDeck(deck))
      .filter(({ kind }) => kind === 'song')
      .map((item) => ({ arrangement: item.arrangement, ...earsSong(item) }));
    // Song A has no arrangement. Song B is Verse 1, Chorus, Verse 2, Chorus and a hidden bridge.
    expect(songs).toMatchObject([
      { arrangement: undefined, planned: false },
      {
        arrangement: undefined,
        planned: true,
        order: [0, 1, 2, 3],
        names: ['Verse 1', 'Chorus', 'Verse 2', 'Chorus'],
      },
    ]);
  });

  it('says so when nothing comes after, or the deck is not in the playlist', async () => {
    const { driver } = await connected();
    expect(await driver.deckAfter({ driver: 'ordo', id: 'item-action' })).toBeNull();
    expect(await driver.deckAfter({ driver: 'ordo', id: 'gone' })).toBeNull();
  });
});

describe('OrdoPresenter: showing a slide', () => {
  it('sends one absolute go with a fresh id and the hub time, and resolves when the hub confirms', async () => {
    const { hub, driver } = await connected();
    hub.clockSkewMs = 0;

    await driver.goTo(DECK_B, 1);

    const commands = hub.got('live.event');
    expect(commands).toHaveLength(1);
    expect(commands[0]).toEqual({
      t: 'live.event',
      v: 1,
      id: expect.stringMatching(/^seeker:[0-9a-f-]{36}$/),
      // Song B's second slide is the hub's cue 4: two slides of song A and a picture come first.
      event: { k: 'go', cueIndex: 4, at: expect.any(Number) },
    });
    expect(isOwnCommand(commands[0]!.id as string)).toBe(true);
    expect(hub.state.live).toBe(4);
    // By the time goTo resolves the driver's own copy has moved too.
    expect(await driver.currentIndex(DECK_B)).toBe(1);

    await driver.goTo(DECK_B, 0);
    const ids = hub.got('live.event').map((command) => command.id);
    expect(new Set(ids).size).toBe(2);
  });

  it('clears only the slide layer to blank, stays on the slide, and shows it again', async () => {
    const { hub, driver } = await connected();
    await driver.goTo(DECK_B, 1);
    await driver.blank(DECK_B);
    const last = hub.got('live.event').at(-1)!;
    expect(last.event).toEqual({ k: 'clear', layer: 'slide', at: expect.any(Number) });
    expect(isOwnCommand(last.id as string)).toBe(true);
    expect(await driver.currentIndex(DECK_B)).toBe(1);
    await driver.goTo(DECK_B, 1);
    expect(hub.got('live.event').at(-1)!.event).toMatchObject({ k: 'go', cueIndex: 4 });
  });

  it('does not blank another item, or once closed', async () => {
    const { hub, driver } = await connected();
    await driver.goTo(DECK_B, 1);
    const sent = hub.got('live.event').length;
    await expect(driver.blank(DECK_A)).rejects.toThrow('not what is live');
    await driver.close();
    await expect(driver.blank(DECK_B)).rejects.toThrow('closed');
    expect(hub.got('live.event')).toHaveLength(sent);
  });

  it('times the command by the hub clock, not its own', async () => {
    const hub = await startHub();
    // The hub's clock is a minute ahead: a command timed by this machine's would be replaced by the hub.
    hub.clockSkewMs = 60_000;
    const driver = makeDriver(hub);
    await driver.connect();
    await inCharge(driver);

    await driver.goTo(DECK_B, 0);
    const at = (hub.got('live.event')[0]!.event as Json).at as number;
    // ordo's GO lead (33 ms) ahead of the hub's now, give or take the round trip.
    expect(at - hub.now()).toBeGreaterThan(-150);
    expect(at - hub.now()).toBeLessThan(150);
  });

  it('finds the slide again by its ids after the operator rearranged an earlier item', async () => {
    const { hub, driver } = await connected();
    hub.operator({ k: 'go', cueIndex: 3 });
    await waitFor(async () => (await driver.currentIndex(DECK_B)) === 0, 'song B');
    const deck = (await driver.activeDeck())!;

    // The operator has song A sing its chorus twice: one more cue in front of song B.
    hub.operator({ k: 'item.arrange', itemId: 'item-a', sections: ['a-v1', 'a-c', 'a-c'] });
    await waitFor(() => hub.got('live.resync').length === 1, 'the driver to read the new cue list');
    // The same slide of the same deck is still live; only ordo's number for it moved.
    expect(hub.state.live).toBe(4);
    expect(await driver.currentIndex(deck.ref)).toBe(0);

    await driver.goTo(deck.ref, 1);
    expect((hub.got('live.event')[0]!.event as Json).cueIndex).toBe(5);
    expect(hub.state.cues[hub.state.live!]).toMatchObject({
      itemId: 'item-b',
      slideId: 'b-c-1',
      arrangementPos: 1,
    });
    expect(await driver.currentIndex(deck.ref)).toBe(1);

    // The repeat of the chorus is its own slide: index 3, the hub's cue 7 now.
    await driver.goTo(deck.ref, 3);
    expect((hub.got('live.event')[1]!.event as Json).cueIndex).toBe(7);
  });

  it('keeps an index meaning the slide the caller was shown when the deck itself is rearranged', async () => {
    const { hub, driver } = await connected();
    hub.operator({ k: 'go', cueIndex: 3 });
    await waitFor(async () => (await driver.currentIndex(DECK_B)) === 0, 'song B');
    const deck = (await driver.activeDeck())!;
    expect(deck.slides[2]).toMatchObject({ label: 'Verse 2' });

    // Song B goes off air and loses its first chorus and its bridge: verse 1, verse 2, chorus.
    hub.operator({ k: 'go', cueIndex: 0 });
    hub.operator({ k: 'item.arrange', itemId: 'item-b', sections: ['b-v1', 'b-v2', 'b-c'] });
    await waitFor(() => hub.got('live.resync').length === 1, 'the driver to read the new cue list');

    // Index 2 was verse 2; it is ordo's second slide of the item now (cue 4), and that is what goes live.
    await driver.goTo(deck.ref, 2);
    expect(hub.state.cues[hub.state.live!]).toMatchObject({ itemId: 'item-b', slideId: 'b-v2-1' });
    expect(await driver.currentIndex(deck.ref)).toBe(2);
    // The second chorus and the bridge are gone.
    await expect(driver.goTo(deck.ref, 3)).rejects.toThrow(/Slide 3 of "Song B" no longer exists in ordo/);
    await expect(driver.goTo(deck.ref, 4)).rejects.toThrow(/no longer exists/);
    expect(hub.got('live.event')).toHaveLength(1);

    // Read again, the deck is numbered as it is now.
    const fresh = (await driver.activeDeck())!;
    expect(fresh.slides.map((s) => s.label)).toEqual(['Verse 1', 'Verse 2', 'Chorus']);
    expect(fresh.currentIndex).toBe(1);
    await driver.goTo(fresh.ref, 2);
    expect(hub.state.cues[hub.state.live!]).toMatchObject({ slideId: 'b-c-1' });
  });

  it('sends the slide again when the cue list changed while the command was on its way', async () => {
    const { hub, driver } = await connected();
    // The rearrangement reaches the hub after the driver read the list and before its command does.
    hub.beforeCommand = () =>
      hub.operator({ k: 'item.arrange', itemId: 'item-a', sections: ['a-v1', 'a-c', 'a-c'] });

    await driver.goTo(DECK_B, 1);

    // The first command named cue 4, which had become song B's first slide; the second names cue 5.
    expect(hub.got('live.event').map((command) => (command.event as Json).cueIndex)).toEqual([4, 5]);
    expect(hub.state.cues[hub.state.live!]).toMatchObject({ itemId: 'item-b', slideId: 'b-c-1' });
    expect(await driver.currentIndex(DECK_B)).toBe(1);
  });

  it('explains what it cannot show', async () => {
    const { hub, driver } = await connected();

    await expect(driver.goTo(DECK_B, 5)).rejects.toThrow(
      /"Song B" has 5 slides in ordo: there is no slide 5/,
    );
    await expect(driver.goTo({ driver: 'ordo', id: 'item-gone', name: 'Old song' }, 0)).rejects.toThrow(
      /"Old song" is not in the playlist that is live in ordo \("Sunday service"\)/,
    );
    await expect(driver.goTo({ driver: 'ordo', id: 'item-pic', name: 'pic' }, 0)).rejects.toThrow(
      /has 0 slides/,
    );
    await expect(driver.goTo({ driver: 'propresenter', id: 'item-b' }, 0)).rejects.toThrow(
      /Cannot show a "propresenter" deck/,
    );
    await expect(driver.goTo(DECK_B, -1)).rejects.toThrow(RangeError);
    await expect(driver.goTo(DECK_B, 1.5)).rejects.toThrow(RangeError);

    hub.operator({ k: 'go', cueIndex: 3 });
    await waitFor(async () => (await driver.currentIndex(DECK_B)) === 0, 'song B');
    hub.operator({ k: 'endService' });
    await waitFor(async () => (await driver.currentIndex(DECK_B)) === null, 'End service');
    await inCharge(driver);
    await expect(driver.goTo(DECK_B, 0)).rejects.toThrow(
      /Nothing is live in ordo, so "Song B" cannot be shown/,
    );
    expect(hub.got('live.event')).toHaveLength(0);
  });

  it('passes on the hub refusing a command, and gives up on one it never answers', async () => {
    const { hub, driver } = await connected({ timeoutMs: 300 });

    hub.rejectNext = 'database or disk is full';
    await expect(driver.goTo(DECK_B, 1)).rejects.toThrow(
      /ordo refused the command: database or disk is full/,
    );
    expect(hub.state.live).toBeUndefined();

    hub.swallowCommands = true;
    await expect(driver.goTo(DECK_B, 1)).rejects.toThrow(
      /did not confirm the slide within 300 ms: it may or may not be/,
    );
    hub.swallowCommands = false;
    await driver.goTo(DECK_B, 1);
    expect(hub.state.live).toBe(4);
  });

  it('sends commands one at a time, in the order they were asked for', async () => {
    const { hub, driver } = await connected();

    await Promise.all([driver.goTo(DECK_B, 0), driver.goTo(DECK_B, 2), driver.goTo(DECK_A, 1)]);

    expect(hub.got('live.event').map((command) => (command.event as Json).cueIndex)).toEqual([3, 5, 1]);
    expect(await driver.currentIndex(DECK_A)).toBe(1);
  });
});

describe('OrdoPresenter: who is in charge', () => {
  /** A connected driver whose hub reports the given screens instead of one healthy audience screen. */
  async function withScreens(screens: [id: string, screen: FakeScreen][], settleMs = 0) {
    const hub = await startHub();
    hub.screens = new Map(screens);
    const driver = makeDriver(hub, { timings: { settleMs } });
    await driver.connect();
    return { hub, driver };
  }

  async function refusal(driver: OrdoPresenter): Promise<OrdoNotAuthoritativeError> {
    const error = await driver.goTo(DECK_B, 1).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(OrdoNotAuthoritativeError);
    return error as OrdoNotAuthoritativeError;
  }

  it('refuses while no audience screen is connected to the hub', async () => {
    const { hub, driver } = await withScreens([['out-1', { connected: false }]]);
    await standingDown(driver, /no audience screen is connected/);

    await expect(driver.blank(DECK_B)).rejects.toBeInstanceOf(OrdoNotAuthoritativeError);
    const error = await refusal(driver);
    expect(error.name).toBe('OrdoNotAuthoritativeError');
    // The kind of refusal the engine takes as "the desk is in charge", not as a failure.
    expect(error).toBeInstanceOf(DeskInChargeError);
    expect(error.reason).toMatch(/no audience screen is connected to the hub/);
    expect(error.message).toMatch(/not known to be driving the screens, so the slide was not sent/);
    // Nothing reached the hub.
    expect(hub.got('live.event')).toHaveLength(0);
    expect(hub.state.live).toBeUndefined();
  });

  it('does not take a stage display for the audience', async () => {
    const { driver } = await withScreens([['out-stage', { connected: true, bus: 'hub', shows: 'hub' }]]);
    await standingDown(driver, /no audience screen is connected/);
    await refusal(driver);
  });

  it('refuses while any screen follows the operator PC', async () => {
    const { hub, driver } = await withScreens([
      ['out-1', { connected: true, bus: 'hub', shows: 'hub' }],
      ['out-2', { connected: true, bus: 'fallback', shows: 7 }],
    ]);
    await standingDown(driver, /following the operator PC/);
    expect((await refusal(driver)).reason).toBe(
      'screen "Audience 2" is following the operator PC, not the hub',
    );

    // The PC hands the service back and its screens return to the hub.
    hub.screens.set('out-2', { connected: true, bus: 'hub', shows: 'hub' });
    await inCharge(driver);
    await driver.goTo(DECK_B, 1);
    expect(hub.state.live).toBe(4);
  });

  it('refuses while a connected screen has not reported which side it follows', async () => {
    const { hub, driver } = await withScreens([
      ['out-1', { connected: true, bus: 'hub', shows: 'hub' }],
      ['out-2', { connected: true }],
    ]);
    await standingDown(driver, /has not said yet/);
    expect((await refusal(driver)).reason).toBe(
      'screen "Audience 2" has not said yet whether it follows the hub',
    );
    expect(hub.got('live.event')).toHaveLength(0);
  });

  it('refuses when a screen keeps showing another cue than the hub, once its report cannot just be late', async () => {
    const { hub, driver } = await withScreens([['out-1', { connected: true, bus: 'hub', shows: 'hub' }]]);
    await inCharge(driver);
    await driver.goTo(DECK_B, 0);

    // The window says it follows the hub but shows a cue of its own: a held service the PC left behind.
    hub.screens.set('out-1', { connected: true, bus: 'hub', shows: 9 });
    await standingDown(driver, /shows cue 9 while the hub is on cue 3/);
    expect((await refusal(driver)).reason).toBe('screen "Audience 1" shows cue 9 while the hub is on cue 3');

    // A screen that is merely a report behind does not count: the hub moved a moment ago.
    hub.screens.set('out-1', { connected: true, bus: 'hub', shows: 'hub' });
    await inCharge(driver);
    hub.screens.set('out-1', { connected: true, bus: 'hub', shows: 3 });
    hub.operator({ k: 'go', cueIndex: 4 });
    await waitFor(async () => (await driver.currentIndex(DECK_B)) === 1, 'the operator moving');
    expect(driver.authority().authoritative).toBe(true);
  });

  it('waits for the screens to have followed the hub for a while, and starts over when one leaves', async () => {
    const { hub, driver } = await withScreens(
      [
        ['out-1', { connected: true, bus: 'hub', shows: 'hub' }],
        ['out-2', { connected: true, bus: 'hub', shows: 'hub' }],
      ],
      300,
    );
    await standingDown(driver, /have followed the hub for \d+ ms; it takes 300 ms without a break/);
    await refusal(driver);
    const since = Date.now();
    await inCharge(driver);
    expect(Date.now() - since).toBeGreaterThan(150);

    // One screen drops off the hub: the operator PC may be about to take over.
    hub.screens.set('out-2', { connected: false });
    await standingDown(driver, /have followed the hub for \d+ ms/);
    expect(hub.got('live.event')).toHaveLength(0);
    await inCharge(driver);
    await driver.goTo(DECK_B, 1);
  });

  it('refuses when the hub stops reporting its screens', async () => {
    const hub = await startHub();
    const driver = makeDriver(hub, { timings: { healthFreshMs: 60 } });
    await driver.connect();
    await inCharge(driver);

    hub.stopReporting();
    await standingDown(driver, /has not reported its screens lately/);
    await refusal(driver);
  });

  it('follows a change of the outputs in the hub settings', async () => {
    const { hub, driver } = await withScreens([['out-stage', { connected: true, bus: 'hub', shows: 'hub' }]]);
    await standingDown(driver, /no audience screen/);

    // The venue turns the stage output into an audience screen; operate sockets are sent the new settings.
    hub.outputs = hub.outputs.map((output) =>
      output.id === 'out-stage' ? { ...output, kind: 'output' } : output,
    );
    hub.tellSettings();
    await inCharge(driver);
  });
});

describe('OrdoPresenter: noticing changes', () => {
  it('tells its own commands from the operator and from the hub itself', async () => {
    const { hub, driver } = await connected();
    const changes: OrdoChange[] = [];
    const stop = driver.onChange((change) => changes.push(change));

    await driver.goTo(DECK_B, 0);
    const human = hub.operator({ k: 'next' }, { cursor: { live: 4, armed: 5 } });
    hub.operator({ k: 'go', cueIndex: 0 }, { id: null });
    hub.operator({ k: 'go', cueIndex: 1 }, { id: 'auto-advance' });
    hub.operator({ k: 'go', cueIndex: 2 }, { id: 'action:go' });
    hub.operator({ k: 'endService' });
    await waitFor(() => changes.length === 6, 'six changes');

    expect(changes.map((change) => [change.deck?.id ?? null, change.index])).toEqual([
      ['item-b', 0],
      ['item-b', 1],
      ['item-a', 0],
      ['item-a', 1],
      ['item-pic', null],
      [null, null],
    ]);
    expect(changes[0]!.deck).toEqual(DECK_B);
    // Its own command, by the id it sent.
    expect(changes[0]!.byCommandId).toBe(hub.got('live.event')[0]!.id);
    expect(isOwnCommand(changes[0]!.byCommandId)).toBe(true);
    // The operator's key press carries the operator app's id; a command over HTTP may carry none.
    expect(changes[1]!.byCommandId).toBe(human);
    expect(changes[2]!.byCommandId).toBeUndefined();
    expect(changes[3]!.byCommandId).toBe('auto-advance');
    expect(changes.slice(1).some((change) => isOwnCommand(change.byCommandId))).toBe(false);
    expect(isOwnCommand(undefined)).toBe(false);
    expect(isOwnCommand('01JD3Q7Y8ZK4M5N6P7Q8R9S0TV')).toBe(false);

    // Nothing is reported for what leaves the live slide where it is, nor after unsubscribing.
    stop();
    hub.goLive(sundayService());
    hub.operator({ k: 'go', cueIndex: 0 });
    await sleep(60);
    expect(changes).toHaveLength(6);
  });

  it('says nothing when the operator arms, clears or edits without another slide going live', async () => {
    const { hub, driver } = await connected();
    const changes: OrdoChange[] = [];
    driver.onChange((change) => changes.push(change));
    await driver.goTo(DECK_B, 0);

    hub.operator({ k: 'select', cueIndex: 6 });
    hub.operator({ k: 'clear', layer: 'all' });
    hub.operator({ k: 'blankText' });
    hub.operator({ k: 'item.hideSlides', itemId: 'item-b', hiddenSlides: ['b-v2-1'] });
    hub.operator({ k: 'item.arrange', itemId: 'item-a', sections: ['a-c'] });
    hub.operator({ k: 'next' }, { cursor: { live: 3, armed: 5 } });
    await waitFor(() => changes.length === 2, 'the operator moving on');

    // One for the driver's own command, one for the operator's Next; the rest moved nothing.
    expect(changes.map((change) => change.index)).toEqual([0, 1]);
    expect((await driver.activeDeck())?.slides[2]).toMatchObject({ label: 'Verse 2', enabled: false });
  });

  it('moves its cursor exactly as a real hub did, event by event', async () => {
    const { hub, driver } = await connected();

    await replay(hub, driver, RECORDED);

    // Only the events that rebuild the cue list made it ask the hub: the six edits of the playlist and the GO
    // into a skipped item. Where every other event leaves the cursor it worked out itself.
    expect(hub.got('live.resync')).toHaveLength(7);
  });

  it('moves its cursor as a real hub did around a loop of slides that advance by themselves', async () => {
    const hub = await startHub(loopService());
    const driver = makeDriver(hub);
    await driver.connect();

    await replay(hub, driver, RECORDED_LOOP);

    expect(hub.got('live.resync')).toHaveLength(0);
  });

  it('asks the hub after every change when its version is not the one the reducer was ported from', async () => {
    const hub = await startHub();
    hub.version = '0.17.0';
    const driver = makeDriver(hub);
    expect(await driver.connect()).toEqual({ driver: 'ordo', description: 'ordo hub 0.17.0' });
    await inCharge(driver);
    const changes: OrdoChange[] = [];
    driver.onChange((change) => changes.push(change));

    // In this version Next might do anything: here it jumps to the bridge.
    const human = hub.operator({ k: 'next' }, { cursor: { live: 7, armed: 8 } });
    await waitFor(() => changes.length === 1, 'the operator moving');
    expect(changes[0]).toEqual({ deck: DECK_B, index: 4, byCommandId: human });
    expect(hub.got('live.resync')).toHaveLength(1);

    await driver.goTo(DECK_B, 0);
    expect(changes[1]).toMatchObject({ index: 0, byCommandId: hub.got('live.event')[0]!.id });
    expect(hub.got('live.resync')).toHaveLength(2);
  });

  it('spaces its questions to the hub, which closes a socket that sends too many messages', async () => {
    const { hub, driver } = await connected({ timings: { resyncSpacingMs: 150 } });
    hub.operator({ k: 'go', cueIndex: 3 });
    await waitFor(async () => (await driver.currentIndex(DECK_B)) === 0, 'song B');

    // Twelve edits of the playlist, each of which leaves the driver's cue list out of date.
    for (let n = 0; n < 12; n += 1) {
      hub.operator({ k: 'item.hideSlides', itemId: 'item-a', hiddenSlides: n % 2 === 0 ? ['a-v1-1'] : [] });
      await sleep(10);
    }
    hub.operator({ k: 'item.arrange', itemId: 'item-a', sections: ['a-v1', 'a-c', 'a-c', 'a-c'] });
    await waitFor(() => hub.state.live === 5, 'the hub to renumber the live cue');
    await inCharge(driver);

    // One answer covers every change before it: a first question at once, then at most one per 150 ms.
    await driver.goTo(DECK_B, 2);
    expect(hub.state.cues[hub.state.live!]).toMatchObject({ itemId: 'item-b', slideId: 'b-v2-1' });
    expect(hub.got('live.resync').length).toBeGreaterThanOrEqual(2);
    expect(hub.got('live.resync').length).toBeLessThanOrEqual(3);
  });

  it('starts from what is live when it connects, without calling that a change', async () => {
    const hub = await startHub();
    hub.operator({ k: 'go', cueIndex: 4 });
    const driver = makeDriver(hub);
    const changes: OrdoChange[] = [];
    driver.onChange((change) => changes.push(change));

    await driver.connect();
    expect(await driver.currentIndex(DECK_B)).toBe(1);
    await inCharge(driver);
    expect(changes).toEqual([]);

    await driver.goTo(DECK_B, 2);
    expect(changes).toHaveLength(1);
  });

  it('reads a service that goes live while it is connected', async () => {
    const hub = await startHub(null);
    const driver = makeDriver(hub);
    await driver.connect();
    expect(await driver.activeDeck()).toBeNull();

    hub.goLive(sundayService());
    hub.operator({ k: 'go', cueIndex: 3 });
    await waitFor(async () => (await driver.currentIndex(DECK_B)) === 0, 'the new service');
    expect((await driver.activeDeck())?.slides).toHaveLength(5);
    // The goLive carried the playlist; the state asked for afterwards came without it.
    expect(hub.got('live.resync')).toEqual([
      { t: 'live.resync', v: 1, resolvedId: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
  });
});

describe('OrdoPresenter: staying connected', () => {
  it('takes a state the operator PC hands back, which names no command', async () => {
    const { hub, driver } = await connected();
    await driver.goTo(DECK_B, 0);
    const changes: OrdoChange[] = [];
    driver.onChange((change) => changes.push(change));

    // The PC ran the service by itself for a while and is three slides further on.
    hub.handBack((state) => {
      state.seq += 40;
      state.live = 6;
      state.armed = 7;
    });
    await waitFor(() => changes.length === 1, 'the handed-back state');

    expect(changes[0]).toEqual({ deck: DECK_B, index: 3, byCommandId: undefined });
    // The state came without the playlist copy the driver already held, and it needed no second asking.
    expect(hub.got('live.resync')).toHaveLength(0);
    expect((await driver.activeDeck())?.slides[3]).toMatchObject({
      label: 'Chorus',
      text: 'CHORUS TITLE\nB chorus line',
    });
  });

  it('reconnects after the socket drops and catches up with what happened meanwhile', async () => {
    const logs: string[] = [];
    const { hub, driver } = await connected({ onLog: (message) => logs.push(message) });
    await driver.goTo(DECK_B, 0);
    const changes: OrdoChange[] = [];
    driver.onChange((change) => changes.push(change));

    hub.down = true;
    hub.dropSockets();
    await waitFor(() => !driver.authority().authoritative, 'the driver to notice');
    // While the hub cannot be heard, the people at the desk are in charge and nothing is known.
    const down = await driver.goTo(DECK_B, 1).catch((error: unknown) => error);
    expect(down).toBeInstanceOf(OrdoNotAuthoritativeError);
    expect((down as OrdoNotAuthoritativeError).reason).toMatch(
      /connection to the hub is down, so the operator PC may be running/,
    );
    expect(await driver.currentIndex(DECK_B)).toBeNull();
    await expect(driver.activeDeck()).rejects.toThrow(/connection to the ordo hub .* is down/);
    // The operator moved on in the gap.
    hub.operator({ k: 'go', cueIndex: 5 });
    hub.down = false;

    await waitFor(() => changes.length === 1, 'the driver to catch up');
    expect(changes[0]).toEqual({ deck: DECK_B, index: 2, byCommandId: undefined });
    expect(hub.upgrades).toHaveLength(2);
    // The session was still good: the PIN was not sent again, and the hello named the playlist copy it kept.
    expect(hub.seen('POST', '/auth/pin')).toHaveLength(1);
    expect(hub.got('hello')[1]).toEqual({
      t: 'hello',
      v: 1,
      role: 'operate',
      appVersion: '0.16.0',
      resolvedId: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    await inCharge(driver);
    await driver.goTo(DECK_B, 1);
    expect(hub.state.live).toBe(4);
    expect(logs.some((message) => /connection to the ordo hub lost/.test(message))).toBe(true);
    expect(logs.some((message) => /connected to ordo hub 0\.16\.0 again/.test(message))).toBe(true);
  });

  it('fails a command the connection dropped under, without claiming either outcome', async () => {
    const { hub, driver } = await connected();
    hub.swallowCommands = true;

    const sent = driver.goTo(DECK_B, 1).catch((error: Error) => error);
    await waitFor(() => hub.got('live.event').length === 1, 'the command to reach the hub');
    hub.dropSockets();

    const error = await sent;
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(OrdoNotAuthoritativeError);
    expect((error as Error).message).toMatch(
      /before the hub confirmed the slide: it may or may not be on screen/,
    );
  });

  it('drops a socket the hub has stopped answering on', async () => {
    const { hub, driver } = await connected({ timeoutMs: 300, timings: { pingMs: 30, lostAfterMs: 120 } });
    await waitFor(() => hub.got('time.ping').length > 0, 'a ping');

    hub.deaf = true;
    await waitFor(() => hub.upgrades.length === 2, 'the driver to open a new socket', 3000);
    hub.deaf = false;
    await inCharge(driver);
  });

  it('signs in again, once, when the hub ends the session', async () => {
    const { hub, driver } = await connected();
    await driver.goTo(DECK_B, 0);

    hub.endSessions();
    await waitFor(() => hub.upgrades.length === 2, 'a new socket');
    await inCharge(driver);

    expect(hub.seen('POST', '/auth/pin')).toHaveLength(2);
    await driver.goTo(DECK_B, 1);
    expect(hub.state.live).toBe(4);
  });

  it('does not keep sending a PIN the hub stopped accepting', async () => {
    const logs: string[] = [];
    const { hub, driver } = await connected({ onLog: (message) => logs.push(message) });

    // Someone changes the operate PIN mid-service, which ends every operate session.
    hub.operatePin = '975310';
    hub.endSessions();
    await waitFor(() => hub.seen('POST', '/auth/pin').length === 2, 'the one new sign-in');
    await sleep(300);

    expect(hub.seen('POST', '/auth/pin')).toHaveLength(2);
    expect(hub.upgrades).toHaveLength(1);
    expect(driver.authority().reason).toMatch(/signed out .*refused the operate PIN/);
    await expect(driver.goTo(DECK_B, 0)).rejects.toBeInstanceOf(OrdoNotAuthoritativeError);
    await expect(driver.activeDeck()).rejects.toThrow(/refused the operate PIN/);
    await expect(driver.connect()).rejects.toThrow(/refused the operate PIN/);
    expect(hub.seen('POST', '/auth/pin')).toHaveLength(2);
    expect(logs.some((message) => /Not trying again/.test(message))).toBe(true);
  });

  it('closes its socket and stays closed', async () => {
    const { hub, driver } = await connected();
    await driver.goTo(DECK_B, 0);

    await driver.close();
    await waitFor(() => hub.sockets === 0, 'the hub to see the socket close');
    await driver.close();

    await sleep(200);
    expect(hub.upgrades).toHaveLength(1);
    expect(hub.sockets).toBe(0);
    await expect(driver.goTo(DECK_B, 1)).rejects.toThrow(/The ordo driver is closed: the slide was not sent/);
    await expect(driver.connect()).rejects.toThrow(/closed/);
    await expect(driver.activeDeck()).rejects.toThrow(/closed/);
    expect(await driver.currentIndex(DECK_B)).toBeNull();
    expect(driver.authority()).toEqual({ authoritative: false, reason: 'the driver is closed' });
    expect(hub.got('live.event')).toHaveLength(1);
  });

  it('stops reconnecting when it is closed while the hub is away', async () => {
    const { hub, driver } = await connected();
    const port = hub.port;
    await hub.stop();
    hubs.splice(hubs.indexOf(hub), 1);
    await waitFor(() => !driver.authority().authoritative, 'the driver to notice');

    await driver.close();
    // A hub comes back on the same port: nobody should call.
    const again = new FakeHub();
    hubs.push(again);
    await again.listenOn(port);
    await sleep(250);
    expect(again.requests).toHaveLength(0);
    expect(again.upgrades).toHaveLength(0);
  });
});
