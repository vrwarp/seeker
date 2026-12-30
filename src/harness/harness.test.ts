import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScriptedBrain, type ScriptStep } from '../brain/scripted.ts';
import { ManualClock } from '../core/clock.ts';
import type { BrainContext, Item, Plan } from '../core/types.ts';
import { Engine } from '../engine/engine.ts';
import { MemoryPresenter } from '../presenter/memory.ts';
import { settle, TestAudio, until } from '../testing/fakes.ts';
import type { FollowHost } from './follow.ts';
import { SeekerHarness } from './harness.ts';

const song: Item = {
  id: 'song',
  kind: 'song',
  title: 'Amazing Grace',
  deck: { driver: 'memory', id: 'song' },
  cues: [
    { index: 0, label: 'Verse 1', text: 'Amazing grace how sweet the sound', match: 'verbatim' },
    { index: 1, label: 'Verse 1', text: 'I once was lost but now am found', match: 'verbatim' },
    { index: 2, label: 'Chorus', text: 'Through many dangers', match: 'verbatim' },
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
  ],
};
const plan: Plan = { id: 'plan', title: 'Sunday 27 December', items: [song, sermon] };

/** One process's worth of Seeker: presenter, audio, and the host that builds engines for the follow task. */
function world(script: ScriptStep[] = [], options: { failStart?: string } = {}) {
  const presenter = MemoryPresenter.fromItems(plan.items);
  const audio = new TestAudio();
  const clock = new ManualClock();
  const builds: Parameters<FollowHost['buildEngine']>[0][] = [];
  const contexts: BrainContext[] = [];
  let engine: Engine | null = null;
  const host: FollowHost = {
    buildEngine: (resume) => {
      builds.push(resume);
      return new Engine({
        plan,
        presenter,
        audio,
        clock,
        policy: { armed: resume.armed },
        resuming: resume.resuming,
        ...(resume.itemId ? { startItemId: resume.itemId } : {}),
        createBrain: () => {
          const brain = new ScriptedBrain(script);
          const start = brain.start.bind(brain);
          brain.start = async (context) => {
            if (options.failStart) throw new Error(options.failStart);
            contexts.push(context);
            await start(context);
          };
          return brain;
        },
      });
    },
    onEngine: (live) => {
      engine = live;
    },
  };
  return {
    presenter,
    audio,
    clock,
    builds,
    contexts,
    host,
    engine: () => engine,
    async play(frames: number) {
      for (let i = 0; i < frames; i += 1) {
        audio.push();
        await settle(3);
      }
      await settle();
    },
  };
}

let dir: string;
let open: SeekerHarness[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'seeker-harness-'));
  open = [];
});

