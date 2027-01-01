import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ManualClock } from '../core/clock.ts';
import {
  ClaudeReader,
  mostItCosts,
  promptContent,
  promptTokens,
  readKey,
  SpeakerError,
  type SpeakerQuestion,
} from './claude.ts';
import { Budget } from './follower.ts';
import { LOOK_BACK, READING, SAID, SPEAKER_RULES } from './rules.ts';
import { CLOSING, KINDS, SERMON } from './sermon-rules.ts';

const KEY = 'made-up-key-for-this-test';
const rules = SPEAKER_RULES.announcements!;
const question: SpeakerQuestion = {
  rules,
  slides: [
    { words: 'Welcome', picture: Buffer.from('one') },
    { words: '', picture: Buffer.from('two') },
    { words: 'Picnic / Saturday', picture: null },
  ],
  lines: ['[0:02] good morning', '[0:04] (silence)'],
  question: 'Which slide should be up now?',
};

const cleanUp: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const clean of cleanUp.splice(0)) await clean();
});

/** Stands in for the API on this computer. */
async function api(status: number, reply: unknown, turnedAway: number[] = []) {
  const seen: { headers: http.IncomingHttpHeaders; body: Record<string, unknown> }[] = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      seen.push({ headers: request.headers, body: JSON.parse(body) });
      if (reply === undefined) return; // never answers
      response.writeHead(turnedAway.shift() ?? status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanUp.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { reader: new ClaudeReader(KEY, { baseURL }), seen };
}

const message = (text: string, more: object = {}) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: rules.model,
  content: [{ type: 'text', text }],
  stop_reason: 'end_turn',
  usage: {
    input_tokens: 100,
    cache_creation_input_tokens: 200,
    cache_read_input_tokens: 4000,
    output_tokens: 50,
  },
  ...more,
});

const failure = async (asking: Promise<unknown>): Promise<SpeakerError> => {
  const error = await asking.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(SpeakerError);
  return error as SpeakerError;
};

describe('the prompt', () => {
  it('has the slides first, then what was said, then the question', () => {
    const content = promptContent(question);
    expect(content.map((block) => (block.type === 'text' ? block.text : block.type))).toEqual([
      'Slide 1. Its words: Welcome',
      'image',
      'Slide 2. Its words: (none, a picture)',
      'image',
      'Slide 3. Its words: Picnic / Saturday',
      'That is the whole deck, 3 slides. The transcript begins.',
      '[0:02] good morning',
      '[0:04] (silence)',
      'Which slide should be up now?',
    ]);
  });

  it('marks the deck and the last line for the cache, not the question that changes', () => {
    const marked = promptContent(question).filter((block) => 'cache_control' in block && block.cache_control);
    expect(marked.map((block) => block.type === 'text' && block.text)).toEqual([
      'That is the whole deck, 3 slides. The transcript begins.',
      '[0:04] (silence)',
    ]);
  });

  it('is guessed rather too long than too short', () => {
    const pictures = 2 * 450;
    expect(promptTokens(question)).toBeGreaterThan(pictures + rules.system.length / 4);
    const longer = { ...question, lines: [...question.lines, 'x'.repeat(3000)] };
    expect(promptTokens(longer)).toBeGreaterThanOrEqual(promptTokens(question) + 1000);
    expect(mostItCosts(question)).toBeGreaterThan(0.00075); // the room for the answer alone
  });
});

