import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AUDIO_FRAME_BYTES } from '../../core/types.ts';
import { LiveApiError } from './http.ts';
import { type MockInteraction, MockLiveServer } from './mock-server.ts';
import { type CreateInteractionBody, DUPLEX_1 } from './protocol.ts';
import { LiveSession, type LiveSessionEvent, type LiveSessionOptions } from './session.ts';

const BODY: CreateInteractionBody = {
  model: DUPLEX_1,
  store: false,
  system_instruction: 'You are a slide operator.',
  tools: [
    {
      type: 'function',
      name: 'show_slide',
      description: 'Show a slide.',
      parameters: { type: 'object', properties: { slide: { type: 'integer' } }, required: ['slide'] },
    },
  ],
  generation_config: { thinking_level: 'low', audio_config: { input_stream: 'audio/pcm;rate=16000' } },
};

const frame = (fill = 1) => Buffer.alloc(AUDIO_FRAME_BYTES, fill);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await sleep(10);
  }
}

let server: MockLiveServer;
let sessions: LiveSession[];

beforeEach(async () => {
  server = await MockLiveServer.start({ statusIntervalMs: 0 });
  sessions = [];
});

afterEach(async () => {
  for (const session of sessions) await session.stop().catch(() => undefined);
  await server.close();
});

function open(options: Partial<LiveSessionOptions> = {}): {
  session: LiveSession;
  events: LiveSessionEvent[];
} {
  const session = new LiveSession({
    endpoint: { apiKey: 'test-key', baseUrl: server.baseUrl },
    create: BODY,
    reattachDelaysMs: [0, 20, 40],
    completeTimeoutMs: 500,
    ...options,
  });
  sessions.push(session);
  const events: LiveSessionEvent[] = [];
  session.on((event) => events.push(event));
  return { session, events };
}

const states = (events: LiveSessionEvent[]) =>
  events.flatMap((event) => (event.type === 'state' ? [event.state] : []));

