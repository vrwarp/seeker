/**
 * The seam between the engine and the two parts that decide: the follower (where are we in the song) and the
 * timekeeper (when to switch). What today's pair decides is tested in `engine.test.ts`; here stand-ins say what
 * a later pair might, a switch planned ahead above all, and the engine has to carry it out safely.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { ScriptedBrain, type ScriptStep } from '../brain/scripted.ts';
import { ManualClock } from '../core/clock.ts';
import type {
  Follower,
  FollowerContext,
  FollowerReport,
  HeardWords,
  Item,
  PlannedSwitch,
  ProposalSource,
  SeekerEvent,
  Timekeeper,
  TimekeeperContext,
} from '../core/types.ts';
import { MemoryPresenter } from '../presenter/memory.ts';
import { settle, TestAudio } from '../testing/fakes.ts';
import { Engine, type EnginePolicy, eventsOf } from './engine.ts';

const song: Item = {
  id: 'song',
  kind: 'song',
  title: 'The Harbour Lamp',
  deck: { driver: 'memory', id: 'song' },
  cues: [
    'Lanterns drift across the bay',
    'Every sail is turning home',
    'Morning finds the harbour still',
    'Sing it over stone and foam',
  ].map((text, index) => ({ index, label: `Part ${index + 1}`, text, match: 'verbatim' })),
};

/** Notes what it is told and reports no more than that. */
class NotingFollower implements Follower {
  readonly id = 'noting';
  readonly heard: HeardWords[] = [];
  readonly moves: { index: number; by: ProposalSource | null; at: number }[] = [];
  shown: number | null = null;
  /** Which of the times words are heard are off script, from 0. */
  offScript: number[] = [];
  hear(words: HeardWords): FollowerReport {
    this.heard.push(words);
    return {
      state: this.offScript.includes(this.heard.length - 1) ? 'off_script' : 'in_item',
      at: words.heardAt,
      shown: this.shown,
      places: [],
      journal: { hypotheses: [], nearBoundary: false },
    };
  }
  moved(index: number, by: ProposalSource | null, at: number): void {
    this.shown = index;
    this.moves.push({ index, by, at });
  }
  justSung(): boolean {
    return false;
  }
}

/** Answers from a list: one answer for each time words are heard. */
class ListedTimekeeper implements Timekeeper {
  readonly id = 'listed';
  readonly #answers: (PlannedSwitch | null)[];
  asked = 0;
  readonly moves: number[] = [];
  constructor(answers: (PlannedSwitch | null)[]) {
    this.#answers = [...answers];
  }
  decide(): PlannedSwitch | null {
    this.asked += 1;
    return this.#answers.shift() ?? null;
  }
  moved(index: number): void {
    this.moves.push(index);
  }
}

const show = (index: number, at: number): PlannedSwitch => ({
  index,
  at,
  confidence: 0.8,
  margin: 0.6,
  reason: 'next_line_due',
  label: `Part ${index + 1}`,
});

const engines: Engine[] = [];
afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.stop().catch(() => undefined);
});

/** A song on its first slide; words are heard at the given moments of audio, and the timekeeper answers each. */
async function rig(options: {
  heardAt?: number[];
  script?: ScriptStep[];
  answers: (PlannedSwitch | null)[];
  policy?: Partial<EnginePolicy>;
  delayMs?: number;
}) {
  const clock = new ManualClock();
  const audio = new TestAudio();
  const presenter = MemoryPresenter.fromItems([song]);
  presenter.operatorGoTo(0);
  const follower = new NotingFollower();
  const timekeeper = new ListedTimekeeper(options.answers);
  const contexts: { follower?: FollowerContext; timekeeper?: TimekeeperContext } = {};
  const script = options.script ?? (options.heardAt ?? []).map((atMs) => ({ atMs, say: 'lanterns' }));
  const engine = new Engine({
    plan: { id: 'plan', title: 'Sunday', items: [song] },
    presenter,
    audio,
    clock,
    policy: { armed: true, ...options.policy },
    createBrain: () =>
      new ScriptedBrain(script, options.delayMs === undefined ? {} : { typicalDelayMs: options.delayMs }),
    createFollower: (context) => {
      contexts.follower = context;
      return follower;
    },
    createTimekeeper: (context) => {
      contexts.timekeeper = context;
      return timekeeper;
    },
  });
  engines.push(engine);
  const events: SeekerEvent[] = [];
  engine.on((event) => events.push(event));
  await engine.start();
  return {
    engine,
    clock,
    presenter,
    follower,
    timekeeper,
    contexts,
    events,
    /** Let `ms` pass, a frame of sound at a time. */
    async play(ms: number) {
      for (let past = 0; past < ms; past += 100) {
        audio.push(1);
        await settle(3);
        await clock.advance(100);
        await settle(3);
      }
    },
    fired: () =>
      eventsOf(events, 'decision')
        .filter((event) => event.decision.fired)
        .map((event) => [event.t, event.decision.proposal.index, event.decision.proposal.source]),
    decided: () =>
      eventsOf(events, 'decision').map((event) => [event.decision.proposal.index, event.decision.reason]),
  };
}