describe('asking Claude', () => {
  it('sends the model, the effort and the form of the answer, and reads slide and cost', async () => {
    const { reader, seen } = await api(200, message('{"slide":2}'));
    const answer = await reader.ask(question, new AbortController().signal);
    expect(answer.slide).toBe(2);
    expect(answer.usage.promptTokens).toBe(4300);
    expect(answer.usage.cachedTokens).toBe(4000);
    expect(answer.usage.costUsd).toBeCloseTo((100 * 0.1 + 200 * 0.125 + 4000 * 0.01 + 50 * 0.5) / 1e6, 12);
    expect(seen[0]!.body).toMatchObject({
      model: 'claude-haiku-5-5',
      max_tokens: 1500,
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: { required: ['slide'], additionalProperties: false } },
      },
    });
    expect(seen[0]!.headers['x-api-key']).toBe(KEY);
    expect(JSON.stringify(seen[0]!.body)).not.toContain(KEY);
  });

  it.each([
    ['a slide the deck does not have', message('{"slide":4}')],
    ['no number', message('{"slide":"two"}')],
    ['something else', message('Slide two')],
    ['an answer cut short', message('{"slide":2}', { stop_reason: 'max_tokens' })],
    ['a refusal', message('', { stop_reason: 'refusal', content: [] })],
  ])('takes %s for no answer, and still counts what it cost', async (_what, reply) => {
    const { reader } = await api(200, reply);
    const answer = await reader.ask(question, new AbortController().signal);
    expect(answer.slide).toBeNull();
    expect(answer.usage.costUsd).toBeGreaterThan(0);
  });

  it.each([
    [401, 1, 'the key is not accepted'],
    [400, 1, 'Anthropic answered 400'],
    [429, 2, 'too many questions'],
    [529, 2, 'overloaded'],
  ])(
    'says in its own words what a %i means, asks %i time(s), and never names the key',
    async (status, times, said) => {
      const { reader, seen } = await api(status, {
        type: 'error',
        error: { type: 'x', message: `no: ${KEY}` },
      });
      const error = await failure(reader.ask(question, new AbortController().signal));
      expect(error.message).toContain(said);
      expect(error.forGood).toBe(times === 1);
      expect(`${error.message} ${error.stack} ${JSON.stringify(error)}`).not.toContain(KEY);
      expect(error.cause).toBeUndefined();
      expect(seen).toHaveLength(times);
    },
  );

  it('asks once more when it was turned away, and not a third time', async () => {
    const once = await api(200, message('{"slide":2}'), [429]);
    expect((await once.reader.ask(question, new AbortController().signal)).slide).toBe(2);
    expect(once.seen).toHaveLength(2);
    const twice = await api(200, message('{"slide":2}'), [529, 429]);
    await expect(twice.reader.ask(question, new AbortController().signal)).rejects.toThrow('answered 429');
    expect(twice.seen).toHaveLength(2);
    const refused = await api(500, {});
    await expect(refused.reader.ask(question, new AbortController().signal)).rejects.toThrow('answered 500');
    expect(refused.seen).toHaveLength(1);
  });

  it('does not wait longer than the rules say', async () => {
    const { reader } = await api(200, undefined);
    const hasty = { ...question, rules: { ...rules, answerWithinMs: 100 } };
    const error = await failure(reader.ask(hasty, new AbortController().signal));
    expect(error).toMatchObject({ forGood: false, charged: true });
    expect(error.message).toContain('did not answer within 0.1 s');
  });

  it('gives up a question that nobody waits for any more', async () => {
    const { reader } = await api(200, undefined);
    const abort = new AbortController();
    const asking = failure(reader.ask(question, abort.signal));
    setTimeout(() => abort.abort(), 50);
    expect((await asking).message).toBe('the question was withdrawn');
  });

  it('says that nobody is there', async () => {
    const reader = new ClaudeReader(KEY, { baseURL: 'http://127.0.0.1:1' });
    const error = await failure(reader.ask(question, new AbortController().signal));
    expect(error).toMatchObject({ message: 'Anthropic cannot be reached', forGood: false });
  });
});

