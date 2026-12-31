import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScriptedBrain } from '../brain/scripted.ts';
import { ManualClock } from '../core/clock.ts';
import type { Deck, SeekerEvent, ServicePart } from '../core/types.ts';
import { itemFromDeck } from '../plan/deck.ts';
import { MemoryPresenter } from '../presenter/memory.ts';
import { FollowersByPart } from '../speaker/by-part.ts';
import { SpeakerError } from '../speaker/claude.ts';
import { Budget, SpeakerSlides } from '../speaker/follower.ts';
import { SermonSlides, type SermonSlidesOptions } from '../speaker/sermon.ts';
import { CLOSING, type SlideKind } from '../speaker/sermon-rules.ts';
import { FakeReader } from '../speaker/testing.ts';
import { PictureWords } from '../speaker/words.ts';
import { settle, TestAudio, TestGuide } from '../testing/fakes.ts';
import { Engine, eventsOf } from './engine.ts';

const song = (id: string) => ({ id, title: id, slides: [{ text: `${id} first`, label: 'Verse 1' }] });
/** A made-up talk. Its third slide is not shown, so what the model calls 3 is the fourth. */
const TALK = [
  'Gardens in Winter',
  'the gardener went out early and covered every rose with straw',
  'Left out today',
  'Patience grows quietly beneath frozen ground',
  'Neighbours share their spades and seeds',
  'Harvest belongs to everybody together',
  'Gardens in Winter',
];
const PATIENCE = 'patience grows beneath the ground';

const engines: Engine[] = [];
let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'seeker-sermon-'));
});
afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.stop();
  await rm(folder, { recursive: true, maxRetries: 5 }); // something may still be written
});

interface Setup {
  armed?: boolean;
  /** `false`: as it is without the setting. */
  sermon?: false | Partial<SermonSlidesOptions>;
  announcements?: boolean;
  /** Every slide of the talk is only a picture. */
  wordless?: boolean;
  /** What is on its slides, instead of `TALK`. */
  talk?: string[];
  /** Reads the words off the pictures; null when it fails. */
  read?: ((picture: string) => string) | null;
}

async function begin({
  armed = true,
  sermon = {},
  announcements = false,
  wordless,
  read,
  talk = TALK,
}: Setup = {}) {
  const presenter = new MemoryPresenter([
    song('alpha'),
    { id: 'news', title: 'Announcements', slides: [{ text: 'Welcome' }, { text: 'Picnic' }] },
    {
      id: 'talk',
      title: 'Sermon',
      slides: talk.map((text, at) => ({
        text: wordless ? '' : text,
        enabled: at !== 2,
        notes: 'For the preacher only',
      })),
    },
    song('gamma'),
  ]);
  const clock = new ManualClock();
  const guide = new TestGuide();
  const reader = new FakeReader();
  reader.kind = ['title', 'reading', 'headline', 'headline', 'headline', 'title'];
  const budget = new Budget(1);
  const shared = {
    reader: async () => reader,
    pictures: {
      of: async (deck: Deck) =>
        deck.slides.map((s, at) => Buffer.from(deck.title === 'Sermon' ? talk[at]! : s.text)),
    },
    shrink: async (picture: Buffer) => picture,
  };
  const readFrom: string[][] = [];
  const words = new PictureWords({
    reader: async () => ({
      words: async (pictures) => {
        const found = pictures.map((picture) => picture.toString());
        readFrom.push(found);
        if (!read) throw new SpeakerError('Anthropic answered 529');
        return { words: found.map(read), usage: { promptTokens: 1, cachedTokens: 0, costUsd: 0.003 } };
      },
    }),
    shrink: async (picture) => picture,
    folder,
  });
  const reads = read === undefined ? {} : { words };
  const followers = [
    ...(announcements
      ? [new SpeakerSlides({ ...shared, ...reads, parts: ['announcements'], budget: new Budget(1) })]
      : []),
    ...(sermon ? [new SermonSlides({ ...shared, ...reads, budget, ...sermon })] : []),
  ];
  const engine = new Engine({
    plan: { id: 'plan', title: 'Sunday', items: [] },
    presenter,
    audio: new TestAudio(),
    clock,
    createBrain: () => new ScriptedBrain([]),
    createGuide: () => guide,
    adoptDeck: itemFromDeck,
    policy: { armed },
    ...(followers.length > 0 ? { speaker: new FollowersByPart(followers) } : {}),
  });
  engines.push(engine);
  const events: SeekerEvent[] = [];
  engine.on((event) => events.push(event));
  await engine.start();
  await settle();
  const pass = async (seconds: number) => {
    for (let i = 0; i < seconds; i += 1) {
      await clock.advance(1000);
      await settle();
    }
  };
  /** Somebody speaks for four seconds, which is one question. */
  const say = async (text: string, times = 1) => {
    for (let i = 0; i < times; i += 1) {
      guide.say({ type: 'transcript', source: 'room', text, final: true, streamId: 'words' });
      await pass(4);
    }
  };
  const part = async (name: ServicePart) => {
    guide.say({ type: 'part', part: name, atMs: 0 });
    await settle();
  };
  /** Up to the sermon, with its deck open and its follower at work. */
  const preach = async () => {
    guide.say({ type: 'due', itemId: 'alpha', index: 0, atMs: 0, reason: 'sung', sure: 0.9 });
    await pass(1);
    await part('sermon');
    await pass(1);
  };
  const shown = () => presenter.commands.map(({ deckId, index }) => `${deckId} ${index}`);
  const errors = () => eventsOf(events, 'error').map(({ message }) => message);
  const answers = () => eventsOf(events, 'speaker.answer');
  const notes = () => eventsOf(events, 'note').map(({ text }) => text);
  /** Until the words were read, which takes the disk and not the clock. */
  const until = (done: () => boolean) =>
    expect
      .poll(async () => {
        await settle();
        return done();
      })
      .toBe(true);
  return {
    ...{ notes, until, readFrom },
    ...{ engine, presenter, clock, guide, reader, budget, pass, say, part, preach, shown, errors, answers },
  };
}

