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
    const { brain } = make({ voice: 'Fola', thinkingLevel: 'medium', profile: { style: 'quiet' } });
    await brain.start(context({ item: { ...item, language: 'en-GB' } }));
    expect(server.last.body.generation_config).toMatchObject({
      thinking_level: 'medium',
      speech_config: [{ voice: 'Fola', language: 'en-GB' }],
    });
  });

  it('has the model speak English when its speech is read for slide numbers, whatever the service is in', async () => {
    // `speech_config.language` is the language the model speaks. "Diapositiva cuatro" would not be read.
    const calling = make();
    await calling.brain.start(context({ item: { ...item, language: 'es-ES' } }));
    expect(server.last.body.generation_config).toMatchObject({ speech_config: [{ language: 'en-US' }] });

    // Asked never to speak, it may as well be set to the language of the service.
    const quiet = make({ profile: { style: 'quiet' } });
    await quiet.brain.start(context({ item: { ...item, language: 'es-ES' } }));
    expect(server.last.body.generation_config).toMatchObject({ speech_config: [{ language: 'es-ES' }] });
  });

  it('lays extra generation_config fields over its own, for an API whose pages do not always agree', async () => {
    const { brain } = make({
      generationConfig: { transcription_config: { language_codes: ['en-US'] }, thinking_level: 'high' },
    });
    await brain.start(context());
    expect(server.last.body.generation_config).toEqual({
      thinking_level: 'high',
      audio_config: { input_stream: 'audio/pcm;rate=16000' },
      transcription_config: { language_codes: ['en-US'] },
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

  it('shows the slide as the number is said, not when the utterance is declared over two seconds later', async () => {
    // The real API, 2026-12-24: " slide", " 1" half a second later, and `output.transcript.stop` two seconds
    // after that. Three slides here, so no longer number could follow.
    const { brain, events } = make();
    await brain.start(context());
    const mock = server.last;
    mock.emit({ event_type: 'output.transcript.start', transcript_id: 'tr_9', source: 'model' });
    mock.emit({
      event_type: 'output.transcript.delta',
      transcript_id: 'tr_9',
      transcription_type: 'final',
      text: ' slide',
    });
    mock.emit({
      event_type: 'output.transcript.delta',
      transcript_id: 'tr_9',
      transcription_type: 'final',
      text: ' 2',
    });
    const began = Date.now();
    await until(() => proposals(events).length === 1);
    expect(Date.now() - began).toBeLessThan(500);
    expect(proposals(events)[0]).toMatchObject({ index: 2, reason: 'said "slide 2"' });
    // The end of the utterance, when it comes, adds nothing.
    mock.emit({ event_type: 'output.transcript.stop', transcript_id: 'tr_9' });
    await sleep(60);
    expect(proposals(events)).toHaveLength(1);
  });

  it('waits a moment, and only a moment, for a number that could be the start of a longer one', async () => {
    const twelve: Item = {
      ...item,
      cues: Array.from({ length: 12 }, (_, index) => ({
        index,
        label: '',
        text: `line number ${index + 1} of the song`,
        match: 'verbatim' as const,
      })),
    };
    const { brain, events } = make({ spokenSettleMs: 150 });
    await brain.start(context({ item: twelve }));
    const mock = server.last;
    const say = (id: string, text: string) =>
      mock.emit({
        event_type: 'output.transcript.delta',
        transcript_id: id,
        transcription_type: 'final',
        text,
      });

    // "slide 1" of twelve could become 10, 11 or 12. Nothing more comes: it was slide 1.
    mock.emit({ event_type: 'output.transcript.start', transcript_id: 'tr_a', source: 'model' });
    say('tr_a', ' slide 1');
    await sleep(60);
    expect(proposals(events)).toEqual([]);
    await until(() => proposals(events).length === 1);
    expect(proposals(events)[0]).toMatchObject({ index: 0 });

    // The second digit comes in time: it is slide 12, and slide 1 is never shown on the way.
    mock.emit({ event_type: 'output.transcript.start', transcript_id: 'tr_b', source: 'model' });
    say('tr_b', ' slide 1');
    await sleep(40);
    say('tr_b', '2');
    await until(() => proposals(events).length === 2);
    await sleep(250);
    expect(proposals(events).map((event) => (event.type === 'proposal' ? event.index : -1))).toEqual([0, 11]);
  });

  it('reads a number the model says across several committed fragments', async () => {
    const { brain, events } = make();
    await brain.start(context());
    server.last.transcript('model', 'slide three', { fragments: ['sl', 'ide ', 'th', 'ree'] });
    await until(() => proposals(events).length === 1);
    expect(proposals(events)[0]).toMatchObject({ index: 3, reason: 'said "slide 3"' });
  });

  it('does not take the room saying "slide two" for the model, even when the transcript arrives unlabelled', async () => {
    const { brain, events } = make();
    await brain.start(context());
    const mock = server.last;
    // Labelled as the room's: never a cue.
    mock.transcript('user', 'now if you look at slide 2 you will see');
    // Unlabelled: its start was sent while the connection was down.
    mock.emit({
      event_type: 'output.transcript.delta',
      transcript_id: 'tr_lost',
      transcription_type: 'final',
      text: 'can we go back to slide 2 please',
    });
    mock.emit({ event_type: 'output.transcript.stop', transcript_id: 'tr_lost' });
    await until(
      () => events.filter((event) => event.type === 'transcript' && event.source === 'room').length === 2,
    );
    await sleep(40);
    expect(proposals(events)).toEqual([]);
  });

  it('ignores a spoken number that is not a slide', async () => {
    const { brain, events } = make();
    await brain.start(context());
    server.last.say('slide forty.');
    await sleep(60);
    expect(proposals(events)).toEqual([]);
  });

  it('reads the call the model says instead of making it, when it was told not to speak', async () => {
    // The real model, 2026-12-24, in the quiet profile: no function call, and "show_slide(2)" said aloud.
    const { brain, events } = make({ profile: { style: 'quiet' } });
    await brain.start(context());
    expect(brain.systemInstruction).toContain('Never speak');
    const mock = server.last;
    mock.transcript('model', 'show_slide(2)');
    await until(() => proposals(events).length === 1);
    const proposal = proposals(events)[0]!;
    expect(proposal).toMatchObject({ index: 2, reason: 'said "slide 2"' });
    // Nothing was called, so there is nothing to answer.
    brain.resolve(proposal.type === 'proposal' ? proposal.callId : '', decision({ currentIndex: 2 }));
    await sleep(40);
    expect(mock.functionResults).toEqual([]);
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

  it('gives up at once, with a fatal error, when the API will not create another and waiting cannot help', async () => {
    for (const [status, code, message] of [
      [403, 'permission_denied', 'Billing is disabled for this project.'],
      [429, 'quota_exceeded', 'You have exceeded your daily quota.'],
    ] as const) {
      const { brain, events } = make();
      await brain.start(context());
      const before = server.requests.length;
      server.failNextCreate(status, code, message, 10);
      server.last.terminate();
      await until(() => statuses(events).at(-1) === 'failed');
      const fatal = events.find((event) => event.type === 'error' && event.fatal);
      expect(fatal).toMatchObject({ message: expect.stringContaining(message), code });
      // Asked once, not ten times.
      expect(server.requests.length - before).toBe(1);
      server.stopFailing();
      await brain.stop();
    }
  });

  it('keeps trying through a rate limit, for as long as it is allowed to', async () => {
    const { brain, events } = make();
    await brain.start(context());
    server.failNextCreate(429, 'rate_limit_exceeded', 'Concurrent session limit reached.', 2);
    server.last.terminate();
    await until(() => server.interactions.size === 2 && statuses(events).at(-1) === 'listening', 6000);
    expect(events.filter((event) => event.type === 'error' && event.fatal)).toEqual([]);
  }, 10_000);

  it('gives up when the API has said "not now" for the whole time it was given', async () => {
    const { brain, events } = make({ recreateForMs: 700 });
    await brain.start(context());
    const before = server.requests.length;
    server.failNextCreate(503, 'service_unavailable', 'The service is temporarily overloaded.', 100);
    const began = Date.now();
    server.last.terminate();
    await until(() => statuses(events).at(-1) === 'failed', 5000);
    // It tried more than once, and it did not sit out a last wait after the time was up.
    expect(server.requests.length - before).toBeGreaterThanOrEqual(2);
    expect(Date.now() - began).toBeLessThan(1500);
    expect(events.find((event) => event.type === 'error' && event.fatal)).toMatchObject({
      message: expect.stringContaining('temporarily overloaded'),
    });
  }, 10_000);

  it('gives up on interactions that keep being lost as soon as they begin', async () => {
    const { brain, events } = make({ maxRecreations: 3 });
    server.onInteraction((interaction) => {
      // Every replacement dies young too.
      if (server.interactions.size > 1) setTimeout(() => interaction.terminate(), 30);
    });
    await brain.start(context());
    server.last.terminate();
    await until(() => statuses(events).at(-1) === 'failed', 6000);
    expect(server.interactions.size).toBe(4); // the first and three replacements
    expect(events.find((event) => event.type === 'error' && event.fatal)).toMatchObject({
      message: expect.stringContaining('3 interactions in a row were lost soon after they began'),
    });
  }, 10_000);

  it('counts afresh once a replacement has held', async () => {
    const { brain, events } = make({ maxRecreations: 1, settledAfterMs: 80 });
    await brain.start(context());
    for (let lost = 1; lost <= 3; lost += 1) {
      await sleep(120); // longer than `settledAfterMs`: this one was a good one
      server.last.terminate();
      await until(() => server.interactions.size === lost + 1 && statuses(events).at(-1) === 'listening');
    }
    expect(events.filter((event) => event.type === 'error' && event.fatal)).toEqual([]);
  });

  it('does not answer the new interaction for a call the lost one made', async () => {
    const { brain, events } = make();
    await brain.start(context());
    const first = server.last;
    const callId = first.functionCall('show_slide', { slide: 2 });
    await until(() => proposals(events).length === 1);
    first.terminate();
    await until(() => server.interactions.size === 2 && statuses(events).at(-1) === 'listening');
    const second = server.last;

    brain.resolve(callId, decision({ currentIndex: 2 }));
    await sleep(60);
    expect(second.functionResults).toEqual([]);
    expect(first.functionResults).toEqual([]);

    // The new interaction's own calls are answered as usual, even under the same id.
    const again = second.functionCall('show_slide', { slide: 3 });
    expect(again).toBe(callId);
    await until(() => proposals(events).length === 2);
    brain.resolve(again, decision({ currentIndex: 3 }));
    await until(() => second.functionResults.length === 1);
    expect(second.functionResults[0]).toMatchObject({ call_id: again, result: { ok: true, showing: 3 } });
  });

  it('starts reading the model afresh in a new interaction, whose transcript ids begin again', async () => {
    const { brain, events } = make();
    await brain.start(context());
    const first = server.last;
    // The model has said " slide" and not yet a number when its interaction is lost.
    first.emit({ event_type: 'output.transcript.start', transcript_id: 'tr_0', source: 'model' });
    first.emit({
      event_type: 'output.transcript.delta',
      transcript_id: 'tr_0',
      transcription_type: 'final',
      text: ' slide',
    });
    await until(() => events.some((event) => event.type === 'transcript'));
    first.terminate();
    await until(() => server.interactions.size === 2 && statuses(events).at(-1) === 'listening');
    // The new interaction's first utterance is tr_0 again. Read as more of the old one, " 2" would finish its
    // sentence and show slide 2; read on its own it is just a number.
    expect(server.last.transcript('model', ' 2')).toBe('tr_0');
    await sleep(60);
    expect(proposals(events)).toEqual([]);
    server.last.transcript('model', ' slide 3');
    await until(() => proposals(events).length >= 1);
    await sleep(40);
    expect(proposals(events)).toMatchObject([{ index: 3, reason: 'said "slide 3"' }]);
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

  it('leaves nothing attached and nothing billed when it is stopped while it is still starting', async () => {
    await server.close();
    server = await MockLiveServer.start({ statusIntervalMs: 0, createDelayMs: 120 });
    const { brain, events } = make({ session: { keepaliveAfterMs: 50, completeTimeoutMs: 300 } });
    const starting = brain.start(context()).catch((caught: unknown) => caught);
    await sleep(30);
    await brain.stop();
    expect(await starting).toBeInstanceOf(Error);
    await sleep(350);
    expect(server.interactions.size).toBe(1);
    expect(server.last.connections).toBe(0);
    expect(server.last.audioChunks).toBe(0);
    expect(statuses(events)).toEqual(['connecting', 'closed']);
  });
});