describe('a switch planned ahead', () => {
  it('is made at its time, through the arbiter, and recorded as the tracker always was', async () => {
    const r = await rig({ heardAt: [0], answers: [show(1, 730)] });
    await r.play(700);
    expect(r.fired()).toEqual([]);
    await r.play(300);
    expect(r.fired()).toEqual([[730, 1, 'tracker']]);
    expect(eventsOf(r.events, 'proposal')[0]!.proposal).toMatchObject({
      source: 'tracker',
      confidence: 0.8,
      margin: 0.6,
      reason: 'next_line_due',
      label: 'Part 2',
    });
    expect(r.follower.moves).toEqual([
      { index: 0, by: null, at: 0 },
      { index: 1, by: 'tracker', at: 730 },
    ]);
    expect(r.timekeeper.moves).toEqual([1]);
  });

  it('is made at once when its time has come or gone', async () => {
    const r = await rig({ heardAt: [300], answers: [show(1, 100)] });
    await r.play(500);
    expect(r.fired()).toEqual([[300, 1, 'tracker']]);
  });

  it('is replaced by the next answer, and cancelled by an answer of nothing', async () => {
    const replaced = await rig({ heardAt: [0, 200], answers: [show(1, 700), show(2, 900)] });
    await replaced.play(1500);
    expect(replaced.fired()).toEqual([[900, 2, 'tracker']]);

    const cancelled = await rig({ heardAt: [0, 200], answers: [show(1, 700), null] });
    await cancelled.play(1500);
    expect(cancelled.decided()).toEqual([]);
  });

  it('is cancelled by a person at the console, even with no quiet time after them', async () => {
    const r = await rig({ heardAt: [0], answers: [show(1, 700)], policy: { yieldMs: 0 } });
    await r.play(300);
    await r.engine.goTo(3);
    await r.play(1000);
    expect(r.fired()).toEqual([[300, 3, 'operator']]);
    expect(r.presenter.screen.index).toBe(3);
  });

  it('is cancelled by a person at the desk whom the regular look at the screen has not noticed yet', async () => {
    const r = await rig({
      heardAt: [0],
      answers: [show(1, 700)],
      policy: { yieldMs: 0, reconcileMs: 10_000 },
    });
    await r.play(300);
    r.presenter.operatorGoTo(3);
    await r.play(1000);
    expect(r.decided()).toEqual([]);
    expect(r.presenter.screen.index).toBe(3);
    expect(eventsOf(r.events, 'operator.override')).toMatchObject([{ from: 0, to: 3 }]);
    expect(r.follower.moves.at(-1)).toEqual({ index: 3, by: 'operator', at: 700 });
  });

  it('is cancelled when the model changes the slide first', async () => {
    const r = await rig({
      script: [
        { atMs: 0, say: 'lanterns' },
        { atMs: 300, propose: 2 },
      ],
      answers: [show(1, 700)],
    });
    await r.play(1000);
    expect(r.fired()).toEqual([[300, 2, 'model']]);
  });

  it('is judged like any other: held back while a person is in charge, and only noted when disarmed', async () => {
    const yielding = await rig({ heardAt: [400], answers: [show(1, 900)] });
    await yielding.engine.goTo(2);
    await yielding.play(1200);
    expect(yielding.decided()).toEqual([
      [2, 'ok'],
      [1, 'operator_override'],
    ]);

    const watching = await rig({ heardAt: [0], answers: [show(1, 500)], policy: { armed: false } });
    await watching.play(1000);
    expect(watching.decided()).toEqual([[1, 'disarmed']]);
  });

  it('does not outlive the service', async () => {
    const r = await rig({ heardAt: [0], answers: [show(1, 5000)] });
    await r.play(300);
    await r.engine.stop();
    await r.clock.advance(10_000);
    expect(r.decided()).toEqual([]);
  });

  it('is still made when the presenter cannot say what is on screen', async () => {
    const r = await rig({ heardAt: [0], answers: [show(1, 700)], policy: { reconcileMs: 10_000 } });
    r.presenter.currentIndex = async () => {
      throw new Error('no answer');
    };
    await r.play(1000);
    expect(r.fired()).toEqual([[700, 1, 'tracker']]);
  });
});

