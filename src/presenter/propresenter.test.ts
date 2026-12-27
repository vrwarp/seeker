import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeckRef } from '../core/types.ts';
import {
  DEFAULT_PROPRESENTER_PORT,
  JsonObjectSplitter,
  ProPresenterPresenter,
  type SlideIndexChange,
  watchSlideIndex,
} from './propresenter.ts';

// ---------------------------------------------------------------------------------------------------------
// A fake ProPresenter, serving the response shapes quoted in propresenter-api.md
// ---------------------------------------------------------------------------------------------------------

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

/** Stands in for ProPresenter's Network API: answers what a test scripts, and 404 for every other path. */
class FakeProPresenter {
  /** Every request received, as "GET /path?query", in order. */
  readonly requests: string[] = [];
  /** The `Connection` header of every request received, in order. */
  readonly connectionHeaders: (string | undefined)[] = [];
  /** How many TCP connections were opened to carry them. */
  connectionsOpened = 0;
  #routes = new Map<string, Handler>();
  #server: Server;

  constructor() {
    this.#server = createServer((request, response) => {
      const route = `${request.method} ${request.url}`;
      this.requests.push(route);
      this.connectionHeaders.push(request.headers.connection);
      const handler = this.#routes.get(route);
      if (handler) handler(request, response);
      else response.writeHead(404).end();
    });
    this.#server.on('connection', () => {
      this.connectionsOpened += 1;
    });
  }

  listen(): Promise<void> {
    return new Promise((resolve) => this.#server.listen(0, '127.0.0.1', resolve));
  }

  get port(): number {
    return (this.#server.address() as AddressInfo).port;
  }

  route(route: string, handler: Handler): void {
    this.#routes.set(route, handler);
  }

  json(route: string, body: unknown, status = 200): void {
    this.route(route, (_request, response) => {
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
  }

  /** Accepts the request and never answers. Resolves with the request once it has arrived. */
  hang(route: string): Promise<IncomingMessage> {
    return new Promise((resolve) => this.route(route, (request) => resolve(request)));
  }

  close(): Promise<void> {
    this.#server.closeAllConnections();
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }
}

/** A localhost port with nothing listening on it. */
async function closedPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Retries an assertion until it holds. Generous, so a slow machine does not turn waiting into a failure. */
const eventually = (assertion: () => void): Promise<void> =>
  vi.waitFor(assertion, { timeout: 5000, interval: 10 });

const SONG_UUID = '942C3FC3-C4B2-44F7-A55D-4CC913BB8A5D';
const SERMON_UUID = '3C39C433-5C18-4F51-B357-55BB870227C4';
const SONG: DeckRef = { driver: 'propresenter', id: SONG_UUID, name: 'Amazing Grace' };

const VERSION_ROUTE = 'GET /version';
const ACTIVE_ROUTE = 'GET /v1/presentation/active';
const SLIDE_INDEX_ROUTE = 'GET /v1/presentation/slide_index';
const STREAM_ROUTE = 'GET /v1/presentation/slide_index?chunked=true';
const STATUS_SLIDE_ROUTE = 'GET /v1/status/slide';
const triggerRoute = (uuid: string, index: number): string => `GET /v1/presentation/${uuid}/${index}/trigger`;

const VERSION = {
  name: 'Main sanctuary Pro7 machine',
  platform: 'win',
  os_version: '10.0.19043',
  host_description: 'ProPresenter 7.8.1',
  api_version: 'v1',
};

const color = { red: 0, green: 0.54, blue: 0.87, alpha: 1 };
const size = { width: 1920, height: 1080 };

function slide(text: string, patch: Record<string, unknown> = {}): Record<string, unknown> {
  return { enabled: true, notes: '', text, label: '', color, size, ...patch };
}

/** Two groups, one slide with notes (the second) and one disabled slide (the third of four). */
const ACTIVE_PRESENTATION = {
  presentation: {
    id: { uuid: SONG_UUID, name: 'Amazing Grace', index: 2 },
    groups: [
      {
        name: 'Verse 1',
        color,
        slides: [
          slide('Amazing Grace\nHow sweet the sound'),
          slide('That saved a wretch like me', { notes: 'Start quiet, leave open.' }),
        ],
      },
      {
        name: 'Chorus',
        color,
        slides: [
          slide('(instrumental)', { enabled: false, label: 'Acoustic' }),
          slide('Through many dangers\ntoils and snares'),
        ],
      },
    ],
    has_timeline: false,
    presentation_path: '/Users/someuser/Documents/ProPresenter/Libraries/Default/Amazing Grace.pro',
    destination: 'presentation',
    has_timeline_items: false,
  },
};

function onScreen(index: number, uuid = SONG_UUID, name = 'Amazing Grace'): Record<string, unknown> {
  return { presentation_index: { index, presentation_id: { uuid, name, index: 2 } } };
}

const NOTHING_ON_SCREEN = { presentation_index: null };

let fake: FakeProPresenter;

beforeEach(async () => {
  fake = new FakeProPresenter();
  await fake.listen();
});

afterEach(async () => {
  await fake.close();
});

// ---------------------------------------------------------------------------------------------------------
// The presenter
// ---------------------------------------------------------------------------------------------------------

describe('ProPresenterPresenter.connect', () => {
  it('reads the version endpoint, names the product and the machine, and asks for nothing else', async () => {
    fake.json(VERSION_ROUTE, VERSION);
    const presenter = new ProPresenterPresenter({ port: fake.port });

    expect(presenter.driver).toBe('propresenter');
    await expect(presenter.connect()).resolves.toEqual({
      driver: 'propresenter',
      description: 'ProPresenter 7.8.1 on Main sanctuary Pro7 machine',
    });
    // Connecting must not change what is on screen: the version read is the only request.
    expect(fake.requests).toEqual([VERSION_ROUTE]);
  });

  it('defaults to http on 127.0.0.1 and the port of the published specification', async () => {
    const asked: string[] = [];
    const answer = (async (input: Parameters<typeof fetch>[0]) => {
      asked.push(String(input));
      return new Response(JSON.stringify(VERSION));
    }) as typeof fetch;

    await new ProPresenterPresenter({ fetch: answer }).connect();
    await new ProPresenterPresenter({ fetch: answer, host: '::1', port: 1025, protocol: 'https' }).connect();

    expect(DEFAULT_PROPRESENTER_PORT).toBe(50001);
    expect(asked).toEqual(['http://127.0.0.1:50001/version', 'https://[::1]:1025/version']);
  });

  it('explains how to enable the Network API when nothing listens on the port', async () => {
    const port = await closedPort();
    const presenter = new ProPresenterPresenter({ port });

    await expect(presenter.connect()).rejects.toThrow(
      new RegExp(
        `^ProPresenter is not reachable at http://127\\.0\\.0\\.1:${port}: enable the Network API in ` +
          'ProPresenter > Settings > Network \\(.*ECONNREFUSED.*\\)$',
      ),
    );
  });

  it('gives the same explanation when ProPresenter does not answer in time', async () => {
    void fake.hang(VERSION_ROUTE);
    const presenter = new ProPresenterPresenter({ port: fake.port, timeoutMs: 100 });

    await expect(presenter.connect()).rejects.toThrow(
      `ProPresenter is not reachable at http://127.0.0.1:${fake.port}: enable the Network API in ` +
        'ProPresenter > Settings > Network (no answer within 100 ms)',
    );
  });

  it('says so when the port answers, but not as ProPresenter does', async () => {
    const presenter = new ProPresenterPresenter({ port: fake.port });

    // No /version at all. The specification gives 404 two meanings: Network not enabled, or path not found.
    await expect(presenter.connect()).rejects.toThrow(
      'ProPresenter answered 404 Not Found to GET /version (the Network API is off in ' +
        'ProPresenter > Settings > Network, or another program uses this port)',
    );

    fake.json(VERSION_ROUTE, { hello: 'world' });
    await expect(presenter.connect()).rejects.toThrow(/not with ProPresenter's version details/);

    fake.route(VERSION_ROUTE, (_request, response) => response.end('<html>router login</html>'));
    await expect(presenter.connect()).rejects.toThrow(
      'ProPresenter answered GET /version with a body that is not JSON: <html>router login</html>',
    );
  });
});

describe('ProPresenterPresenter.activeDeck', () => {
  it('flattens the groups into slides numbered across the presentation, disabled ones included', async () => {
    fake.json(ACTIVE_ROUTE, ACTIVE_PRESENTATION);
    fake.json(SLIDE_INDEX_ROUTE, onScreen(3));
    const presenter = new ProPresenterPresenter({ port: fake.port });

    await expect(presenter.activeDeck()).resolves.toEqual({
      ref: { driver: 'propresenter', id: SONG_UUID, name: 'Amazing Grace' },
      title: 'Amazing Grace',
      slides: [
        { index: 0, label: 'Verse 1', text: 'Amazing Grace\nHow sweet the sound', enabled: true },
        {
          index: 1,
          label: 'Verse 1',
          text: 'That saved a wretch like me',
          enabled: true,
          notes: 'Start quiet, leave open.',
        },
        { index: 2, label: 'Chorus', text: '(instrumental)', enabled: false },
        { index: 3, label: 'Chorus', text: 'Through many dangers\ntoils and snares', enabled: true },
      ],
      currentIndex: 3,
    });
    expect([...fake.requests].sort()).toEqual([ACTIVE_ROUTE, SLIDE_INDEX_ROUTE]);
  });

  it('gives each slide the index the trigger endpoint takes for it', async () => {
    fake.json(ACTIVE_ROUTE, ACTIVE_PRESENTATION);
    fake.json(SLIDE_INDEX_ROUTE, NOTHING_ON_SCREEN);
    fake.route(triggerRoute(SONG_UUID, 3), (_request, response) => response.writeHead(204).end());
    const presenter = new ProPresenterPresenter({ port: fake.port });

    const deck = await presenter.activeDeck();
    const lastSlide = deck?.slides.find((candidate) => candidate.text.startsWith('Through many dangers'));
    // The disabled slide before it still takes an index, so the last of the four slides is number 3.
    await presenter.goTo(deck!.ref, lastSlide!.index);

    expect(fake.requests.at(-1)).toBe(`GET /v1/presentation/${SONG_UUID}/3/trigger`);
  });

  it('matches the slide on screen to the presentation whatever the case of the UUID', async () => {
    fake.json(ACTIVE_ROUTE, ACTIVE_PRESENTATION);
    fake.json(SLIDE_INDEX_ROUTE, onScreen(1, SONG_UUID.toLowerCase()));
    const presenter = new ProPresenterPresenter({ port: fake.port });

    expect((await presenter.activeDeck())?.currentIndex).toBe(1);
  });

  it('leaves currentIndex null when the slide on screen is unknown or in another presentation', async () => {
    fake.json(ACTIVE_ROUTE, ACTIVE_PRESENTATION);
    const presenter = new ProPresenterPresenter({ port: fake.port });

    fake.json(SLIDE_INDEX_ROUTE, onScreen(1, SERMON_UUID, 'Sermon'));
    expect((await presenter.activeDeck())?.currentIndex).toBeNull();

    fake.json(SLIDE_INDEX_ROUTE, NOTHING_ON_SCREEN);
    expect((await presenter.activeDeck())?.currentIndex).toBeNull();

    // The slide index failing must not cost the caller the deck itself.
    fake.json(SLIDE_INDEX_ROUTE, { error: 'boom' }, 500);
    const deck = await presenter.activeDeck();
    expect(deck?.currentIndex).toBeNull();
    expect(deck?.slides).toHaveLength(4);
  });

  it('returns null when no presentation is active', async () => {
    fake.json(SLIDE_INDEX_ROUTE, NOTHING_ON_SCREEN);
    const presenter = new ProPresenterPresenter({ port: fake.port });

    fake.json(ACTIVE_ROUTE, { presentation: null });
    await expect(presenter.activeDeck()).resolves.toBeNull();

    fake.json(ACTIVE_ROUTE, {});
    await expect(presenter.activeDeck()).resolves.toBeNull();

    fake.route(ACTIVE_ROUTE, (_request, response) => response.writeHead(204).end());
    await expect(presenter.activeDeck()).resolves.toBeNull();
  });

  it('keeps the numbering whole when a presentation leaves parts out', async () => {
    fake.json(SLIDE_INDEX_ROUTE, NOTHING_ON_SCREEN);
    fake.json(ACTIVE_ROUTE, {
      presentation: {
        id: { uuid: SERMON_UUID },
        name: 'Sermon',
        groups: [
          { name: '', color, slides: [{ text: 'Title' }, null] },
          { name: 'Point 1', color },
          { name: 'Point 2', color, slides: [{ text: 'Grace', enabled: true, notes: '  ' }] },
        ],
      },
    });
    const presenter = new ProPresenterPresenter({ port: fake.port });

    await expect(presenter.activeDeck()).resolves.toEqual({
      // The specification lists a top-level `name` as required although it only describes `id.name`.
      ref: { driver: 'propresenter', id: SERMON_UUID, name: 'Sermon' },
      title: 'Sermon',
      slides: [
        { index: 0, label: '', text: 'Title', enabled: true },
        // An entry that cannot be read still takes its index, or every later slide would shift.
        { index: 1, label: '', text: '', enabled: true },
        { index: 2, label: 'Point 2', text: 'Grace', enabled: true },
      ],
      currentIndex: null,
    });
  });

  it('throws with the status, or with what is wrong with the answer, when it cannot read one', async () => {
    fake.json(SLIDE_INDEX_ROUTE, onScreen(0));
    const presenter = new ProPresenterPresenter({ port: fake.port });

    fake.json(ACTIVE_ROUTE, { error: 'boom' }, 500);
    await expect(presenter.activeDeck()).rejects.toThrow(
      'ProPresenter answered 500 Internal Server Error to GET /v1/presentation/active: {"error":"boom"}',
    );

    fake.route(ACTIVE_ROUTE, (_request, response) => response.end('not json'));
    await expect(presenter.activeDeck()).rejects.toThrow(/with a body that is not JSON: not json/);

    fake.json(ACTIVE_ROUTE, { presentation: { id: { name: 'No UUID' }, groups: [] } });
    await expect(presenter.activeDeck()).rejects.toThrow(/has no UUID/);
  });
});

describe('ProPresenterPresenter.currentIndex', () => {
  it('returns the slide on screen when it belongs to the deck asked about', async () => {
    fake.json(SLIDE_INDEX_ROUTE, onScreen(2));
    const presenter = new ProPresenterPresenter({ port: fake.port });

    await expect(presenter.currentIndex(SONG)).resolves.toBe(2);
    await expect(presenter.currentIndex({ ...SONG, id: SONG_UUID.toLowerCase() })).resolves.toBe(2);
    expect(fake.requests).toEqual([SLIDE_INDEX_ROUTE, SLIDE_INDEX_ROUTE]);
  });

  it('returns null when another presentation is on screen, or none', async () => {
    const presenter = new ProPresenterPresenter({ port: fake.port });

    fake.json(SLIDE_INDEX_ROUTE, onScreen(2, SERMON_UUID, 'Sermon'));
    await expect(presenter.currentIndex(SONG)).resolves.toBeNull();

    fake.json(SLIDE_INDEX_ROUTE, NOTHING_ON_SCREEN);
    await expect(presenter.currentIndex(SONG)).resolves.toBeNull();
  });

  it('returns null instead of throwing when the read fails, because callers poll it', async () => {
    const presenter = new ProPresenterPresenter({ port: fake.port, timeoutMs: 100 });

    fake.json(SLIDE_INDEX_ROUTE, { error: 'boom' }, 500);
    await expect(presenter.currentIndex(SONG)).resolves.toBeNull();

    fake.route(SLIDE_INDEX_ROUTE, (_request, response) => response.end('not json'));
    await expect(presenter.currentIndex(SONG)).resolves.toBeNull();

    fake.json(SLIDE_INDEX_ROUTE, {
      presentation_index: { index: 'two', presentation_id: { uuid: SONG_UUID } },
    });
    await expect(presenter.currentIndex(SONG)).resolves.toBeNull();

    void fake.hang(SLIDE_INDEX_ROUTE);
    await expect(presenter.currentIndex(SONG)).resolves.toBeNull();

    const unreachable = new ProPresenterPresenter({ port: await closedPort() });
    await expect(unreachable.currentIndex(SONG)).resolves.toBeNull();
  });

  it('does not ask ProPresenter about a deck of another presenter', async () => {
    const presenter = new ProPresenterPresenter({ port: fake.port });

    await expect(presenter.currentIndex({ driver: 'ordo', id: SONG_UUID })).resolves.toBeNull();
    expect(fake.requests).toEqual([]);
  });
});

describe('ProPresenterPresenter.screenText', () => {
  // The response of the published document, example values and all.
  const STATUS_SLIDE = {
    current: {
      text: 'Amazing Grace, how sweet the sound\nThat saved a wretch like me.',
      notes: 'Start quiet, leave open',
      uuid: '1C43092A-B254-45F0-8F8A-9A8FEE26F4DE',
    },
    next: {
      text: "I once was lost, but now I'm found\nWas blind, but now I see.",
      notes: 'Build from last chord',
      uuid: '242BAEBB-FAC5-4B7B-A19D-F4C09A66D711',
    },
  };

  it('returns the text of the current slide from GET /v1/status/slide, never the next one', async () => {
    fake.json(STATUS_SLIDE_ROUTE, STATUS_SLIDE);
    const presenter = new ProPresenterPresenter({ port: fake.port });

    await expect(presenter.screenText()).resolves.toBe(
      'Amazing Grace, how sweet the sound\nThat saved a wretch like me.',
    );
    expect(fake.requests).toEqual([STATUS_SLIDE_ROUTE]);
  });

  it('returns null when no words are reported', async () => {
    const presenter = new ProPresenterPresenter({ port: fake.port });

    for (const body of [
      { current: { text: '', notes: '', uuid: '' }, next: STATUS_SLIDE.next },
      { current: { text: '  \n', notes: 'a note is not what is on screen', uuid: 'x' } },
      { current: null, next: STATUS_SLIDE.next },
      { next: STATUS_SLIDE.next },
      { current: { text: 42 } },
      {},
      null,
    ]) {
      fake.json(STATUS_SLIDE_ROUTE, body);
      await expect(presenter.screenText()).resolves.toBeNull();
    }
  });

  it('returns null instead of throwing when the read fails, because it only ever informs a check', async () => {
    const presenter = new ProPresenterPresenter({ port: fake.port, timeoutMs: 100 });

    await expect(presenter.screenText()).resolves.toBeNull(); // 404: an older ProPresenter without the endpoint

    fake.json(STATUS_SLIDE_ROUTE, { error: 'boom' }, 500);
    await expect(presenter.screenText()).resolves.toBeNull();

    fake.route(STATUS_SLIDE_ROUTE, (_request, response) => response.end('not json'));
    await expect(presenter.screenText()).resolves.toBeNull();

    void fake.hang(STATUS_SLIDE_ROUTE);
    await expect(presenter.screenText()).resolves.toBeNull();

    const unreachable = new ProPresenterPresenter({ port: await closedPort() });
    await expect(unreachable.screenText()).resolves.toBeNull();
  });

  it('sends nothing once the driver is closed', async () => {
    fake.json(STATUS_SLIDE_ROUTE, STATUS_SLIDE);
    const presenter = new ProPresenterPresenter({ port: fake.port });

    await presenter.close();
    await expect(presenter.screenText()).resolves.toBeNull();
    expect(fake.requests).toEqual([]);
  });
});

describe('ProPresenterPresenter.goTo', () => {
  it('sends GET /v1/presentation/{uuid}/{index}/trigger and accepts the documented 204', async () => {
    fake.route(triggerRoute(SONG_UUID, 3), (_request, response) => response.writeHead(204).end());
    const presenter = new ProPresenterPresenter({ port: fake.port });

    await expect(presenter.goTo(SONG, 3)).resolves.toBeUndefined();
    expect(fake.requests).toEqual([`GET /v1/presentation/${SONG_UUID}/3/trigger`]);
  });

  it('is absolute, so sending it twice asks for the same slide twice', async () => {
    fake.route(triggerRoute(SONG_UUID, 0), (_request, response) => response.writeHead(204).end());
    const presenter = new ProPresenterPresenter({ port: fake.port });

    await presenter.goTo(SONG, 0);
    await presenter.goTo(SONG, 0);

    expect(fake.requests).toEqual([triggerRoute(SONG_UUID, 0), triggerRoute(SONG_UUID, 0)]);
  });

  it('surfaces a 404 and a 500 as errors that name the status and the request', async () => {
    const presenter = new ProPresenterPresenter({ port: fake.port });

    // No such route in the fake: the documented answer for an unknown presentation or path.
    await expect(presenter.goTo(SONG, 99)).rejects.toThrow(
      `ProPresenter answered 404 Not Found to GET /v1/presentation/${SONG_UUID}/99/trigger ` +
        '(no such presentation or slide index, or the Network API is off)',
    );

    fake.json(triggerRoute(SONG_UUID, 1), { error: 'renderer crashed' }, 500);
    await expect(presenter.goTo(SONG, 1)).rejects.toThrow(
      `ProPresenter answered 500 Internal Server Error to GET /v1/presentation/${SONG_UUID}/1/trigger: ` +
        '{"error":"renderer crashed"}',
    );
  });

  it('refuses a slide number or a deck it cannot trigger, without calling ProPresenter', async () => {
    const presenter = new ProPresenterPresenter({ port: fake.port });

    await expect(presenter.goTo(SONG, -1)).rejects.toThrow(RangeError);
    await expect(presenter.goTo(SONG, 1.5)).rejects.toThrow(RangeError);
    await expect(presenter.goTo(SONG, Number.NaN)).rejects.toThrow(RangeError);
    await expect(presenter.goTo({ driver: 'ordo', id: 'item-4' }, 0)).rejects.toThrow(/"ordo" deck/);
    await expect(presenter.goTo({ driver: 'propresenter', id: ' ' }, 0)).rejects.toThrow(
      /without a presentation UUID/,
    );
    expect(fake.requests).toEqual([]);
  });

  it('reports a ProPresenter that has gone away', async () => {
    const port = await closedPort();
    const presenter = new ProPresenterPresenter({ port });

    await expect(presenter.goTo(SONG, 1)).rejects.toThrow(
      new RegExp(
        `^ProPresenter is not reachable at http://127\\.0\\.0\\.1:${port} ` +
          '\\(GET .*/1/trigger: .*ECONNREFUSED',
      ),
    );
  });
});

describe('ProPresenterPresenter.blank', () => {
  const CLEAR = 'GET /v1/clear/layer/slide';
  const cleared = () => fake.route(CLEAR, (_request, response) => response.writeHead(204).end());

  it('clears the slide layer and no other', async () => {
    fake.json('GET /v1/presentation/slide_index', {
      presentation_index: { index: 1, presentation_id: { uuid: SONG_UUID, name: 'Song', index: 0 } },
    });
    cleared();
    await new ProPresenterPresenter({ port: fake.port }).blank(SONG);
    expect(fake.requests).toEqual(['GET /v1/presentation/slide_index', CLEAR]);
  });

  it('clears when ProPresenter does not say what is up, but never another presentation', async () => {
    cleared();
    await new ProPresenterPresenter({ port: fake.port }).blank(SONG);
    expect(fake.requests).toContain(CLEAR);

    fake.requests.length = 0;
    fake.json('GET /v1/presentation/slide_index', {
      presentation_index: { index: 0, presentation_id: { uuid: 'another', name: 'Other', index: 0 } },
    });
    await expect(new ProPresenterPresenter({ port: fake.port }).blank(SONG)).rejects.toThrow(
      'Another presentation',
    );
    expect(fake.requests).not.toContain(CLEAR);
  });

  it('reports a clear that ProPresenter refuses', async () => {
    await expect(new ProPresenterPresenter({ port: fake.port }).blank(SONG)).rejects.toThrow('404');
  });
});

describe('ProPresenterPresenter connections', () => {
  it('uses a connection of its own for every request, so none can go stale between two of them', async () => {
    fake.json(VERSION_ROUTE, VERSION);
    fake.json(ACTIVE_ROUTE, ACTIVE_PRESENTATION);
    fake.json(SLIDE_INDEX_ROUTE, onScreen(0));
    fake.route(triggerRoute(SONG_UUID, 1), (_request, response) => response.writeHead(204).end());
    fake.route(STREAM_ROUTE, (_request, response) => response.end(JSON.stringify(onScreen(1))));
    const presenter = new ProPresenterPresenter({ port: fake.port });

    await presenter.connect();
    await presenter.activeDeck();
    await presenter.currentIndex(SONG);
    await presenter.goTo(SONG, 1);
    await presenter.goTo(SONG, 1);
    const stop = new AbortController();
    await watchSlideIndex({ port: fake.port }, () => stop.abort(), stop.signal);

    expect(fake.requests).toHaveLength(7);
    expect(fake.connectionHeaders).toEqual(Array(7).fill('close'));
    expect(fake.connectionsOpened).toBe(7);
  });
});

describe('ProPresenterPresenter timeouts', () => {
  it('gives up on a trigger that gets no answer', async () => {
    void fake.hang(triggerRoute(SONG_UUID, 1));
    const presenter = new ProPresenterPresenter({ port: fake.port, timeoutMs: 100 });

    const started = performance.now();
    await expect(presenter.goTo(SONG, 1)).rejects.toThrow(
      `ProPresenter did not answer GET /v1/presentation/${SONG_UUID}/1/trigger within 100 ms ` +
        `(http://127.0.0.1:${fake.port})`,
    );
    const waited = performance.now() - started;
    expect(waited).toBeGreaterThanOrEqual(90);
    expect(waited).toBeLessThan(2000);
  });

  it('gives up on an answer whose body never finishes', async () => {
    fake.route(ACTIVE_ROUTE, (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"presentation":');
    });
    fake.json(SLIDE_INDEX_ROUTE, onScreen(0));
    const presenter = new ProPresenterPresenter({ port: fake.port, timeoutMs: 100 });

    await expect(presenter.activeDeck()).rejects.toThrow(
      /did not answer GET \/v1\/presentation\/active within 100 ms/,
    );
  });
});

describe('ProPresenterPresenter.close', () => {
  it('aborts a request that is still in flight', async () => {
    const arrived = fake.hang(triggerRoute(SONG_UUID, 1));
    const presenter = new ProPresenterPresenter({ port: fake.port, timeoutMs: 60_000 });

    const outcome = presenter.goTo(SONG, 1).then(
      () => 'resolved',
      (error: unknown) => error,
    );
    const request = await arrived;
    const hungUp = new Promise<void>((resolve) => request.socket.once('close', () => resolve()));
    await presenter.close();

    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      `ProPresenter driver was closed before GET /v1/presentation/${SONG_UUID}/1/trigger finished`,
    );
    // Not only the promise: the connection itself was dropped.
    await hungUp;
  });

  it('sends nothing afterwards, so a late proposal cannot move a slide', async () => {
    fake.route(triggerRoute(SONG_UUID, 1), (_request, response) => response.writeHead(204).end());
    fake.json(SLIDE_INDEX_ROUTE, onScreen(1));
    const presenter = new ProPresenterPresenter({ port: fake.port });

    await presenter.close();
    await presenter.close();

    await expect(presenter.goTo(SONG, 1)).rejects.toThrow(
      `ProPresenter driver is closed: GET /v1/presentation/${SONG_UUID}/1/trigger was not sent`,
    );
    await expect(presenter.connect()).rejects.toThrow(/driver is closed/);
    await expect(presenter.activeDeck()).rejects.toThrow(/driver is closed/);
    await expect(presenter.currentIndex(SONG)).resolves.toBeNull();
    expect(fake.requests).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------
// The chunked stream
// ---------------------------------------------------------------------------------------------------------

describe('JsonObjectSplitter', () => {
  const first =
    '{"presentation_index":{"index":0,"presentation_id":{"uuid":"A","name":"Señor, ten piedad 🙏"}}}';
  const second = '{"presentation_index":null}';
  // Inside the text: braces, an escaped quote followed by braces, and a backslash right before the end.
  const third = '{"text":"a } and a { then \\"}{ and a path C:\\\\","deep":{"list":[{"x":"}"}]}}';
  const stream = `${[first, second, third].join('\r\n\r\n')}\r\n\r\n`;
  const bytes = new TextEncoder().encode(stream);

  it('returns nothing until an object is complete, then the whole object', () => {
    const splitter = new JsonObjectSplitter();

    expect(splitter.push('{"presentation_index":{"index":7,')).toEqual([]);
    expect(splitter.push('"presentation_id":{"uuid":"A"}')).toEqual([]);
    expect(splitter.push('}}\r\n\r\n')).toEqual([
      '{"presentation_index":{"index":7,"presentation_id":{"uuid":"A"}}}',
    ]);
  });

  it('finds several objects in one piece, with or without anything between them', () => {
    expect(new JsonObjectSplitter().push(stream)).toEqual([first, second, third]);
    expect(new JsonObjectSplitter().push(first + second + third)).toEqual([first, second, third]);
    expect(new JsonObjectSplitter().push(`event: slide\ndata: ${second}\n\n } \n${first}`)).toEqual([
      second,
      first,
    ]);
  });

  it('is not fooled by braces, quotes and backslashes inside strings', () => {
    const found = new JsonObjectSplitter().push(third + second);

    expect(found).toEqual([third, second]);
    expect(JSON.parse(found[0]!)).toEqual({
      text: 'a } and a { then "}{ and a path C:\\',
      deep: { list: [{ x: '}' }] },
    });
  });

  it('rebuilds the objects when the stream arrives one byte at a time', () => {
    const splitter = new JsonObjectSplitter();
    const found: string[] = [];
    // One byte at a time also cuts every multi-byte character (ñ, the emoji) in the middle.
    for (const byte of bytes) found.push(...splitter.push(Uint8Array.of(byte)));

    expect(found).toEqual([first, second, third]);
  });

  it('gives the same objects wherever the stream is cut in two', () => {
    for (let cut = 0; cut <= bytes.length; cut += 1) {
      const splitter = new JsonObjectSplitter();
      const found = [...splitter.push(bytes.subarray(0, cut)), ...splitter.push(bytes.subarray(cut))];
      expect(found, `cut after byte ${cut}`).toEqual([first, second, third]);
    }
  });

  it('gives up on an object that never ends, then starts afresh', () => {
    const splitter = new JsonObjectSplitter(16);

    expect(() => splitter.push(`{"text":"${'a'.repeat(32)}`)).toThrow(/larger than 16 characters/);
    expect(splitter.push('{"ok":true}')).toEqual(['{"ok":true}']);
  });
});

describe('watchSlideIndex', () => {
  const song = (index: number): SlideIndexChange => ({ presentationId: SONG_UUID, index });

  /** Runs a watch for as long as `body` takes, then stops it and waits for it to finish. */
  async function watching(
    options: Parameters<typeof watchSlideIndex>[0],
    body: (changes: SlideIndexChange[], errors: string[]) => Promise<void>,
  ): Promise<void> {
    const changes: SlideIndexChange[] = [];
    const errors: string[] = [];
    const stop = new AbortController();
    const finished = watchSlideIndex(
      { onError: (error) => errors.push(error.message), ...options },
      (change) => changes.push(change),
      stop.signal,
    );
    try {
      await body(changes, errors);
    } finally {
      stop.abort();
      await finished;
    }
  }

  it('asks for the chunked stream and reports each change, however the bytes are cut', async () => {
    const updates = [
      onScreen(0),
      onScreen(1),
      onScreen(1),
      NOTHING_ON_SCREEN,
      onScreen(4, SERMON_UUID, 'Sermon'),
    ];
    const wire = updates.map((update) => `${JSON.stringify(update)}\r\n\r\n`).join('');
    fake.route(STREAM_ROUTE, async (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      // The first object is spread over three writes; the last write carries several objects at once.
      for (const [from, to] of [
        [0, 20],
        [20, 70],
        [70, 180],
        [180, 250],
        [250, wire.length],
      ] as const) {
        response.write(wire.slice(from, to));
        await delay(5);
      }
    });

    await watching({ port: fake.port }, async (changes, errors) => {
      await eventually(() => expect(changes).toHaveLength(4));
      // The repeated report of slide 1 is not a change; "nothing on screen" is.
      expect(changes).toEqual([
        song(0),
        song(1),
        { presentationId: null, index: null },
        { presentationId: SERMON_UUID, index: 4 },
      ]);
      expect(errors).toEqual([]);
      expect(fake.requests).toEqual([STREAM_ROUTE]);
    });
  });

  it('hangs up when it is told to stop', async () => {
    const arrived = new Promise<IncomingMessage>((resolve) => {
      fake.route(STREAM_ROUTE, (request, response) => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.write(JSON.stringify(onScreen(0)));
        resolve(request);
      });
    });
    let hungUp: Promise<void> | undefined;

    await watching({ port: fake.port }, async (changes) => {
      const request = await arrived;
      hungUp = new Promise((resolve) => request.socket.once('close', () => resolve()));
      await eventually(() => expect(changes).toEqual([song(0)]));
    });

    expect(hungUp).toBeDefined();
    await hungUp;
    expect(fake.requests).toEqual([STREAM_ROUTE]);
  });

  it('never connects when it is stopped before it starts', async () => {
    const stop = new AbortController();
    stop.abort();

    await watchSlideIndex({ port: fake.port }, () => expect.unreachable('nothing to report'), stop.signal);

    expect(fake.requests).toEqual([]);
  });

  it('reconnects after the stream drops, and reports only what changed meanwhile', async () => {
    let connections = 0;
    fake.route(STREAM_ROUTE, (_request, response) => {
      connections += 1;
      response.writeHead(200, { 'content-type': 'application/json' });
      if (connections === 1) {
        response.end(JSON.stringify(onScreen(0)));
      } else {
        // The new stream repeats the slide already reported, then moves on.
        response.write(JSON.stringify(onScreen(0)) + JSON.stringify(onScreen(2)));
      }
    });

    await watching({ port: fake.port, reconnectMinMs: 10, reconnectMaxMs: 40 }, async (changes, errors) => {
      await eventually(() => expect(changes).toEqual([song(0), song(2)]));
      expect(connections).toBe(2);
      expect(errors).toEqual([expect.stringMatching(/^ProPresenter closed the slide-index stream/)]);
    });
  });

  it('keeps trying while ProPresenter refuses the stream or is not there', async () => {
    let connections = 0;
    fake.route(STREAM_ROUTE, (_request, response) => {
      connections += 1;
      if (connections === 1) response.writeHead(503).end('busy');
      else response.writeHead(200, { 'content-type': 'application/json' }).write(JSON.stringify(onScreen(5)));
    });
    const quick = { reconnectMinMs: 10, reconnectMaxMs: 40 };

    await watching({ port: fake.port, ...quick }, async (changes, errors) => {
      await eventually(() => expect(changes).toEqual([song(5)]));
      expect(errors).toEqual([expect.stringMatching(/stream failed .*answered 503 Service Unavailable/)]);
    });

    await watching({ port: await closedPort(), ...quick }, async (changes, errors) => {
      await eventually(() => expect(errors.length).toBeGreaterThanOrEqual(3));
      expect(errors[0]).toMatch(/stream failed .*ECONNREFUSED/);
      expect(changes).toEqual([]);
    });
  });

  it('lets go of an answer it refuses before it asks again', async () => {
    const signals: AbortSignal[] = [];
    let firstLetGo: boolean | undefined;
    const refusing = (async (_input: unknown, init?: RequestInit) => {
      // Looked at when the second attempt is made: by then the first request must have been aborted, or its
      // unread body would hold a connection to ProPresenter open for as long as the watch runs.
      if (signals.length === 1) firstLetGo = signals[0]?.aborted;
      if (init?.signal) signals.push(init.signal);
      return new Response('busy', { status: 503, statusText: 'Service Unavailable' });
    }) as typeof fetch;

    await watching({ fetch: refusing, reconnectMinMs: 1, reconnectMaxMs: 1 }, async (_changes, errors) => {
      await eventually(() => expect(errors.length).toBeGreaterThanOrEqual(2));
    });

    expect(firstLetGo).toBe(true);
  });

  it('reports an update it cannot read, and a listener that throws, without ending the watch', async () => {
    fake.route(STREAM_ROUTE, (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write(
        ['{"unexpected":true}', ...[1, 2].map((at) => JSON.stringify(onScreen(at)))].join('\r\n\r\n'),
      );
    });
    const seen: SlideIndexChange[] = [];
    const errors: string[] = [];
    const stop = new AbortController();
    const finished = watchSlideIndex(
      { port: fake.port, onError: (error) => errors.push(error.message) },
      (change) => {
        seen.push(change);
        if (change.index === 1) throw new Error('listener bug');
      },
      stop.signal,
    );

    await eventually(() => expect(seen).toEqual([song(1), song(2)]));
    stop.abort();
    await finished;

    expect(errors).toEqual([
      'ProPresenter sent a slide-index update that cannot be read: {"unexpected":true}',
      'listener bug',
    ]);
  });

  describe('reconnect timing', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /**
     * What one connection attempt meets: it fails outright; the stream reports a slide and ends at once;
     * the stream reports a slide and stays open for 500 ms; or Node gives up on the stream as silent.
     */
    type Step = 'fail' | 'brief' | 'lasting' | 'quiet';

    /** A `fetch` that plays a script, repeating its last step, and notes when each attempt was made. */
    function scripted(script: Step[], attempts: number[]): typeof fetch {
      return (async () => {
        const step = script[Math.min(attempts.length, script.length - 1)];
        attempts.push(Date.now());
        if (step === 'fail') throw new TypeError('fetch failed');
        const report = new TextEncoder().encode(JSON.stringify(onScreen(attempts.length)));
        if (step === 'brief') return new Response(report);
        if (step === 'lasting') {
          return new Response(
            new ReadableStream({
              start: (controller) => {
                controller.enqueue(report);
                setTimeout(() => controller.close(), 500);
              },
            }),
          );
        }
        const silent = Object.assign(new Error('Body Timeout Error'), { code: 'UND_ERR_BODY_TIMEOUT' });
        return new Response(
          new ReadableStream({
            start: (controller) => controller.error(new TypeError('terminated', { cause: silent })),
          }),
        );
      }) as typeof fetch;
    }

    /** Watches with `script` for `ms` of fake time; returns the time between attempts and what was heard. */
    async function run(
      script: Step[],
      ms: number,
    ): Promise<{ gaps: number[]; errors: string[]; changes: SlideIndexChange[] }> {
      const attempts: number[] = [];
      const errors: string[] = [];
      const changes: SlideIndexChange[] = [];
      const stop = new AbortController();
      const finished = watchSlideIndex(
        {
          fetch: scripted(script, attempts),
          reconnectMinMs: 100,
          reconnectMaxMs: 400,
          onError: (error) => errors.push(error.message),
        },
        (change) => changes.push(change),
        stop.signal,
      );
      await vi.advanceTimersByTimeAsync(ms);
      stop.abort();
      await finished;
      return { gaps: attempts.slice(1).map((at, i) => at - attempts[i]!), errors, changes };
    }

    it('waits twice as long after each failure in a row, up to the longest wait', async () => {
      const { gaps, errors, changes } = await run(['fail'], 1600);

      expect(gaps).toEqual([100, 200, 400, 400, 400]);
      expect(errors).toHaveLength(6);
      expect(errors[0]).toBe(
        "ProPresenter's slide-index stream failed " +
          '(http://127.0.0.1:50001/v1/presentation/slide_index?chunked=true): fetch failed',
      );
      expect(changes).toEqual([]);
    });

    it('slows down just the same for a ProPresenter that answers once and hangs up', async () => {
      const { gaps, changes } = await run(['brief'], 1600);

      // Each answer is passed on, but a stream that ends at once is no reason to ask four times a second.
      expect(gaps).toEqual([100, 200, 400, 400, 400]);
      expect(changes.map((change) => change.index)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('starts again from the shortest wait after a stream that stayed open', async () => {
      const { gaps } = await run(['fail', 'fail', 'lasting', 'fail'], 1200);

      // 100 and 200 after the two failures. The stream then lives 500 ms, longer than the longest wait, so
      // the next attempt comes 100 ms after it ends (600 after it began) and the doubling starts over.
      expect(gaps).toEqual([100, 200, 600, 200]);
    });

    it('treats a stream that Node dropped for being silent as routine, not as a failure', async () => {
      const { gaps, errors } = await run(['fail', 'fail', 'quiet', 'fail'], 750);

      expect(gaps).toEqual([100, 200, 100, 200]);
      // Four failed attempts were reported; the silent stream between them was not.
      expect(errors).toHaveLength(4);
      expect(errors.join('\n')).not.toMatch(/Body Timeout|terminated/);
    });
  });
});
