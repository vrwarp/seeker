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
 * The listening test plays `fixtures/reader.wav`: the four lines below read by a synthetic voice, with the time
 * each line starts and ends in `fixtures/reader.json`. So it knows when each line was spoken and can print how
 * long after it each slide was asked for, and by which path. It needs nothing but Node and the key. It prints
 * what it observed rather than asserting on the model's judgment. Set SEEKER_LIVE_AUDIO to a recording (16 kHz
 * mono .wav or .pcm) to use a human voice, or singing, instead; set SEEKER_LIVE_PROFILE to `quiet` to try the
 * profile that asks the model never to speak.
 *
 * These need a direct connection: a proxy that does not pass WebSockets fails the second test with a message
 * that says so (`seeker doctor` checks the same thing without opening a session).
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import type { PromptProfile } from '../../src/brain/prompt.ts';
import type { Speech } from './speech.ts';
import { Duplex1Brain } from '../../src/brain/duplex1.ts';
import { getModel } from '../../src/brain/live/http.ts';
import { DUPLEX_1 } from '../../src/brain/live/protocol.ts';
import { LiveSession, type LiveSessionEvent } from '../../src/brain/live/session.ts';
import { buildPrompt } from '../../src/brain/prompt.ts';
import { AUDIO_FRAME_BYTES, type BrainEvent, type Item, type Plan } from '../../src/core/types.ts';

const apiKey = process.env['GEMINI_API_KEY'] ?? '';
const recording = process.env['SEEKER_LIVE_AUDIO'] ?? '';
const style: PromptProfile['style'] = process.env['SEEKER_LIVE_PROFILE'] === 'quiet' ? 'quiet' : 'callout';
// SEEKER_LIVE_BASE_URL points these tests at another host: a stand-in server, to try the tests themselves.
const baseUrl = process.env['SEEKER_LIVE_BASE_URL'];
const endpoint = { apiKey, ...(baseUrl ? { baseUrl } : {}) };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One line per slide. Read these aloud, slowly, for SEEKER_LIVE_AUDIO. */
const item: Item = {
  id: 'live-test',
  kind: 'song',
  title: 'Amazing Grace',
  arrangement: ['Verse 1', 'Verse 2'],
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
      label: 'Verse 2',
      text: 'Twas grace that taught my heart to fear\nand grace my fears relieved',
      match: 'verbatim',
    },
    {
      index: 3,
      label: 'Verse 2',
      text: 'How precious did that grace appear\nthe hour I first believed',
      match: 'verbatim',
    },
  ],
};
const plan: Plan = { id: 'live', title: 'Live API test', items: [item] };

/** The recorded reader and when it says each line; `fixtures/make.ts` made both. Null if they are missing. */
async function loadReader(): Promise<Speech | null> {
  try {
    const wav = await readFile(new URL('./fixtures/reader.wav', import.meta.url));
    const timings = JSON.parse(
      await readFile(new URL('./fixtures/reader.json', import.meta.url), 'utf8'),
    ) as Pick<Speech, 'lines'>;
    // A canonical 44-byte header, then 16 kHz, 16-bit, mono samples: the file is written that way.
    return { pcm: wav.subarray(44), lines: timings.lines };
  } catch {
    return null;
  }
}

const speech: Speech | null = apiKey !== '' && recording === '' ? await loadReader() : null;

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

  it.skipIf(recording === '' ? speech === null : !existsSync(recording))(
    'listens to the lyrics being read and shows what the model does with them',
    async () => {
      async function* audio(): AsyncIterable<{ pcm: Buffer; offsetMs: number }> {
        if (speech === null) {
          const { PcmFileSource } = await import('../../src/audio/pcm-file.ts');
          yield* new PcmFileSource({ path: recording, pace: 'realtime' }).frames();
          return;
        }
        const began = Date.now();
        for (let at = 0; at + AUDIO_FRAME_BYTES <= speech.pcm.length; at += AUDIO_FRAME_BYTES) {
          const offsetMs = (at / AUDIO_FRAME_BYTES) * 100;
          await sleep(Math.max(0, began + offsetMs - Date.now()));
          yield { pcm: speech.pcm.subarray(at, at + AUDIO_FRAME_BYTES), offsetMs };
        }
      }

      const brain = new Duplex1Brain({ endpoint, wire: false, profile: { style } });
      const seen: BrainEvent[] = [];
      const asked: { index: number; atMs: number; spoken: boolean }[] = [];
      let started = Date.now();
      brain.on((event) => {
        seen.push(event);
        const atMs = Date.now() - started;
        const at = (atMs / 1000).toFixed(1);
        if (event.type === 'transcript' && event.final) console.log(`${at}s ${event.source}: ${event.text}`);
        if (event.type === 'proposal') {
          const spoken = event.callId.startsWith('spoken:');
          asked.push({ index: event.index, atMs, spoken });
          console.log(`${at}s SLIDE ${event.index + 1} by ${spoken ? 'spoken cue' : 'function call'}`);
          brain.resolve(event.callId, {
            proposal: { id: 'p', source: 'model', itemId: item.id, index: event.index, at: 0 },
            allow: true,
            reason: 'ok',
            fired: true,
            currentIndex: event.index,
          });
        }
        if (event.type === 'error') console.log(`${at}s ERROR ${event.message}`);
      });
      await brain.start({ plan, item, currentIndex: 0, resuming: false });
      started = Date.now();
      let frames = 0;
      for await (const frame of audio()) {
        brain.pushAudio(frame);
        frames += 1;
      }
      // Let the model finish with trailing silence, as a room would give it.
      for (let i = 0; i < 80; i += 1) {
        brain.pushAudio({ pcm: Buffer.alloc(AUDIO_FRAME_BYTES), offsetMs: (frames + i) * 100 });
        await sleep(100);
      }
      const usage = await brain.stop();
      const room = seen.filter(
        (event) => event.type === 'transcript' && event.source === 'room' && event.final,
      );
      const said = seen.filter(
        (event) => event.type === 'transcript' && event.source === 'model' && event.final,
      );

      console.log(`\nprofile: ${style}; audio: ${speech ? 'synthetic reader' : recording}`);
      if (speech) {
        // Slide 1 is showing at the start, so the reader's line N should bring up slide N for N of 2 and up.
        for (const [number, line] of speech.lines.entries()) {
          if (number === 0) continue;
          const first = asked.find((entry) => entry.index === number);
          const when = first
            ? `asked for ${((first.atMs - line.startMs) / 1000).toFixed(1)} s after the line began ` +
              `(${((first.atMs - line.endMs) / 1000).toFixed(1)} s after it ended), by ${first.spoken ? 'spoken cue' : 'function call'}`
            : 'NEVER asked for';
          console.log(`slide ${number + 1} (line at ${(line.startMs / 1000).toFixed(1)} s): ${when}`);
        }
      }
      console.log(
        `room transcript pieces: ${room.length}; times the model spoke: ${said.length}; ` +
          `slides asked for: ${asked.length} (${asked.filter((entry) => entry.spoken).length} by spoken cue, ` +
          `${asked.filter((entry) => !entry.spoken).length} by function call); usage ${JSON.stringify(usage)}`,
      );
      // Google's Duplex samples read transcripts without asking for them. Should none arrive here, the API
      // reference has a `transcription_config` ("If present, ASR is enabled") to try through
      // `brain.generationConfig`.
      expect(room.length, 'no transcript of the room arrived').toBeGreaterThan(0);
    },
    600_000,
  );
});