describe('while the room is off script', () => {
  it('drops the switch that was planned, and makes none whatever the timekeeper says', async () => {
    const r = await rig({ heardAt: [0, 200, 300], answers: [show(1, 700), show(1, 700), show(2, 0)] });
    r.follower.offScript = [1, 2];
    await r.play(1500);
    expect(r.decided()).toEqual([]);
    expect(r.timekeeper.asked).toBe(3); // it still hears about it, to keep its own books
    expect(eventsOf(r.events, 'tracker').map((event) => event.offScript)).toEqual([undefined, true, true]);
  });

  it('goes on as before once the song does', async () => {
    const r = await rig({ heardAt: [0, 200, 400], answers: [show(1, 700), null, show(1, 900)] });
    r.follower.offScript = [1];
    await r.play(1500);
    expect(r.fired()).toEqual([[900, 1, 'tracker']]);
  });
});

describe('what the two are told', () => {
  it('leaves the timekeeper alone when the tracker may not change slides', async () => {
    const r = await rig({ heardAt: [0], answers: [show(1, 0)], policy: { trackerAutofire: false } });
    await r.play(500);
    expect(r.timekeeper.asked).toBe(0);
    expect(r.follower.heard).toHaveLength(1);
    expect(eventsOf(r.events, 'tracker')).toHaveLength(1);
  });

  it('gives them the item, the recognizer’s usual delay and the settings', async () => {
    const r = await rig({
      answers: [],
      delayMs: 900,
      policy: { trackerConfidence: 0.7, advanceAtSlideEnd: false },
    });
    expect(r.contexts.follower).toMatchObject({ item: { id: 'song' }, recognizerDelayMs: 900 });
    expect(r.contexts.timekeeper).toMatchObject({
      item: { id: 'song' },
      recognizerDelayMs: 900,
      settings: { confidence: 0.7, margin: 0.08, showAhead: false },
    });
    const unknown = await rig({ answers: [] });
    expect(unknown.contexts.follower!.recognizerDelayMs).toBeUndefined();
  });

  it('passes on when words were sung, on the engine’s clock, and only when the recognizer knows', async () => {
    const r = await rig({
      script: [
        { atMs: 1000, say: 'lanterns drift', sung: { startMs: 200, endMs: 700 } },
        { atMs: 1200, say: 'across' },
      ],
      answers: [],
    });
    // Sound that is a second in when the clock reads 5.
    await r.clock.advance(4000);
    await r.play(1500);
    // Frames come when they are over, so the first frame's sound began 100 ms before it did.
    expect(r.follower.heard).toEqual([
      { text: 'lanterns drift', heardAt: 5000, sung: { startAt: 4100, endAt: 4600 } },
      { text: 'across', heardAt: 5200 },
    ]);
    const [first, second] = eventsOf(r.events, 'transcript');
    expect(first!.sung).toEqual({ startMs: 200, endMs: 700 });
    expect(second).not.toHaveProperty('sung');
  });
});
