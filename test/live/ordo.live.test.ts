/**
 * The ordo driver against a real ordo hub.
 *
 * This test moves slides and, for a moment, rearranges a song: point it at a rehearsal hub, never at a
 * service in progress. It runs only when both of these are set:
 *
 *   SEEKER_ORDO_URL   the hub as an operator opens it, for example http://op.localhost:8080
 *   SEEKER_ORDO_PIN   the operate PIN
 *
 * The hub must have a playlist live whose first item is a song of at least two slides, and a screen: the
 * driver sends nothing until an audience screen follows the hub. Open one of the hub's output windows in a
 * browser, or, on a hub with no screens at all, set SEEKER_ORDO_STANDIN_SCREEN=1 and the test plays one (it
 * takes the place of that output's window, so never set it where real screens are in use).
 *
 * The test also plays the person at the desk, through the hub's HTTP bridge (`POST /api/v1/live/events`), and
 * after every one of their moves compares where the driver thinks the service is with what the hub says.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { Deck } from '../../src/core/types.ts';
import {
  isOwnCommand,
  type OrdoChange,
  OrdoNotAuthoritativeError,
  OrdoPresenter,
} from '../../src/presenter/ordo.ts';

const HUB_URL = process.env.SEEKER_ORDO_URL ?? '';
const PIN = process.env.SEEKER_ORDO_PIN ?? '';
const STAND_IN = process.env.SEEKER_ORDO_STANDIN_SCREEN === '1';

type Json = Record<string, unknown>;

interface HubCue {
  index: number;
  itemId: string;
  kind: string;
  sectionId?: string;
  arrangementPos?: number;
  hidden?: boolean;
}

interface HubState {
  seq: number;
  mode: string;
  live?: number;
  armed?: number;
  cues: HubCue[];
  resolved?: { playlist: { items: { id: string; kind: string; sections?: string[] }[] } };
}

/**
 * The person at the desk, played over HTTP with a session of their own. Node cannot look up `op.localhost`,
 * and the hub serves the same API on every name it knows, so this side talks to plain `localhost`.
 */
class Operator {
  #base: string;
  #cookie = '';
  #sent = 0;

  constructor(hubUrl: string) {
    const url = new URL(hubUrl);
    if (url.hostname.endsWith('.localhost')) url.hostname = 'localhost';
    this.#base = url.origin;
  }

