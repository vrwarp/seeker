import { afterEach, describe, expect, it } from 'vitest';
import { ScriptedBrain, type ScriptStep } from '../brain/scripted.ts';
import { ManualClock } from '../core/clock.ts';
import {
  type Deck,
  AUDIO_FRAME_BYTES,
  type AudioFrame,
  type AudioSource,
  type Brain,
  type BrainContext,
  type BrainEvent,
  DeskInChargeError,
  type Item,
  type Plan,
  type SeekerEvent,
} from '../core/types.ts';
import { itemFromDeck } from '../plan/deck.ts';
import { MemoryPresenter } from '../presenter/memory.ts';
import { Engine, type EnginePolicy, eventsOf } from './engine.ts';

/** Audio the test feeds by hand, one 100 ms frame per `push`. */
class TestAudio implements AudioSource {
  readonly id = 'test';
  #queue: AudioFrame[] = [];
  #wake: (() => void) | null = null;
  #ended = false;
  #offset = 0;
  stopped = false;

  describe(): string {
    return 'test audio';
  }

  push(frames = 1, fill = 0): void {
    for (let i = 0; i < frames; i += 1) {
      this.#queue.push({ pcm: Buffer.alloc(AUDIO_FRAME_BYTES, fill), offsetMs: this.#offset });
      this.#offset += 100;
    }
    this.#wake?.();
  }

  end(): void {
    this.#ended = true;
    this.#wake?.();
  }

  async *frames(): AsyncIterable<AudioFrame> {
    for (;;) {
      const next = this.#queue.shift();
      if (next) {
        yield next;
        continue;
      }
      if (this.#ended) return;
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
      this.#wake = null;
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.end();
  }
}

const song: Item = {
  id: 'song',
  kind: 'song',
  title: 'Amazing Grace',
  arrangement: ['Verse 1', 'Chorus', 'Verse 2', 'Chorus'],
  deck: { driver: 'memory', id: 'song' },
  cues: [
    {
      index: 0,
      label: 'Verse 1',
      text: 'Amazing grace how sweet the sound\nthat saved a wretch like me',
      match: 'verbatim',
    },
    {
      index: 1,
      label: 'Verse 1',
      text: 'I once was lost but now am found\nwas blind but now I see',
      match: 'verbatim',
    },
    {
      index: 2,
      label: 'Chorus',
      text: 'Through many dangers toils and snares\nI have already come',
      match: 'verbatim',
    },
    {
      index: 3,
      label: 'Chorus',
      text: 'Tis grace has brought me safe thus far\nand grace will lead me home',
      match: 'verbatim',
    },
    // Deck slide 4 is disabled.
    {
      index: 5,
      label: 'Verse 2',
      text: 'The Lord has promised good to me\nHis word my hope secures',
      match: 'verbatim',
    },
  ],
};

const sermon: Item = {
  id: 'sermon',
  kind: 'sermon',
  title: 'The Light Has Come',
  deck: { driver: 'memory', id: 'sermon' },
  cues: [
    { index: 0, label: 'Intro', text: 'Why we fear the dark', match: 'semantic' },
    { index: 1, label: 'Point 1', text: 'Light exposes what we hide', match: 'semantic' },
    { index: 2, label: 'Point 2', text: 'Light heals what it exposes', match: 'semantic' },
    { index: 3, label: 'Point 3', text: 'Light sends us out', match: 'semantic' },
  ],
};

const sermonWithReading: Item = {
  ...sermon,
  id: 'sermon-reading',
  deck: { driver: 'memory', id: 'sermon-reading' },
  cues: [
    ...sermon.cues.slice(0, 3),
    {
      index: 3,
      label: '',
      text: 'The people walking in darkness have seen a great light',
      match: 'verbatim',
      reference: 'Isaiah 9:2',
    },
  ],
};

interface Rig {
  engine: Engine;
  clock: ManualClock;
  audio: TestAudio;
  presenter: MemoryPresenter;
  brains: ScriptedBrain[];
  contexts: BrainContext[];
  events: SeekerEvent[];
  /** Feed audio up to `ms` of stream time and let everything settle. */
  play(ms: number): Promise<void>;
  /** Let one reconcile pass run. */
  reconcile(): Promise<void>;
}

const rigs: Rig[] = [];

afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.engine.stop().catch(() => undefined);
});

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function rig(options: {
  items?: Item[];
  scripts?: Record<string, ScriptStep[]>;
  policy?: Partial<EnginePolicy>;
  presenter?: MemoryPresenter;
  createBrain?: (item: Item) => Brain;
  adoptDeck?: boolean;
  /** Another way to make an item of a deck. */
  adopt?: (deck: Deck) => Item | null;
  startItemId?: string;
  resuming?: boolean;
}): Rig {
  const items = options.items ?? [song, sermon];
  const plan: Plan = { id: 'plan', title: 'Sunday', items };
  const clock = new ManualClock();
  const audio = new TestAudio();
  const presenter = options.presenter ?? MemoryPresenter.fromItems(items);
  const brains: ScriptedBrain[] = [];
  const contexts: BrainContext[] = [];
  const engine = new Engine({
    plan,
    presenter,
    audio,
    clock,
    policy: { armed: true, ...options.policy },
    ...(options.startItemId ? { startItemId: options.startItemId } : {}),
    ...(options.resuming ? { resuming: true } : {}),
    createBrain:
      options.createBrain ??
      ((item) => {
        const brain = new ScriptedBrain(options.scripts?.[item.id] ?? []);
        const start = brain.start.bind(brain);
        brain.start = async (context) => {
          contexts.push(context);
          await start(context);
        };
        brains.push(brain);
        return brain;
      }),
    ...(options.adopt ? { adoptDeck: options.adopt } : {}),
    ...(options.adoptDeck
      ? {
          adoptDeck: (deck) => ({
            id: `adopted-${deck.ref.id}`,
            kind: 'other' as const,
            title: deck.title,
            deck: deck.ref,
            cues: deck.slides
              .filter((slide) => slide.enabled)
              .map((slide) => ({
                index: slide.index,
                label: slide.label,
                text: slide.text,
                match: 'semantic' as const,
              })),
          }),
        }
      : {}),
  });
  const events: SeekerEvent[] = [];
  engine.on((event) => events.push(event));
  let played = 0;
  const out: Rig = {
    engine,
    clock,
    audio,
    presenter,
    brains,
    contexts,
    events,
    async play(ms: number) {
      const frames = Math.max(0, Math.ceil((ms - played) / 100));
      for (let i = 0; i < frames; i += 1) {
        audio.push(1, 1);
        await settle();
      }
      played += frames * 100;
      await settle();
    },
    async reconcile() {
      await clock.advance(1000);
      await settle();
    },
  };
  rigs.push(out);
  return out;
}

const decisions = (events: SeekerEvent[]) => eventsOf(events, 'decision').map((event) => event.decision);

