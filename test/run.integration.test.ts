/**
 * `seeker run` from the command line down to the slides, with the Duplex 1 brain talking to the mock of the Live
 * Interactions API: configuration file, plan from a lyric sheet, audio from a WAV file, the durable store, the
 * journal and the console, all real. Only Google's side is played by the test.
 */

import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type MockInteraction, MockLiveServer } from '../src/brain/live/mock-server.ts';
import { main } from '../src/cli.ts';
import { readJournal } from '../src/journal/journal.ts';
import { eventsOf } from '../src/engine/engine.ts';

let dir: string;
let server: MockLiveServer;

/** A 16 kHz mono WAV of quiet noise, `seconds` long. */
function wav(seconds: number): Buffer {
  const samples = 16_000 * seconds;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples * 2, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples * 2, 40);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) data.writeInt16LE(((i * 7919) % 200) - 100, i * 2);
  return Buffer.concat([header, data]);
}

const PLAN = `title: Integration service
items:
  - kind: song
    title: Amazing Grace
    lyrics: |
      [Verse 1]
      Amazing grace how sweet the sound
      That saved a wretch like me

      I once was lost but now am found
      Was blind but now I see

      [Chorus]
      Through many dangers toils and snares
      I have already come

      Tis grace has brought me safe thus far
      And grace will lead me home
    arrangement: V1, C
`;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'seeker-run-'));
  server = await MockLiveServer.start({ statusIntervalMs: 500 });
  await writeFile(join(dir, 'service.yaml'), PLAN);
  await writeFile(join(dir, 'room.wav'), wav(4));
  await writeFile(
    join(dir, 'seeker.config.yaml'),
    [
      'plan: service.yaml',
      'audio: { kind: file, path: room.wav }',
      `brain: { kind: duplex1, apiKey: test-key, baseUrl: "${server.baseUrl}" }`,
      'presenter: { kind: memory }',
      'engine: { armed: true, followPresenter: false, reconcileMs: 200 }',
      'console: { port: 0 }',
      'journal: { verbose: true, recordAudio: true }',
      'data: data',
    ].join('\n'),
  );
});

