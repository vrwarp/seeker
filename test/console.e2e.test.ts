/**
 * The console in a real browser, against a real console server and the scripted demo service.
 *
 * One page is opened once and used the way the person at the desk would use it, in the order of a service: look,
 * listen, let Seeker work, take over, ask, dig into the raw events, lose the server and get it back, stop. The
 * demo runs in real time, so the steps are ordered around its script (the room starts to sing after 2 seconds,
 * the tracker makes its first change after about 9).
 *
 * Playwright is not a dependency of this project. Where it cannot be loaded the whole file is skipped.
 */

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDemo, DEMO_SONG, DEMO_TALK, type Demo } from '../src/console/demo.ts';
import { ConsoleServer } from '../src/console/server.ts';

// The few parts of Playwright used here, described by hand: its own types are not installed with the project.
interface Locator {
  click(): Promise<void>;
  press(key: string): Promise<void>;
  fill(value: string): Promise<void>;
  check(): Promise<void>;
  selectOption(value: string): Promise<unknown>;
  textContent(): Promise<string | null>;
  allTextContents(): Promise<string[]>;
  getAttribute(name: string): Promise<string | null>;
  count(): Promise<number>;
  isVisible(): Promise<boolean>;
  isDisabled(): Promise<boolean>;
  first(): Locator;
  nth(index: number): Locator;
}
interface Download {
  suggestedFilename(): string;
  path(): Promise<string>;
}
interface Page {
  goto(url: string): Promise<unknown>;
  locator(selector: string): Locator;
  title(): Promise<string>;
  on(event: 'console', listener: (message: { type(): string; text(): string }) => void): void;
  on(event: 'pageerror', listener: (error: Error) => void): void;
  on(event: 'request', listener: (request: { url(): string }) => void): void;
  on(
    event: 'requestfailed',
    listener: (request: { url(): string; failure(): { errorText: string } | null }) => void,
  ): void;
  on(event: 'response', listener: (response: { url(): string; status(): number }) => void): void;
  waitForEvent(event: 'download'): Promise<Download>;
  keyboard: { press(key: string): Promise<void> };
  close(): Promise<void>;
}
interface Browser {
  newPage(options?: {
    viewport?: { width: number; height: number };
    deviceScaleFactor?: number;
  }): Promise<Page>;
  close(): Promise<void>;
}
interface Playwright {
  chromium: { launch(): Promise<Browser> };
}

async function loadPlaywright(): Promise<Playwright | null> {
  const name = 'playwright';
  try {
    const loaded = (await import(/* @vite-ignore */ name)) as Partial<Playwright> & { default?: Playwright };
    return loaded.chromium ? (loaded as Playwright) : (loaded.default ?? null);
  } catch {
    // A copy installed for the whole machine is found through NODE_PATH, which only `require` follows.
    try {
      return createRequire(import.meta.url)(name) as Playwright;
    } catch {
      return null;
    }
  }
}

const playwright = await loadPlaywright();

/** The first line of a slide: enough to tell which one is showing. */
const firstLine = (text: string): string => text.split('\n')[0]!;
const songSlide = (at: number): string => firstLine(DEMO_SONG.cues[at]!.text);