afterEach(async () => {
  for (const harness of open) await harness.close().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

async function harnessFor(
  w: ReturnType<typeof world>,
  options: Partial<Parameters<typeof SeekerHarness.open>[0]> = {},
): Promise<SeekerHarness> {
  const harness = await SeekerHarness.open({ store: 'memory', host: w.host, ...options });
  open.push(harness);
  return harness;
}

describe('following a service durably', () => {
  it('starts idle, goes live, and keeps the state of the service in the store', async () => {
    const w = world([{ atMs: 200, propose: 1, reason: 'heard: I once was lost' }]);
    const harness = await harnessFor(w);
    expect(await harness.service()).toMatchObject({ status: 'idle', starts: 0, taskId: null });

    expect(await harness.follow(plan.title)).toEqual({ resumed: false });
    await until(() => w.engine() !== null && w.engine()!.state === 'following');
    expect(harness.engine).toBe(w.engine());
    expect(w.builds).toEqual([{ itemId: null, armed: false, resuming: false }]);

    w.engine()!.arm('test');
    await w.play(4);
    await until(async () => (await harness.service()).fired === 1);
    expect(await harness.service()).toMatchObject({
      status: 'live',
      planTitle: 'Sunday 27 December',
      itemId: 'song',
      itemTitle: 'Amazing Grace',
      currentIndex: 1,
      armed: true,
      starts: 1,
      fired: 1,
      lastError: null,
    });
    expect((await harness.service()).taskId).not.toBeNull();
  });

  it('writes a readable record, oldest first, without the noise', async () => {
    const w = world([
      { atMs: 100, propose: 1, reason: 'heard: I once was lost' },
      { atMs: 100, propose: 1 }, // the same slide again: not worth a line
      { atMs: 200, propose: 9 },
    ]);
    const harness = await harnessFor(w);
    await harness.follow(plan.title);
    await until(() => w.engine()?.state === 'following');
    w.engine()!.arm('desk');
    await w.play(4);
    w.presenter.operatorGoTo(2);
    await w.clock.advance(1000);
    await settle();
    await until(async () => (await harness.records()).some((record) => record.kind === 'override'));

    const records = await harness.records();
    expect(records.map((record) => record.text)).toEqual([
      'Presenter: in-memory presenter',
      'Following "Amazing Grace" (song, 3 slides)',
      'Disarmed by start',
      'Armed by desk',
      'Slide 2 shown by model (heard: I once was lost)',
      'Slide 10 from model not shown: out_of_range',
      'A person moved to slide 3; automatic changes wait 5 s',
    ]);
    expect(records[4]).toMatchObject({ kind: 'slide', itemId: 'song', index: 1, source: 'model' });
    expect((await harness.records(2)).map((record) => record.kind)).toEqual(['refused', 'override']);
  });

  it('ends the service for good on a deliberate stop', async () => {
    const w = world();
    const harness = await harnessFor(w);
    await harness.follow(plan.title);
    await until(() => w.engine()?.state === 'following');
    await w.play(12);
    void w.engine()!.stop('stopped by the operator');
    const result = await harness.finished();
    expect(result).toMatchObject({ fired: 0, reason: 'stopped by the operator' });
    expect(await harness.service()).toMatchObject({ status: 'ended', taskId: null });
    expect((await harness.service()).endedAt).not.toBeNull();
    expect((await harness.records()).at(-1)).toMatchObject({
      kind: 'service',
      text: 'Service ended: stopped by the operator',
    });
    expect(harness.engine).toBeNull();
    // Following again starts a new service; nothing is resumed.
    expect(await harness.follow(plan.title)).toEqual({ resumed: false });
  });

  it('records a service that could not start, and reports why', async () => {
    const w = world([], { failStart: 'API key not valid. Please pass a valid API key.' });
    const harness = await harnessFor(w);
    await harness.follow(plan.title);
    await expect(harness.finished()).rejects.toThrow('API key not valid');
    expect(await harness.service()).toMatchObject({
      status: 'ended',
      lastError: 'API key not valid. Please pass a valid API key.',
    });
  });
});

describe('surviving a crash', () => {
  it('resumes an interrupted service on the same item, armed as it was, and tells the model it is resuming', async () => {
    const store = join(dir, 'service.sqlite');
    // The first process: follows the song, is armed, shows slide 2, then dies without a word.
    const first = world([{ atMs: 100, propose: 1 }]);
    const before = await SeekerHarness.open({ store, host: first.host });
    await before.follow(plan.title);
    await until(() => first.engine()?.state === 'following');
    first.engine()!.arm('desk');
    await first.play(3);
    await until(async () => (await before.service()).currentIndex === 1);
    // No close(): the process is gone. (The abandoned objects stay idle: their clock never moves.)

    // The second process opens the same store.
    const second = world();
    await second.presenter.connect();
    second.presenter.operatorGoTo(1); // the presenter still shows what it showed
    const after = await SeekerHarness.open({ store, host: second.host });
    open.push(after);
    expect(await after.service()).toMatchObject({
      status: 'live',
      itemId: 'song',
      currentIndex: 1,
      armed: true,
    });

    expect(await after.follow(plan.title)).toEqual({ resumed: true });
    await until(() => second.engine()?.state === 'following');
    expect(second.builds).toEqual([{ itemId: 'song', armed: true, resuming: true }]);
    expect(second.contexts[0]).toMatchObject({ resuming: true, currentIndex: 1 });
    expect(second.contexts[0]!.item.id).toBe('song');
    expect(second.engine()!.armed).toBe(true);
    await until(async () => (await after.service()).starts === 2);
    const texts = (await after.records()).map((record) => record.text);
    expect(texts).toContain('Resumed after an interruption (start 2)');
    expect(texts).toContain('Slide 2 shown by model');
  });

  it('hands over which part of the service it was, and since when', async () => {
    const store = join(dir, 'service.sqlite');
    const first = world();
    const before = await SeekerHarness.open({ store, host: first.host });
    await before.follow(plan.title);
    await until(() => first.engine()?.state === 'following');
    first.engine()!.log.emit({ type: 'service.part', part: 'sermon' });
    first.engine()!.arm('desk');
    await until(async () => (await before.service()).armed);

    const second = world();
    const after = await SeekerHarness.open({ store, host: second.host });
    open.push(after);
    expect(await after.follow(plan.title)).toEqual({ resumed: true });
    await until(() => second.engine()?.state === 'following');
    expect(second.builds[0]).toMatchObject({
      resuming: true,
      part: { part: 'sermon' },
    });
    expect(Date.parse(second.builds[0]!.part!.at)).toBe(first.clock.wall().getTime());
  });

  it('hands over what following a speaker has cost, so that a restart is no new budget', async () => {
    const store = join(dir, 'service.sqlite');
    const first = world();
    const before = await SeekerHarness.open({ store, host: first.host });
    await before.follow(plan.title);
    await until(() => first.engine()?.state === 'following');
    first.engine()!.log.emit({
      type: 'speaker.answer',
      ...{ index: 1, shown: 0, tookMs: 800, promptTokens: 5000, cachedTokens: 4800 },
      ...{ costUsd: 0.001, spentUsd: 0.07 },
    });
    first.engine()!.arm('desk');
    await until(async () => (await before.service()).armed);

    const second = world();
    const after = await SeekerHarness.open({ store, host: second.host });
    open.push(after);
    await after.follow(plan.title);
    await until(() => second.engine()?.state === 'following');
    expect(second.builds[0]).toMatchObject({ resuming: true, speakerUsd: 0.07 });
  });

  it('starts afresh instead when asked to', async () => {
    const store = join(dir, 'service.sqlite');
    const first = world();
    const before = await SeekerHarness.open({ store, host: first.host });
    await before.follow(plan.title);
    await until(() => first.engine()?.state === 'following');

    const second = world();
    const after = await SeekerHarness.open({ store, host: second.host });
    open.push(after);
    expect(await after.follow('Evening service', { fresh: true })).toEqual({ resumed: false });
    await until(() => second.engine()?.state === 'following');
    expect(second.builds).toEqual([{ itemId: null, armed: false, resuming: false }]);
    await until(async () => (await after.service()).planTitle === 'Evening service');
    expect(await after.service()).toMatchObject({ status: 'live', starts: 1 });
  });

  it('does not resume a service that was stopped properly', async () => {
    const store = join(dir, 'service.sqlite');
    const first = world();
    const before = await SeekerHarness.open({ store, host: first.host });
    await before.follow(plan.title);
    await until(() => first.engine()?.state === 'following');
    await before.close(); // stops the service and closes the store

    const second = world();
    const after = await SeekerHarness.open({ store, host: second.host });
    open.push(after);
    expect(await after.service()).toMatchObject({ status: 'ended' });
    expect(await after.follow(plan.title)).toEqual({ resumed: false });
    await until(() => second.engine()?.state === 'following');
    expect(second.builds).toEqual([{ itemId: null, armed: false, resuming: false }]);
  });
});

describe('the copilot', () => {
  function scripted() {
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'faux-1' }] });
    const models = createModels();
    models.setProvider(faux.provider);
    return { faux, models, copilot: { provider: 'faux', modelId: 'faux-1' } };
  }
  const calls = (name: string, args: Record<string, unknown>) =>
    fauxAssistantMessage([fauxToolCall(name, args as never)], { stopReason: 'toolUse' });

  it('is off unless a model is configured', async () => {
    const harness = await harnessFor(world());
    expect(harness.copilotEnabled).toBe(false);
    await expect(harness.ask('hello')).rejects.toThrow('not configured');
  });

  it('looks at the live service through its tools before it answers', async () => {
    const { faux, models, copilot } = scripted();
    const w = world([{ atMs: 100, propose: 1, reason: 'heard: I once was lost' }]);
    const harness = await harnessFor(w, { models, copilot });
    await harness.follow(plan.title);
    await until(() => w.engine()?.state === 'following');
    w.engine()!.arm('desk');
    await w.play(3);

    const seen: string[] = [];
    faux.setResponses([
      calls('seeker_status', {}),
      calls('seeker_recent', { count: 3 }),
      calls('seeker_plan', {}),
      (context) => {
        for (const message of context.messages) {
          if (message.role !== 'toolResult') continue;
          for (const block of message.content) if (block.type === 'text') seen.push(block.text);
        }
        return fauxAssistantMessage('Slide 2 is up; the model heard "I once was lost".');
      },
    ]);
    expect(await harness.ask('where are we and why?')).toBe(
      'Slide 2 is up; the model heard "I once was lost".',
    );
    expect(seen[0]).toContain('Following: "Amazing Grace" (song)');
    expect(seen[0]).toContain('Slide showing: 2');
    expect(seen[0]).toContain('Automatic slide changes: on (armed)');
    expect(seen[1]).toContain('Slide 2 shown by model (heard: I once was lost)');
    expect(seen[2]).toContain('- Amazing Grace (song, 3 slides)  <- following');
    expect(seen[2]).toContain('3. [Chorus] Through many dangers');
  });

  it('changes slides through the same arbiter as everything else, marked as the copilot', async () => {
    const { faux, models, copilot } = scripted();
    const w = world();
    const harness = await harnessFor(w, { models, copilot });
    await harness.follow(plan.title);
    await until(() => w.engine()?.state === 'following');

    faux.setResponses([calls('seeker_show_slide', { slide: 3 }), fauxAssistantMessage('Slide 3 is up.')]);
    expect(await harness.ask('go to the chorus')).toBe('Slide 3 is up.');
    expect(w.presenter.commands).toEqual([{ deckId: 'song', index: 2 }]);
    await until(async () => (await harness.records()).some((record) => record.source === 'copilot'));
    expect((await harness.records()).find((record) => record.source === 'copilot')).toMatchObject({
      kind: 'slide',
      text: 'Slide 3 shown by copilot (requested)',
    });

    faux.setResponses([calls('seeker_step', { direction: 'previous' }), fauxAssistantMessage('Back one.')]);
    await harness.ask('back one');
    expect(w.presenter.commands.at(-1)).toEqual({ deckId: 'song', index: 1 });

    faux.setResponses([calls('seeker_arm', { armed: 'on' }), fauxAssistantMessage('Armed.')]);
    await harness.ask('take over');
    expect(w.engine()!.armed).toBe(true);
    faux.setResponses([calls('seeker_arm', { armed: 'off' }), fauxAssistantMessage('Watching only.')]);
    await harness.ask('hands off');
    expect(w.engine()!.armed).toBe(false);
  });

  it('tells the model plainly when a slide does not exist or nothing is live', async () => {
    const { faux, models, copilot } = scripted();
    const w = world();
    const harness = await harnessFor(w, { models, copilot });
    const results: string[] = [];
    const capture = (context: { messages: { role: string; content: unknown }[] }) => {
      for (const message of context.messages) {
        if (message.role !== 'toolResult') continue;
        for (const block of message.content as { type: string; text?: string }[]) {
          if (block.type === 'text' && block.text) results.push(block.text);
        }
      }
      return fauxAssistantMessage('ok');
    };

    faux.setResponses([calls('seeker_show_slide', { slide: 1 }), capture]);
    await harness.ask('slide 1');
    expect(results.at(-1)).toContain('Seeker is not following a service right now.');

    await harness.follow(plan.title);
    await until(() => w.engine()?.state === 'following');
    results.length = 0;
    faux.setResponses([calls('seeker_show_slide', { slide: 42 }), capture]);
    await harness.ask('slide 42');
    expect(results.at(-1)).toContain('There is no slide 42; "Amazing Grace" has 3.');
    expect(w.presenter.commands).toEqual([]);
  });
});
