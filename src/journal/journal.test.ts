import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AUDIO_FRAME_BYTES, type AudioFrame, type AudioSource, type SeekerEvent } from '../core/types.ts';
import { JournalWriter, readJournal, recordAudio } from './journal.ts';
import { formatScore, referenceFromJournal, scoreJournal } from './score.ts';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'seeker-journal-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

let seq = 0;
function event(t: number, body: Record<string, unknown>): SeekerEvent {
  seq += 1;
  return { ...body, seq, t, at: new Date(Date.UTC(2026, 11, 27, 10, 0, 0) + t).toISOString() } as SeekerEvent;
}
const proposal = (t: number, source: string, index: number, itemId = 'song') =>
  event(t, { type: 'proposal', proposal: { id: `p${t}`, source, itemId, index, at: t } });
const decision = (
  t: number,
  source: string,
  index: number,
  fired: boolean,
  reason = 'ok',
  latencyMs?: number,
) =>
  event(t, {
    type: 'decision',
    decision: {
      proposal: { id: `p${t}`, source, itemId: 'song', index, at: t },
      allow: fired,
      reason,
      fired,
      currentIndex: index,
      ...(latencyMs === undefined ? {} : { latencyMs }),
    },
  });
const override = (t: number, from: number | null, to: number) =>
  event(t, { type: 'operator.override', from, to, yieldMs: 5000 });

describe('JournalWriter and readJournal', () => {
  it('appends one line per event and reads them back in order', async () => {
    const path = join(dir, 'nested', 'events.jsonl');
    const writer = await JournalWriter.open(path);
    const events = [event(0, { type: 'engine.state', state: 'following' }), proposal(100, 'model', 1)];
    for (const one of events) writer.write(one);
    await writer.close();
    expect(writer.lines).toBe(2);
    expect(await readJournal(path)).toEqual(events);
    expect((await readFile(path, 'utf8')).split('\n').filter(Boolean)).toHaveLength(2);
  });

  it('leaves out wire frames and audio levels unless asked for everything', async () => {
    const noisy = [
      event(0, { type: 'brain.wire', direction: 'out', event: { event_type: 'input.audio.append' } }),
      event(0, { type: 'audio.level', rms: 0.1, peak: 0.2 }),
      event(0, { type: 'note', text: 'kept' }),
    ];
    const quiet = await JournalWriter.open(join(dir, 'quiet.jsonl'));
    const verbose = await JournalWriter.open(join(dir, 'verbose.jsonl'), { verbose: true });
    for (const one of noisy) {
      quiet.write(one);
      verbose.write(one);
    }
    await quiet.close();
    await verbose.close();
    expect((await readJournal(join(dir, 'quiet.jsonl'))).map((one) => one.type)).toEqual(['note']);
    expect(await readJournal(join(dir, 'verbose.jsonl'))).toHaveLength(3);
  });

  it('appends to a journal that already exists, and skips a line torn by a crash', async () => {
    const path = join(dir, 'events.jsonl');
    const first = await JournalWriter.open(path);
    first.write(event(0, { type: 'note', text: 'before the crash' }));
    await first.close();
    await appendFile(path, '{"type":"note","text":"torn');
    await appendFile(path, '\n\nnot json at all\n');
    const second = await JournalWriter.open(path);
    second.write(event(5, { type: 'note', text: 'after the restart' }));
    await second.close();
    second.write(event(6, { type: 'note', text: 'ignored after close' }));
    expect((await readJournal(path)).map((one) => (one.type === 'note' ? one.text : ''))).toEqual([
      'before the crash',
      'after the restart',
    ]);
  });
});

describe('recordAudio', () => {
  it('writes exactly what the source yields and passes the frames through', async () => {
    const frames: AudioFrame[] = [1, 2, 3].map((fill, at) => ({
      pcm: Buffer.alloc(AUDIO_FRAME_BYTES, fill),
      offsetMs: at * 100,
    }));
    let stopped = false;
    const source: AudioSource = {
      id: 'fake',
      describe: () => 'fake audio',
      async *frames() {
        yield* frames;
      },
      stop: async () => {
        stopped = true;
      },
    };
    const path = join(dir, 'audio', 'room.pcm');
    const recorded = recordAudio(source, path);
    expect(recorded.describe()).toBe(`fake audio (recording to ${path})`);
    const seen: AudioFrame[] = [];
    for await (const frame of recorded.frames()) seen.push(frame);
    expect(seen).toEqual(frames);
    expect((await readFile(path)).equals(Buffer.concat(frames.map((frame) => frame.pcm)))).toBe(true);
    await recorded.stop();
    expect(stopped).toBe(true);
  });
});

