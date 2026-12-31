import { afterEach, describe, expect, it } from 'vitest';
import { ScriptedBrain } from '../brain/scripted.ts';
import { ManualClock } from '../core/clock.ts';
import type {
  AudioFrame,
  AudioSource,
  BrainUsage,
  Guide,
  GuideContext,
  GuideEvent,
  Item,
  SeekerEvent,
  ServicePart,
} from '../core/types.ts';
import { itemFromDeck } from '../plan/deck.ts';
import { MemoryPresenter } from '../presenter/memory.ts';
import { Engine, type EngineOptions, eventsOf } from './engine.ts';

/** Says what it is told to, and remembers what it was told. */
class TestGuide implements Guide {
  readonly id = 'test';
  context: GuideContext | null = null;
  readonly told: string[] = [];
  stopped = false;
  #listener: (event: GuideEvent) => void = () => undefined;

  async start(context: GuideContext): Promise<void> {
    this.context = context;
    this.#listener({ type: 'status', status: 'listening' });
  }
  pushAudio(_frame: AudioFrame): void {}
  moved(item: Item, index: number): void {
    this.told.push(`moved ${item.id} ${index}`);
  }
  opened(part: ServicePart, sinceMs?: number): void {
    this.told.push(`opened ${part}${sinceMs === undefined ? '' : ` since ${sinceMs}`}`);
  }
  leaveSermon(): void {}
  screenIs(itemId: string | null, index: number): void {
    this.told.push(`screen ${itemId} ${index}`);
  }
  async stop(): Promise<BrainUsage> {
    this.stopped = true;
    return {
      ...{ audioSeconds: 60, audioVideoSeconds: 0, thinkingInputTokens: 0, thinkingOutputTokens: 0 },
      estimatedCostUsd: 0,
    };
  }
  on(listener: (event: GuideEvent) => void): () => void {
    this.#listener = listener;
    return () => undefined;
  }
  show(itemId: string, index: number | null, reason = 'on the measure'): void {
    this.#listener({ type: 'due', itemId, index, atMs: 0, reason, sure: 0.9 });
  }
  part(part: ServicePart): void {
    this.#listener({ type: 'part', part, atMs: 0 });
  }
}

/** Never hears anything: these tests are about what the guide says. */
class Silence implements AudioSource {
  readonly id = 'silence';
  #stop: () => void = () => undefined;
  describe(): string {
    return 'silence';
  }
  async *frames(): AsyncIterable<AudioFrame> {
    await new Promise<void>((resolve) => {
      this.#stop = resolve;
    });
  }
  async stop(): Promise<void> {
    this.#stop();
  }
}

const song = (id: string) => ({
  id,
  title: id,
  slides: [
    { text: `${id} first`, label: 'Verse 1' },
    { text: `${id} second`, label: 'Verse 1' },
    { text: `${id} third`, label: 'Chorus' },
  ],
});
const DECKS = [
  song('alpha'),
  { id: 'gift', title: 'Offering', slides: [{ text: 'Offering' }, { text: 'Offering\nexample.org' }] },
  song('beta'),
  { id: 'talk', title: 'Sermon', slides: [{ text: 'Luke 15' }, { text: 'Luke 15\nThe first point' }] },
  song('gamma'),
];

const engines: Engine[] = [];
afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.stop().catch(() => undefined);
});

