import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AUDIO_FRAME_BYTES,
  type BrainContext,
  type BrainEvent,
  type Decision,
  type Item,
  type Plan,
} from '../core/types.ts';
import { Duplex1Brain, type Duplex1Options, SPOKEN_CALL_PREFIX } from './duplex1.ts';
import { MockLiveServer } from './live/mock-server.ts';
import { DUPLEX_1 } from './live/protocol.ts';

const item: Item = {
  id: '01-song',
  kind: 'song',
  title: 'Amazing Grace',
  arrangement: ['Verse 1', 'Chorus'],
  cues: [
    { index: 0, label: 'Verse 1', text: 'Amazing grace how sweet the sound', match: 'verbatim' },
    // Deck slide 1 is disabled: the model's "slide 2" is deck index 2.
    { index: 2, label: 'Verse 1', text: 'I once was lost but now am found', match: 'verbatim' },
    { index: 3, label: 'Chorus', text: 'Through many dangers', match: 'verbatim' },
  ],
};
const plan: Plan = { id: 'p', title: 'Sunday', items: [item] };
const context = (patch: Partial<BrainContext> = {}): BrainContext => ({
  plan,
  item,
  currentIndex: 0,
  resuming: false,
  ...patch,
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await sleep(10);
  }
}

function decision(patch: Partial<Decision>): Decision {
  return {
    proposal: { id: 'x', source: 'model', itemId: item.id, index: 2, at: 0 },
    allow: true,
    reason: 'ok',
    fired: true,
    currentIndex: 2,
    ...patch,
  };
}

let server: MockLiveServer;
let brains: Duplex1Brain[];

beforeEach(async () => {
  server = await MockLiveServer.start({ statusIntervalMs: 0 });
  brains = [];
});

afterEach(async () => {
  for (const brain of brains) await brain.stop().catch(() => undefined);
  await server.close();
});

function make(options: Partial<Duplex1Options> = {}): { brain: Duplex1Brain; events: BrainEvent[] } {
  const brain = new Duplex1Brain({
    endpoint: { apiKey: 'test-key', baseUrl: server.baseUrl },
    session: { keepaliveAfterMs: 10_000, reattachDelaysMs: [0, 20], completeTimeoutMs: 300 },
    ...options,
  });
  brains.push(brain);
  const events: BrainEvent[] = [];
  brain.on((event) => events.push(event));
  return { brain, events };
}

const proposals = (events: BrainEvent[]) => events.filter((event) => event.type === 'proposal');
const statuses = (events: BrainEvent[]) =>
  events.flatMap((event) => (event.type === 'status' ? [event.status] : []));

describe('starting', () => {
  it('creates a Duplex 1 interaction for the item: instruction, one tool, low thinking, 16 kHz audio', async () => {
    const { brain, events } = make();
    await brain.start(context());
    const body = server.last.body;
    expect(body.model).toBe(DUPLEX_1);
    expect(body.store).toBe(false);
    expect(body.system_instruction).toBe(brain.systemInstruction);
    expect(body.system_instruction).toContain('slide 2 [Verse 1]: I once was lost but now am found');
    expect(body.tools).toHaveLength(1);
    expect(body.tools![0]).toMatchObject({ type: 'function', name: 'show_slide' });
    expect(body.generation_config).toEqual({
      thinking_level: 'low',
      audio_config: { input_stream: 'audio/pcm;rate=16000' },
    });
    expect(body.input).toBeUndefined();
    expect(statuses(events)).toEqual(['connecting', 'listening']);
    expect(brain.interactionId).toBe(server.last.id);
  });

  it('sends the voice and language as a one-element speech_config array when they are set', async () => {
    const { brain } = make({ voice: 'Fola', thinkingLevel: 'medium' });
    await brain.start(context({ item: { ...item, language: 'en-GB' } }));
    expect(server.last.body.generation_config).toMatchObject({
      thinking_level: 'medium',
      speech_config: [{ voice: 'Fola', language: 'en-GB' }],
    });
  });

  it('seeds the position silently when it resumes an item', async () => {
    const { brain } = make();
    await brain.start(context({ resuming: true, currentIndex: 2 }));
    expect(server.last.body.input).toBe(
      'You are joining partway through. Slide 2 is on the screen now. Carry on from there.',
    );
    expect(server.last.body.input_mode).toBe('silent');
  });

  it('fails loudly when the key is refused, and follows one item only', async () => {
    const bad = make({ endpoint: { apiKey: 'wrong', baseUrl: server.baseUrl } });
    await expect(bad.brain.start(context())).rejects.toThrow(/API key not valid/);
    expect(statuses(bad.events)).toEqual(['connecting', 'failed']);

    const { brain } = make();
    await brain.start(context());
    await expect(brain.start(context())).rejects.toThrow(/one item/);
  });
});