describe('starting', () => {
  it('connects the presenter, follows the item whose deck is live and starts disarmed unless told otherwise', async () => {
    const r = rig({ policy: { armed: false } });
    await r.engine.start();
    expect(r.engine.state).toBe('following');
    expect(r.engine.armed).toBe(false);
    expect(eventsOf(r.events, 'item.start')[0]).toMatchObject({
      itemId: 'song',
      title: 'Amazing Grace',
      cues: 5,
    });
    expect(r.contexts[0]).toMatchObject({ currentIndex: null, resuming: false });
    expect(r.contexts[0]!.item.id).toBe('song');
    expect(eventsOf(r.events, 'engine.state').map((event) => event.state)).toEqual(['starting', 'following']);
    expect(r.engine.status()).toMatchObject({
      state: 'following',
      armed: false,
      yielding: false,
      item: { id: 'song', kind: 'song' },
      currentIndex: null,
      brain: 'listening',
    });
  });

  it('picks up the slide that is already on screen', async () => {
    const r = rig({});
    await r.presenter.connect();
    r.presenter.operatorGoTo(2);
    await r.engine.start();
    expect(r.contexts[0]!.currentIndex).toBe(2);
    expect(r.engine.status().currentIndex).toBe(2);
    // Finding a slide already up is not a human override.
    await r.reconcile();
    expect(eventsOf(r.events, 'operator.override')).toEqual([]);
  });

  it('follows the item asked for, and tells the brain when it is resuming', async () => {
    const r = rig({ startItemId: 'sermon', resuming: true, policy: { followPresenter: false } });
    await r.engine.start();
    expect(r.contexts[0]!.item.id).toBe('sermon');
    expect(r.contexts[0]!.resuming).toBe(true);
  });

  it('fails cleanly when the brain cannot start', async () => {
    const r = rig({
      createBrain: () => {
        const brain = new ScriptedBrain([]);
        brain.start = async () => {
          throw new Error('API key not valid');
        };
        return brain;
      },
    });
    await expect(r.engine.start()).rejects.toThrow('API key not valid');
    expect(r.engine.state).toBe('failed');
    expect(eventsOf(r.events, 'item.end')[0]!.reason).toContain('API key not valid');
  });

  it('waits for the presenter when nothing is live yet, and begins when a deck opens', async () => {
    const presenter = new MemoryPresenter();
    const r = rig({ items: [song], presenter });
    await r.engine.start();
    expect(r.engine.state).toBe('following');
    expect(r.engine.status()).toMatchObject({ item: null, brain: 'idle' });
    expect(eventsOf(r.events, 'note').map((event) => event.text)).toContain(
      'Waiting for the presenter to open a deck',
    );
    expect(r.brains).toHaveLength(0);

    presenter.addDeck({
      id: 'song',
      title: 'Amazing Grace',
      slides: song.cues.map((cue) => ({ text: cue.text })),
    });
    presenter.operatorOpen('song', 0);
    await r.reconcile();
    await settle();
    expect(r.engine.status()).toMatchObject({ item: { id: 'song' }, currentIndex: 0, brain: 'listening' });
    expect(eventsOf(r.events, 'item.start')).toHaveLength(1);
  });

  it('refuses to start with nothing to follow when it may not wait for the presenter', async () => {
    const r = rig({ items: [], presenter: new MemoryPresenter(), policy: { followPresenter: false } });
    await expect(r.engine.start()).rejects.toThrow('Nothing to follow');
    expect(r.engine.state).toBe('failed');
  });

  it('backs off after a model session that would not open, instead of asking every second', async () => {
    const presenter = new MemoryPresenter();
    let attempts = 0;
    const r = rig({
      items: [song],
      presenter,
      createBrain: () => {
        attempts += 1;
        const brain = new ScriptedBrain([]);
        if (attempts <= 2) {
          brain.start = async () => {
            throw new Error('RESOURCE_EXHAUSTED');
          };
        }
        return brain;
      },
    });
    await r.engine.start();
    presenter.addDeck({
      id: 'song',
      title: 'Amazing Grace',
      slides: song.cues.map((cue) => ({ text: cue.text })),
    });
    presenter.operatorOpen('song', 0);
    await r.reconcile();
    await settle();
    expect(attempts).toBe(1);
    // The next seconds pass without another attempt; after five it tries again, then waits ten.
    for (let i = 0; i < 4; i += 1) await r.reconcile();
    expect(attempts).toBe(1);
    await r.reconcile();
    await r.reconcile();
    expect(attempts).toBe(2);
    for (let i = 0; i < 8; i += 1) await r.reconcile();
    expect(attempts).toBe(2);
    await r.reconcile();
    await r.reconcile();
    await settle();
    expect(attempts).toBe(3);
    expect(r.engine.status()).toMatchObject({ item: { id: 'song' }, brain: 'listening' });
    expect(eventsOf(r.events, 'error').filter((event) => event.where === 'item')).toHaveLength(2);
  });
});

describe('the arbiter', () => {
  it('fires a model proposal: presenter, tracker and brain all learn the new slide', async () => {
    const r = rig({ scripts: { song: [{ atMs: 300, propose: 1, reason: 'heard: I once was lost' }] } });
    await r.engine.start();
    await r.play(500);
    expect(r.presenter.commands).toEqual([{ deckId: 'song', index: 1 }]);
    const [decision] = decisions(r.events);
    expect(decision).toMatchObject({
      allow: true,
      reason: 'ok',
      fired: true,
      currentIndex: 1,
      proposal: { source: 'model', itemId: 'song', index: 1, reason: 'heard: I once was lost' },
    });
    expect(decision!.latencyMs).toBeGreaterThanOrEqual(0);
    expect(r.brains[0]!.resolved).toHaveLength(1);
    expect(r.brains[0]!.resolved[0]!.decision.fired).toBe(true);
    expect(r.brains[0]!.positions).toEqual([{ index: 1, cause: 'model' }]);
    expect(r.engine.status()).toMatchObject({
      currentIndex: 1,
      counts: { fired: 1, bySource: { model: 1 } },
    });
  });

  it('watches without touching anything while disarmed, and says what it would have done', async () => {
    const r = rig({ policy: { armed: false }, scripts: { song: [{ atMs: 100, propose: 1 }] } });
    await r.engine.start();
    await r.play(300);
    expect(r.presenter.commands).toEqual([]);
    expect(decisions(r.events)[0]).toMatchObject({
      allow: false,
      reason: 'disarmed',
      fired: false,
      currentIndex: null,
    });
    expect(r.brains[0]!.resolved[0]!.decision.reason).toBe('disarmed');

    r.engine.arm('console');
    expect(eventsOf(r.events, 'engine.armed').at(-1)).toMatchObject({ armed: true, by: 'console' });
    r.engine.arm(); // already armed: no second event
    expect(eventsOf(r.events, 'engine.armed')).toHaveLength(2);
    r.engine.disarm();
    expect(r.engine.armed).toBe(false);
  });

  it('refuses the slide already showing, so two sources agreeing fire once', async () => {
    const r = rig({
      scripts: {
        song: [
          { atMs: 100, propose: 1 },
          { atMs: 100, propose: 1 },
        ],
      },
    });
    await r.engine.start();
    await r.play(300);
    expect(r.presenter.commands).toHaveLength(1);
    expect(decisions(r.events).map((decision) => decision.reason)).toEqual(['ok', 'noop_already_current']);
  });

  it('refuses a slide that is not in the item: out of range, and the gap a disabled slide leaves', async () => {
    const r = rig({
      scripts: {
        song: [
          { atMs: 100, propose: 99 },
          { atMs: 100, propose: 4 },
          { atMs: 100, propose: -1 },
        ],
      },
    });
    await r.engine.start();
    await r.play(300);
    expect(decisions(r.events).map((decision) => decision.reason)).toEqual([
      'out_of_range',
      'out_of_range',
      'out_of_range',
    ]);
    expect(r.presenter.commands).toEqual([]);
  });

  it('keeps the position when the presenter fails, and reports it', async () => {
    const r = rig({
      scripts: {
        song: [
          { atMs: 100, propose: 1 },
          { atMs: 400, propose: 1 },
        ],
      },
    });
    await r.engine.start();
    r.presenter.failNext = new Error('ProPresenter answered 500');
    await r.play(300);
    expect(decisions(r.events)[0]).toMatchObject({
      reason: 'presenter_error',
      fired: false,
      currentIndex: null,
    });
    expect(eventsOf(r.events, 'error')[0]).toMatchObject({
      where: 'presenter',
      message: 'ProPresenter answered 500',
    });
    // The same slide can be asked for again and now succeeds.
    await r.play(600);
    expect(decisions(r.events)[1]).toMatchObject({ reason: 'ok', fired: true });
  });

  it('stands back, without calling it a fault, when the presenter says the desk is in charge', async () => {
    const r = rig({
      items: [song],
      scripts: {
        song: [
          { atMs: 100, propose: 1 },
          { atMs: 300, propose: 2 },
          { atMs: 500, propose: 3 },
        ],
      },
    });
    const goTo = r.presenter.goTo.bind(r.presenter);
    let desk = true;
    r.presenter.goTo = async (deck, index) => {
      if (desk) throw new DeskInChargeError('The operator PC is running the room, so the slide was not sent');
      await goTo(deck, index);
    };
    await r.engine.start();
    await r.play(400);
    expect(decisions(r.events)).toMatchObject([
      { allow: false, reason: 'desk_in_charge', fired: false, currentIndex: null },
      { allow: false, reason: 'desk_in_charge', fired: false, currentIndex: null },
    ]);
    expect(r.presenter.commands).toEqual([]);
    expect(eventsOf(r.events, 'error')).toEqual([]);
    // The reason is said once, not for every slide held back.
    const said = () => eventsOf(r.events, 'note').map((event) => event.text);
    expect(said().filter((text) => text.includes('operator PC is running the room'))).toHaveLength(1);
    expect(r.engine.armed).toBe(true);

    desk = false;
    await r.play(600);
    expect(decisions(r.events).at(-1)).toMatchObject({ reason: 'ok', fired: true, currentIndex: 3 });
    expect(r.presenter.commands).toEqual([{ deckId: 'song', index: 3 }]);
    expect(said().at(-1)).toBe('The presenter is taking slides from Seeker again');
  });

  it('keeps a strictly spoken item sequential when a jump limit is set, but lets a person jump', async () => {
    const r = rig({
      items: [sermon],
      policy: { maxJump: 1 },
      scripts: {
        sermon: [
          { atMs: 100, propose: 1 },
          { atMs: 200, propose: 3 },
        ],
      },
    });
    await r.engine.start();
    await r.play(400);
    expect(decisions(r.events).map((decision) => decision.reason)).toEqual(['ok', 'jump_too_large']);
    const byHand = await r.engine.goTo(3);
    expect(byHand).toMatchObject({ fired: true, proposal: { source: 'operator' } });
  });

  it('allows jumps where something is sung or read verbatim', async () => {
    const r = rig({
      policy: { maxJump: 1 },
      scripts: {
        song: [
          { atMs: 100, propose: 1 },
          { atMs: 200, propose: 5 },
        ],
      },
    });
    await r.engine.start();
    await r.play(400);
    expect(decisions(r.events).map((decision) => decision.reason)).toEqual(['ok', 'ok']);
  });
});