describe('starting', () => {
  it('creates the interaction over REST, then attaches with interaction.connect', async () => {
    const { session, events } = open();
    await session.start();

    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]).toMatchObject({
      method: 'POST',
      path: '/v1beta/interactions',
      apiKey: 'test-key',
    });
    expect(server.requests[0]!.body).toEqual(BODY);
    const interaction = server.last;
    expect(session.interactionId).toBe(interaction.id);
    expect(interaction.received[0]).toEqual({ event_type: 'interaction.connect', id: interaction.id });
    expect(interaction.state).toBe('connected');
    expect(server.revisions).toEqual(['2026-05-20']);
    expect(states(events)).toEqual(['creating', 'connecting', 'live']);
    expect(session.stats.legs).toBe(1);
  });

  it('rejects with what the API said when the key is wrong, and ends failed', async () => {
    const { session, events } = open({ endpoint: { apiKey: 'wrong', baseUrl: server.baseUrl } });
    const error = await session.start().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(LiveApiError);
    expect((error as LiveApiError).status).toBe(400);
    expect((error as LiveApiError).code).toBe('INVALID_ARGUMENT');
    expect((error as LiveApiError).message).toContain('API key not valid');
    expect((error as LiveApiError).retryable).toBe(false);
    expect(states(events)).toEqual(['creating', 'failed']);
  });

  it('reports a rate limit as retryable, with the documented code', async () => {
    server.failNextCreate(429, 'rate_limit_exceeded', 'Concurrent session limit reached.');
    const { session } = open();
    const error = (await session.start().catch((caught: unknown) => caught)) as LiveApiError;
    expect(error.status).toBe(429);
    expect(error.code).toBe('rate_limit_exceeded');
    expect(error.retryable).toBe(true);
  });

  it('does not call a spent daily quota or an empty balance retryable, though they answer like a rate limit', async () => {
    server.failNextCreate(429, 'quota_exceeded', 'You have exceeded your daily quota.');
    const quota = (await open()
      .session.start()
      .catch((caught: unknown) => caught)) as LiveApiError;
    expect(quota).toMatchObject({ status: 429, code: 'quota_exceeded', retryable: false });

    server.failNextCreate(402, 'payment_required', 'Your Prepay credit balance is depleted.');
    const unpaid = (await open()
      .session.start()
      .catch((caught: unknown) => caught)) as LiveApiError;
    expect(unpaid).toMatchObject({ status: 402, code: 'payment_required', retryable: false });

    server.failNextCreate(503, 'service_unavailable', 'The service is temporarily overloaded.');
    const busy = (await open()
      .session.start()
      .catch((caught: unknown) => caught)) as LiveApiError;
    expect(busy).toMatchObject({ status: 503, code: 'service_unavailable', retryable: true });
  });

  it('knows the daily limit of the free tier from the words the API used for it', async () => {
    // As the real API answered on 2026-12-24, on the sixth session of a day.
    const message =
      'Rate limit exceeded for model gemini-live-duplex-1 (limit: 5 requests per day on Free Tier). ' +
      'Please retry in 1h51m45s or upgrade your tier at https://aistudio.google.com/rate-limit.';
    server.failNextCreate(429, 'rate_limit_exceeded', message);
    const daily = (await open()
      .session.start()
      .catch((caught: unknown) => caught)) as LiveApiError;
    expect(daily.message).toContain('5 requests per day on Free Tier');
    expect(daily.retryAfterMs).toBe((1 * 3600 + 51 * 60 + 45) * 1000);
    expect(daily.retryable).toBe(false);

    // A limit that passes in seconds is worth waiting out; one that asks for an hour is not, whatever it says.
    server.failNextCreate(429, 'rate_limit_exceeded', 'Rate limit exceeded. Please retry in 12.5s.');
    const brief = (await open()
      .session.start()
      .catch((caught: unknown) => caught)) as LiveApiError;
    expect(brief).toMatchObject({ retryAfterMs: 12_500, retryable: true });
    server.failNextCreate(429, 'rate_limit_exceeded', 'Too many sessions. Please retry in 2h.');
    const long = (await open()
      .session.start()
      .catch((caught: unknown) => caught)) as LiveApiError;
    expect(long).toMatchObject({ retryAfterMs: 7_200_000, retryable: false });
    expect(new LiveApiError('no hint here', 429).retryAfterMs).toBeNull();
  });

  it('rejects when the server refuses the attachment', async () => {
    const { session } = open();
    const error = (await session
      .start('v1_does_not_exist')
      .catch((caught: unknown) => caught)) as LiveApiError;
    expect(error).toBeInstanceOf(LiveApiError);
    expect(error.message).toContain('not available');
    expect(session.state).toBe('failed');
  });

  it('takes any event that is not an error as the sign that it is attached', async () => {
    // A server that never sends `interaction.connected` but starts reporting: Google's SDK would carry on too.
    await server.close();
    server = await MockLiveServer.start({ statusIntervalMs: 0, connectDelayMs: 60_000 });
    const { session, events } = open({ connectTimeoutMs: 2000 });
    const starting = session.start();
    await until(() => server.interactions.size === 1 && server.last.connections === 1);
    server.last.emit({
      event_type: 'interaction.status_update',
      status: 'in_progress',
      usage: { total_audio_seconds: 2 },
    });
    await starting;
    expect(session.state).toBe('live');
    // The event that confirmed it was not swallowed.
    expect(session.usage).toEqual({ total_audio_seconds: 2 });
    expect(states(events)).toEqual(['creating', 'connecting', 'live']);
  });

  it('fails with what the API said when the WebSocket upgrade does not get through', async () => {
    // Seen for real on 2026-12-24: the create call succeeded and a proxy dropped the upgrade.
    await server.close();
    server = await MockLiveServer.start({ statusIntervalMs: 0, webSockets: false });
    const { session, events } = open();
    const error = (await session.start().catch((caught: unknown) => caught)) as LiveApiError;
    expect(error).toBeInstanceOf(LiveApiError);
    expect(error.status).toBe(404);
    expect(error.message).toContain('Live interactions are only supported over WebSocket');
    expect(error.message).toContain('does not pass WebSockets');
    expect(error.retryable).toBe(false);
    expect(states(events)).toEqual(['creating', 'connecting', 'failed']);
  });

  it('cannot be started twice', async () => {
    const { session } = open();
    await session.start();
    await expect(session.start()).rejects.toThrow('state live');
  });
});

