/**
 * Tests against the real Gemini API. They need a key, they bill session time ($0.09 a minute on the paid tier;
 * the free tier allows five sessions a day), and they are not part of `pnpm test`.
 *
 *   GEMINI_API_KEY=... pnpm test:live
 *
 * What these establish is exactly what the mock server cannot: that the real endpoint accepts Seeker's create
 * call, keeps a session open on Seeker's audio pacing, reports usage, and completes cleanly; and what Duplex 1
 * actually does with a one-way speaker and the `show_slide` tool.
 *
 * The listening test plays `fixtures/reader.wav`, four lines read by a synthetic voice, with all of Seeker
 * listening and changing slides, and prints what the screen would have done and every request for a slide. It
 * reports rather than asserting on the model's judgment. `listen.ts` is the same run as a command, and with
 * `--matrix` the set of runs worth making next, which starts with `ask.ts`: a voice asking outright for what the
 * declared functions do, to see whether a function call is to be had at all.
 *
 *   GEMINI_API_KEY=... node test/live/listen.ts --matrix
 *   node test/live/listen.ts --matrix --dry --speed 10      the same against a stand-in, without a key
 *
 * A free key has five sessions a day. This file uses two or three of them and the set four, so run one or the
 * other on a given day.
 *
 * These need a direct connection: a proxy that does not pass WebSockets fails the second test with a message
 * that says so (`seeker doctor` checks the same thing without opening a session).
 */

import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getModel } from '../../src/brain/live/http.ts';
import { DUPLEX_1 } from '../../src/brain/live/protocol.ts';
import { LiveSession, type LiveSessionEvent } from '../../src/brain/live/session.ts';
import { buildPrompt } from '../../src/brain/prompt.ts';
import { DEFAULT_VARIANT, item, listen, loadReader, plan, report, type Variant } from './listen.ts';

const apiKey = process.env['GEMINI_API_KEY'] ?? '';
const recording = process.env['SEEKER_LIVE_AUDIO'] ?? '';
const variant: Variant = {
  ...DEFAULT_VARIANT,
  style: process.env['SEEKER_LIVE_PROFILE'] === 'quiet' ? 'quiet' : 'callout',
};
// SEEKER_LIVE_BASE_URL points these tests at another host: a stand-in server, to try the tests themselves.
const baseUrl = process.env['SEEKER_LIVE_BASE_URL'];
const endpoint = { apiKey, ...(baseUrl ? { baseUrl } : {}) };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const reader = apiKey !== '' && recording === '' ? await loadReader() : null;

describe.skipIf(apiKey === '')('the real Live Interactions API', () => {
  it('accepts the key and offers Duplex 1 to it', async () => {
    const model = await getModel(endpoint, DUPLEX_1);
    console.log('model:', JSON.stringify(model).slice(0, 600));
    expect(JSON.stringify(model)).toContain('duplex');
  });

  it("opens a session with Seeker's create call, stays up on silence, reports usage and completes", async () => {
    const built = buildPrompt(item, plan.title);
    const events: LiveSessionEvent[] = [];
    const session = new LiveSession({
      endpoint,
      wire: true,
      create: {
        model: DUPLEX_1,
        store: false,
        system_instruction: built.systemInstruction,
        tools: built.tools,
        generation_config: { thinking_level: 'low', audio_config: { input_stream: 'audio/pcm;rate=16000' } },
      },
    });
    session.on((event) => events.push(event));
    await session.start();
    expect(session.state).toBe('live');
    await sleep(8000); // only keepalive silence goes out
    expect(session.state).toBe('live');
    const usage = await session.stop();
    const stats = session.stats;
    const incoming = events.flatMap((event) =>
      event.type === 'wire' && event.direction === 'in' ? [String(event.event['event_type'])] : [],
    );
    console.log('server event types seen:', [...new Set(incoming)].join(', '));
    console.log('stats:', JSON.stringify(stats), 'usage:', JSON.stringify(usage));
    expect(incoming[0]).toBe('interaction.connected');
    expect(stats.keepaliveFramesSent).toBeGreaterThan(40);
    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(usage.total_audio_seconds ?? 0).toBeGreaterThanOrEqual(6);
  });

  it('refuses minimal thinking on Duplex 1, as documented', async () => {
    const session = new LiveSession({
      endpoint,
      create: { model: DUPLEX_1, store: false, generation_config: { thinking_level: 'minimal' as never } },
    });
    await expect(session.start()).rejects.toThrow(/INVALID_ARGUMENT|invalid_request|minimal|thinking/i);
  });

  it.skipIf(recording === '' ? reader === null : !existsSync(recording))(
    'listens to the lyrics being read and shows what the model does with them',
    async () => {
      const result = await listen(endpoint, variant, recording === '' ? {} : { recording });
      console.log(`\n${report(result)}\n`);
      // Google's Duplex samples read transcripts without asking for them. Should none arrive here, the API
      // reference has a `transcription_config` ("If present, ASR is enabled") to try through
      // `brain.generationConfig`.
      expect(result.room.length, 'no transcript of the room arrived').toBeGreaterThan(0);
      expect(result.errors).toEqual([]);
    },
    600_000,
  );
});