describe('the tracker', () => {
  it('puts up the next lyric slide itself when the words leave no doubt', async () => {
    const r = rig({
      scripts: {
        song: [
          { atMs: 100, say: 'that saved a wretch like me' },
          { atMs: 300, say: 'I once was lost but now am found' },
        ],
      },
    });
    await r.presenter.connect();
    r.presenter.operatorGoTo(0);
    await r.engine.start();
    await r.play(500);
    expect(r.presenter.commands).toEqual([{ deckId: 'song', index: 1 }]);
    expect(decisions(r.events)[0]).toMatchObject({
      fired: true,
      proposal: { source: 'tracker', index: 1, reason: 'arrangement_next', label: 'Verse 1' },
    });
    expect(decisions(r.events)[0]!.proposal.confidence).toBeGreaterThanOrEqual(0.9);
    expect(eventsOf(r.events, 'transcript')).toHaveLength(2);
    const tracker = eventsOf(r.events, 'tracker').at(-1)!;
    expect(tracker.hypotheses[0]).toMatchObject({ index: 1, reason: 'arrangement_next' });
    expect(r.brains[0]!.positions).toEqual([{ index: 1, cause: 'tracker' }]);
  });

  /** A line as the real API delivers it: one committed word at a time, 100 ms apart from `fromMs`. */
  const wordByWord = (fromMs: number, line: string): ScriptStep[] =>
    line.split(' ').map((word, at) => ({ atMs: fromMs + at * 100, say: ` ${word}` }));

  it('shows the planned next slide on the last word of the one on screen, before the next line begins', async () => {
    const r = rig({
      scripts: {
        song: [
          ...wordByWord(100, 'Amazing grace how sweet the sound that saved a wretch like me'),
          ...wordByWord(2000, 'I once was lost but now am found'),
        ],
      },
    });
    await r.presenter.connect();
    r.presenter.operatorGoTo(0);
    await r.engine.start();
    // Up to the last word of the first slide (the twelfth, at 1.2 s) and no further.
    await r.play(1300);
    expect(r.presenter.commands).toEqual([{ deckId: 'song', index: 1 }]);
    expect(decisions(r.events)).toMatchObject([
      { fired: true, proposal: { source: 'tracker', index: 1, reason: 'slide_end', label: 'Verse 1' } },
    ]);
    // The next line is then sung under its own slide: nothing more to do.
    await r.play(2900);
    expect(r.presenter.commands).toHaveLength(1);
  });

  it('waits for the opening words of the next slide when told not to go by the end of this one', async () => {
    const r = rig({
      policy: { advanceAtSlideEnd: false },
      scripts: {
        song: [
          ...wordByWord(100, 'Amazing grace how sweet the sound that saved a wretch like me'),
          ...wordByWord(2000, 'I once was lost but now am found'),
        ],
      },
    });
    await r.presenter.connect();
    r.presenter.operatorGoTo(0);
    await r.engine.start();
    await r.play(1900);
    expect(r.presenter.commands).toEqual([]);
    // The fourth word of the next line, at 2.3 s.
    await r.play(2400);
    expect(r.presenter.commands).toEqual([{ deckId: 'song', index: 1 }]);
    expect(decisions(r.events)[0]).toMatchObject({ proposal: { reason: 'arrangement_next' } });
  });

  it('goes back when the singing does not go where the plan said', async () => {
    const r = rig({
      scripts: {
        song: [
          // The chorus ends: by the plan verse 2 is next, and its slide comes up.
          ...wordByWord(100, 'Tis grace has brought me safe thus far and grace will lead me home'),
          // The leader takes the chorus again instead.
          ...wordByWord(2000, 'Through many dangers toils and snares'),
        ],
      },
    });
    await r.presenter.connect();
    r.presenter.operatorGoTo(3);
    await r.engine.start();
    await r.reconcile();
    await r.play(1500);
    // Verse 2 is deck slide 5: slide 4 is the disabled one.
    expect(r.presenter.commands).toEqual([{ deckId: 'song', index: 5 }]);
    await r.play(2800);
    expect(r.presenter.commands).toEqual([
      { deckId: 'song', index: 5 },
      { deckId: 'song', index: 2 },
    ]);
    expect(decisions(r.events).at(-1)).toMatchObject({ fired: true, proposal: { index: 2 } });
  });

  it('says once what it would have done while only watching, not again with every word', async () => {
    const r = rig({
      policy: { armed: false },
      scripts: {
        song: [
          ...wordByWord(100, 'Amazing grace how sweet the sound that saved a wretch like me'),
          ...wordByWord(2000, 'I once was lost but now am found was blind but now I see'),
        ],
      },
    });
    await r.presenter.connect();
    r.presenter.operatorGoTo(0);
    await r.engine.start();
    await r.play(3500);
    // The end of the slide and then eight more words that each make the case for slide 2: one entry.
    expect(decisions(r.events)).toMatchObject([
      { fired: false, reason: 'disarmed', proposal: { index: 1, reason: 'slide_end' } },
    ]);
    expect(r.presenter.commands).toEqual([]);
    // The person at the desk changes the slide; from there the next one is news again.
    r.presenter.operatorGoTo(1);
    await r.reconcile();
    expect(eventsOf(r.events, 'operator.override')).toHaveLength(1);
  });

  it('does not repeat a refused request with every word, and makes it again when the refusal may have lapsed', async () => {
    const r = rig({
      policy: { yieldMs: 2000 },
      scripts: { song: wordByWord(100, 'I once was lost but now am found was blind but now I see') },
    });
    await r.presenter.connect();
    r.presenter.operatorGoTo(0);
    await r.engine.start();
    await r.reconcile();
    // A person goes back to the first slide just as the second is being sung: Seeker holds off.
    r.presenter.operatorGoTo(1);
    await r.reconcile();
    r.presenter.operatorGoTo(0);
    await r.reconcile();
    await r.play(900);
    const refused = () => decisions(r.events).filter((decision) => decision.reason === 'operator_override');
    expect(refused()).toHaveLength(1);
    // Later, with the yield over and the words still being sung, it asks again and is heard.
    await r.clock.advance(2500);
    await r.play(1400);
    expect(decisions(r.events).at(-1)).toMatchObject({ fired: true, proposal: { index: 1 } });
  });

  it('stays out of it when switched off, and when the words are not clear enough', async () => {
    const off = rig({
      policy: { trackerAutofire: false },
      scripts: { song: [{ atMs: 100, say: 'I once was lost but now am found' }] },
    });
    await off.engine.start();
    await off.play(300);
    expect(off.presenter.commands).toEqual([]);
    expect(eventsOf(off.events, 'tracker')).toHaveLength(1);

    const unsure = rig({
      scripts: { song: [{ atMs: 100, say: 'the pastor welcomes everyone this morning' }] },
    });
    await unsure.engine.start();
    await unsure.play(300);
    expect(unsure.presenter.commands).toEqual([]);
  });

  it('ignores what the model says and words that are only a guess', async () => {
    const r = rig({
      scripts: { song: [{ atMs: 100, say: 'I once was lost but now am found', source: 'model' }] },
    });
    await r.engine.start();
    await r.play(300);
    expect(eventsOf(r.events, 'tracker')).toEqual([]);
    expect(r.presenter.commands).toEqual([]);
  });

  it('catches a scripture reading inside a sermon', async () => {
    const r = rig({
      items: [sermonWithReading],
      scripts: {
        'sermon-reading': [
          {
            atMs: 100,
            say: 'turn with me to Isaiah nine the people walking in darkness have seen a great light',
          },
        ],
      },
    });
    await r.presenter.connect();
    r.presenter.operatorGoTo(1);
    await r.engine.start();
    await r.play(300);
    expect(r.presenter.commands).toEqual([{ deckId: 'sermon-reading', index: 3 }]);
    expect(decisions(r.events)[0]!.proposal).toMatchObject({ source: 'tracker', index: 3 });
  });

  it('notes a leader cue', async () => {
    const r = rig({ scripts: { song: [{ atMs: 100, say: 'one more time church' }] } });
    await r.engine.start();
    await r.play(300);
    expect(eventsOf(r.events, 'note').map((event) => event.text)).toContain(
      'Leader cue heard: "one more time"',
    );
  });
});