  get wsBase(): string {
    return this.#base.replace(/^http/, 'ws');
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.#base}/api/v1${path}`, {
      method,
      headers: {
        'x-ordo': '1',
        ...(this.#cookie ? { cookie: this.#cookie } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const session = response.headers.getSetCookie().find((line) => line.startsWith('ordo_session='));
    if (session) this.#cookie = session.split(';', 1)[0] ?? '';
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
    return (text === '' ? undefined : JSON.parse(text)) as T;
  }

  async signIn(pin: string): Promise<void> {
    const { role } = await this.request<{ role: string }>('POST', '/auth/pin', { pin });
    if (role !== 'operate')
      throw new Error(`SEEKER_ORDO_PIN signed in as "${role}": the operate PIN is needed`);
  }

  async state(): Promise<HubState> {
    return (await this.request<{ state: HubState }>('GET', '/live')).state;
  }

  /** One live event, under an id that is plainly not the driver's. Returns that id. */
  async send(event: Json): Promise<string> {
    this.#sent += 1;
    const id = `desk-${Date.now()}-${this.#sent}`;
    const timeless = ['select', 'item.skip', 'item.arrange', 'item.hideSlides'].includes(event.k as string);
    await this.request('POST', '/live/events', {
      id,
      event: timeless ? event : { ...event, at: Date.now() + 33 },
    });
    return id;
  }
}

/**
 * Where the hub says the service is, in the driver's terms: the playlist item and the slide's place in it.
 */
function placeOf(state: HubState): { deckId: string | null; index: number | null } {
  const cue = state.live === undefined ? undefined : state.cues[state.live];
  if (!cue) return { deckId: null, index: null };
  const slides = state.cues.filter((other) => other.itemId === cue.itemId && other.kind === 'slide');
  return { deckId: cue.itemId, index: cue.kind === 'slide' ? slides.indexOf(cue) : null };
}

/** The hub's number for slide `index` of a playlist item. */
function cueOf(state: HubState, itemId: string, index: number): number | undefined {
  return state.cues.filter((cue) => cue.itemId === itemId && cue.kind === 'slide')[index]?.index;
}

/**
 * A screen for a hub that has none: a socket signed in with an output's own token, which reports once a
 * second, as an output window does, that it follows the hub and which cue the hub's state has live.
 */
async function standInScreen(operator: Operator, version: string): Promise<() => void> {
  type Output = { id: string; name: string; kind: string; token?: string };
  const outputs = await operator.request<Output[]>('GET', '/settings/outputs');
  const output = outputs.find((candidate) => candidate.kind === 'output' && candidate.token);
  if (!output?.token) throw new Error('The hub has no audience output to stand in for');
  const socket = new WebSocket(`${operator.wsBase}/ws?token=${encodeURIComponent(output.token)}`);
  let live: number | undefined;
  const send = (message: Json): void => socket.send(JSON.stringify({ v: 1, ...message }));
  socket.on('message', (data) => {
    const message = JSON.parse(data.toString()) as { t: string; state?: { live?: number } };
    // A window applies each change as it arrives; the stand-in asks for the state instead of reducing it.
    if (message.t === 'live.delta') send({ t: 'live.resync' });
    if (message.t === 'live.state') live = message.state?.live;
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  send({ t: 'hello', role: 'output', outputId: output.id, appVersion: version });
  const report = (): void =>
    send({
      t: 'health',
      health: { presented: 0, missed: 0, longTasks: 0, cache: { ready: 0, total: 0 }, bus: 'hub', live },
    });
  report();
  const timer = setInterval(report, 1000);
  return () => {
    clearInterval(timer);
    socket.close();
  };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(
  check: () => boolean | Promise<boolean>,
  what: () => string,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what()}`);
    await sleep(20);
  }
}

describe.skipIf(HUB_URL === '' || PIN === '')('OrdoPresenter against a real ordo hub', () => {
  let operator: Operator;
  let driver: OrdoPresenter;
  const changes: OrdoChange[] = [];
  let removeScreen: (() => void) | undefined;
  let deck: Deck;

  /** Waits until the driver and the hub agree on where the service is; returns the hub's state. */
  async function agree(after: string): Promise<HubState> {
    let hub = await operator.state();
    let seen = '';
    await waitFor(
      async () => {
        hub = await operator.state();
        const expected = placeOf(hub);
        const active = await driver.activeDeck();
        seen = JSON.stringify({ deckId: active?.ref.id ?? null, index: active?.currentIndex ?? null });
        return seen === JSON.stringify(expected);
      },
      () =>
        `the driver to be where the hub is after ${after}: hub ${JSON.stringify(placeOf(hub))}, driver ${seen}`,
    );
    return hub;
  }

  beforeAll(async () => {
    operator = new Operator(HUB_URL);
    await operator.signIn(PIN);
    driver = new OrdoPresenter({ url: HUB_URL, pin: PIN });
    driver.onChange((change) => changes.push(change));
  });

  afterAll(async () => {
    await driver?.close();
    removeScreen?.();
  });

  it('signs in and reports the version of the hub', async () => {
    const info = await driver.connect();
    expect(info.driver).toBe('ordo');
    expect(info.description).toMatch(/^ordo hub \d+\.\d+\.\d+/);
    const health = await operator.request<{ version: string }>('GET', '/health');
    expect(info.description).toBe(`ordo hub ${health.version}`);
    if (STAND_IN) removeScreen = await standInScreen(operator, health.version);
  });

  it('reads the live item as a deck', async () => {
    let hub = await operator.state();
    expect(hub.mode, 'a playlist must be live on the hub').toBe('live');
    if (hub.live === undefined) {
      // Live, but nothing on screen yet: the person at the desk presses GO for the first slide.
      const id = await operator.send({ k: 'go', cueIndex: hub.armed ?? 0 });
      await waitFor(
        () => changes.length > 0,
        () => 'the driver to notice the first GO',
      );
      expect(changes.at(-1)?.byCommandId).toBe(id);
      expect(isOwnCommand(changes.at(-1)?.byCommandId)).toBe(false);
    }
    hub = await agree('the first GO');
    const read = await driver.activeDeck();
    expect(read, 'something must be live').not.toBeNull();
    deck = read!;

    const place = placeOf(hub);
    expect(deck.ref).toMatchObject({ driver: 'ordo', id: place.deckId });
    expect(deck.currentIndex).toBe(place.index);
    expect(await driver.currentIndex(deck.ref)).toBe(place.index);
    // One deck slide per slide cue of the item, numbered from 0, hidden ones marked.
    const cues = hub.cues.filter((cue) => cue.itemId === place.deckId && cue.kind === 'slide');
    expect(deck.slides.map((slide) => slide.index)).toEqual(cues.map((_cue, at) => at));
    expect(deck.slides.map((slide) => slide.enabled)).toEqual(cues.map((cue) => cue.hidden !== true));
    expect(deck.title).not.toBe('');
    expect(deck.slides.length, 'the live item needs two slides for this test').toBeGreaterThanOrEqual(2);
    for (const slide of deck.slides) expect(slide.text.trim(), `slide ${slide.index} has words`).not.toBe('');
  });

  it('sends nothing until a screen of the hub vouches for it, then goes to slide 1 and back to slide 0', async () => {
    // Right after connecting the screens have not followed the hub for long enough, and that is a refusal.
    if (!driver.authority().authoritative) {
      const early = await driver.goTo(deck.ref, 1).then(
        () => null,
        (error: unknown) => error,
      );
      if (early !== null) expect(early).toBeInstanceOf(OrdoNotAuthoritativeError);
    }
    await waitFor(
      () => driver.authority().authoritative,
      () =>
        `the hub's screens to vouch for it (${driver.authority().reason}). Open an output window of the hub, ` +
        'or set SEEKER_ORDO_STANDIN_SCREEN=1 on a hub that has no screens',
      20_000,
    );

    for (const index of [1, 0]) {
      const before = changes.length;
      const was = await driver.currentIndex(deck.ref);
      await driver.goTo(deck.ref, index);

      // The driver's own copy has moved by the time goTo returns, and the hub agrees.
      expect(await driver.currentIndex(deck.ref)).toBe(index);
      const hub = await operator.state();
      expect(hub.live).toBe(cueOf(hub, deck.ref.id, index));
      expect(placeOf(hub)).toEqual({ deckId: deck.ref.id, index });
      // The change was announced once, under the id the driver gave its command.
      if (was === index) continue;
      expect(changes.slice(before)).toEqual([
        { deck: deck.ref, index, byCommandId: expect.stringMatching(/^seeker:/) },
      ]);
      expect(isOwnCommand(changes.at(-1)?.byCommandId)).toBe(true);
    }
  });

  it('blanks the words, stays on the slide, and brings them back', async () => {
    type Layers = { layers: { slide: { content: unknown }; background: { content: unknown } } };
    const layers = async () => ((await operator.state()) as unknown as Layers).layers;
    const before = await layers();
    expect(before.slide.content).not.toBeNull();
    const noticed = changes.length;

    await driver.blank(deck.ref);
    const blank = await layers();
    expect(blank.slide.content).toBeNull();
    expect(blank.background.content).toEqual(before.background.content);
    expect(await driver.currentIndex(deck.ref)).toBe(0);
    expect(changes.length, 'a blank is not a change of slide').toBe(noticed);

    await driver.goTo(deck.ref, 0);
    expect((await layers()).slide.content).toMatchObject({ kind: 'slide' });
  });

  it('notices the person at the desk moving, and tells their moves from its own', async () => {
    const before = changes.length;
    const id = await operator.send({ k: 'next' });
    const hub = await agree('the operator pressing Next');

    const place = placeOf(hub);
    expect(place).not.toEqual({ deckId: deck.ref.id, index: 0 });
    expect(changes.slice(before)).toMatchObject([
      { deck: { id: place.deckId }, index: place.index, byCommandId: id },
    ]);
    expect(isOwnCommand(id)).toBe(false);
  });

  it('follows the desk event by event, ending each time where the hub itself says the service is', async () => {
    let hub = await operator.state();
    // The same walk every run: a small generator decides each step from the cue list of the moment.
    let seed = 20261224;
    const pick = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return n <= 0 ? 0 : seed % n;
    };
    const moves: ((state: HubState) => Json)[] = [
      () => ({ k: 'next' }),
      () => ({ k: 'next' }),
      () => ({ k: 'prev' }),
      () => ({ k: 'nextItem' }),
      () => ({ k: 'prevItem' }),
      () => ({ k: 'goToSection', sectionIndex: pick(4) }),
      (state) => ({ k: 'select', cueIndex: pick(state.cues.length) }),
      (state) => ({ k: 'go', cueIndex: pick(state.cues.length) }),
      () => ({ k: 'clear', layer: 'slide' }),
    ];
    for (let step = 0; step < 40; step += 1) {
      const event = moves[pick(moves.length)]!(hub);
      await operator.send(event);
      hub = await agree(`step ${step} ${JSON.stringify(event)}`);
    }
    // Back to where this test began, for the tests that follow.
    await operator.send({ k: 'go', cueIndex: cueOf(hub, deck.ref.id, 0) ?? 0 });
    await agree('going back to the first slide');
  });