describe.skipIf(playwright === null)('the console in a browser', () => {
  let browser: Browser;
  let page: Page;
  let demo: Demo;
  let server: ConsoleServer;
  /** What the browser complained about: script errors, console errors, requests that failed. */
  const complaints: string[] = [];
  const requested: string[] = [];

  /** The console as `seeker demo` builds it, plus a copilot that answers by rote. */
  const startServer = async (port: number): Promise<ConsoleServer> => {
    const started = await ConsoleServer.start({
      port,
      deps: {
        engine: () => demo.engine,
        screen: () => {
          const screen = demo.presenter.screen;
          return { index: screen.index, slide: screen.slide, deckTitle: screen.deck?.name ?? null };
        },
        ask: async (question) => {
          if (question === 'fail') throw new Error('The copilot did not answer: model error');
          return `You asked: ${question}`;
        },
        stop: async () => {
          await demo.engine.stop('stopped from the console');
        },
        info: { brain: 'scripted (demo)', presenter: 'in memory', audio: 'scripted room' },
      },
    });
    started.attach(demo.engine);
    return started;
  };

  const text = (selector: string): Promise<string | null> => page.locator(selector).textContent();
  /** Wait until an element of the page says something. */
  const shows = (selector: string, words: string, timeout = 5000): Promise<void> =>
    expect.poll(() => text(selector), { timeout }).toContain(words);
  const contact = (): Promise<string | null> => page.locator('body').getAttribute('data-contact');

  beforeAll(async () => {
    browser = await playwright!.chromium.launch();
    // The talk is not reached by itself: the test moves to it by hand.
    // A silent room, so that the page's notice for no sound can be seen.
    demo = createDemo({ durationMs: 120_000, talkAfterMs: 110_000, silent: true });
    server = await startServer(0);
    await demo.engine.start();
    page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    page.on('console', (message) => {
      if (message.type() === 'error') complaints.push(`console: ${message.text()}`);
    });
    page.on('pageerror', (error) => complaints.push(`script: ${error.message}`));
    page.on('request', (request) => {
      const url = new URL(request.url());
      requested.push(url.pathname + url.search);
    });
    page.on('requestfailed', (request) =>
      complaints.push(`request failed: ${request.url()} ${request.failure()?.errorText ?? ''}`),
    );
    page.on('response', (response) => {
      if (response.status() >= 400) complaints.push(`${response.status()}: ${response.url()}`);
    });
    await page.goto(server.url);
  }, 30_000);

  afterAll(async () => {
    await browser?.close();
    await server?.close();
    await demo?.engine.stop().catch(() => undefined);
  });

  it('loads cleanly and shows the service at a glance', async () => {
    await expect.poll(contact, { timeout: 5000 }).toBe('ok');
    await shows('#item-title', DEMO_SONG.title);
    await shows('#state-text', 'Following');
    await shows('#mode-word', 'ARMED');
    await shows('#mode-says', 'Seeker is changing slides');
    expect(await page.locator('#arm').getAttribute('aria-checked')).toBe('true');
    expect(await text('#brain-text')).toBe('Listening');
    expect(await text('#cost')).toBe('$0.00');
    expect(await text('#elapsed')).toMatch(/^0:0\d$/);
    expect(await page.title()).toBe('ARMED · Seeker');

    // The slides of the item being followed, numbered as people count them, sections named once.
    const slides = page.locator('#slides .slide');
    await expect.poll(() => slides.count(), { timeout: 5000 }).toBe(DEMO_SONG.cues.length);
    expect(await page.locator('#slides .slide .n').allTextContents()).toEqual(
      DEMO_SONG.cues.map((_, at) => String(at + 1)),
    );
    expect(await slides.first().textContent()).toContain(songSlide(0));
    expect(await slides.first().textContent()).toContain(DEMO_SONG.cues[0]!.label);

    // The plan, with the item being followed marked; and what is plugged in, in the foot.
    const items = page.locator('#plan-items .plan-item');
    expect(await items.allTextContents()).toEqual([
      expect.stringContaining(DEMO_SONG.title),
      expect.stringContaining(DEMO_TALK.title),
    ]);
    expect(await items.nth(0).getAttribute('aria-current')).toBe('true');
    expect(await items.nth(1).getAttribute('aria-current')).toBe('false');
    expect(await text('#info')).toContain('scripted (demo)');
    expect(await page.locator('#debug').isVisible()).toBe(false);

    expect(complaints).toEqual([]);
  });

  it('shows the slide on screen and the one that follows', async () => {
    // The demo's own "person at the desk" puts up the first slide after a second.
    await shows('#now-text', songSlide(0));
    expect(await text('#now-number')).toBe('1');
    expect(await text('#now-of')).toBe(`of ${DEMO_SONG.cues.length}`);
    expect(await text('#now-label')).toBe(DEMO_SONG.cues[0]!.label);
    expect(await text('#next-number')).toBe('2');
    expect(await text('#next-text')).toContain(songSlide(1));
    expect(await page.locator('#slides .slide[aria-current="true"] .n').textContent()).toBe('1');
    expect(await page.locator('#prev').isDisabled()).toBe(true);
    expect(await page.locator('#next').isDisabled()).toBe(false);
  });

  it('shows what Seeker hears, as the scripted room sings', async () => {
    const lines = page.locator('#captions .line[data-source="room"]');
    await expect.poll(() => lines.count(), { timeout: 8000 }).toBeGreaterThan(0);
    expect((await lines.first().textContent())?.toLowerCase()).toContain(songSlide(0).toLowerCase());
    // The demo's room is silent, and the page says that no sound is arriving rather than that all is well.
    await shows('#level-text', 'No sound', 8000);
    await shows('#health-text', 'No sound is arriving');
    expect(await page.locator('#health').getAttribute('data-level')).toBe('notice');
  });

  it('explains in the timeline why Seeker changed the slide', async () => {
    // A few seconds in, the tracker hears the last words of the first slide and shows the second.
    const changes = page.locator('#timeline .row[data-kind="shown"]');
    await expect.poll(() => changes.count(), { timeout: 15_000 }).toBeGreaterThan(0);
    const row = await changes.first().textContent();
    expect(row).toContain('tracker');
    expect(row).toContain('Slide 2 shown');
    expect(row).toContain('the slide before had ended');
    expect(row).toMatch(/\d+ ms/);
    expect(row).toMatch(/\d\d:\d\d:\d\d/);
    expect(demo.presenter.screen.index).toBe(1);
    await shows('#now-text', songSlide(1));
    await shows('#now-number', '2');
    await shows('#counts', '1 change');

    // The tracker's own view of it: its hypotheses, the slide on screen among them.
    await expect.poll(() => page.locator('#tracker tr[data-current="true"]').count()).toBe(1);
    expect(await text('#tracker')).toMatch(/\d\.\d\d/);
    expect(await text('#boundary-text')).toMatch(/end/);
  });

  it('arms and disarms with the one large switch, by mouse and by keyboard', async () => {
    await page.locator('#arm').click();
    await expect.poll(() => demo.engine.armed).toBe(false);
    await shows('#mode-word', 'WATCHING');
    await shows('#mode-says', 'Seeker is only watching');
    expect(await page.locator('#arm').getAttribute('aria-checked')).toBe('false');
    expect(await page.locator('#mode').getAttribute('data-mode')).toBe('watching');
    await shows('#timeline', 'Set to only watch from the console');

    await page.locator('#arm').press('Enter');
    await expect.poll(() => demo.engine.armed).toBe(true);
    await shows('#mode-word', 'ARMED');
    expect(await page.locator('#arm').getAttribute('aria-checked')).toBe('true');

    // Left watching, so that from here on only this test moves the slide.
    await page.locator('#arm').press(' ');
    await expect.poll(() => demo.engine.armed).toBe(false);
    await shows('#mode-word', 'WATCHING');
    expect(await page.title()).toBe('WATCHING · Seeker');
  });

  it('shows a slide when it is clicked in the list, and says what came of it', async () => {
    await page.locator('#slides .slide').nth(4).click();
    await expect.poll(() => demo.presenter.screen.index).toBe(4);
    await shows('#slides-result', 'Slide 5 shown');
    await shows('#now-text', songSlide(4));
    await shows('#now-number', '5');
    expect(await text('#next-text')).toContain(songSlide(5));
    await expect.poll(() => page.locator('#slides .slide[aria-current="true"] .n').textContent()).toBe('5');
    const row = await page.locator('#timeline .row').first().textContent();
    expect(row).toContain('operator');
    expect(row).toContain('Slide 5 shown');

    // Asking for the slide that is already up changes nothing, and says so quietly.
    await page.locator('#slides .slide').nth(4).click();
    await shows('#slides-result', 'Slide 5 is already showing');
    await expect.poll(() => page.locator('#timeline .row').first().getAttribute('data-kind')).toBe('quiet');
    expect(await page.locator('#timeline .row').first().textContent()).toContain('Slide 5 already showing');
  });

  it('steps back and forward with the two buttons', async () => {
    await page.locator('#prev').click();
    await expect.poll(() => demo.presenter.screen.index).toBe(3);
    await shows('#step-result', 'Slide 4 shown');
    await shows('#now-text', songSlide(3));
    await page.locator('#next').press('Enter');
    await expect.poll(() => demo.presenter.screen.index).toBe(4);
    await shows('#step-result', 'Slide 5 shown');
    await shows('#now-number', '5');
  });

  it('shows the same slide, and nothing else, on /screen', async () => {
    const screen = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const errors: string[] = [];
    screen.on('pageerror', (error) => errors.push(error.message));
    await screen.goto(`${server.url}/screen`);
    const slide = DEMO_SONG.cues[4]!.text;
    await expect.poll(() => screen.locator('#slide').textContent(), { timeout: 5000 }).toBe(slide);
    expect(await screen.locator('#slide').getAttribute('data-empty')).toBe('false');
    expect((await screen.locator('body').textContent())?.trim()).toBe(slide);
    expect(errors).toEqual([]);
    await screen.close();
    // Everything a person does during a service has now been done, without one complaint from the browser.
    expect(complaints).toEqual([]);
  });

  it('asks the copilot, and shows its answer or its failure plainly', async () => {
    expect(await page.locator('#copilot').isVisible()).toBe(true);
    await page.locator('#copilot-question').fill('where are we?');
    await page.locator('#copilot-question').press('Enter');
    await shows('#copilot-log', 'You asked: where are we?');
    expect(await text('#copilot-log .q')).toBe('where are we?');
    expect(await text('#copilot-send')).toBe('Ask');

    await page.locator('#copilot-question').fill('fail');
    await page.locator('#copilot-send').click();
    const failed = page.locator('#copilot-log .a[data-state="failed"]');
    await expect.poll(() => failed.count()).toBe(1);
    expect(await failed.textContent()).toBe('The copilot did not answer: model error');
  });

  it('keeps the raw events in a drawer: filtered, paused, with wire frames, downloaded', async () => {
    await page.locator('#debug-toggle').click();
    const rows = page.locator('#debug-rows .debug-row');
    await expect.poll(() => rows.count()).toBeGreaterThan(10);
    expect(await rows.count()).toBeLessThanOrEqual(400);

    await page.locator('#debug-type').selectOption('decision');
    await expect
      .poll(async () => new Set(await page.locator('#debug-rows .type').allTextContents()))
      .toEqual(new Set(['decision']));
    expect(await rows.first().textContent()).toContain('"proposal"');

    // Paused, the list stands still while events go on being kept.
    await page.locator('#debug-type').selectOption('');
    await page.locator('#debug-pause').click();
    const shown = await rows.count();
    const held = await text('#debug-count');
    await expect.poll(() => text('#debug-count'), { timeout: 5000 }).not.toBe(held);
    expect(await rows.count()).toBe(shown);
    expect(await text('#debug-count')).toContain('paused');
    await page.locator('#debug-pause').click();
    await expect.poll(() => rows.count(), { timeout: 5000 }).toBeGreaterThan(shown);

    // Wire frames are asked for by opening the stream again, without losing contact.
    await page.locator('#debug-wire').check();
    await expect.poll(() => requested.some((path) => path.includes('wire=1'))).toBe(true);
    await expect.poll(contact, { timeout: 5000 }).toBe('ok');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#debug-download').click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^seeker-events-\d{8}-\d{6}\.jsonl$/);
    const lines = (await readFile(await download.path(), 'utf8')).trimEnd().split('\n');
    expect(lines.length).toBeGreaterThan(10);
    const types = new Set(lines.map((line) => (JSON.parse(line) as { type: string }).type));
    expect(types).toContain('decision');
    expect(types).toContain('transcript');
    expect(types).toContain('audio.level');

    await page.locator('#debug-close').click();
    expect(await page.locator('#debug').isVisible()).toBe(false);
  });

  it('warns beside the mode when the slide numbers do not match what is on screen', async () => {
    // From here the screen carries the words of the first slide, whatever number the presenter reports.
    demo.engine.arm('test');
    await shows('#mode-word', 'ARMED');
    demo.presenter.screenText = async () => DEMO_SONG.cues[0]!.text;
    demo.presenter.operatorGoTo(3);
    await expect.poll(() => demo.engine.status().numbering, { timeout: 5000 }).toBe('mismatch');

    // Seeker has taken its own hands off, and the page says why in plain words, where the mode is read.
    await shows(
      '#mode-note',
      "Slide numbers do not match the presenter's list. Seeker has stopped changing slides.",
    );
    await shows('#mode-word', 'WATCHING');
    await shows('#health-text', "Slide numbers do not match the presenter's list");
    expect(await page.locator('#health').getAttribute('data-level')).toBe('critical');
    expect(await page.locator('#mode').getAttribute('data-tone')).toBe('bad');
    await shows('#timeline', 'Seeker set itself to only watch, to be safe');
    await shows('#timeline', 'A person moved to slide 4');
    expect(await page.title()).toBe('PROBLEM · Seeker');
  });

  it('follows another item of the plan only after being asked twice', async () => {
    const started = () => demo.engine.log.recent().filter((event) => event.type === 'item.start').length;
    const before = started();
    // The presenter tells the truth again; another item has numbers of its own, yet to be checked.
    Reflect.deleteProperty(demo.presenter, 'screenText');
    const talk = page.locator(`#plan-items .plan-item[data-id="${DEMO_TALK.id}"]`);

    await talk.click();
    await shows('#confirm-title', DEMO_TALK.title);
    expect(await page.locator('#confirm').isVisible()).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.locator('#confirm').isVisible()).toBe(false);
    expect(started()).toBe(before);

    await talk.click();
    await page.locator('#confirm-ok').click();
    await expect.poll(started).toBeGreaterThan(before);
    await shows('#timeline', `Now following “${DEMO_TALK.title}”`);
    // The mismatch belonged to the item that was being followed: with the change of item it is gone.
    await expect.poll(() => text('#mode-note'), { timeout: 5000 }).not.toContain('do not match');
    await expect.poll(() => text('#health-text'), { timeout: 5000 }).not.toContain('do not match');
  });

  it('says so when contact is lost, marks what it shows as stale, and recovers by itself', async () => {
    const port = server.port;
    const rows = await page.locator('#timeline .row').count();
    const mode = await text('#mode-word');
    await server.close();

    await expect.poll(contact, { timeout: 8000 }).toBe('lost');
    await shows('#health-text', 'Lost contact with Seeker; retrying');
    expect(await page.locator('#health').getAttribute('data-level')).toBe('critical');
    expect(await text('#health-detail')).toContain('last known state');
    expect(await text('#state-text')).toBe('No contact');
    expect(await text('#mode-word')).toBe(mode);
    expect(await page.title()).toBe('NO CONTACT · Seeker');

    // A new server on the same address, numbering its events from 1 again, as after a restart.
    server = await startServer(port);
    await expect.poll(contact, { timeout: 10_000 }).toBe('ok');
    await expect.poll(() => text('#health-text'), { timeout: 5000 }).not.toContain('Lost contact');
    await expect.poll(() => text('#state-text'), { timeout: 5000 }).not.toBe('No contact');
    // What the new server replays is recognised: nothing is shown twice.
    const after = await page.locator('#timeline .row').count();
    expect(after).toBeGreaterThanOrEqual(rows);
    expect(after).toBeLessThan(rows + 8);
  });

  it('ends the service only after being asked twice', async () => {
    await page.locator('#stop').click();
    await shows('#confirm-title', 'End the service?');
    await page.keyboard.press('Enter'); // the focus is on Cancel
    await expect.poll(() => page.locator('#confirm').isVisible()).toBe(false);
    expect(demo.engine.state).toBe('following');

    await page.locator('#stop').click();
    await page.locator('#confirm-ok').click();
    await expect.poll(() => demo.engine.state, { timeout: 5000 }).toBe('stopped');
    await shows('#state-text', 'Stopped');
    await shows('#mode-word', 'STOPPED');
    await shows('#timeline', 'Seeker stopped: stopped from the console');
    expect(await page.locator('#arm').isDisabled()).toBe(true);
    expect(await page.locator('#stop').isDisabled()).toBe(true);
  });
});