describe('the number the model says for a slide that has just been sung', () => {
  /** A line as the real API delivers it: one committed word at a time, 100 ms apart from `fromMs`. */
  const words = (fromMs: number, line: string): ScriptStep[] =>
    line.split(' ').map((word, at) => ({ atMs: fromMs + at * 100, say: ` ${word}` }));
  const summary = (events: SeekerEvent[]) =>
    decisions(events).map((decision) => [decision.proposal.source, decision.proposal.index, decision.reason]);

  it('does not send the screen back when Seeker has already moved on', async () => {
    // As the real model does it, session after session: Seeker shows the next slide on the last word of the one
    // on screen, and about half a second later the model names the slide it has now heard to the end.
    const r = rig({
      scripts: {
        song: [
          ...words(100, 'Amazing grace how sweet the sound that saved a wretch like me'),
          { atMs: 1700, propose: 0 },
          ...words(3500, 'I once was lost but now am found was blind but now I see'),
          { atMs: 5200, propose: 1 },
        ],
      },
    });
    await r.presenter.connect();
    r.presenter.operatorGoTo(0);
    await r.engine.start();
    await r.play(2000);
    expect(r.presenter.commands).toEqual([{ deckId: 'song', index: 1 }]);
    expect(summary(r.events)).toEqual([
      ['tracker', 1, 'ok'],
      ['model', 0, 'already_sung'],
    ]);
    // The model is told why, should the number have come as a function call.
    expect(r.brains[0]!.resolved.at(-1)?.decision).toMatchObject({ reason: 'already_sung', fired: false });

    await r.play(5500);
    // And so on down the song: the screen leads, the numbers trail and change nothing.
    expect(r.presenter.commands).toEqual([
      { deckId: 'song', index: 1 },
      { deckId: 'song', index: 2 },
    ]);
    expect(summary(r.events).at(-1)).toEqual(['model', 1, 'already_sung']);
    expect(r.engine.status().currentIndex).toBe(2);
  });

  it('does not send the screen back to a slide a person moved on from before its last words', async () => {
    const r = rig({
      policy: { yieldMs: 5000 },
      scripts: {
        song: [
          ...words(100, 'Amazing grace how sweet the sound'),
          // Here the person at the desk goes to the next slide, early. The line is finished afterwards.
          ...words(7000, 'that saved a wretch like me'),
          { atMs: 8000, propose: 0 },
        ],
      },
    });
    await r.presenter.connect();
    r.presenter.operatorGoTo(0);
    await r.engine.start();
    await r.play(1000);
    r.presenter.operatorGoTo(1);
    await r.reconcile();
    // Long after the person's move: the yield that follows it is over.
    await r.clock.advance(6000);
    await settle();
    expect(r.engine.status().yielding).toBe(false);
    await r.play(8300);
    expect(summary(r.events)).toEqual([['model', 0, 'already_sung']]);
    expect(r.presenter.commands).toEqual([]);
    expect(r.engine.status().currentIndex).toBe(1);
  });

  it('is taken once the words have gone on: then it is a request, whatever is behind it', async () => {
    const r = rig({
      scripts: {
        song: [
          ...words(100, 'Amazing grace how sweet the sound that saved a wretch like me'),
          // Eleven words of the next slide. The closing words of the first are no longer the last ones heard.
          ...words(1500, 'I once was lost but now am found was blind but'),
          { atMs: 2800, propose: 0 },
        ],
      },
    });
    await r.presenter.connect();
    r.presenter.operatorGoTo(0);
    await r.engine.start();
    await r.play(3000);
    expect(summary(r.events)).toEqual([
      ['tracker', 1, 'ok'],
      ['model', 0, 'ok'],
    ]);
  });

  it('is taken at its word where there are no written words to go by', async () => {
    // Sermon points are followed by their meaning. There the model saying "slide 1" again is a correction.
    const r = rig({
      items: [sermon],
      scripts: {
        sermon: [
          { atMs: 100, say: 'So first of all light exposes what we would rather hide' },
          { atMs: 200, propose: 1 },
          { atMs: 400, say: 'But let me go back a moment to why we fear the dark at all' },
          { atMs: 500, propose: 0 },
        ],
      },
    });
    await r.presenter.connect();
    r.presenter.operatorGoTo(0);
    await r.engine.start();
    await r.play(700);
    expect(summary(r.events)).toEqual([
      ['model', 1, 'ok'],
      ['model', 0, 'ok'],
    ]);
  });
});