describe('audio', () => {
  it('forwards room audio as base64 16 kHz PCM frames', async () => {
    const { session } = open({ keepaliveAfterMs: 10_000 });
    await session.start();
    for (let i = 0; i < 5; i += 1) session.pushAudio(frame(i + 1));
    const interaction = server.last;
    await until(() => interaction.audioChunks === 5);
    expect(interaction.audioBytes).toBe(5 * AUDIO_FRAME_BYTES);
    expect(session.stats.audioFramesSent).toBe(5);
    expect(session.stats.keepaliveFramesSent).toBe(0);
  });

  it('sends silence when the room goes quiet, which keeps the session past the idle timeout', async () => {
    await server.close();
    server = await MockLiveServer.start({ statusIntervalMs: 0, idleTimeoutMs: 300 });
    const { session } = open({ keepaliveAfterMs: 100 });
    await session.start();
    await sleep(900);
    const interaction = server.last;
    expect(interaction.state).toBe('connected');
    expect(session.state).toBe('live');
    expect(session.stats.keepaliveFramesSent).toBeGreaterThanOrEqual(3);
    // Never faster than real time: 900 ms cannot have carried more than 900 ms of silence plus the burst credit.
    expect(interaction.audioBytes).toBeLessThanOrEqual(((900 + 1500) / 100) * AUDIO_FRAME_BYTES);
  });

  it('sends that silence at the pace of the clock: a frame for every 100 ms, not fewer', async () => {
    const { session } = open({ keepaliveAfterMs: 300 });
    await session.start();
    await sleep(1300);
    const interaction = server.last;
    // 1.3 s of quiet: nothing for the first 300 ms, then a frame every 100 ms. About ten, never half that.
    expect(interaction.audioChunks).toBeGreaterThanOrEqual(8);
    expect(interaction.audioChunks).toBeLessThanOrEqual(12);
    expect(session.stats.keepaliveFramesSent).toBe(interaction.audioChunks);
    // The room comes back: its audio goes out and the silence stops at once.
    for (let i = 0; i < 3; i += 1) {
      session.pushAudio(frame(5));
      await sleep(100);
    }
    const quiet = session.stats.keepaliveFramesSent;
    expect(session.stats.audioFramesSent).toBe(3);
    expect(quiet).toBeLessThanOrEqual(interaction.audioChunks - 3);
  });

  it('loses a session that is left without audio: the mock enforces the documented idle rule', async () => {
    await server.close();
    server = await MockLiveServer.start({ statusIntervalMs: 0, idleTimeoutMs: 150 });
    const { session, events } = open({ keepaliveAfterMs: 60_000 });
    await session.start();
    await until(() => session.state === 'lost', 4000);
    expect(states(events)).toContain('reconnecting');
    expect(server.last.state).toBe('terminated');
  });

  it('drops audio that arrives in a burst too late to send in real time', async () => {
    const { session } = open({ keepaliveAfterMs: 10_000, maxBurstMs: 500 });
    await session.start();
    for (let i = 0; i < 40; i += 1) session.pushAudio(frame());
    await sleep(150);
    const interaction = server.last;
    // Five frames of credit up front, the newest five kept in the queue, and what 150 ms refilled.
    expect(session.stats.lateFramesDropped).toBeGreaterThanOrEqual(28);
    expect(interaction.audioChunks).toBeLessThanOrEqual(8);
  });

  it('ignores audio after it stopped', async () => {
    const { session } = open();
    await session.start();
    await session.stop();
    session.pushAudio(frame());
    expect(session.stats.audioFramesSent).toBe(0);
  });
});

