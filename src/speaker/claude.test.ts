import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ClaudeReader,
  mostItCosts,
  promptContent,
  promptTokens,
  readKey,
  SpeakerError,
  type SpeakerQuestion,
} from './claude.ts';
import { READING, SPEAKER_RULES } from './rules.ts';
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