describe('the human operator', () => {
  it('wins: a slide moved by hand re-anchors Seeker and holds automatic sources back for a while', async () => {
    const r = rig({
      policy: { yieldMs: 5000 },
      scripts: {
        song: [
          { atMs: 100, propose: 1 },
          { atMs: 600, propose: 2 },
          { atMs: 1200, propose: 5 },
        ],
      },
    });
    await r.engine.start();
    await r.play(300);
    expect(r.engine.status().currentIndex).toBe(1);

    r.presenter.operatorGoTo(3);
    await r.reconcile();
    expect(eventsOf(r.events, 'operator.override')[0]).toMatchObject({ from: 1, to: 3, yieldMs: 5000 });
    expect(r.engine.status()).toMatchObject({ currentIndex: 3, yielding: true, counts: { overrides: 1 } });
    expect(r.brains[0]!.positions.at(-1)).toEqual({ index: 3, cause: 'operator' });

    await r.play(800);
    expect(decisions(r.events).at(-1)).toMatchObject({
      reason: 'operator_override',
      fired: false,
      currentIndex: 3,
    });

    await r.clock.advance(5000);
    await settle();
    expect(r.engine.status().yielding).toBe(false);
    await r.play(1400);
    expect(decisions(r.events).at(-1)).toMatchObject({ reason: 'ok', fired: true, currentIndex: 5 });
  });

  it('does not mistake its own slide change for a human', async () => {
    const r = rig({ scripts: { song: [{ atMs: 100, propose: 1 }] } });
    await r.engine.start();
    await r.play(300);
    await r.reconcile();
    await r.reconcile();
    expect(eventsOf(r.events, 'operator.override')).toEqual([]);
    expect(r.engine.status().yielding).toBe(false);
  });

  it('can always move slides through Seeker: while disarmed and during the yield', async () => {
    const r = rig({ policy: { armed: false } });
    await r.engine.start();
    expect(await r.engine.goTo(2)).toMatchObject({ fired: true, reason: 'ok' });
    r.presenter.operatorGoTo(0);
    await r.reconcile();
    expect(r.engine.status().yielding).toBe(true);
    expect(await r.engine.goTo(3, 'copilot')).toMatchObject({ fired: true, proposal: { source: 'copilot' } });
    expect(await r.engine.goTo(3)).toMatchObject({ fired: false, reason: 'noop_already_current' });
    expect(await r.engine.goTo(42)).toMatchObject({ fired: false, reason: 'out_of_range' });
  });

  it('holds the automatic sources back after a slide asked for through Seeker, as after one moved at the desk', async () => {
    const r = rig({ policy: { yieldMs: 5000 }, scripts: { song: [{ atMs: 300, propose: 2 }] } });
    await r.engine.start();
    expect(await r.engine.goTo(1)).toMatchObject({ fired: true });
    expect(r.engine.status().yielding).toBe(true);
    await r.play(500);
    expect(decisions(r.events).at(-1)).toMatchObject({
      proposal: { source: 'model', index: 2 },
      reason: 'operator_override',
      fired: false,
    });
    // It is the person's own request, not something done behind Seeker's back at the desk.
    expect(eventsOf(r.events, 'operator.override')).toEqual([]);
    expect(r.engine.status().counts.overrides).toBe(0);

    await r.clock.advance(5000);
    await settle();
    expect(r.engine.status().yielding).toBe(false);
  });

  it('steps to the next and previous slide in the order the item lists them, over gaps', async () => {
    const r = rig({});
    await r.engine.start();
    expect((await r.engine.step(1)).currentIndex).toBe(0); // nothing showing yet: the first slide
    await r.engine.goTo(3);
    expect((await r.engine.step(1)).currentIndex).toBe(5); // slide 4 is disabled
    expect(await r.engine.step(1)).toMatchObject({ fired: false, reason: 'out_of_range' }); // past the end
    expect((await r.engine.step(-1)).currentIndex).toBe(3);
  });
});

describe('a brain that keeps the place itself', () => {
  type Due = { atMs: number; index: number | null };
  /** Says what is due when told to, and remembers what it was told. */
  class PlaceBrain extends ScriptedBrain {
    readonly keepsPlace = true;
    readonly screens: number[] = [];
    emit: (event: BrainEvent) => void = () => undefined;
    override on(listener: (event: BrainEvent) => void): () => void {
      this.emit = listener;
      return super.on(listener);
    }
    screenIs(index: number): void {
      this.screens.push(index);
    }
    due(...all: Due[]): void {
      for (const due of all) this.emit({ type: 'due', reason: 'on the measure', sure: 0.98, ...due });
    }
  }

  async function begin(policy: Partial<EnginePolicy> = {}) {
    const brain = new PlaceBrain([]);
    const r = rig({ createBrain: () => brain, policy });
    await r.presenter.connect();
    r.presenter.operatorGoTo(0);
    await r.engine.start();
    // The test's clock stands still while sound is fed: the sound's time 0 is 100 ms ago.
    await r.play(100);
    return { ...r, brain };
  }
  const shown = (r: { events: SeekerEvent[] }) =>
    decisions(r.events)
      .filter((decision) => decision.fired)
      .map((decision) => decision.proposal.index);

  it('shows its slides, and no words, when they are due on the clock of the sound', async () => {
    const r = await begin();
    r.brain.due({ atMs: 600, index: 1 }, { atMs: 900, index: null });
    await r.clock.advance(400);
    await settle();
    expect(shown(r)).toEqual([]);
    await r.clock.advance(200);
    await settle();
    expect(shown(r)).toEqual([1]);
    expect(r.presenter.blanks).toBe(0);
    await r.clock.advance(300);
    await settle();
    // The slide that came up in between did not drop the blank: both were planned together.
    expect(r.presenter.blanks).toBe(1);
    expect(r.engine.status()).toMatchObject({ currentIndex: 1, blanked: true });
    expect(decisions(r.events)[0]!.proposal).toMatchObject({
      source: 'tracker',
      reason: 'on the measure',
      label: 'Verse 1',
    });
    expect(r.brain.screens).toEqual([]);
  });

  it('is not joined by the lyric tracker, which would pull at the same screen', async () => {
    const r = await begin();
    r.brain.emit({
      type: 'transcript',
      source: 'room',
      text: 'Through many dangers toils and snares I have already come',
      final: true,
      streamId: 's',
    });
    r.brain.emit({ type: 'place', index: 2, word: 4, sure: 0.91, inSong: false });
    await settle();
    expect(decisions(r.events)).toEqual([]);
    expect(eventsOf(r.events, 'transcript')).toHaveLength(1);
    expect(eventsOf(r.events, 'tracker')).toMatchObject([
      { offScript: true, hypotheses: [{ index: 2, label: 'Chorus', reason: 'word 5', score: 0.91 }] },
    ]);
  });

  it('gives way to a person: what was due is dropped, and the brain hears where they went', async () => {
    const r = await begin();
    r.brain.due({ atMs: 1500, index: 1 }, { atMs: 1800, index: null });
    await r.engine.goTo(3);
    await r.clock.advance(3000);
    await settle();
    expect(shown(r)).toEqual([3]);
    expect(r.presenter.blanks).toBe(0);
    expect(r.brain.positions.at(-1)).toEqual({ index: 3, cause: 'operator' });
  });

  it('tells the brain which slide is up when its own did not come up', async () => {
    const r = await begin();
    await r.engine.goTo(3);
    r.brain.due({ atMs: 100, index: 1 }); // within the time a person is left alone
    await r.clock.advance(100);
    await settle();
    expect(decisions(r.events).at(-1)).toMatchObject({ fired: false, reason: 'operator_override' });
    expect(r.brain.screens).toEqual([3]);
  });

  it('lets the brain go on by itself while only watching, and puts it right when armed', async () => {
    const r = await begin({ armed: false });
    r.brain.due({ atMs: 100, index: 1 });
    await r.clock.advance(100);
    await settle();
    expect(decisions(r.events).at(-1)).toMatchObject({ fired: false, reason: 'disarmed' });
    expect(r.brain.screens).toEqual([]);
    r.engine.arm();
    expect(r.brain.screens).toEqual([0]);
  });

  it('changes nothing by itself when automatic slides are turned off', async () => {
    const r = await begin({ trackerAutofire: false });
    r.brain.due({ atMs: 100, index: 1 });
    await r.clock.advance(100);
    await settle();
    expect(decisions(r.events)).toEqual([]);
  });
});