describe('server events', () => {
  let session: LiveSession;
  let events: LiveSessionEvent[];
  let interaction: MockInteraction;

  beforeEach(async () => {
    ({ session, events } = open({ keepaliveAfterMs: 10_000, wire: true }));
    await session.start();
    interaction = server.last;
  });

  it('surfaces a function call and returns its result under the same call id and name', async () => {
    const callId = interaction.functionCall('show_slide', { slide: 4, because: 'chorus started' });
    await until(() => events.some((event) => event.type === 'function_call'));
    const call = events.find((event) => event.type === 'function_call');
    expect(call).toEqual({
      type: 'function_call',
      callId,
      name: 'show_slide',
      args: { slide: 4, because: 'chorus started' },
    });
    expect(session.sendFunctionResult(callId, 'show_slide', { ok: true, on_screen: 4 })).toBe(true);
    await until(() => interaction.functionResults.length === 1);
    expect(interaction.functionResults[0]).toEqual({
      call_id: callId,
      name: 'show_slide',
      is_error: false,
      result: { ok: true, on_screen: 4 },
    });
    expect(session.stats.functionCalls).toBe(1);
  });

  it('tolerates a function call with no arguments', async () => {
    interaction.emit({ event_type: 'function_call', call_id: 'c9', name: 'show_slide' });
    await until(() => events.some((event) => event.type === 'function_call'));
    expect(events.find((event) => event.type === 'function_call')).toMatchObject({ callId: 'c9', args: {} });
  });

  it('labels transcripts by who spoke and whether the words are committed', async () => {
    interaction.transcript('user', 'amazing grace how sweet the sound', {
      interim: ['amazing', 'amazing grace how'],
    });
    interaction.transcript('model', 'okay');
    await until(() => events.filter((event) => event.type === 'transcript').length === 4);
    const transcripts = events.filter((event) => event.type === 'transcript');
    expect(transcripts).toEqual([
      { type: 'transcript', source: 'user', text: 'amazing', final: false, transcriptId: 'tr_0' },
      { type: 'transcript', source: 'user', text: 'amazing grace how', final: false, transcriptId: 'tr_0' },
      {
        type: 'transcript',
        source: 'user',
        text: 'amazing grace how sweet the sound',
        final: true,
        transcriptId: 'tr_0',
      },
      { type: 'transcript', source: 'model', text: 'okay', final: true, transcriptId: 'tr_1' },
    ]);
  });

  it("takes a transcript whose start it never saw as the room's, never as the model's", async () => {
    // Taken as the model's, a speaker saying "slide two" would count as the model asking for a slide.
    interaction.emit({
      event_type: 'output.transcript.delta',
      transcript_id: 'tr_x',
      text: 'can we go back to slide 2 please',
    });
    interaction.emit({ event_type: 'output.transcript.stop', transcript_id: 'tr_x' });
    await until(() => events.some((event) => event.type === 'transcript_end'));
    expect(events.find((event) => event.type === 'transcript')).toMatchObject({
      source: 'user',
      final: true,
    });
    expect(events.find((event) => event.type === 'transcript_end')).toMatchObject({ source: 'user' });
  });

  it('still takes a started transcript with no source as the model, as the official samples do', async () => {
    interaction.emit({ event_type: 'output.transcript.start', transcript_id: 'tr_y' });
    interaction.emit({ event_type: 'output.transcript.delta', transcript_id: 'tr_y', text: 'slide 4' });
    await until(() => events.some((event) => event.type === 'transcript'));
    expect(events.find((event) => event.type === 'transcript')).toMatchObject({ source: 'model' });
  });

  it('passes a function call on once, even if the server sends it again', async () => {
    const call = {
      event_type: 'function_call',
      call_id: 'call_77',
      name: 'show_slide',
      arguments: { slide: 2 },
    };
    interaction.emit(call);
    interaction.emit(call);
    interaction.emit({ ...call, call_id: 'call_78' });
    await until(() => events.filter((event) => event.type === 'function_call').length === 2);
    await sleep(30);
    expect(events.flatMap((event) => (event.type === 'function_call' ? [event.callId] : []))).toEqual([
      'call_77',
      'call_78',
    ]);
    expect(session.stats).toMatchObject({ functionCalls: 2, repeatedFunctionCalls: 1 });
  });

  it('decodes several events batched into one frame', async () => {
    interaction.emitBatch([
      { event_type: 'output.transcript.start', transcript_id: 'tr_b', source: 'user' },
      {
        event_type: 'output.transcript.delta',
        transcript_id: 'tr_b',
        transcription_type: 'final',
        text: 'one',
      },
      { event_type: 'function_call', call_id: 'c1', name: 'show_slide', arguments: { slide: 1 } },
    ]);
    await until(() => events.some((event) => event.type === 'function_call'));
    expect(events.filter((event) => event.type === 'transcript')).toHaveLength(1);
  });

  it('keeps the cumulative usage the server reports', async () => {
    interaction.emit({
      event_type: 'interaction.status_update',
      interaction_id: interaction.id,
      status: 'in_progress',
      usage: {
        total_audio_seconds: 45,
        total_input_tokens: 1200,
        total_thought_tokens: 80,
        something_new: 'x',
      },
    });
    await until(() => events.some((event) => event.type === 'usage'));
    expect(session.usage).toEqual({
      total_audio_seconds: 45,
      total_input_tokens: 1200,
      total_thought_tokens: 80,
    });
  });

  it('counts the model voice it throws away and ignores events it does not know', async () => {
    interaction.say('okay');
    interaction.emit({ event_type: 'step.start', index: 0 });
    interaction.emit({ event_type: 'media.standby' });
    interaction.emit({ event_type: 'something.from.the.future', payload: 1 });
    interaction.functionCall('show_slide', { slide: 1 });
    await until(() => events.some((event) => event.type === 'function_call'));
    expect(session.stats.modelAudioBytes).toBe(4800);
    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(session.state).toBe('live');
  });

  it('reports a server error and stays attached', async () => {
    interaction.emit({ event_type: 'error', error: { code: 'invalid_request', message: 'bad thing' } });
    await until(() => events.some((event) => event.type === 'error'));
    expect(events.find((event) => event.type === 'error')).toEqual({
      type: 'error',
      message: 'bad thing',
      code: 'invalid_request',
    });
    expect(session.state).toBe('live');
  });

  it('logs every frame without the media payload when wire logging is on', async () => {
    session.pushAudio(frame());
    await until(() => interaction.audioChunks === 1);
    const out = events.flatMap((event) =>
      event.type === 'wire' && event.direction === 'out' ? [event.event] : [],
    );
    expect(out[0]).toEqual({ event_type: 'interaction.connect', id: interaction.id });
    expect(out).toContainEqual({ event_type: 'input.audio.append', data: '<3200 bytes>' });
    const incoming = events.flatMap((event) =>
      event.type === 'wire' && event.direction === 'in' ? [event.event] : [],
    );
    expect(incoming[0]).toEqual({ event_type: 'interaction.connected' });
  });

  it('replaces the tools mid-session', async () => {
    const tools = [{ ...BODY.tools![0]!, description: 'Show a slide of the new song.' }];
    expect(session.updateTools(tools as never)).toBe(true);
    await until(() => interaction.received.some((event) => event['event_type'] === 'interaction.update'));
    expect(interaction.tools).toEqual(tools);
  });
});