afterEach(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

describe('seeker run with the Duplex 1 brain', () => {
  it('follows a short service: tracker, function call and spoken cue each change a slide', async () => {
    let interaction: MockInteraction | null = null;
    server.onInteraction((created) => {
      interaction = created;
      // Google's side: what the model would hear and do once the client is attached.
      void created
        .waitFor((event) => event['event_type'] === 'interaction.connect', 5000)
        .then(() => {
          setTimeout(() => created.transcript('user', 'that saved a wretch like me'), 300);
          setTimeout(() => created.transcript('user', 'I once was lost but now am found'), 600);
          setTimeout(
            () => created.functionCall('show_slide', { slide: 3, heard: 'through many dangers' }),
            1500,
          );
          setTimeout(() => created.say('slide 4'), 2400);
        });
    });

    const out: string[] = [];
    const err: string[] = [];
    const code = await main(['run', '--config', join(dir, 'seeker.config.yaml')], {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    });

    expect(err).toEqual([]);
    expect(code).toBe(0);
    const text = out.join('\n');
    expect(text).toContain('Following "Integration service". Armed: Seeker will change slides.');
    expect(text).toContain('Following "Amazing Grace" (song, 4 slides)');
    expect(text).toContain('Slide 2 shown by tracker (arrangement_next)');
    expect(text).toContain('Slide 3 shown by model (heard: through many dangers)');
    expect(text).toContain('Slide 4 shown by model (said "slide 4")');
    expect(text).toContain('Service over (audio ended): 3 slides changed');

    // Google's side saw what the docs require of a client.
    const mock = interaction as MockInteraction | null;
    expect(mock).not.toBeNull();
    expect(mock!.body.model).toBe('gemini-live-duplex-1');
    expect(mock!.body.store).toBe(false);
    expect(mock!.body.system_instruction).toContain('slide 3 [Chorus]: Through many dangers');
    expect(mock!.body.generation_config).toMatchObject({ thinking_level: 'low' });
    expect(mock!.audioBytes).toBeGreaterThan(16_000 * 2 * 3); // over three seconds of the four reached it
    expect(mock!.audioBytes).toBeLessThanOrEqual(16_000 * 2 * 6); // and never faster than real time
    expect(mock!.functionResults).toEqual([
      { call_id: 'call_1', name: 'show_slide', is_error: false, result: { ok: true, showing: 3 } },
    ]);
    expect(mock!.state).toBe('completed');

    // The journal has the whole story, wire frames included, and the room audio was recorded beside it.
    const sessions = await readdir(join(dir, 'data', 'sessions'));
    expect(sessions).toHaveLength(1);
    const sessionDir = join(dir, 'data', 'sessions', sessions[0]!);
    const events = await readJournal(join(sessionDir, 'events.jsonl'));
    expect(
      eventsOf(events, 'decision')
        .filter((event) => event.decision.fired)
        .map((event) => event.decision.proposal.source),
    ).toEqual(['tracker', 'model', 'model']);
    expect(eventsOf(events, 'transcript').some((event) => event.source === 'room')).toBe(true);
    expect(
      eventsOf(events, 'brain.wire').some((event) => event.event['event_type'] === 'function_result'),
    ).toBe(true);
    expect(eventsOf(events, 'usage').length).toBeGreaterThan(0);
    expect(existsSync(join(sessionDir, 'audio.pcm'))).toBe(true);
    expect(existsSync(join(dir, 'data', 'seeker.sqlite'))).toBe(true);
  }, 30_000);

  it('reports a refused key in plain words and exits with an error', async () => {
    await writeFile(
      join(dir, 'seeker.config.yaml'),
      [
        'plan: service.yaml',
        'audio: { kind: file, path: room.wav }',
        `brain: { kind: duplex1, apiKey: wrong-key, baseUrl: "${server.baseUrl}" }`,
        'presenter: { kind: memory }',
        'engine: { followPresenter: false }',
        'console: { enabled: false }',
        'data: data',
      ].join('\n'),
    );
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(['run', '--config', join(dir, 'seeker.config.yaml')], {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    });
    expect(code).toBe(1);
    expect(err.join('\n')).toContain('API key not valid. Please pass a valid API key.');
  }, 30_000);
});

describe('the other commands', () => {
  const run = async (argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(argv, { out: (line) => out.push(line), err: (line) => err.push(line) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('prints help, the version, and an error for a command that does not exist', async () => {
    expect((await run([])).out).toContain('seeker run [--config FILE]');
    expect((await run(['version'])).out).toMatch(/^\d+\.\d+\.\d+/);
    const unknown = await run(['frobnicate']);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain('there is no command "frobnicate"');
  });

  it('shows the plan and the prompt', async () => {
    const shown = await run(['plan', '--config', join(dir, 'seeker.config.yaml'), '--prompt']);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain('1. Amazing Grace  [song]');
    expect(shown.out).toContain('expected order: Verse 1, Chorus');
    expect(shown.out).toContain(
      '| slide 4 [Chorus]: Tis grace has brought me safe thus far / And grace will lead me home',
    );
  });

  it('checks every piece with doctor, against the mock API', async () => {
    const report = await run(['doctor', '--config', join(dir, 'seeker.config.yaml')]);
    expect(report.out).toContain('ok    configuration: valid');
    expect(report.out).toContain(
      'ok    plan: "Integration service", 1 items (1 with slides, 0 taking theirs from the presenter)',
    );
    expect(report.out).toContain('ok    audio file:');
    expect(report.out).toContain(
      'ok    presenter: in-memory presenter; live deck "Amazing Grace" with 4 slides',
    );
    expect(report.out).toContain(
      'ok    Gemini API: the key is accepted and Gemini Live Duplex 1 is offered to it',
    );
    expect(report.out).toContain('ok    Live API WebSocket: a WebSocket reaches the live endpoint');
    expect(report.out).toContain('Everything checks out.');
    expect(report.code).toBe(0);
    // Doctor opened no session: nothing was created on the API.
    expect(server.interactions.size).toBe(0);
  });

  it('tells a network that does not pass WebSockets apart from a bad key', async () => {
    // The key is accepted over HTTPS, and the WebSocket is not let through: what a proxy that inspects
    // traffic does. Following a service would fail on its first connection; doctor says so beforehand.
    await server.close();
    server = await MockLiveServer.start({ statusIntervalMs: 500, webSockets: false });
    await writeFile(
      join(dir, 'proxied.yaml'),
      [
        'plan: service.yaml',
        'audio: { kind: file, path: room.wav }',
        `brain: { kind: duplex1, apiKey: test-key, baseUrl: "${server.baseUrl}" }`,
        'presenter: { kind: memory }',
        `data: ${JSON.stringify(join(dir, 'data'))}`,
      ].join('\n'),
    );
    const report = await run(['doctor', '--config', join(dir, 'proxied.yaml')]);
    expect(report.out).toContain('ok    Gemini API:');
    expect(report.out).toContain(
      'FAIL  Live API WebSocket: The Live API refused the WebSocket upgrade with HTTP 404',
    );
    expect(report.out).toContain('Live interactions are only supported over WebSocket');
    expect(report.out).toContain('does not pass WebSockets');
    expect(report.out).toContain('1 problem to fix.');
    expect(report.code).toBe(1);
  });

  it('says what is wrong with a configuration file', async () => {
    await writeFile(join(dir, 'bad.yaml'), 'brain: { kind: duplex1, apiKey: x }\nengine: { armd: true }\n');
    const bad = await run(['plan', '--config', join(dir, 'bad.yaml')]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('The configuration is not valid');
    expect(bad.err).toContain('armd');
    expect((await run(['run', '--config', join(dir, 'nope.yaml')])).err).toContain(
      'There is no configuration file',
    );
  });

  it('scores a journal', async () => {
    const missing = await run(['score']);
    expect(missing.code).toBe(2);
    await writeFile(join(dir, 'events.jsonl'), '');
    const scored = await run(['score', join(dir, 'events.jsonl')]);
    expect(scored.code).toBe(0);
    expect(scored.out).toContain('No slide changes by a person to compare with');
    expect(JSON.parse((await run(['score', join(dir, 'events.jsonl'), '--json'])).out)).toMatchObject({
      referenceChanges: 0,
    });
  });
});