describe('the end of a song', () => {
  class EndBrain extends ScriptedBrain {
    readonly keepsPlace = true;
    emit: (event: BrainEvent) => void = () => undefined;
    override on(listener: (event: BrainEvent) => void): () => void {
      this.emit = listener;
      return super.on(listener);
    }
    says(text: string): void {
      this.emit({ type: 'transcript', source: 'room', text, final: true, streamId: 's' });
    }
  }
  type Slides = { text: string; label?: string }[];
  const offering = {
    id: 'offering',
    title: 'Offering Slide (Animated) 2',
    slides: [{ text: 'Offering' }, { text: 'Offering\nexample.org/give' }],
  };
  const nextSong = (slides: Slides) => ({ id: 'next', title: 'Next Song', slides });
  const verses: Slides = [
    { text: 'Holy, holy, holy', label: 'Verse 1' },
    { text: 'Early in the morning', label: 'Chorus' },
  ];

  async function begin(
    decks: { id: string; title: string; slides: Slides }[],
    policy: Partial<EnginePolicy> = {},
  ) {
    const presenter = MemoryPresenter.fromItems([song]);
    for (const deck of decks) presenter.addDeck(deck);
    const brains: EndBrain[] = [];
    const r = rig({
      items: [song],
      presenter,
      policy,
      createBrain: () => {
        const brain = new EndBrain([]);
        brains.push(brain);
        return brain;
      },
      adopt: itemFromDeck,
    });
    await presenter.connect();
    presenter.operatorGoTo(2);
    await r.engine.start();
    await r.play(100);
    const over = async () => {
      brains[0]!.emit({ type: 'over' });
      brains[0]!.emit({ type: 'over' });
      await settle();
    };
    const titles = () => r.engine.status().item?.title;
    return { ...r, brains, over, titles };
  }

  it('opens the next song on its empty first slide, once', async () => {
    const r = await begin([nextSong([{ text: '' }, ...verses])]);
    await r.over();
    expect(r.presenter.commands).toEqual([{ deckId: 'next', index: 0 }]);
    expect(r.titles()).toBe('Next Song');
    await r.reconcile();
    await settle();
    expect(r.titles()).toBe('Next Song');
  });

  it('waits behind the last song, with no words up, when the next has no empty slide', async () => {
    const r = await begin([nextSong(verses)]);
    await r.over();
    expect(r.presenter.commands).toEqual([]);
    expect(r.presenter.blanks).toBe(1);
    await r.reconcile(); // the last song is still what is live: that is no reason to go back to it
    await settle();
    expect(r.titles()).toBe('Next Song');
    r.brains[1]!.emit({ type: 'due', atMs: 0, index: 0, reason: 'heard', sure: 0.9 });
    await r.clock.advance(100);
    await settle();
    expect(r.presenter.commands).toEqual([{ deckId: 'next', index: 0 }]);
  });

  it('opens something else only when it is named, and listens for the song after it', async () => {
    const r = await begin([offering, nextSong([{ text: '' }, ...verses])]);
    await r.over();
    expect(r.presenter.commands).toEqual([]);
    expect(r.presenter.blanks).toBe(1);
    r.brains[0]!.says('now we are moving to a time of off');
    await settle();
    expect(r.presenter.commands).toEqual([]);
    r.brains[0]!.says('ering this is a chance');
    await settle();
    expect(r.presenter.commands).toEqual([{ deckId: 'offering', index: 1 }]); // the finished slide of the two
    await r.reconcile();
    await settle();
    expect(r.titles()).toBe('Next Song');
    expect(r.presenter.commands).toHaveLength(1); // the offering stays up until the song is sung
  });

  it('leaves alone what has no name to hear, such as a trigger for the lights', async () => {
    const r = await begin([
      { id: 'lights', title: 'Light Trigger', slides: [{ text: '' }] },
      nextSong(verses),
    ]);
    await r.over();
    r.brains[0]!.says('the light of the world trigger next song');
    await settle();
    expect(r.presenter.commands).toEqual([]);
    expect(r.titles()).toBe('Amazing Grace');
  });

  it('does nothing while it only watches, when switched off, or just after a person moved', async () => {
    for (const policy of [{ armed: false }, { nextSong: false }]) {
      const r = await begin([nextSong([{ text: '' }, ...verses])], policy);
      await r.over();
      expect(r.presenter.commands).toEqual([]);
      await r.engine.stop();
    }
    const r = await begin([nextSong([{ text: '' }, ...verses])]);
    r.presenter.operatorGoTo(1);
    await r.reconcile();
    await r.over();
    expect(r.presenter.commands).toEqual([]);
    await r.clock.advance(6000);
    await r.over();
    expect(r.presenter.commands).toEqual([{ deckId: 'next', index: 0 }]);
  });
});

describe('blanking the screen', () => {
  it('takes the words off, keeps the place, and shows the same slide again when asked', async () => {
    const r = rig({ policy: { armed: false } });
    await r.engine.start();
    await r.engine.goTo(2);
    expect(await r.engine.blank()).toEqual({
      source: 'operator',
      fired: true,
      reason: 'ok',
      currentIndex: 2,
    });
    expect(r.presenter.screen).toMatchObject({ index: 2, slide: null });
    expect(r.engine.status()).toMatchObject({ currentIndex: 2, blanked: true });
    expect(await r.engine.blank()).toMatchObject({ fired: false, reason: 'noop_already_current' });
    await r.reconcile();
    expect(eventsOf(r.events, 'operator.override')).toEqual([]);

    expect(await r.engine.goTo(2)).toMatchObject({ fired: true });
    expect(r.presenter.screen.slide).not.toBeNull();
    expect(r.engine.status().blanked).toBe(false);
  });

  it('holds an automatic source back while disarmed and while a person has the screen', async () => {
    const r = rig({ policy: { armed: false, yieldMs: 5000 } });
    await r.engine.start();
    r.presenter.operatorGoTo(0);
    await r.reconcile();
    expect(await r.engine.blank('tracker')).toMatchObject({ fired: false, reason: 'disarmed' });
    r.engine.arm();
    r.presenter.operatorGoTo(1);
    await r.reconcile();
    expect(await r.engine.blank('tracker')).toMatchObject({ fired: false, reason: 'operator_override' });
    expect(r.presenter.blanks).toBe(0);
  });

  it('is over when a person shows a slide at the desk', async () => {
    const r = rig({});
    await r.engine.start();
    await r.engine.goTo(1);
    await r.engine.blank();
    r.presenter.operatorGoTo(2);
    await r.reconcile();
    expect(r.engine.status()).toMatchObject({ currentIndex: 2, blanked: false });
  });

  it('says so when the presenter fails, holds back or cannot blank, and the slide counts as still showing', async () => {
    const r = rig({});
    await r.engine.start();
    await r.engine.goTo(1);
    r.presenter.failNext = new Error('gone');
    expect(await r.engine.blank()).toMatchObject({ fired: false, reason: 'presenter_error' });
    r.presenter.failNext = new DeskInChargeError('the desk has it');
    expect(await r.engine.blank()).toMatchObject({ fired: false, reason: 'desk_in_charge' });
    Object.assign(r.presenter, { blank: undefined });
    expect(await r.engine.blank()).toMatchObject({ fired: false, reason: 'unsupported' });
    expect(r.engine.status().blanked).toBe(false);
    expect(await r.engine.goTo(1)).toMatchObject({ fired: false, reason: 'noop_already_current' });
  });
});