async function settle(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function begin(options: Partial<EngineOptions> & { armed?: boolean; decks?: typeof DECKS } = {}) {
  const { armed = true, decks = DECKS, ...more } = options;
  const presenter = (more.presenter as MemoryPresenter | undefined) ?? new MemoryPresenter(decks);
  const clock = new ManualClock();
  const guide = new TestGuide();
  const engine = new Engine({
    plan: { id: 'plan', title: 'Sunday', items: [] },
    presenter,
    audio: new Silence(),
    clock,
    createBrain: () => new ScriptedBrain([]),
    createGuide: () => guide,
    adoptDeck: itemFromDeck,
    policy: { armed },
    ...more,
  });
  engines.push(engine);
  const events: SeekerEvent[] = [];
  engine.on((event) => events.push(event));
  await engine.start();
  await settle();
  const reconcile = async () => {
    await clock.advance(1000);
    await settle();
  };
  const show = async (...args: Parameters<TestGuide['show']>) => {
    guide.show(...args);
    await settle();
    await clock.advance(1);
    await settle();
  };
  const part = async (name: ServicePart) => {
    guide.part(name);
    await settle();
    await clock.advance(1);
    await settle();
  };
  const shown = () => presenter.commands.map(({ deckId, index }) => `${deckId} ${index}`);
  const notes = () => eventsOf(events, 'note').map((event) => event.text);
  return { engine, presenter, clock, guide, events, reconcile, show, part, shown, notes };
}

describe('a whole service', () => {
  it('tells the guide what the service consists of', async () => {
    const r = await begin({ communion: true });
    expect(r.guide.context).toMatchObject({ beforeSermon: 2, communion: true, announcements: false });
    expect(r.guide.context).toMatchObject({ special: false, late: false });
    expect(r.guide.context?.songs.map((item) => item.id)).toEqual(['alpha', 'beta', 'gamma']);
    expect(r.engine.status().brain).toBe('listening');
    expect(r.notes()).toContainEqual(expect.stringContaining('Before the sermon: "alpha", "beta"'));
  });

  it('shows the slides, and opens the next song on its first one', async () => {
    const r = await begin();
    await r.show('alpha', 0, 'ready before it is sung');
    await r.show('alpha', 1);
    await r.show('beta', 0, 'ready before it is sung');
    expect(r.shown()).toEqual(['alpha 0', 'alpha 1', 'beta 0']);
    expect(r.engine.status().item?.title).toBe('beta');
    await r.reconcile();
    expect(r.engine.status().item?.title).toBe('beta');
    expect(r.guide.told).toEqual([]); // its own slides are no news to it
  });

  it('puts the offering up, and then the next song', async () => {
    const r = await begin();
    await r.show('alpha', 2);
    await r.part('offering');
    expect(r.shown()).toEqual(['alpha 2', 'gift 1']); // the finished slide of the two
    await r.reconcile();
    expect(r.guide.told).toEqual([]);
    await r.show('beta', 0);
    expect(r.shown().at(-1)).toBe('beta 0');
  });

  it('hands the screen to the preacher, touches nothing, and takes it back with the next song', async () => {
    const r = await begin();
    await r.show('beta', 2);
    await r.part('sermon');
    expect(r.shown()).toEqual(['beta 2', 'talk 0']);
    await r.reconcile();
    r.presenter.operatorGoTo(1); // the preacher
    await r.reconcile();
    await r.part('after-sermon');
    expect(r.shown()).toEqual(['beta 2', 'talk 0']);
    await r.clock.advance(6000);
    await r.show('gamma', 0);
    expect(r.shown().at(-1)).toBe('gamma 0');
    expect(r.engine.status().item?.title).toBe('gamma');
  });

  it('takes the words off for a part that has no slides', async () => {
    const r = await begin();
    await r.show('gamma', 2);
    await r.part('blessing');
    expect(r.presenter.blanks).toBe(1);
    await r.part('end');
    expect(r.shown()).toEqual(['gamma 2']);
  });

  it('is told when a person opens another song or the sermon', async () => {
    const r = await begin();
    await r.show('alpha', 0);
    r.presenter.operatorOpen('beta', 1);
    await r.reconcile();
    expect(r.guide.told).toEqual(['moved beta 1']);
    expect(r.engine.status().item?.title).toBe('beta');
    r.presenter.operatorOpen('talk', 0);
    await r.reconcile();
    expect(r.guide.told).toEqual(['moved beta 1', 'opened sermon']);
  });

  it('does not take the screen from a person who has just moved, and says so to the guide', async () => {
    const r = await begin();
    await r.show('alpha', 0);
    r.presenter.operatorGoTo(1);
    await r.reconcile();
    await r.show('beta', 0);
    expect(r.shown()).toEqual(['alpha 0']);
    expect(r.guide.told).toEqual(['moved alpha 1', 'screen null 0']);
    await r.clock.advance(6000);
    await r.show('beta', 0);
    expect(r.shown()).toEqual(['alpha 0', 'beta 0']);
  });

  it('does not take the screen from a person who opened something it has not seen yet', async () => {
    const r = await begin();
    await r.show('alpha', 0);
    r.presenter.operatorOpen('talk', 0);
    await r.show('beta', 0);
    expect(r.shown()).toEqual(['alpha 0']);
    expect(r.guide.told).toEqual(['screen null 0']);
  });

  it('opens nothing while it only watches', async () => {
    const r = await begin({ armed: false });
    await r.show('beta', 0);
    await r.part('sermon');
    expect(r.shown()).toEqual([]);
    expect(r.presenter.blanks).toBe(0);
    expect(r.notes()).toContainEqual(expect.stringContaining('The sermon'));
  });

  it('goes from song to song when there is no running order, and says so', async () => {
    const presenter = new MemoryPresenter(DECKS);
    Object.assign(presenter, { runningOrder: undefined });
    const r = await begin({ presenter });
    expect(r.guide.context).toBeNull();
    expect(eventsOf(r.events, 'error')[0]?.message).toContain('does not give Seeker its running order');
    expect(r.engine.status().item?.title).toBe('alpha');
  });

  describe('after a crash', () => {
    const ago = (minutes: number) =>
      new Date(Date.UTC(2026, 11, 27, 10, 0, 0) - minutes * 60_000).toISOString();

    it('tells the guide that it is the sermon, and since when', async () => {
      const presenter = new MemoryPresenter(DECKS);
      await presenter.connect();
      presenter.operatorOpen('talk', 1);
      const r = await begin({
        presenter,
        resuming: true,
        part: { part: 'sermon', at: ago(25) },
      });
      expect(r.guide.told[0]).toBe('opened sermon since -1500000');
      expect(r.shown()).toEqual([]); // the preacher's slide stays
      expect(eventsOf(r.events, 'service.part')).toEqual([]); // it did not begin again
      await r.part('after-sermon');
      await r.show('gamma', 0);
      expect(r.shown()).toEqual(['gamma 0']);
    });

    it('does not take a song that is still open behind the sermon for news', async () => {
      const presenter = new MemoryPresenter(DECKS);
      await presenter.connect();
      presenter.operatorOpen('beta', 2);
      const r = await begin({
        presenter,
        resuming: true,
        part: { part: 'sermon', at: ago(5) },
      });
      await r.reconcile();
      expect(r.guide.told).toEqual(['opened sermon since -300000']);
    });

    it('says which song it is, when it was sung after that part', async () => {
      const presenter = new MemoryPresenter(DECKS);
      await presenter.connect();
      presenter.operatorOpen('gamma', 1);
      const r = await begin({
        presenter,
        resuming: true,
        part: { part: 'after-sermon', at: ago(2) },
      });
      expect(r.guide.told).toEqual(['opened after-sermon since -120000', 'moved gamma 1']);
    });

    it('takes a sermon that is on when it starts to have lasted a while', async () => {
      const presenter = new MemoryPresenter(DECKS);
      await presenter.connect();
      presenter.operatorOpen('talk', 1);
      const r = await begin({ presenter });
      await r.reconcile();
      expect(r.guide.told).toEqual(['opened sermon since -600000']);
      expect(eventsOf(r.events, 'service.part')).toMatchObject([{ part: 'sermon', since: ago(10) }]);
      expect(r.shown()).toEqual([]);
    });

    it('knows nothing of a part that was hours ago', async () => {
      const r = await begin({
        resuming: true,
        part: { part: 'sermon', at: ago(200) },
      });
      expect(r.guide.told).toEqual([]);
    });
  });

  it('keeps track of the part of the service, by the guide and by people', async () => {
    const r = await begin();
    const parts = () => eventsOf(r.events, 'service.part').map((event) => event.part);
    await r.show('alpha', 0);
    expect(parts()).toEqual([]);
    await r.part('sermon');
    r.presenter.operatorOpen('beta', 0); // it was not the sermon
    await r.reconcile();
    r.presenter.operatorOpen('talk', 0);
    await r.reconcile();
    r.presenter.operatorOpen('gamma', 0);
    await r.reconcile();
    expect(parts()).toEqual(['sermon', null, 'sermon', 'after-sermon']);
  });

  it('ends with the service and counts what it heard', async () => {
    const r = await begin();
    expect((await r.engine.stop()).audioSeconds).toBe(60);
    expect(r.guide.stopped).toBe(true);
  });
});
