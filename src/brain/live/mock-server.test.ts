/**
 * The mock is only useful if it behaves like the real API where that is known. The first block connects Google's
 * own client library (`@google/genai`, the version the docs require) to it: if Google's code can create, connect,
 * stream, take a function call, answer it, reconnect and complete against the mock, then the mock's framing is
 * what the real client expects.
 */

import { GoogleGenAI } from '@google/genai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { AUDIO_FRAME_BYTES } from '../../core/types.ts';
import { createAuthToken, createInteraction, type LiveApiError } from './http.ts';
import { MockLiveServer } from './mock-server.ts';
import { DUPLEX_1, LIVE_1, liveSocketUrl } from './protocol.ts';

let server: MockLiveServer;

beforeEach(async () => {
  server = await MockLiveServer.start({ statusIntervalMs: 0 });
});

afterEach(async () => {
  await server.close();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("Google's SDK against the mock", () => {
  function sdk(apiKey = 'test-key'): GoogleGenAI {
    return new GoogleGenAI({ apiKey, apiVersion: 'v1beta', httpOptions: { baseUrl: server.baseUrl } });
  }

  beforeEach(() => {
    // The SDK announces once that Live Interactions support is experimental.
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('creates, connects, streams audio, takes a function call, answers it and completes', async () => {
    const ai = sdk();
    const interaction = await ai.interactions.create({
      model: DUPLEX_1,
      store: false,
      system_instruction: 'Operate the slides.',
      tools: [
        {
          type: 'function',
          name: 'show_slide',
          description: 'Show a slide.',
          parameters: { type: 'object', properties: { slide: { type: 'integer' } }, required: ['slide'] },
        },
      ],
      generation_config: {
        thinking_level: 'low',
        speech_config: [{ voice: 'Fola', language: 'en-US' }],
        audio_config: { input_stream: 'audio/pcm;rate=16000' },
      },
      api_version: 'v1beta',
    } as never);
    const mock = server.last;
    expect((interaction as { id: string }).id).toBe(mock.id);
    expect(server.requests[0]).toMatchObject({ path: '/v1beta/interactions', apiKey: 'test-key' });

    const session = await ai.interactions.connect(mock.id, { transport: 'websocket', api_version: 'v1beta' });
    const received: Record<string, unknown>[] = [];
    const loop = (async () => {
      for await (const event of session.receive()) {
        received.push(event as unknown as Record<string, unknown>);
        if (event.event_type === 'function_call') {
          await session.send({
            event_type: 'function_result',
            call_id: event.call_id,
            name: event.name,
            is_error: false,
            result: { ok: true },
          });
          await session.complete();
        }
      }
    })();

    await session.send({
      event_type: 'input.audio.append',
      data: Buffer.alloc(AUDIO_FRAME_BYTES).toString('base64'),
    });
    await mock.waitFor((event) => event['event_type'] === 'interaction.connect');
    mock.transcript('user', 'amazing grace');
    const callId = mock.functionCall('show_slide', { slide: 2 });
    await loop;

    expect(mock.audioBytes).toBe(AUDIO_FRAME_BYTES);
    expect(mock.functionResults).toEqual([
      { call_id: callId, name: 'show_slide', is_error: false, result: { ok: true } },
    ]);
    expect(mock.state).toBe('completed');
    const types = received.map((event) => event['event_type']);
    expect(types[0]).toBe('interaction.connected');
    expect(types).toContain('output.transcript.delta');
    expect(types).toContain('function_call');
    expect(types.at(-1)).toBe('interaction.completed');
    expect(server.revisions[0]).toBe('2026-05-20');
  });

  it('ends the receive loop cleanly on a drain and lets the SDK reconnect to the same interaction', async () => {
    const ai = sdk();
    const id = await createInteraction(
      { apiKey: 'test-key', baseUrl: server.baseUrl },
      { model: DUPLEX_1, store: false },
    );
    const mock = server.last;

    const first = await ai.interactions.connect(id, { transport: 'websocket', api_version: 'v1beta' });
    const seen: string[] = [];
    const firstLoop = (async () => {
      for await (const event of first.receive()) seen.push(event.event_type);
    })();
    await sleep(30);
    mock.requireReconnection();
    await firstLoop; // the SDK treats requires_reconnection followed by a 1000 close as a normal end
    expect(seen).toEqual(['interaction.connected', 'interaction.requires_reconnection']);

    const second = await ai.interactions.connect(id, { transport: 'websocket', api_version: 'v1beta' });
    const again: string[] = [];
    const secondLoop = (async () => {
      for await (const event of second.receive()) again.push(event.event_type);
    })();
    await sleep(30);
    await second.complete();
    await secondLoop;
    expect(again).toEqual(['interaction.connected', 'interaction.completed']);
    expect(mock.connections).toBe(2);
  });

  it('rejects the SDK with an invalid key the way the real endpoint does', async () => {
    const ai = sdk('wrong-key');
    const error = await ai.interactions
      .create({ model: DUPLEX_1, store: false, api_version: 'v1beta' } as never)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).message)).toMatch(/^400 /);
  });
});

describe('REST', () => {
  const endpoint = () => ({ apiKey: 'test-key', baseUrl: server.baseUrl });

  it('requires store: false', async () => {
    const error = (await createInteraction(endpoint(), { model: DUPLEX_1 } as never).catch(
      (e: unknown) => e,
    )) as LiveApiError;
    expect(error.status).toBe(400);
    expect(error.code).toBe('invalid_request');
  });

  it("reports the API's own errors in the documented shape: an error object with a snake_case code", async () => {
    const response = await fetch(`${server.baseUrl}/v1beta/interactions`, {
      method: 'POST',
      headers: { 'x-goog-api-key': 'test-key', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gemini-9-nonexistent', store: false }),
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: {
        code: 'model_not_found',
        message: 'Model gemini-9-nonexistent is not a Live Interactions model.',
      },
    });
  });

  it('rejects minimal thinking on Duplex 1 and accepts it on Live 1', async () => {
    const minimal = { thinking_level: 'minimal' } as never;
    const error = (await createInteraction(endpoint(), {
      model: DUPLEX_1,
      store: false,
      generation_config: minimal,
    }).catch((e: unknown) => e)) as LiveApiError;
    expect(error.code).toBe('invalid_request');
    await expect(
      createInteraction(endpoint(), { model: LIVE_1, store: false, generation_config: minimal }),
    ).resolves.toMatch(/^v1_/);
  });

  it('refuses tool_choice, which the real API does not take in a live session', async () => {
    // The one documented setting that constrains a model to call a function. Tried on 2026-12-25.
    const error = (await createInteraction(endpoint(), {
      model: DUPLEX_1,
      store: false,
      generation_config: { tool_choice: 'any' } as never,
    }).catch((e: unknown) => e)) as LiveApiError;
    expect(error).toMatchObject({ status: 400, retryable: false });
    expect(error.message).toContain('generation_config.tool_choice is not supported in live mode.');
  });

  it('tells a scripted model how much audio has arrived, chunk by chunk', async () => {
    const id = await createInteraction(endpoint(), { model: DUPLEX_1, store: false });
    const interaction = server.interactions.get(id)!;
    const seen: number[] = [];
    const off = interaction.onAudio((chunks) => seen.push(chunks));
    const chunk = { event_type: 'input.audio.append', data: Buffer.alloc(3200).toString('base64') };
    interaction.handle(chunk);
    interaction.handle(chunk);
    off();
    interaction.handle(chunk);
    expect(seen).toEqual([1, 2]);
    expect(interaction.audioChunks).toBe(3);
  });

  it('takes create-time input only as a silent seed', async () => {
    await expect(
      createInteraction(endpoint(), {
        model: DUPLEX_1,
        store: false,
        input: 'Slide 3 is on screen.',
        input_mode: 'silent',
      }),
    ).resolves.toMatch(/^v1_/);
    await expect(
      createInteraction(endpoint(), { model: DUPLEX_1, store: false, input: 'hello' }),
    ).rejects.toThrow(/silent/);
  });

  it('answers a missing key and a wrong key as the real endpoint was observed to', async () => {
    const wrong = (await createInteraction(
      { apiKey: 'nope', baseUrl: server.baseUrl },
      { model: DUPLEX_1, store: false },
    ).catch((e: unknown) => e)) as LiveApiError;
    expect(wrong.status).toBe(400);
    expect(wrong.message).toContain('API key not valid. Please pass a valid API key.');

    const response = await fetch(`${server.baseUrl}/v1beta/interactions`, { method: 'POST', body: '{}' });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual([
      { error: { code: 403, message: 'Permission denied on the service.', status: 'PERMISSION_DENIED' } },
    ]);
  });

  it('mints an interaction-scoped token that a browser-style client can connect with', async () => {
    const id = await createInteraction(endpoint(), { model: DUPLEX_1, store: false });
    const token = await createAuthToken(endpoint(), id, new Date(Date.now() + 3_600_000));
    expect(token.authToken).toMatch(/^auth_tokens\/[0-9a-f]{64}$/);
    expect(token.expiresAt).toBeDefined();

    const url = `${liveSocketUrl(server.baseUrl)}?auth_token=${encodeURIComponent(token.authToken)}`;
    const first = await firstEvent(new WebSocket(url), { event_type: 'interaction.connect', id });
    expect(first).toEqual({ event_type: 'interaction.connected' });

    const other = await createInteraction(endpoint(), { model: DUPLEX_1, store: false });
    const refused = await firstEvent(new WebSocket(url), { event_type: 'interaction.connect', id: other });
    expect(refused).toMatchObject({ event_type: 'error', error: { code: 'permission_denied' } });
  });
});

describe('WebSocket', () => {
  const endpoint = () => ({ apiKey: 'test-key', baseUrl: server.baseUrl });
  const connect = (key = 'test-key') =>
    new WebSocket(liveSocketUrl(server.baseUrl), { headers: { 'x-goog-api-key': key } });

  it('answers an invalid key with the error event and close code observed on the real endpoint', async () => {
    const socket = connect('wrong');
    const messages: string[] = [];
    socket.on('message', (data) => messages.push(data.toString()));
    const [code, reason] = await new Promise<[number, string]>((resolve) =>
      socket.on('close', (closeCode, closeReason) => resolve([closeCode, closeReason.toString()])),
    );
    expect(JSON.parse(messages[0]!)).toEqual({
      error: { message: 'API key not valid. Please pass a valid API key.', code: 'invalid_request' },
      event_type: 'error',
    });
    expect(code).toBe(1007);
    expect(reason).toBe('API key not valid. Please pass a valid API key.');
  });

  it('sends its JSON in binary frames by default and in text frames on request', async () => {
    const id = await createInteraction(endpoint(), { model: DUPLEX_1, store: false });
    const binary = await firstFrame(connect(), { event_type: 'interaction.connect', id });
    expect(binary.isBinary).toBe(true);

    await server.close();
    server = await MockLiveServer.start({ statusIntervalMs: 0, frames: 'text' });
    const other = await createInteraction(endpoint(), { model: DUPLEX_1, store: false });
    const text = await firstFrame(connect(), { event_type: 'interaction.connect', id: other });
    expect(text.isBinary).toBe(false);
  });

  it('allows one attached client per interaction', async () => {
    const id = await createInteraction(endpoint(), { model: DUPLEX_1, store: false });
    const first = connect();
    expect(await firstEvent(first, { event_type: 'interaction.connect', id })).toEqual({
      event_type: 'interaction.connected',
    });
    const second = await firstEvent(connect(), { event_type: 'interaction.connect', id });
    expect(second).toMatchObject({ event_type: 'error', error: { code: 'failed_precondition' } });
    first.close();
  });

  it('refuses an interaction that does not exist, and anything before interaction.connect', async () => {
    expect(
      await firstEvent(connect(), { event_type: 'interaction.connect', id: 'v1_missing' }),
    ).toMatchObject({
      event_type: 'error',
      error: { code: 'not_found' },
    });
    expect(await firstEvent(connect(), { event_type: 'input.audio.append', data: '' })).toMatchObject({
      event_type: 'error',
      error: { code: 'invalid_request' },
    });
  });

  it('rejects what Duplex 1 is documented not to take: text turns and instruction updates', async () => {
    const id = await createInteraction(endpoint(), { model: DUPLEX_1, store: false });
    const socket = connect();
    const events: Record<string, unknown>[] = [];
    socket.on('message', (data) => events.push(JSON.parse(data.toString())));
    await new Promise((resolve) => socket.on('open', resolve));
    socket.send(JSON.stringify({ event_type: 'interaction.connect', id }));
    socket.send(JSON.stringify({ event_type: 'input', content: [{ type: 'text', text: 'hello' }] }));
    socket.send(JSON.stringify({ event_type: 'interaction.update', system_instruction: 'new rules' }));
    socket.send(JSON.stringify({ event_type: 'interaction.update', tools: [{ type: 'google_search' }] }));
    await sleep(50);
    expect(events.map((event) => event['event_type'])).toEqual([
      'interaction.connected',
      'error',
      'error',
      'error',
    ]);
    expect(server.last.state).toBe('connected');
    socket.close();
  });

  it('reports cumulative usage periodically and counts connected time only', async () => {
    await server.close();
    server = await MockLiveServer.start({ statusIntervalMs: 40 });
    const id = await createInteraction(endpoint(), { model: DUPLEX_1, store: false });
    const socket = connect();
    const events: Record<string, unknown>[] = [];
    socket.on('message', (data) => events.push(JSON.parse(data.toString())));
    await new Promise((resolve) => socket.on('open', resolve));
    socket.send(JSON.stringify({ event_type: 'interaction.connect', id }));
    await sleep(130);
    const updates = events.filter((event) => event['event_type'] === 'interaction.status_update');
    expect(updates.length).toBeGreaterThanOrEqual(2);
    expect(updates[0]).toMatchObject({
      interaction_id: id,
      status: 'in_progress',
      usage: { total_audio_seconds: 0 },
    });
    socket.close();
  });
});

function firstFrame(
  socket: WebSocket,
  hello: Record<string, unknown>,
): Promise<{ text: string; isBinary: boolean }> {
  return new Promise((resolve, reject) => {
    socket.on('open', () => socket.send(JSON.stringify(hello)));
    socket.on('message', (data, isBinary) => resolve({ text: data.toString(), isBinary }));
    socket.on('error', reject);
  });
}

async function firstEvent(
  socket: WebSocket,
  hello: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const frame = await firstFrame(socket, hello);
  return JSON.parse(frame.text) as Record<string, unknown>;
}