describe('checking the words on screen', () => {
  // The presenter shows slide 3 when asked for slide 2 and slide 2 when asked for 3, and reports back the number
  // it was given: what an arrangement that swaps two sections would do to a list in stored order.
  const swapped = (index: number) => (index === 2 ? 3 : index === 3 ? 2 : index);

  it('finds numbers that match the list, and says so', async () => {
    const r = rig({ items: [song], scripts: { song: [{ atMs: 100, propose: 1 }] } });
    await r.engine.start();
    expect(r.engine.status().numbering).toBe('unchecked');
    await r.play(200);
    await r.reconcile();
    expect(eventsOf(r.events, 'presenter.check')).toMatchObject([{ index: 1, verdict: 'match' }]);
    expect(r.engine.status()).toMatchObject({ numbering: 'ok', armed: true });
    expect(eventsOf(r.events, 'error')).toEqual([]);
  });

  it('checks each slide once, however long it stays up', async () => {
    const r = rig({ items: [song] });
    await r.engine.start();
    r.presenter.operatorGoTo(0);
    await r.reconcile();
    await r.reconcile();
    await r.reconcile();
    expect(eventsOf(r.events, 'presenter.check')).toHaveLength(1);
  });

  it('learns from watching a person that the numbers are off, before changing a slide itself', async () => {
    const r = rig({ items: [song], policy: { armed: false } });
    r.presenter.renumber = swapped;
    await r.engine.start();
    r.presenter.operatorGoTo(1);
    await r.reconcile();
    expect(r.engine.status().numbering).toBe('ok');
    r.presenter.operatorGoTo(2);
    await r.reconcile();
    expect(eventsOf(r.events, 'presenter.check').at(-1)).toMatchObject({
      index: 2,
      verdict: 'mismatch',
      shows: 3,
    });
    expect(r.engine.status().numbering).toBe('mismatch');
    const errors = eventsOf(r.events, 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ where: 'presenter' });
    expect(errors[0]?.message).toContain('reports slide 3 of "Amazing Grace"');
    expect(errors[0]?.message).toContain("slide 4's");
    expect(errors[0]?.message).not.toContain('stopped');
    // Said once per item while only watching: the journal has every check, the operator is not nagged.
    r.presenter.operatorGoTo(3);
    await r.reconcile();
    expect(eventsOf(r.events, 'presenter.check').at(-1)).toMatchObject({ index: 3, verdict: 'mismatch' });
    expect(eventsOf(r.events, 'error')).toHaveLength(1);
    expect(r.presenter.commands).toEqual([]);
  });

  it('stops changing slides the moment one of its own lands on the wrong words', async () => {
    const r = rig({
      items: [song],
      scripts: {
        song: [
          { atMs: 100, propose: 2 },
          { atMs: 3000, propose: 0 },
        ],
      },
    });
    r.presenter.renumber = swapped;
    await r.engine.start();
    await r.play(200);
    expect(r.presenter.commands).toEqual([{ deckId: 'song', index: 2 }]);
    await r.reconcile();
    expect(eventsOf(r.events, 'engine.armed').at(-1)).toMatchObject({ armed: false, by: 'safety' });
    expect(eventsOf(r.events, 'error').at(-1)?.message).toContain('Seeker has stopped changing slides');
    await r.play(3200);
    expect(r.presenter.commands).toHaveLength(1);
    expect(decisions(r.events).at(-1)).toMatchObject({ allow: false, reason: 'disarmed', fired: false });
  });

  it('stops again if it is armed again and the words are still wrong', async () => {
    const r = rig({ items: [song] });
    r.presenter.renumber = swapped;
    await r.engine.start();
    r.presenter.operatorGoTo(2);
    await r.reconcile();
    expect(r.engine.armed).toBe(false);
    r.engine.arm();
    r.presenter.operatorGoTo(3);
    await r.reconcile();
    expect(r.engine.armed).toBe(false);
    expect(eventsOf(r.events, 'error')).toHaveLength(2);
  });

  it('does not accuse when the slide changed between the two questions', async () => {
    class Racing extends MemoryPresenter {
      raced = false;
      override async screenText(): Promise<string | null> {
        if (!this.raced) {
          this.raced = true;
          const words = await super.screenText();
          this.operatorGoTo(1); // the operator clicks on just after the words were read
          return words === null ? null : (song.cues[3]?.text ?? null); // and the words read were another slide's
        }
        return super.screenText();
      }
    }
    const presenter = new Racing([
      {
        id: 'song',
        title: song.title,
        slides: song.cues.map((cue) => ({ text: cue.text, label: cue.label })),
      },
    ]);
    const r = rig({ items: [song], presenter });
    await r.engine.start();
    presenter.operatorGoTo(0);
    await r.reconcile();
    expect(r.engine.status().numbering).toBe('unchecked');
    expect(eventsOf(r.events, 'error')).toEqual([]);
    expect(r.engine.armed).toBe(true);
    await r.reconcile();
    expect(eventsOf(r.events, 'presenter.check')).toMatchObject([{ index: 1, verdict: 'match' }]);
  });

  it('is skipped for a presenter that cannot say what is on screen, and survives one that fails to', async () => {
    const silent = MemoryPresenter.fromItems([song]);
    (silent as { screenText?: unknown }).screenText = undefined;
    const a = rig({ items: [song], presenter: silent });
    await a.engine.start();
    silent.operatorGoTo(2);
    await a.reconcile();
    expect(eventsOf(a.events, 'presenter.check')).toEqual([]);
    expect(a.engine.status().numbering).toBe('unchecked');

    const failing = MemoryPresenter.fromItems([song]);
    failing.screenText = async () => {
      throw new Error('no answer');
    };
    const b = rig({ items: [song], presenter: failing });
    await b.engine.start();
    failing.operatorGoTo(2);
    await b.reconcile();
    expect(eventsOf(b.events, 'presenter.check')).toMatchObject([{ index: 2, verdict: 'unknown' }]);
    expect(b.engine.armed).toBe(true);
  });
});