describe('function calls', () => {
  it('turns show_slide into a proposal for the deck index and answers with what is showing', async () => {
    const { brain, events } = make();
    await brain.start(context());
    const mock = server.last;
    const callId = mock.functionCall('show_slide', { slide: 2, heard: 'I once was lost' });
    await until(() => proposals(events).length === 1);
    expect(proposals(events)[0]).toEqual({
      type: 'proposal',
      index: 2,
      callId,
      reason: 'heard: I once was lost',
    });

    brain.resolve(callId, decision({ allow: true, currentIndex: 2 }));
    await until(() => mock.functionResults.length === 1);
    expect(mock.functionResults[0]).toEqual({
      call_id: callId,
      name: 'show_slide',
      is_error: false,
      result: { ok: true, showing: 2 },
    });
  });

  it('tells the model why a slide was not shown, in the numbering the model knows', async () => {
    const { brain, events } = make();
    await brain.start(context());
    const mock = server.last;
    const callId = mock.functionCall('show_slide', { slide: 3 });
    await until(() => proposals(events).length === 1);
    brain.resolve(
      callId,
      decision({ allow: false, reason: 'operator_override', fired: false, currentIndex: 0 }),
    );
    await until(() => mock.functionResults.length === 1);
    expect(mock.functionResults[0]!.result).toEqual({
      ok: false,
      showing: 1,
      why: 'A person is choosing the slides for a moment. Keep listening.',
    });
  });

  it('accepts the slide number as a string, as models sometimes send it', async () => {
    const { brain, events } = make();
    await brain.start(context());
    server.last.functionCall('show_slide', { slide: '3' });
    await until(() => proposals(events).length === 1);
    expect(proposals(events)[0]).toMatchObject({ index: 3, reason: 'function call' });
  });

  it('answers a slide that does not exist itself and proposes nothing', async () => {
    const { brain, events } = make();
    await brain.start(context());
    const mock = server.last;
    mock.functionCall('show_slide', { slide: 99 });
    mock.functionCall('show_slide', {});
    await until(() => mock.functionResults.length === 2);
    expect(mock.functionResults[0]!.result).toEqual({
      ok: false,
      showing: 1,
      why: 'There is no slide 99. Slides are numbered 1 to 3.',
    });
    expect(proposals(events)).toEqual([]);
    expect(events.filter((event) => event.type === 'error')).toHaveLength(2);
    expect(events.every((event) => event.type !== 'error' || event.fatal === false)).toBe(true);
  });

  it('answers a tool it never declared with an error result', async () => {
    const { brain, events } = make();
    await brain.start(context());
    const mock = server.last;
    mock.functionCall('next_slide', {});
    await until(() => mock.functionResults.length === 1);
    expect(mock.functionResults[0]).toMatchObject({ name: 'next_slide', is_error: true });
    expect(proposals(events)).toEqual([]);
  });
});

describe('spoken cues', () => {
  it('proposes the slide the model names aloud, with nothing to answer', async () => {
    const { brain, events } = make();
    await brain.start(context());
    const mock = server.last;
    mock.say('slide three');
    await until(() => proposals(events).length === 1);
    const proposal = proposals(events)[0]!;
    expect(proposal).toMatchObject({ index: 3, reason: 'said "slide 3"' });
    expect(proposal.type === 'proposal' && proposal.callId.startsWith(SPOKEN_CALL_PREFIX)).toBe(true);

    brain.resolve(proposal.type === 'proposal' ? proposal.callId : '', decision({ currentIndex: 3 }));
    await sleep(50);
    expect(mock.functionResults).toEqual([]);
  });

  it('survives the documented bug: the model says it and never calls the tool', async () => {
    const { brain, events } = make();
    await brain.start(context());
    server.last.say('Sure, slide 2.');
    await until(() => proposals(events).length === 1);
    expect(proposals(events)[0]).toMatchObject({ index: 2 });
  });

  it('ignores a spoken number that is not a slide, and all speech in the quiet profile', async () => {
    const loud = make();
    await loud.brain.start(context());
    server.last.say('slide forty.');
    await sleep(60);
    expect(proposals(loud.events)).toEqual([]);

    const quiet = make({ profile: { style: 'quiet' } });
    await quiet.brain.start(context());
    server.last.say('slide 2.');
    await sleep(60);
    expect(proposals(quiet.events)).toEqual([]);
    expect(quiet.brain.systemInstruction).toContain('Never speak');
  });
});