  it('finds a slide again after the desk rearranged an item in front of it', async () => {
    let hub = await operator.state();
    const songs = (hub.resolved?.playlist.items ?? []).filter(
      (item) => item.kind === 'presentation' && cueOf(hub, item.id, 0) !== undefined,
    );
    const early = songs[0];
    const late = songs.find((item) => cueOf(hub, item.id, 1) !== undefined && item !== early);
    if (!early || !late) {
      console.warn('ordo live test: the playlist has no two songs, so the rearrangement check was skipped');
      return;
    }
    await operator.send({ k: 'go', cueIndex: cueOf(hub, late.id, 0)! });
    hub = await agree('going to the later song');
    const lateDeck = (await driver.activeDeck())!;
    expect(lateDeck.ref.id).toBe(late.id);
    const numberBefore = cueOf(hub, late.id, 1)!;

    // The desk has the earlier song sing its last section once more: a cue appears in front of the live deck.
    const order: string[] = [];
    for (const cue of hub.cues) {
      if (cue.itemId === early.id && cue.sectionId !== undefined)
        order[cue.arrangementPos ?? 0] = cue.sectionId;
    }
    await operator.send({ k: 'item.arrange', itemId: early.id, sections: [...order, order.at(-1)!] });
    hub = await agree('the rearrangement');
    try {
      const numberAfter = cueOf(hub, late.id, 1)!;
      expect(numberAfter, 'the hub renumbered the same slide').toBeGreaterThan(numberBefore);
      // Same deck, same slide, another number on the hub: the driver still reports it and still reaches it.
      expect(await driver.currentIndex(lateDeck.ref)).toBe(0);
      await waitFor(
        () => driver.authority().authoritative,
        () => `the screens to catch up (${driver.authority().reason})`,
        20_000,
      );
      await driver.goTo(lateDeck.ref, 1);
      hub = await operator.state();
      expect(hub.live).toBe(numberAfter);
      expect(placeOf(hub)).toEqual({ deckId: late.id, index: 1 });
    } finally {
      // Put the song back as it was. It is off air, which is the only time ordo lets it be rearranged.
      await operator.send({ k: 'item.arrange', itemId: early.id, sections: early.sections ?? null });
      await agree('undoing the rearrangement');
    }
  });

  it('closes and refuses to send afterwards', async () => {
    await driver.close();
    await expect(driver.goTo(deck.ref, 0)).rejects.toThrow(/closed/);
    expect(await driver.currentIndex(deck.ref)).toBeNull();
    // The hub is still there for everyone else.
    expect((await operator.state()).mode).toBe('live');
  });
});