describe('moving through the service', () => {
  it('follows the presenter to another deck: the item ends, the next begins with a new brain', async () => {
    const r = rig({ scripts: { song: [{ atMs: 100, propose: 1 }], sermon: [{ atMs: 0, propose: 1 }] } });
    await r.engine.start();
    await r.play(300);

    r.presenter.operatorOpen('sermon', 0);
    await r.reconcile();
    await settle();
    expect(eventsOf(r.events, 'item.end')[0]).toMatchObject({
      itemId: 'song',
      reason: 'the presenter moved to another deck',
    });
    expect(eventsOf(r.events, 'item.start').map((event) => event.itemId)).toEqual(['song', 'sermon']);
    expect(r.brains).toHaveLength(2);
    expect(r.contexts[1]).toMatchObject({ currentIndex: 0 });
    expect(r.engine.status()).toMatchObject({ item: { id: 'sermon' }, currentIndex: 0 });

    await r.play(500);
    expect(r.presenter.commands.at(-1)).toEqual({ deckId: 'sermon', index: 1 });
    expect(decisions(r.events).at(-1)!.proposal.itemId).toBe('sermon');
  });

  it('adopts a deck the plan does not mention, when allowed to', async () => {
    const presenter = MemoryPresenter.fromItems([song]);
    presenter.addDeck({
      id: 'announce',
      title: 'Announcements',
      slides: [{ text: 'Welcome' }, { text: 'Coffee' }],
    });
    const r = rig({ items: [song], presenter, adoptDeck: true });
    await r.engine.start();
    presenter.operatorOpen('announce', 0);
    await r.reconcile();
    await settle();
    expect(r.engine.status().item).toMatchObject({ id: 'adopted-announce', title: 'Announcements' });
    expect(r.engine.plan.items.map((item) => item.id)).toEqual(['song', 'adopted-announce']);
  });

  it('follows a deck to the item the plan ties it to, whatever the two are called', async () => {
    const presenter = MemoryPresenter.fromItems([song]);
    presenter.addDeck({
      id: 'deck-77',
      title: 'Sermon 27 Dec FINAL v3',
      slides: sermon.cues.map((cue) => ({ text: cue.text })),
    });
    const plain: Item = { ...sermon, deck: undefined };
    const clock = new ManualClock();
    const engine = new Engine({
      plan: { id: 'p', title: 'Sunday', items: [song, plain] },
      presenter,
      audio: new TestAudio(),
      clock,
      createBrain: () => new ScriptedBrain([]),
      matchDeck: (deck) => (deck.title.startsWith('Sermon') ? 'sermon' : null),
    });
    await engine.start();
    presenter.operatorOpen('deck-77', 0);
    await clock.advance(1000);
    await settle();
    expect(engine.status().item).toMatchObject({ id: 'sermon', deck: { id: 'deck-77' } });
    await engine.stop();
  });

  it('knows a deck by its UUID however the letters are cased, and talks to the presenter in its spelling', async () => {
    const asPresenterSpellsIt = '3C39C433-5C17-4D2F-A5A2-2E2E0B0F8C11';
    const presenter = new MemoryPresenter([
      {
        id: asPresenterSpellsIt,
        title: 'Amazing Grace',
        slides: song.cues.map((cue) => ({ text: cue.text, label: cue.label })),
      },
    ]);
    presenter.operatorOpen(asPresenterSpellsIt, 1);
    const typed: Item = { ...song, deck: { driver: 'memory', id: asPresenterSpellsIt.toLowerCase() } };
    const r = rig({ items: [typed], presenter, scripts: { song: [{ atMs: 100, propose: 2 }] } });
    await r.engine.start();
    expect(r.engine.status()).toMatchObject({
      item: { id: 'song', deck: { id: asPresenterSpellsIt } },
      currentIndex: 1,
    });
    await r.play(200);
    expect(presenter.commands).toEqual([{ deckId: asPresenterSpellsIt, index: 2 }]);
  });

  it('stays put when the new deck is unknown and nothing may adopt it', async () => {
    const presenter = MemoryPresenter.fromItems([song]);
    presenter.addDeck({ id: 'announce', title: 'Announcements', slides: [{ text: 'Welcome' }] });
    const r = rig({ items: [song], presenter });
    await r.engine.start();
    presenter.operatorOpen('announce', 0);
    await r.reconcile();
    await settle();
    expect(r.engine.status().item).toMatchObject({ id: 'song' });
    expect(eventsOf(r.events, 'item.end')).toEqual([]);
  });

  it('does not follow the presenter when told not to, but switches on request', async () => {
    const r = rig({ policy: { followPresenter: false } });
    await r.engine.start();
    r.presenter.operatorOpen('sermon', 0);
    await r.reconcile();
    await settle();
    expect(r.engine.status().item).toMatchObject({ id: 'song' });

    await r.engine.selectItem('sermon');
    expect(r.engine.status().item).toMatchObject({ id: 'sermon' });
    await expect(r.engine.selectItem('nope')).rejects.toThrow('no item nope');
  });

  it('stays on an item a person chose although the presenter still has another deck live', async () => {
    const r = rig({ scripts: { sermon: [{ atMs: 2500, propose: 1 }] } });
    await r.engine.start();
    r.presenter.operatorGoTo(0);
    await r.reconcile();
    expect(r.engine.status().item).toMatchObject({ id: 'song' });

    // The person says the sermon has begun; the presenter still shows the song.
    await r.engine.selectItem('sermon');
    expect(r.engine.status().item).toMatchObject({ id: 'sermon' });
    await r.reconcile();
    await r.reconcile();
    await settle();
    expect(r.engine.status().item).toMatchObject({ id: 'sermon' });
    expect(r.presenter.screen.deck?.id).toBe('song');

    // Seeker's first slide of the sermon brings the presenter over, and from there the presenter leads again.
    await r.play(2600);
    expect(r.presenter.screen).toMatchObject({ deck: { id: 'sermon' }, index: 1 });
    await r.reconcile();
    r.presenter.operatorOpen('song', 2);
    await r.reconcile();
    await settle();
    expect(r.engine.status().item).toMatchObject({ id: 'song' });
  });

  it('lets the presenter lead on from a chosen item to a third deck', async () => {
    const presenter = MemoryPresenter.fromItems([song, sermon]);
    presenter.addDeck({
      id: 'announce',
      title: 'Announcements',
      slides: [{ text: 'Welcome to the service' }],
    });
    const r = rig({ presenter, adoptDeck: true });
    await r.engine.start();
    await r.engine.selectItem('sermon');
    await r.reconcile();
    expect(r.engine.status().item).toMatchObject({ id: 'sermon' });
    presenter.operatorOpen('announce', 0);
    await r.reconcile();
    await settle();
    expect(r.engine.status().item).toMatchObject({ id: 'adopted-announce' });
  });

  it('stops the clock when it stops', async () => {
    const r = rig({});
    await r.engine.start();
    await r.clock.advance(5000);
    await r.engine.stop();
    const elapsed = r.engine.status().elapsedMs;
    expect(elapsed).toBeGreaterThanOrEqual(5000);
    await r.clock.advance(60_000);
    expect(r.engine.status().elapsedMs).toBe(elapsed);
  });

  it('fills in an item whose slides come from the presenter once its deck is live', async () => {
    const pending: Item = { id: 'pending', kind: 'song', title: 'Amazing Grace', cues: [] };
    const presenter = MemoryPresenter.fromItems([song]);
    const clock = new ManualClock();
    const audio = new TestAudio();
    const engine = new Engine({
      plan: { id: 'p', title: 'Sunday', items: [pending] },
      presenter,
      audio,
      clock,
      createBrain: () => new ScriptedBrain([]),
      resolveItem: (item, deck) => ({
        ...item,
        cues: deck.slides
          .filter((slide) => slide.enabled)
          .map((slide) => ({
            index: slide.index,
            label: slide.label,
            text: slide.text,
            match: 'verbatim' as const,
          })),
      }),
    });
    await engine.start();
    // Matched by title, filled from the deck, and tied to it.
    expect(engine.plan.items[0]).toMatchObject({ id: 'pending', deck: { id: 'song' } });
    expect(engine.plan.items[0]!.cues.map((cue) => cue.index)).toEqual([0, 1, 2, 3, 5]);
    await engine.stop();
  });

  it('ignores a proposal that arrives for an item that has ended', async () => {
    const r = rig({ scripts: { song: [{ atMs: 100, propose: 1 }] } });
    await r.engine.start();
    const old = r.brains[0]!;
    r.presenter.operatorOpen('sermon', 0);
    await r.reconcile();
    await settle();
    // The old brain is no longer listened to at all.
    old.pushAudio({ pcm: Buffer.alloc(AUDIO_FRAME_BYTES), offsetMs: 100 });
    await settle();
    expect(decisions(r.events)).toEqual([]);
  });
});

describe('stopping', () => {
  it('stops when the audio ends', async () => {
    const r = rig({});
    await r.engine.start();
    await r.play(200);
    r.audio.end();
    await settle();
    await settle();
    expect(r.engine.state).toBe('stopped');
    expect(eventsOf(r.events, 'engine.state').at(-1)).toMatchObject({
      state: 'stopped',
      detail: 'audio ended',
    });
    expect(eventsOf(r.events, 'item.end').at(-1)).toMatchObject({ itemId: 'song', reason: 'audio ended' });
  });

  it('stops at the session limit', async () => {
    const r = rig({ policy: { maxSessionMs: 60_000 } });
    await r.engine.start();
    await r.clock.advance(60_000);
    await settle();
    await settle();
    expect(r.engine.state).toBe('stopped');
    expect(eventsOf(r.events, 'note').map((event) => event.text)).toContain(
      'Stopping: the session reached its 1 minute limit',
    );
  });

  it('adds up the usage of every item and can be stopped twice', async () => {
    const r = rig({});
    await r.engine.start();
    await r.play(2000);
    r.presenter.operatorOpen('sermon', 0);
    await r.reconcile();
    await settle();
    await r.play(5000);
    const usage = await r.engine.stop('service over');
    expect(usage.audioSeconds).toBe(2 + 3);
    expect(r.audio.stopped).toBe(true);
    await expect(r.engine.stop()).resolves.toEqual(usage);
    expect(r.engine.status().state).toBe('stopped');
    // After stopping, requests are refused rather than thrown.
    expect(await r.engine.goTo(1)).toMatchObject({ fired: false, reason: 'stale_item' });
  });

  it('reports audio levels about once a second', async () => {
    const r = rig({});
    await r.engine.start();
    await r.play(2000);
    const levels = eventsOf(r.events, 'audio.level');
    expect(levels).toHaveLength(2);
    expect(levels[0]!.peak).toBeGreaterThan(0);
  });
});

describe('the event log', () => {
  it('numbers and times every event and replays the recent past to a late listener', async () => {
    const r = rig({ scripts: { song: [{ atMs: 100, propose: 1 }] } });
    await r.engine.start();
    await r.play(300);
    const seqs = r.events.map((event) => event.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(r.events.every((event) => typeof event.t === 'number' && event.at.endsWith('Z'))).toBe(true);
    const recent = r.engine.log.recent();
    expect(recent.some((event) => event.type === 'decision')).toBe(true);
    expect(r.engine.log.recent(recent.at(-1)!.seq)).toEqual([]);
  });
});