describe('transcripts, usage and audio', () => {
  it('relabels the room and the model, and keeps interim guesses marked', async () => {
    const { brain, events } = make();
    await brain.start(context());
    server.last.transcript('user', 'amazing grace', { interim: ['amazing'] });
    server.last.transcript('model', 'okay');
    await until(() => events.filter((event) => event.type === 'transcript').length === 3);
    expect(events.filter((event) => event.type === 'transcript')).toEqual([
      { type: 'transcript', source: 'room', text: 'amazing', final: false, streamId: 'tr_0' },
      { type: 'transcript', source: 'room', text: 'amazing grace', final: true, streamId: 'tr_0' },
      { type: 'transcript', source: 'model', text: 'okay', final: true, streamId: 'tr_1' },
    ]);
  });

  it('reports cost from the counters the API sends', async () => {
    const { brain, events } = make();
    await brain.start(context());
    server.last.emit({
      event_type: 'interaction.status_update',
      status: 'in_progress',
      usage: {
        total_audio_seconds: 600,
        total_input_tokens: 10_000,
        total_output_tokens: 1000,
        total_thought_tokens: 1000,
      },
    });
    await until(() => events.some((event) => event.type === 'usage'));
    const usage = events.find((event) => event.type === 'usage');
    expect(usage).toEqual({
      type: 'usage',
      usage: {
        audioSeconds: 600,
        audioVideoSeconds: 0,
        thinkingInputTokens: 10_000,
        thinkingOutputTokens: 2000,
        // 10 minutes at $0.09, 10k input tokens at $1.50/M, 2k output tokens at $7.50/M.
        estimatedCostUsd: expect.closeTo(0.9 + 0.015 + 0.015, 6),
      },
    });
  });

  it('forwards room audio', async () => {
    const { brain } = make();
    await brain.start(context());
    brain.pushAudio({ pcm: Buffer.alloc(AUDIO_FRAME_BYTES, 3), offsetMs: 0 });
    await until(() => server.last.audioChunks === 1);
    expect(server.last.audioBytes).toBe(AUDIO_FRAME_BYTES);
  });

  it('passes wire frames through only when asked', async () => {
    const off = make();
    await off.brain.start(context());
    expect(off.events.some((event) => event.type === 'wire')).toBe(false);

    const on = make({ wire: true });
    await on.brain.start(context());
    expect(on.events.some((event) => event.type === 'wire')).toBe(true);
  });
});

describe('losing the interaction', () => {
  it('creates a new one, seeded with the slide that is on screen, and carries on', async () => {
    const { brain, events } = make();
    await brain.start(context());
    const first = server.last;
    first.emit({ event_type: 'interaction.status_update', usage: { total_audio_seconds: 120 } });
    await until(() => events.some((event) => event.type === 'usage'));
    brain.notifyPosition(3, 'tracker');

    first.terminate();
    await until(() => server.interactions.size === 2 && statuses(events).at(-1) === 'listening');
    const second = server.last;
    expect(second.id).not.toBe(first.id);
    expect(second.body.input).toBe(
      'You are joining partway through. Slide 3 is on the screen now. Carry on from there.',
    );
    expect(second.body.input_mode).toBe('silent');
    expect(second.body.system_instruction).toBe(first.body.system_instruction);
    expect(statuses(events)).toContain('reconnecting');
    expect(brain.interactionId).toBe(second.id);

    second.functionCall('show_slide', { slide: 1 });
    await until(() => proposals(events).length === 1);

    // Usage adds up across the two interactions.
    second.emit({ event_type: 'interaction.status_update', usage: { total_audio_seconds: 30 } });
    await until(() => events.filter((event) => event.type === 'usage').length === 2);
    const last = events.filter((event) => event.type === 'usage').at(-1);
    expect(last).toMatchObject({ usage: { audioSeconds: 150 } });
  });

  it('gives up with a fatal error when the API will not create another', async () => {
    const { brain, events } = make({ maxRecreations: 2 });
    await brain.start(context());
    server.failNextCreate(403, 'PERMISSION_DENIED', 'Billing is disabled for this project.');
    server.last.terminate();
    await until(() => statuses(events).at(-1) === 'failed');
    const fatal = events.find((event) => event.type === 'error' && event.fatal);
    expect(fatal).toMatchObject({
      message: expect.stringContaining('Billing is disabled'),
      code: 'PERMISSION_DENIED',
    });
    expect(server.interactions.size).toBe(1);
  });

  it('keeps trying through a capacity error', async () => {
    const { brain, events } = make({ maxRecreations: 3 });
    await brain.start(context());
    server.failNextCreate(429, 'RESOURCE_EXHAUSTED', 'Concurrent session limit reached.');
    server.last.terminate();
    await until(() => server.interactions.size === 2 && statuses(events).at(-1) === 'listening', 5000);
  });
});

describe('stopping', () => {
  it('completes the interaction and returns the usage', async () => {
    const { brain, events } = make();
    await brain.start(context());
    const mock = server.last;
    const usage = await brain.stop();
    expect(mock.state).toBe('completed');
    expect(usage).toEqual({
      audioSeconds: 0,
      audioVideoSeconds: 0,
      thinkingInputTokens: 0,
      thinkingOutputTokens: 0,
      estimatedCostUsd: 0,
    });
    expect(statuses(events).at(-1)).toBe('closed');
    // No new interaction appears after a stop, whatever the server does.
    await sleep(60);
    expect(server.interactions.size).toBe(1);
  });
});