describe('when an answer hangs', () => {
  const never = new AbortController().signal;
  const most = mostItCosts(question);
  const cost = (100 * 0.1 + 200 * 0.125 + 4000 * 0.01 + 50 * 0.5) / 1e6;

  /** A server that answers when the test says so, and a clock the test moves. */
  async function slow() {
    const seen: { answer: (status: number, slide?: number) => void; begin: () => void; gone: boolean }[] = [];
    const server = http.createServer((request, response) => {
      request.resume();
      request.on('end', () => {
        const head = { 'content-type': 'application/json' };
        const one = {
          answer: (status: number, slide = 1) => {
            response.writeHead(status, head);
            response.end(JSON.stringify(status === 200 ? message(`{"slide":${slide},"praying":true}`) : {}));
          },
          begin: () => {
            response.writeHead(200, head);
            response.write('{');
          },
          gone: false,
        };
        response.on('close', () => {
          one.gone = !response.writableFinished;
        });
        seen.push(one);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanUp.push(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    const clock = new ManualClock();
    const baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const reader = new ClaudeReader(KEY, { baseURL, clock });
    const sent = (times: number) => vi.waitFor(() => expect(seen).toHaveLength(times));
    /** Time for a question that must not come. */
    const quiet = () => new Promise((resolve) => setTimeout(resolve, 60));
    return { reader, clock, seen, sent, quiet };
  }

  it('sends the question once more after 2.5 s, takes the first answer and gives up the other', async () => {
    const { reader, clock, seen, sent, quiet } = await slow();
    const asking = reader.ask(question, never, () => true);
    await sent(1);
    await clock.advance(2400);
    await quiet();
    expect(seen).toHaveLength(1);
    await clock.advance(100);
    await sent(2);
    await clock.advance(5000);
    await quiet();
    expect(seen).toHaveLength(2); // never a third
    seen[1]!.answer(200, 2);
    const answer = await asking;
    expect(answer.slide).toBe(2);
    expect(answer.usage.costUsd).toBeCloseTo(cost + most, 12); // the other may have been charged
    await vi.waitFor(() => expect(seen[0]!.gone).toBe(true));
  });

  it('takes the first one if that is there sooner after all', async () => {
    const { reader, clock, seen, sent } = await slow();
    const asking = reader.ask(question, never, () => true);
    await sent(1);
    await clock.advance(2500);
    await sent(2);
    seen[0]!.answer(200, 3);
    expect((await asking).slide).toBe(3);
    await vi.waitFor(() => expect(seen[1]!.gone).toBe(true));
  });

  it('does so for questions that are answered with yes or no', async () => {
    const { reader, clock, seen, sent } = await slow();
    const asking = reader.yes(rules, 'Is it?', never, 'praying', () => true);
    await sent(1);
    await clock.advance(2500);
    await sent(2);
    seen[1]!.answer(200);
    const { yes, usage } = await asking;
    expect(yes).toBe(true);
    const small = mostItCosts({ rules, slides: [], lines: [], question: 'Is it?' });
    expect(usage.costUsd).toBeCloseTo(cost + small, 12);
  });

  it('gives up eight seconds after the first question, also when an answer has begun', async () => {
    const { reader, clock, seen, sent } = await slow();
    const asking = failure(reader.ask(question, never, () => true));
    await sent(1);
    await clock.advance(2500);
    await sent(2);
    seen[1]!.begin();
    await clock.advance(5400);
    expect(await Promise.race([asking, 'waiting'])).toBe('waiting');
    await clock.advance(100);
    expect(await asking).toMatchObject({
      message: 'Anthropic did not answer within 8 s',
      charged: true,
      times: 2,
    });
  });

  it.each([0, 1])('waits for the other when question %i of the two fails', async (which) => {
    const { reader, clock, seen, sent, quiet } = await slow();
    const asking = reader.ask(question, never, () => true);
    await sent(1);
    await clock.advance(2500);
    await sent(2);
    seen[which]!.answer(529);
    await quiet();
    await clock.advance(1000);
    await quiet();
    expect(seen).toHaveLength(2); // and it is not sent again
    seen[1 - which]!.answer(200, 2);
    const answer = await asking;
    expect(answer.slide).toBe(2);
    expect(answer.usage.costUsd).toBeCloseTo(cost, 12); // whoever is turned away pays nothing
  });

  it('has failed when both have', async () => {
    const { reader, clock, seen, sent } = await slow();
    const asking = failure(reader.ask(question, never, () => true));
    await sent(1);
    await clock.advance(2500);
    await sent(2);
    seen[0]!.answer(500);
    seen[1]!.answer(500);
    expect(await asking).toMatchObject({ message: 'Anthropic answered 500', charged: false, times: 0 });
  });

  it('does not send one that was turned away beside itself', async () => {
    const { reader, clock, seen, sent, quiet } = await slow();
    const asking = failure(reader.ask(question, never, () => true));
    await sent(1);
    seen[0]!.answer(429);
    await quiet();
    await clock.advance(500);
    await sent(2);
    await clock.advance(7400);
    await quiet();
    expect(seen).toHaveLength(2);
    await clock.advance(100);
    expect(await asking).toMatchObject({ message: 'Anthropic did not answer within 8 s', times: 1 });
  });

  it('gives up both when nobody waits for them any more', async () => {
    const { reader, clock, seen, sent } = await slow();
    const abort = new AbortController();
    const asking = failure(reader.ask(question, abort.signal, () => true));
    await sent(1);
    await clock.advance(2500);
    await sent(2);
    abort.abort();
    expect(await asking).toMatchObject({ message: 'the question was withdrawn', times: 2 });
    await vi.waitFor(() => expect(seen.every(({ gone }) => gone)).toBe(true));
  });

  it('sends it once only without leave, and what the slides are there for always once', async () => {
    const { reader, clock, seen, sent, quiet } = await slow();
    const asking = failure(reader.ask(question, never, () => false));
    const kinds = failure(reader.kinds(question.slides, never));
    await sent(2);
    await clock.advance(8000);
    await quiet();
    expect(seen).toHaveLength(2);
    expect(await asking).toMatchObject({ times: 1 });
    await clock.advance(52_000);
    expect((await kinds).message).toBe('Anthropic did not answer within 60 s');
  });

  it('has leave while there is money for everything that is on its way', async () => {
    const budget = new Budget(0.0045);
    const leave: boolean[] = [];
    let done = () => {};
    const other = budget.during(0.001, () => new Promise<void>((resolve) => (done = resolve)));
    await budget.during(0.001, async (twice) => {
      leave.push(twice()); // 3 on their way
      await budget.during(0.001, async (theirs) => {
        leave.push(theirs()); // that would be 5
      });
    });
    done();
    await other;
    budget.add(0.002);
    await budget.during(0.001, async (twice) => {
      leave.push(twice()); // 2 spent and 2 on their way
    });
    await budget.during(0.0015, async (twice) => {
      leave.push(twice());
    });
    expect(leave).toEqual([true, false, true, false]);
    expect(budget.spentUsd).toBe(0.002);
  });
});

describe('the key', () => {
  it('comes from the environment, or from a file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'seeker-key-'));
    cleanUp.push(() => rm(dir, { recursive: true }));
    await writeFile(join(dir, 'key'), `${KEY}\n`);
    expect(await readKey({ env: 'SOME_KEY' }, { SOME_KEY: KEY })).toBe(KEY);
    expect(await readKey({ env: 'SOME_KEY', file: join(dir, 'key') }, {})).toBe(KEY);
  });

  it('is asked for by where it should be, and what is there is not repeated', async () => {
    expect((await failure(readKey({ env: 'SOME_KEY' }, {}))).message).toContain('variable SOME_KEY');
    expect((await failure(readKey({ env: 'X', file: '/no/such/file' }))).message).toContain('/no/such/file');
    const two = await failure(readKey({ env: 'SOME_KEY' }, { SOME_KEY: 'two\nlines' }));
    expect(two.message).toBe('what is in the environment variable SOME_KEY is no key');
  });
});

describe('asking about a sermon', () => {
  const never = new AbortController().signal;

  it('says what the deck needs explained before the transcript begins', () => {
    const texts = promptContent({ ...question, notes: ['One thing', 'Another'] }).map((block) =>
      block.type === 'text' ? block.text : block.type,
    );
    expect(texts.slice(5, 8)).toEqual([
      'One thing',
      'Another',
      'That is the whole deck, 3 slides. The transcript begins.',
    ]);
    const small = { ...question, rules: { ...rules, pictureHeight: 240 } };
    expect(promptTokens(question) - promptTokens(small)).toBe(500); // two pictures of 450 and of 200
    expect(promptTokens({ ...small, notes: ['x'.repeat(3000)] })).toBeGreaterThan(promptTokens(small) + 900);
  });

  it('asks in which order to expect a song, and keeps no words of the answer', async () => {
    const hint = { after: [1], expect: 2, sheet_says: 3, sure: 80, why: 'they sing amazing grace twice' };
    const text = JSON.stringify({ lookback: 'amazing grace', hints: [hint], order: [1, 2] });
    const { reader, seen } = await api(200, message(text));
    const { expected, costUsd } = await reader.expected('The slides of the song:');
    expect(expected).toEqual({ order: [1, 2], hints: [{ after: [1], expect: 2, sheet_says: 3 }] });
    expect(costUsd).toBeGreaterThan(0);
    expect(seen[0]!.body).toMatchObject({
      model: 'claude-haiku-5-5',
      max_tokens: 32_000,
      system: LOOK_BACK.system,
      output_config: { effort: 'high' },
      messages: [{ content: [{ type: 'text', text: `The slides of the song:\n\n${LOOK_BACK.question}` }] }],
    });
    const cut = await api(200, message('{"lookback":"ama'));
    await expect(cut.reader.expected('x')).rejects.toThrow('cut short');
  });

  it('asks what will probably be said by the words of the slides alone', async () => {
    const { reader, seen } = await api(
      200,
      message('{"slides":[{"said":"good morning"},{"said":"a picnic"}]}'),
    );
    const { said, usage } = await reader.said(['Welcome', '']);
    expect(said).toEqual(['good morning', 'a picnic']);
    expect(usage.costUsd).toBeGreaterThan(0);
    expect(seen[0]!.body).toMatchObject({
      model: 'claude-haiku-5-5',
      max_tokens: 16_000,
      system: SAID.system,
      messages: [
        {
          content: [
            { type: 'text', text: 'Slide 1. Its words: Welcome' },
            { type: 'text', text: 'Slide 2. Its words: (none)' },
            { type: 'text', text: `${SAID.question} Exactly 2 entries.` },
          ],
        },
      ],
      output_config: {
        effort: 'low',
        format: {
          type: 'json_schema',
          schema: { properties: { slides: { items: { required: ['said'] } } } },
        },
      },
    });
    const cut = await api(200, message('{"slides":[', { stop_reason: 'max_tokens' }));
    expect((await cut.reader.said(['Welcome'])).said).toEqual([]);
  });

  it('asks once what each slide is there for', async () => {
    const { reader, seen } = await api(
      200,
      message(
        '{"slides":[{"slide":2,"kind":"picture"},{"slide":1,"kind":"title"},{"slide":3,"kind":"headline"}]}',
      ),
    );
    const { kinds, usage } = await reader.kinds(question.slides, never);
    expect(kinds).toEqual(['title', 'picture', 'headline']);
    expect(usage.costUsd).toBeGreaterThan(0);
    const { body } = seen[0]! as unknown as {
      body: { system?: string; messages: { content: { text?: string }[] }[] };
    };
    expect(body.system).toBeUndefined();
    expect(body.messages[0]!.content[2]!.text).toBe('Slide 2. Its words: (none)');
    expect(body.messages[0]!.content.at(-1)!.text).toBe(KINDS.question);
  });

  it('takes the kinds by their numbers, and says which slides were left out', async () => {
    const answers: [string, unknown[]][] = [
      ['{"slides":[{"slide":3,"kind":"title"}]}', [null, null, 'title']],
      // One too many, and one slide with two answers.
      [
        '{"slides":[{"slide":0,"kind":"blank"},{"slide":1,"kind":"title"},{"slide":2,"kind":"picture"},{"slide":2,"kind":"reading"},{"slide":4,"kind":"title"}]}',
        ['title', null, null],
      ],
      ['{"slides":[]}', [null, null, null]],
      ['not an answer', [null, null, null]],
    ];
    for (const [text, kinds] of answers) {
      const { reader } = await api(200, message(text));
      expect((await reader.kinds(question.slides, never)).kinds).toEqual(kinds);
    }
  });

  it('takes only a plain yes for a yes', async () => {
    const answers: [unknown, boolean][] = [
      [message('{"closing":true}'), true],
      [message('{"closing":false}'), false],
      [message('{"closing":tr', { stop_reason: 'max_tokens' }), false],
    ];
    for (const [reply, yes] of answers) {
      const { reader, seen } = await api(200, reply);
      expect((await reader.yes(CLOSING[0]!, 'Has it begun?', never, 'closing')).yes).toBe(yes);
      expect(seen[0]!.body).toMatchObject({ system: CLOSING[0]!.system, model: SERMON.model });
    }
  });

  it('asks for each yes by its own name', async () => {
    const { praying } = SPEAKER_RULES.announcements!.sermon!;
    const { reader, seen } = await api(200, message('{"praying":true}'));
    expect((await reader.yes(praying, '"we thank you"', never, 'praying')).yes).toBe(true);
    expect((await reader.yes(praying, '"we thank you"', never, 'closing')).yes).toBe(false);
    expect(seen.map(({ body }) => body)).toMatchObject([
      { output_config: { format: { schema: { required: ['praying'] } } } },
      { output_config: { format: { schema: { required: ['closing'] } } } },
    ]);
  });
});

describe('asking for the words on the slides', () => {
  const pictures = [Buffer.from('one'), Buffer.from('two')];
  const read = (...slides: object[]) => message(JSON.stringify({ slides }));

  it('goes by the numbers in the answer', async () => {
    const { reader, seen } = await api(
      200,
      read({ slide: 2, words: '' }, { slide: 1, words: 'Picnic /  Saturday\n' }),
    );
    expect((await reader.words(pictures)).words).toEqual(['Picnic / Saturday', '']);
    expect(JSON.stringify(seen[0]!.body)).toContain(READING.question.slice(0, 40));
  });

  it('takes no answer that leaves one out or has one twice', async () => {
    const one = { slide: 1, words: 'Picnic' };
    for (const reply of [read(one), read(one, one), read(one, { slide: 2, words: '' }, one)]) {
      const { reader } = await api(200, reply);
      expect(await failure(reader.words(pictures))).toMatchObject({ charged: true });
    }
  });
});

describe('asking for a guide to the shorthand', () => {
  const asking = { ...READING, question: 'Write it.' };

  it('sends the script and gives back the entries with what it cost', async () => {
    const guide = [{ short: 'ppl', means: ['people'] }];
    const { reader, seen } = await api(200, message(JSON.stringify({ guide })));
    const found = await reader.shorthand(asking, 'All ppl');
    expect(found.guide).toEqual(guide);
    expect(found.usage.costUsd).toBeGreaterThan(0);
    expect(JSON.stringify(seen[0]!.body)).toContain('All ppl');
  });

  it('takes no guide that is empty or was cut short', async () => {
    const whole = JSON.stringify({ guide: [{ short: 'ppl', means: ['people'] }] });
    for (const reply of [message('{"guide":[]}'), message(whole, { stop_reason: 'max_tokens' })]) {
      const { reader } = await api(200, reply);
      expect(await failure(reader.shorthand(asking, 'All ppl'))).toMatchObject({ charged: true });
    }
  });
});
