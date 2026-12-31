/**
 * The live runs, played to a stand-in that does what the real model did in the sessions of 2026-12-24 and 25.
 *
 * These are the same functions `test/live/listen.ts` and `test/live/ask.ts` run against the real API, on a clock
 * twenty times faster than life. They do two jobs. They keep the instruments working, so that none of a free
 * key's five sessions a day is spent finding a mistake in a report. And they are the whole of Seeker end to end:
 * a session over a real WebSocket, the lyric tracker, the arbiter and a presenter, with the model behaving as it
 * really does and not as its guide says.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { ask, loadAsker, report as reportAsk } from './live/ask.ts';
import {
  coverage,
  DEFAULT_VARIANT,
  type ListenResult,
  listen,
  loadReader,
  report,
  screen,
  type Variant,
} from './live/listen.ts';
import { describeRun, matrix } from './live/matrix.ts';
import { playAsking, playReading, type StandIn, standIn } from './live/observed.ts';
import { fastClock } from './live/playing.ts';

const SPEED = 20;
let server: StandIn | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
});

async function reading(change: Partial<Variant> = {}): Promise<ListenResult> {
  const variant: Variant = { ...DEFAULT_VARIANT, ...change };
  const speech = await loadReader(variant.reader);
  server = await standIn();
  server.next((interaction) =>
    playReading(interaction, speech?.lines ?? [], {
      style: variant.style,
      slips: variant.reader === 'continuous',
    }),
  );
  return listen(server.endpoint, variant, { clock: fastClock(SPEED), standIn: true });
}

const changes = (result: ListenResult) =>
  screen(result)
    .slice(1)
    .map((span) => [span.slide, span.by?.by, span.by?.how]);
const fromModel = (result: ListenResult) =>
  result.requests
    .filter((request) => request.by === 'model')
    .map((request) => [request.slide, request.outcome]);

describe('a reading with pauses, as the first real sessions heard it', () => {
  it('has every slide up before its line, and is not sent back by the numbers the model says late', async () => {
    const result = await reading();
    expect(result.errors).toEqual([]);
    // The tracker shows each slide as the one before it ends.
    expect(changes(result)).toEqual([
      [2, 'tracker', 'slide_end'],
      [3, 'tracker', 'slide_end'],
      [4, 'tracker', 'slide_end'],
    ]);
    for (const [at, line] of result.lines.entries()) {
      if (at === 0) continue;
      const up = screen(result).find((span) => span.slide === line.slide);
      expect(line.startMs - (up?.fromMs ?? 0), `slide ${line.slide} led its line`).toBeGreaterThan(1000);
    }
    // The model names each slide once it has heard it to the end. By then the screen has moved on.
    expect(fromModel(result)).toEqual([
      [1, 'already_sung'],
      [2, 'already_sung'],
      [3, 'already_sung'],
      [4, 'noop_already_current'],
    ]);
    expect(result.said.map((utterance) => utterance.text.trim())).toEqual([
      'slide 1',
      'slide 2',
      'slide 3',
      'slide 4',
    ]);
    const { rightMs, spokenMs } = coverage(result);
    expect(rightMs / spokenMs).toBeGreaterThan(0.95);

    const text = report(result);
    expect(text).toContain('slide 2 | read 7.9 s to 12.4 s | shown at ');
    expect(text).toContain('by the tracker: the slide before had ended');
    expect(text).toMatch(
      /the right slide was on screen for \d+\.\d s of the 16\.7 s of reading \((9\d|100)%\)/,
    );
    expect(text).toContain('not needed: just sung, and the screen had moved on  (it said the number)');
    expect(text).toContain(
      'from the model: 0 by function call, 4 by spoken number; 0 of them changed the screen',
    );
    // Every kind of event the server sent is counted, the last one of the session included.
    expect(result.events['interaction.connected']).toBe(1);
    expect(result.events['interaction.completed']).toBe(1);
    expect(result.events['function_call']).toBeUndefined();
    expect(text).toMatch(/heard, with seconds \(\d+ pieces\): \d+\.\d Amazing \| \d+\.\d grace/);
  });
});

describe('a reading without pauses, which is nearer to singing', () => {
  it('has every slide up as its line begins, though the transcript loses a word and the model is cut off', async () => {
    const result = await reading({ reader: 'continuous' });
    expect(result.errors).toEqual([]);
    // What the real transcript did to running speech.
    const heard = result.room.map((piece) => piece.text.trim()).join(' ');
    expect(heard).toContain('that saved a like me');
    expect(heard).toContain("now I'm found");
    expect(changes(result)).toEqual([
      [2, 'tracker', 'slide_end'],
      [3, 'tracker', 'slide_end'],
      [4, 'tracker', 'slide_end'],
    ]);
    // The model gets as far as "slide" each time the voice goes on, and says a whole number only at the end.
    expect(result.said.map((utterance) => utterance.text.trim())).toEqual([
      'slide',
      'slide',
      'slide',
      'slide 4',
    ]);
    expect(fromModel(result)).toEqual([[4, 'noop_already_current']]);
    const { rightMs, spokenMs } = coverage(result);
    expect(rightMs / spokenMs).toBeGreaterThan(0.85);
  });
});

describe('a reading that leaves the plan and comes back', () => {
  it('follows the voice to every slide, and shows nothing ahead that only a failed plan calls for', async () => {
    const result = await reading({ reader: 'reordered' });
    expect(result.errors).toEqual([]);
    expect(changes(result)).toEqual([
      // By the plan slide 2 follows slide 1. This time the plan was wrong.
      [2, 'tracker', 'slide_end'],
      // The words say slide 3.
      [3, 'tracker', 'arrangement_next'],
      // Slide 4 is the rest of the verse being read, and is shown ahead: a section is sung through.
      [4, 'tracker', 'slide_end'],
      // Slide 2 and then slide 4, by their words: the middle of a section each time, where no plan and no
      // habit leads. Nothing is shown ahead as slide 2 ends, because what follows it is another section and
      // the plan is not believed.
      [2, 'tracker', 'slide_jump'],
      [4, 'tracker', 'slide_jump'],
    ]);
    // The model's numbers trail as ever. The one for slide 3 comes when slide 4 is already up.
    expect(fromModel(result)).toEqual([
      [1, 'already_sung'],
      [3, 'already_sung'],
      [2, 'noop_already_current'],
      [4, 'noop_already_current'],
    ]);
    // Every line had its own slide up for part of it: none was read under another from start to end.
    const text = report(result);
    expect(text).not.toContain('never on screen while it was read');
    const { rightMs, spokenMs } = coverage(result);
    expect(rightMs / spokenMs).toBeGreaterThan(0.5);
  });
});

describe('asking the model outright for what its functions do', () => {
  const asking = async (calls: boolean) => {
    const speech = await loadAsker();
    server = await standIn();
    let made: import('../src/brain/live/mock-server.ts').MockInteraction | null = null;
    server.next((interaction) => {
      made = interaction;
      playAsking(interaction, speech?.lines ?? [], { calls });
    });
    const result = await ask(server.endpoint, 'low', { clock: fastClock(SPEED) });
    return { result, interaction: made as import('../src/brain/live/mock-server.ts').MockInteraction | null };
  };

  it('reports every call, answers it, and says the function path is alive', async () => {
    const { result, interaction } = await asking(true);
    expect(result.errors).toEqual([]);
    expect(result.calls.map((call) => [call.name, call.args, call.answered])).toEqual([
      ['get_weather', { location: 'San Francisco' }, true],
      ['get_weather', { location: 'Boston' }, true],
      ['show_slide', { slide: 2 }, true],
      ['show_slide', { slide: 3 }, true],
    ]);
    // The weather is answered as the example answers it.
    expect(interaction?.functionResults[0]).toMatchObject({
      name: 'get_weather',
      is_error: false,
      result: { location: 'San Francisco', temperature: '66F', condition: 'Sunny' },
    });
    expect(interaction?.functionResults).toHaveLength(4);
    const text = reportAsk(result);
    expect(text).toContain('"Please show slide two."  ->  show_slide {"slide":2} at ');
    expect(text).toContain('verdict: the function path is alive: 4 of 4 requests brought a call');
    expect(result.events['function_call']).toBe(4);
  });

  it("sets the session up as Google's example does, and says so when no call comes", async () => {
    const { result, interaction } = await asking(false);
    expect(interaction?.body).toMatchObject({
      model: 'gemini-live-duplex-1',
      store: false,
      system_instruction:
        'Call get_weather when asked about weather. Call show_slide when asked to show a slide.',
      generation_config: { thinking_level: 'low', audio_config: { input_stream: 'audio/pcm;rate=16000' } },
    });
    expect(interaction?.body.tools?.map((tool) => ('name' in tool ? tool.name : tool.type))).toEqual([
      'get_weather',
      'show_slide',
    ]);
    // The model that says the call instead of making it, as the real one has so far.
    expect(result.calls).toEqual([]);
    expect(result.said.map((utterance) => utterance.text.trim())).toEqual([
      'get_weather(San Francisco)',
      'get_weather(Boston)',
      'show_slide(2)',
      'show_slide(3)',
    ]);
    const text = reportAsk(result);
    expect(text).toContain('"What is the weather in San Francisco right now?"  ->  no call');
    expect(text).toContain(
      "verdict: no function call came, for 4 requests made outright in Google's own form",
    );
  });
});

describe('the set of runs', () => {
  it('asks first, and lets the answer decide the second run', () => {
    const names = (calls: number | null) => matrix(calls).map(describeRun);
    expect(names(null)[0]).toBe('asked outright, thinking low');
    // No call when asked outright: ask again with the reasoning model at its deepest.
    expect(names(0)[1]).toBe('asked outright, thinking high');
    // Calls came: the function path needs no second look, and the reading that leaves the plan is run.
    expect(names(3)[1]).toBe('callout profile, reordered reading, thinking low');
    // Four sessions either way, which leaves one of a free key's five.
    expect(matrix(0)).toHaveLength(4);
    expect(matrix(3)).toHaveLength(4);
    expect(names(0).slice(2)).toEqual([
      'callout profile, paused reading, thinking low',
      'callout profile, continuous reading, thinking low',
    ]);
  });
});