describe('reconnection', () => {
  it('reattaches to the same interaction when the server drains the connection', async () => {
    const { session, events } = open({ keepaliveAfterMs: 10_000 });
    await session.start();
    const interaction = server.last;
    interaction.requireReconnection();
    await until(() => interaction.connections === 2 && session.state === 'live');
    expect(session.interactionId).toBe(interaction.id);
    expect(server.interactions.size).toBe(1);
    expect(states(events)).toEqual(['creating', 'connecting', 'live', 'reconnecting', 'live']);
    expect(session.stats.legs).toBe(2);

    session.pushAudio(frame());
    await until(() => interaction.audioChunks === 1);
    interaction.functionCall('show_slide', { slide: 2 });
    await until(() => events.some((event) => event.type === 'function_call'));
  });

  it('keeps the audio that arrived while it was reconnecting, up to the burst limit', async () => {
    const { session } = open({ keepaliveAfterMs: 10_000, reattachDelaysMs: [80] });
    await session.start();
    const interaction = server.last;
    interaction.requireReconnection();
    await until(() => session.state === 'reconnecting');
    for (let i = 0; i < 3; i += 1) session.pushAudio(frame(7));
    await until(() => session.state === 'live');
    await until(() => interaction.audioChunks === 3);
    expect(session.stats.lateFramesDropped).toBe(0);
  });

  it('detaches by itself when the server announced a drain and then never closed', async () => {
    const { session } = open({ keepaliveAfterMs: 10_000, drainGraceMs: 60 });
    await session.start();
    const interaction = server.last;
    interaction.emit({ event_type: 'interaction.requires_reconnection' });
    await until(() => interaction.connections === 2 && session.state === 'live');
    expect(interaction.received.map((event) => event['event_type'])).toContain('interaction.disconnect');
  });

  it('reattaches after the network dropped without a word', async () => {
    const { session } = open({ keepaliveAfterMs: 10_000 });
    await session.start();
    const interaction = server.last;
    interaction.drop();
    await until(() => interaction.connections === 2 && session.state === 'live');
    expect(session.interactionId).toBe(interaction.id);
  });

  it('reports itself lost when the interaction no longer exists on the server', async () => {
    const { session, events } = open({ keepaliveAfterMs: 10_000 });
    await session.start();
    server.last.terminate();
    await until(() => session.state === 'lost');
    const lost = events.find((event) => event.type === 'state' && event.state === 'lost');
    expect(lost).toMatchObject({ detail: expect.stringContaining('not available') });
    // A lost session takes no more audio and stops quietly.
    session.pushAudio(frame());
    await expect(session.stop()).resolves.toEqual({});
  });

  it('reports itself lost when the server ends the interaction unasked', async () => {
    const { session } = open({ keepaliveAfterMs: 10_000 });
    await session.start();
    server.last.emit({ event_type: 'interaction.completed', usage: { total_audio_seconds: 3 } });
    await until(() => session.state === 'lost');
    expect(session.usage).toEqual({ total_audio_seconds: 3 });
  });

  it('takes every way the server has of saying the interaction is over', async () => {
    for (const ending of [
      { event_type: 'interaction.cancelled' },
      { event_type: 'interaction.canceled' }, // the spelling Google's SDKs also accept
      { event_type: 'interaction.status_update', status: 'failed' },
      { event_type: 'interaction.status_update', status: 'completed', usage: { total_audio_seconds: 9 } },
      { event_type: 'interaction.status_update', status: 'cancelled' },
    ]) {
      const { session, events } = open({ keepaliveAfterMs: 10_000 });
      await session.start();
      const interaction = server.last;
      interaction.emit(ending);
      await until(() => session.state === 'lost');
      // Lost at once: no round of reattachments to an interaction that is gone.
      expect(states(events), JSON.stringify(ending)).toEqual(['creating', 'connecting', 'live', 'lost']);
      expect(interaction.connections).toBe(1);
    }
  });

  it('carries on through the statuses of an interaction that is alive', async () => {
    const { session } = open({ keepaliveAfterMs: 10_000 });
    await session.start();
    for (const status of ['in_progress', 'requires_action', 'idle']) {
      server.last.emit({
        event_type: 'interaction.status_update',
        status,
        usage: { total_audio_seconds: 4 },
      });
    }
    await until(() => session.usage.total_audio_seconds === 4);
    await sleep(30);
    expect(session.state).toBe('live');
  });

  it('is lost, not live, on a server that accepts a client for an interaction that has ended', async () => {
    await server.close();
    server = await MockLiveServer.start({ statusIntervalMs: 0, endedAttach: 'replay' });
    const first = open();
    await first.session.start();
    const id = first.session.interactionId!;
    await first.session.stop();
    expect(server.last.state).toBe('completed');

    const second = open();
    await second.session.start(id).catch(() => undefined);
    await until(() => second.session.state === 'lost' || second.session.state === 'failed');
    expect(second.session.state).toBe('lost');
  });

  it('gives up on a server that accepts every connection and drops it at once', async () => {
    const { session, events } = open({ keepaliveAfterMs: 10_000, reattachDelaysMs: [0, 20, 40] });
    await session.start();
    const interaction = server.last;
    interaction.dropOnAttach = true;
    interaction.drop();
    await until(() => session.state === 'lost');
    // One connection that held, then one for each delay in the list, and no more.
    expect(interaction.connections).toBe(4);
    expect(session.stats.legs).toBe(4);
    expect(states(events).filter((state) => state === 'lost')).toHaveLength(1);
    await sleep(100);
    expect(interaction.connections).toBe(4);
  });

  it('gives a connection that held a fresh run of attempts when it drops', async () => {
    const { session } = open({ keepaliveAfterMs: 10_000, reattachDelaysMs: [0, 20], stableAfterMs: 60 });
    await session.start();
    const interaction = server.last;
    // Five drops, each after the connection had held: more than the two attempts one run allows.
    for (let drop = 1; drop <= 5; drop += 1) {
      await sleep(90);
      interaction.drop();
      await until(() => interaction.connections === drop + 1 && session.state === 'live');
    }
    expect(session.state).toBe('live');
  });

  it('answers a function call that came before the connection dropped, once it is back', async () => {
    const { session, events } = open({ keepaliveAfterMs: 10_000, reattachDelaysMs: [150] });
    await session.start();
    const interaction = server.last;
    const callId = interaction.functionCall('show_slide', { slide: 3 });
    await until(() => events.some((event) => event.type === 'function_call'));
    interaction.drop();
    await until(() => session.state === 'reconnecting');
    expect(session.sendFunctionResult(callId, 'show_slide', { ok: true, showing: 3 })).toBe(false);
    expect(interaction.functionResults).toEqual([]);
    await until(() => session.state === 'live');
    await until(() => interaction.functionResults.length === 1);
    expect(interaction.functionResults[0]).toEqual({
      call_id: callId,
      name: 'show_slide',
      is_error: false,
      result: { ok: true, showing: 3 },
    });
  });

  it('heeds the time the server says is left before it closes a draining connection', async () => {
    // A long grace of its own, but the server says a fifth of a second: detach after half of that.
    const { session } = open({ keepaliveAfterMs: 10_000, drainGraceMs: 30_000 });
    await session.start();
    const interaction = server.last;
    interaction.emit({ event_type: 'interaction.requires_reconnection', time_left: '0.2s' });
    await until(() => interaction.connections === 2 && session.state === 'live', 1500);
    expect(interaction.received.map((event) => event['event_type'])).toContain('interaction.disconnect');
  });

  it('replaces a connection the server has gone silent on', async () => {
    const { session, events } = open({ keepaliveAfterMs: 50, stallAfterMs: 200 });
    await session.start();
    const interaction = server.last;
    // The stand-in sends nothing unprompted here (no periodic status), as a dead connection would.
    await until(() => interaction.connections >= 2 && session.state === 'live', 2000);
    const reconnecting = events.find((event) => event.type === 'state' && event.state === 'reconnecting');
    expect(reconnecting).toMatchObject({ detail: expect.stringContaining('nothing came from the server') });
    expect(session.interactionId).toBe(interaction.id);
  });

  it('leaves alone a connection the server keeps reporting on', async () => {
    await server.close();
    server = await MockLiveServer.start({ statusIntervalMs: 60 });
    const { session } = open({ keepaliveAfterMs: 50, stallAfterMs: 200 });
    await session.start();
    await sleep(700);
    expect(server.last.connections).toBe(1);
    expect(session.state).toBe('live');
  });
});