const told = 'Seeker leaves these slides alone, and a person moves them: ';

describe('the slides of a sermon', () => {
  it('are left alone without the setting', async () => {
    for (const announcements of [false, true]) {
      const r = await begin({ sermon: false, announcements });
      r.reader.always = 3;
      await r.preach();
      await r.say('the gardener went out early and covered every rose', 6);
      expect(r.shown().at(-1)).toBe('talk 0');
      expect(r.reader.asked).toHaveLength(0);
      expect(r.answers()).toEqual([]);
    }
  });

  it('are moved by what is read and by what the model says three times', async () => {
    const r = await begin();
    await r.preach();
    r.reader.always = 1;
    await r.say('the gardener went out early and covered every rose');
    expect(r.shown().at(-1)).toBe('talk 1');
    r.reader.always = 3;
    await r.say(PATIENCE, 3);
    expect(r.shown().at(-1)).toBe('talk 3');
    expect(r.errors()).toEqual([]);
  });

  it('stay when the model does not say it three times', async () => {
    const r = await begin();
    await r.preach();
    r.presenter.operatorGoTo(1);
    await r.pass(6);
    r.reader.answers = [3, 3, 2, 3, 2, 3, 3, null, 3];
    r.reader.always = 2;
    await r.say(PATIENCE, 6);
    expect(r.shown().at(-1)).toBe('talk 0');
  });

  it('are asked about with the deck first, then everything said so far, and never the notes', async () => {
    const r = await begin();
    await r.preach();
    r.reader.always = 1;
    await r.say('good morning');
    await r.pass(4);
    await r.say('let us begin');
    const [first, second] = r.reader.asked;
    expect(r.reader.asked).toHaveLength(2); // none while nobody spoke
    expect(first!.slides).toHaveLength(6);
    expect(first!.notes![0]).toContain('Slide 6, the last, shows the title again');
    expect(second!.notes).toEqual(first!.notes);
    expect(second!.lines.slice(0, first!.lines.length)).toEqual(first!.lines);
    expect(second!.lines.at(-1)).toMatch(/^\[0:\d\d\] let us begin$/);
    expect(second!.lines).toContainEqual(expect.stringContaining('(silence)'));
    expect(second!.question).toMatch(/^On the screen: slide 1, for 0 min \d+ s\. The last 30 seconds: "good/);
    expect(JSON.stringify(r.reader.asked)).not.toContain('For the preacher only');
  });

  it('get their closing title when both questions are answered with yes three times', async () => {
    const r = await begin();
    await r.preach();
    r.presenter.operatorGoTo(5);
    r.reader.always = 5;
    r.reader.closing = (rules) => rules === CLOSING[0];
    await r.say('so what about us', 40);
    expect(r.shown().at(-1)).toBe('talk 0'); // only one of the two says so
    expect(r.reader.closingAsked[0]).toContain('Title of the talk: "Gardens in Winter"');
    expect(r.reader.closingAsked[0]).toContain('"Neighbours share their spades and seeds" / "Harvest');
    r.reader.closing = () => true;
    await r.say('so what about us', 7);
    expect(r.shown().at(-1)).toBe('talk 6');
  });

  it('stay up when the sermon is over, whatever is still answered then', async () => {
    const r = await begin();
    await r.preach();
    r.presenter.operatorGoTo(1);
    await r.pass(6);
    r.reader.always = 3;
    await r.say(PATIENCE);
    r.reader.hold = true;
    await r.say(PATIENCE);
    await r.part('after-sermon');
    r.reader.release();
    await r.pass(20);
    expect(r.shown().at(-1)).toBe('talk 0');
    expect(r.presenter.commands.every(({ deckId }) => deckId !== 'gamma')).toBe(true);
    const asked = r.reader.asked.length;
    await r.say(PATIENCE, 3);
    expect(r.reader.asked).toHaveLength(asked);
  });

  it('are followed after the announcements, each by its own follower', async () => {
    const r = await begin({ announcements: true });
    r.reader.always = 1;
    r.guide.say({ type: 'due', itemId: 'alpha', index: 0, atMs: 0, reason: 'sung', sure: 0.9 });
    await r.part('announcements');
    await r.pass(1);
    await r.say('good morning');
    expect(r.reader.asked.at(-1)!.rules.system).toContain('announcement slides');
    await r.part('sermon');
    await r.pass(1);
    await r.say('let us begin', 2);
    expect(r.reader.asked.at(-1)!.slides).toHaveLength(6);
    await r.say('the gardener went out early and covered every rose');
    expect(r.shown().at(-1)).toBe('talk 1');
  });
});

describe('a person at the desk', () => {
  it('goes first, and an answer to what was before is not used', async () => {
    const r = await begin();
    await r.preach();
    r.presenter.operatorGoTo(1);
    await r.pass(6);
    r.reader.always = 3;
    await r.say(PATIENCE);
    r.reader.hold = true;
    await r.say(PATIENCE);
    r.presenter.operatorGoTo(4);
    await r.pass(2);
    r.reader.release();
    await r.pass(8);
    expect(r.shown().at(-1)).toBe('talk 0');
    expect(r.answers().at(-1)).toMatchObject({ late: true });
  });

  it('is not taken back to the slide they left until the model agreed with them', async () => {
    const r = await begin();
    await r.preach();
    r.presenter.operatorGoTo(3);
    await r.pass(6);
    r.presenter.operatorGoTo(4);
    await r.pass(6);
    r.reader.always = 3;
    await r.say(PATIENCE, 16);
    expect(r.shown().at(-1)).toBe('talk 0');
    r.reader.always = 4;
    await r.say('neighbours share their spades');
    r.reader.always = 3;
    await r.say(PATIENCE, 9);
    expect(r.shown().at(-1)).toBe('talk 3');
  });

  it('sees nothing move while Seeker only watches', async () => {
    const r = await begin({ armed: false });
    r.presenter.operatorOpen('talk', 1);
    await r.pass(6);
    r.reader.always = 3;
    await r.say(PATIENCE, 4);
    expect(r.shown()).toEqual([]);
    expect(r.answers().length).toBeGreaterThan(0);
  });
});

describe('a passage that is read aloud', () => {
  const talk = [
    'Gardens in Winter',
    'Orchard 3:4-9 / 4 The gardener carried seven baskets down the narrow lane, / and every neighbour brought a lantern because',
    'Left out today',
    'Orchard 3:6-9 / 6 the river had frozen early that winter. / Nobody complained about walking home.',
    'Patience grows quietly beneath frozen ground',
  ];
  const kind: SlideKind[] = ['title', 'reading', 'reading', 'headline'];

  it('is followed word by word, whatever the model says', async () => {
    const r = await begin({ talk });
    r.reader.kind = kind;
    await r.preach();
    r.reader.always = 1;
    const read = async (text: string) => {
      for (const word of text.split(' ')) {
        r.guide.say({ type: 'transcript', source: 'room', text: word, final: true, streamId: 'words' });
        await r.pass(1);
      }
    };
    await read('the gardener carried seven');
    expect(r.shown().at(-1)).toBe('talk 1');
    await read('baskets down the narrow lane and every neighbour brought');
    expect(r.shown().at(-1)).toBe('talk 3'); // over the one that is left out
    await read('a lantern because the river had frozen early');
    expect(r.shown().at(-1)).toBe('talk 3');
    expect(r.reader.asked.length).toBeGreaterThan(2);
  });

  it('gives the screen back to the follower when only its verse was named', async () => {
    const r = await begin({ talk });
    r.reader.kind = kind;
    await r.preach();
    r.reader.always = 1;
    await r.say('as we saw in verse four');
    expect(r.shown().at(-1)).toBe('talk 1');
    await r.say('people carried things in those days', 3);
    expect(r.shown().at(-1)).toBe('talk 0');
    expect(r.reader.asked.at(-1)!.question).toMatch(/^On the screen: slide 1,/);
    expect(r.errors()).toEqual([]);
  });

  it('is left where a person went meanwhile', async () => {
    const r = await begin({ talk });
    r.reader.kind = kind;
    await r.preach();
    r.reader.always = 1;
    await r.say('the gardener carried seven baskets');
    expect(r.shown().at(-1)).toBe('talk 1');
    const before = r.shown().length;
    r.presenter.operatorGoTo(0);
    await r.pass(1);
    await r.say('down the narrow lane and every neighbour brought a lantern', 3);
    expect(r.shown()).toHaveLength(before);
  });
});

describe('when something is missing', () => {
  it('leaves the slides alone and says why', async () => {
    const cases: [Partial<SermonSlidesOptions>, string][] = [
      [{ reader: async () => Promise.reject(new Error('there is no key')) }, 'there is no key'],
      [{ pictures: { of: async () => TALK.map(() => null) } }, '"Sermon" has no picture for 6 of 6 slides'],
      [{ budget: new Budget(0.0001) }, 'the $0.00 for this service are spent'],
    ];
    for (const [sermon, why] of cases) {
      const r = await begin({ sermon });
      r.reader.always = 3;
      await r.preach();
      await r.say('the gardener went out early and covered every rose', 3);
      expect(r.shown().at(-1)).toBe('talk 0');
      expect(r.errors()).toEqual([expect.stringContaining(told + why)]);
      expect(r.reader.asked).toHaveLength(0);
    }
  });

  it('keeps the slide while Anthropic does not answer, and goes on when it does', async () => {
    const r = await begin();
    await r.preach();
    r.reader.always = new SpeakerError('Anthropic answered 529');
    await r.say('good morning', 4);
    await r.say('there was a gardener who loved a rose');
    expect(r.shown().at(-1)).toBe('talk 0');
    expect(r.errors()).toEqual([
      expect.stringContaining('Anthropic answered 529. Until it does, a slide only comes up when'),
    ]);
    r.reader.always = 2;
    await r.say('covered every rose with straw', 12);
    expect(r.shown().at(-1)).toBe('talk 1');
  });

  it('goes on by one when most of the next slide was said, and stays there when Anthropic answers again', async () => {
    const r = await begin();
    await r.preach();
    r.reader.always = 1;
    await r.say('good morning');
    r.reader.always = new SpeakerError('Anthropic answered 529');
    await r.say('good morning', 3);
    await r.say('so the gardener went out early');
    await r.say('and he covered every single rose');
    expect(r.shown().at(-1)).toBe('talk 1');
    await r.say('it was a cold night', 6);
    r.reader.always = 2;
    await r.say('it was a cold night', 12);
    expect(r.shown()).toEqual(['alpha 0', 'talk 0', 'talk 1']);
    expect(r.reader.asked.at(-1)!.question).toMatch(/^On the screen: slide 2,/);
    expect(r.errors()).toHaveLength(1);
  });

  it('does not go on by that while Anthropic answers', async () => {
    const r = await begin();
    r.reader.kind = ['title', 'headline', 'headline', 'headline', 'headline', 'title'];
    await r.preach();
    r.presenter.operatorGoTo(1);
    await r.pass(6);
    r.reader.always = 2;
    await r.say('patience grows and it grows quietly there and beneath it the frozen and hard ground', 2);
    expect(r.shown().at(-1)).toBe('talk 0');
    r.reader.always = new SpeakerError('Anthropic answered 529');
    await r.say('good morning', 6);
    await r.say('patience grows and it grows quietly there and beneath it the frozen and hard ground', 2);
    expect(r.shown().at(-1)).toBe('talk 3');
  });

  it('leaves the slide to a person who moves it while Anthropic does not answer', async () => {
    const r = await begin();
    await r.preach();
    r.reader.always = new SpeakerError('Anthropic answered 529');
    await r.say('good morning', 4);
    await r.say('the gardener went out early and covered every rose');
    expect(r.shown().at(-1)).toBe('talk 1');
    r.presenter.operatorGoTo(0);
    await r.pass(2);
    await r.say('the gardener went out early and covered every rose', 4);
    expect(r.presenter.screen).toMatchObject({ index: 0 });
    r.presenter.operatorGoTo(3);
    await r.pass(8);
    await r.say('neighbours share their spades and their seeds');
    expect(r.shown().at(-1)).toBe('talk 4');
  });

  it('asks again what the slides are there for, and goes on without after five times', async () => {
    const r = await begin();
    r.reader.kindErrors = [new SpeakerError('Anthropic answered 529')];
    await r.preach();
    r.reader.always = 1;
    await r.say('good morning', 3);
    expect(r.reader.asked.length).toBeGreaterThan(0);
    expect(r.errors()).toEqual([]);
    const never = await begin();
    never.reader.kindErrors = Array.from({ length: 5 }, () => new SpeakerError('Anthropic answered 529'));
    await never.preach();
    await never.say('good morning', 16);
    expect(never.errors()).toEqual([]);
    expect(never.notes()).toContainEqual(expect.stringContaining('What 6 of the 6 slides are there for'));
    never.reader.always = 2;
    await never.say('the gardener went out early and covered every rose', 12);
    expect(never.shown().at(-1)).toBe('talk 1');
  });

  it('goes on after three answers that leave slides out, and keeps what was answered', async () => {
    const r = await begin();
    r.reader.kind = [null, 'reading', null, 'headline', 'headline', 'title'];
    await r.preach();
    r.reader.always = 1;
    await r.say('good morning', 3);
    expect(r.reader.kindsAsked).toBe(3);
    expect(r.reader.asked.length).toBeGreaterThan(0);
    expect(r.notes()).toContainEqual(expect.stringContaining('What 2 of the 6 slides are there for'));
    expect(r.errors()).toEqual([]);
    expect(r.budget.spentUsd).toBeGreaterThan(0.003);
  });

  it('leaves the slides alone at once when it is no use to ask', async () => {
    const r = await begin();
    r.reader.kindErrors = [new SpeakerError('the key is not valid', { forGood: true })];
    await r.preach();
    await r.say('good morning', 3);
    expect(r.errors()).toEqual([`${told}the key is not valid`]);
  });

  it('counts every question in what was spent, and stops at the most that may be', async () => {
    const r = await begin();
    await r.preach();
    r.presenter.operatorGoTo(1);
    await r.pass(6);
    r.reader.always = 3;
    await r.say(PATIENCE, 2);
    // The kinds of the slides, and twice three answers.
    expect(r.budget.spentUsd).toBeCloseTo(0.007, 9);
    expect(r.answers().reduce((sum, { costUsd }) => sum + costUsd, 0)).toBeCloseTo(0.007, 9);
    const poor = await begin({ sermon: { budget: new Budget(0.02) } });
    await poor.preach();
    poor.reader.always = 1;
    await poor.say('good morning', 30);
    expect(poor.answers().at(-1)!.spentUsd).toBeLessThanOrEqual(0.02);
    expect(poor.errors()).toEqual([`${told}the $0.02 for this service are spent`]);
  });

  it('never sends more than 60,000 tokens', async () => {
    const r = await begin();
    await r.preach();
    r.reader.always = 1;
    await r.say('word '.repeat(40_000));
    expect(r.reader.asked).toHaveLength(0);
    expect(r.errors()).toEqual([`${told}there is too much to send by now`]);
  });
});

describe('slides that are only a picture', () => {
  const READ = TALK.filter((_, at) => at !== 2);

  it('have their words read at the start of the service, and are followed by them', async () => {
    const r = await begin({ wordless: true, read: (picture) => picture });
    await r.until(() => r.budget.spentUsd > 0);
    expect(r.readFrom).toEqual([READ.slice(0, -1)]); // the last has the same picture as the first
    expect(r.presenter.commands).toEqual([]);
    await r.preach();
    r.reader.always = 1;
    await r.until(() => r.budget.spentUsd >= 0.004); // the words, and the kinds of the slides
    await r.say('the gardener went out early and covered every rose', 2);
    expect(r.shown().at(-1)).toBe('talk 1');
    expect(r.reader.asked[0]!.slides.map(({ words }) => words)).toEqual(READ);
    expect(r.readFrom).toHaveLength(1);
  });

  it('have the first two read for the announcements too, once', async () => {
    const r = await begin({ wordless: true, announcements: true, read: (picture) => picture });
    await r.until(() => r.readFrom.length > 1);
    expect(r.readFrom).toEqual([READ.slice(0, 2), READ.slice(2, -1)]);
  });

  it('are followed without words when those cannot be read, and that is said', async () => {
    const r = await begin({ wordless: true, read: null });
    const said = () => r.notes().filter((text) => text.includes('could not be read off their pictures'));
    await r.until(() => said().length === 1);
    await r.preach();
    r.reader.always = 1;
    await r.until(() => said().length === 2 && r.budget.spentUsd > 0);
    await r.say('the gardener went out early and covered every rose', 3);
    expect(r.shown().at(-1)).toBe('talk 0');
    expect(r.reader.asked[0]!.slides[1]!.words).toBe('');
    expect(r.errors()).toEqual([]);
  });

  it('are not read when they have words of their own', async () => {
    const r = await begin({ read: (picture) => `${picture} read` });
    await r.preach();
    r.reader.always = 1;
    await r.say('good morning', 2);
    expect(r.readFrom).toEqual([]);
    expect(r.reader.asked[0]!.slides.map(({ words }) => words)).toEqual(READ);
  });
});

describe('armed only when the sermon has begun', () => {
  const late = async () => {
    const r = await begin({ armed: false });
    r.presenter.operatorOpen('alpha', 0);
    await r.pass(6);
    await r.part('sermon');
    await r.pass(10);
    expect(r.shown()).toEqual([]);
    return r;
  };

  it('opens the deck of the sermon then, and follows it', async () => {
    const r = await late();
    r.engine.arm();
    await r.pass(1);
    expect(r.shown()).toEqual(['talk 0']);
    r.reader.always = 1;
    await r.pass(1);
    await r.say('the gardener went out early and covered every rose', 2);
    expect(r.shown().at(-1)).toBe('talk 1');
  });

  it('leaves alone what a person opened since', async () => {
    const r = await late();
    r.presenter.operatorOpen('news', 1);
    await r.pass(8);
    r.engine.arm();
    await r.pass(10);
    expect(r.shown()).toEqual([]);
  });

  it('goes on from the slide the person is on', async () => {
    const r = await late();
    r.presenter.operatorOpen('talk', 3);
    await r.pass(8);
    r.engine.arm();
    await r.pass(10);
    expect(r.shown()).toEqual([]);
  });

  it('opens nothing when the sermon is over', async () => {
    const r = await late();
    await r.part('after-sermon');
    r.engine.arm();
    await r.pass(10);
    expect(r.shown()).toEqual([]);
  });
});