describe('scoring against the operator', () => {
  const shadow: SeekerEvent[] = [
    event(0, { type: 'item.start', itemId: 'song', title: 'Song', kind: 'song', cues: 6 }),
    // Slide 1: the tracker is 400 ms ahead of the person, the model 900 ms behind.
    proposal(9600, 'tracker', 1),
    override(10_000, 0, 1),
    proposal(10_900, 'model', 1),
    // Slide 2: only the model, 2 s late.
    override(20_000, 1, 2),
    proposal(22_000, 'model', 2),
    // Slide 3: nobody proposed it.
    override(30_000, 2, 3),
    // A slide the person never showed.
    proposal(40_000, 'model', 5),
    // The model repeating slide 2 inside the window is not a false proposal.
    proposal(23_000, 'model', 2),
    // Too far from the change to count.
    proposal(55_000, 'tracker', 3),
  ];

  it('reads the reference from overrides and from slides a person asked Seeker for', () => {
    const events = [...shadow, decision(60_000, 'operator', 4, true), decision(61_000, 'model', 5, true)];
    expect(referenceFromJournal(events)).toEqual([
      { t: 10_000, itemId: 'song', index: 1 },
      { t: 20_000, itemId: 'song', index: 2 },
      { t: 30_000, itemId: 'song', index: 3 },
      { t: 60_000, itemId: 'song', index: 4 },
    ]);
  });

  it('counts agreements, misses and false proposals per source, with offsets', () => {
    const score = scoreJournal(shadow);
    expect(score.referenceChanges).toBe(3);
    expect(score.matched).toBe(2);
    expect(score.missed).toBe(1);
    expect(score.bySource.tracker).toEqual({
      proposals: 2,
      matched: 1,
      false: 1,
      medianOffsetMs: -400,
      p90AbsOffsetMs: 400,
    });
    expect(score.bySource.model).toEqual({
      proposals: 4,
      matched: 2,
      false: 1,
      medianOffsetMs: 900,
      p90AbsOffsetMs: 2000,
    });
  });

  it('keeps items apart: the same slide number in another item is another slide', () => {
    const events = [
      event(0, { type: 'item.start', itemId: 'sermon', title: 'Sermon', kind: 'sermon', cues: 4 }),
      override(1000, 0, 1),
      proposal(1200, 'model', 1, 'song'),
    ];
    const score = scoreJournal(events);
    expect(score.matched).toBe(0);
    expect(score.bySource.model).toMatchObject({ matched: 0, false: 1 });
  });

  it('counts what was refused, the presenter latency, and fires a person had to correct', () => {
    const armed = [
      event(0, { type: 'item.start', itemId: 'song', title: 'Song', kind: 'song', cues: 6 }),
      decision(1000, 'model', 1, true, 'ok', 40),
      decision(2000, 'tracker', 2, true, 'ok', 60),
      override(4000, 2, 1),
      decision(5000, 'model', 2, false, 'operator_override'),
      decision(6000, 'model', 1, false, 'noop_already_current'),
      decision(30_000, 'model', 3, true, 'ok', 50),
    ];
    const score = scoreJournal(armed);
    expect(score.fired).toBe(3);
    expect(score.corrected).toBe(2); // both fires before the override fall inside its window
    expect(score.refusals).toEqual({ operator_override: 1, noop_already_current: 1 });
    expect(score.medianLatencyMs).toBe(50);
  });

  it('accepts a reference from elsewhere and a tighter window', () => {
    const reference = [{ t: 10_000, itemId: 'song', index: 1 }];
    expect(scoreJournal(shadow, reference, 500).bySource.tracker).toMatchObject({ matched: 1 });
    expect(scoreJournal(shadow, reference, 500).bySource.model).toMatchObject({ matched: 0 });
  });

  it('scores an empty journal without dividing by zero, and prints a readable summary', () => {
    const empty = scoreJournal([]);
    expect(empty).toMatchObject({
      referenceChanges: 0,
      matched: 0,
      missed: 0,
      fired: 0,
      medianLatencyMs: null,
    });
    expect(formatScore(empty)).toContain('No slide changes by a person to compare with');
    const armedOnly = formatScore(
      scoreJournal([proposal(100, 'tracker', 1), decision(100, 'tracker', 1, true, 'ok', 5)]),
    );
    expect(armedOnly).toContain('Proposals: tracker 1');
    expect(armedOnly).not.toContain('false');
    const text = formatScore(scoreJournal(shadow));
    expect(text).toContain(
      'Operator slide changes: 3; proposed by Seeker within the window: 2 (67%); missed: 1',
    );
    expect(text).toContain('tracker: 2 proposals, 1 matched, 1 false; median offset -400 ms');
    expect(text).toContain('model: 4 proposals, 2 matched, 1 false; median offset +900 ms');
  });
});