describe('stopping', () => {
  it('completes the interaction and resolves with the final usage', async () => {
    const { session, events } = open({ keepaliveAfterMs: 10_000 });
    await session.start();
    const interaction = server.last;
    await sleep(1100);
    const usage = await session.stop();
    expect(interaction.state).toBe('completed');
    expect(interaction.received.at(-1)).toEqual({ event_type: 'interaction.complete' });
    expect(usage.total_audio_seconds).toBe(1);
    expect(states(events).slice(-2)).toEqual(['completing', 'closed']);
    // Stopping twice is harmless.
    await expect(session.stop()).resolves.toEqual(usage);
  });

  it('attaches nothing when it is stopped while the interaction is still being created', async () => {
    await server.close();
    server = await MockLiveServer.start({ statusIntervalMs: 0, createDelayMs: 150 });
    const { session, events } = open({ keepaliveAfterMs: 50 });
    const starting = session.start().catch((caught: unknown) => caught);
    await until(() => session.state === 'creating');
    await sleep(30);
    await session.stop();
    expect(await starting).toMatchObject({ message: 'The session was stopped while it was starting' });
    // Long enough for the create call to have answered and for silence to have started flowing, if it would.
    await sleep(400);
    expect(states(events)).toEqual(['creating', 'completing', 'closed']);
    expect(server.last.connections).toBe(0);
    expect(server.last.audioChunks).toBe(0);
    expect(session.stats.legs).toBe(0);
  });

  it('settles a start that is stopped in the middle of the handshake, and stays unattached', async () => {
    await server.close();
    server = await MockLiveServer.start({ statusIntervalMs: 0, connectDelayMs: 200 });
    const { session, events } = open({ keepaliveAfterMs: 50 });
    const starting = session.start().catch((caught: unknown) => caught);
    await until(() => server.interactions.size === 1 && server.last.connections === 1);
    await session.stop();
    const outcome = await Promise.race([starting, sleep(1500).then(() => 'never settled')]);
    expect(outcome).toMatchObject({ message: 'The session was stopped while it was starting' });
    await sleep(350);
    expect(states(events)).toEqual(['creating', 'connecting', 'completing', 'closed']);
    expect(server.last.attached).toBe(false);
    expect(server.last.audioChunks).toBe(0);
  });

  it('is one stop however often it is asked: the second does not cut the first short', async () => {
    const { session } = open({ keepaliveAfterMs: 10_000, completeTimeoutMs: 3000 });
    await session.start();
    const interaction = server.last;
    interaction.emit({ event_type: 'interaction.status_update', usage: { total_audio_seconds: 12 } });
    await until(() => session.usage.total_audio_seconds === 12);
    const began = Date.now();
    const [first, second] = await Promise.all([session.stop(), session.stop()]);
    expect(Date.now() - began).toBeLessThan(1500);
    expect(interaction.state).toBe('completed');
    expect(second).toBe(first);
    expect(
      interaction.received.filter((event) => event['event_type'] === 'interaction.complete'),
    ).toHaveLength(1);
  });

  it('does not reattach after it was stopped', async () => {
    const { session } = open();
    await session.start();
    const interaction = server.last;
    await session.stop();
    await sleep(100);
    expect(interaction.connections).toBe(1);
    expect(session.state).toBe('closed');
  });

  it('stops cleanly when it was never started', async () => {
    const { session } = open();
    await expect(session.stop()).resolves.toEqual({});
    expect(session.state).toBe('closed');
  });

  it('hands an interaction over: detach here, attach from a new session with the same id', async () => {
    const first = open({ keepaliveAfterMs: 10_000 });
    await first.session.start();
    const interaction = server.last;
    const id = first.session.detach();
    expect(id).toBe(interaction.id);
    await until(() => interaction.state === 'detached');

    const second = open({ keepaliveAfterMs: 10_000 });
    await second.session.start(id!);
    expect(server.requests).toHaveLength(1); // no second create call
    expect(interaction.connections).toBe(2);
    second.session.pushAudio(frame());
    await until(() => interaction.audioChunks === 1);
  });
});
