import { afterEach, describe, expect, it } from 'vitest';
import { ScriptedBrain } from '../brain/scripted.ts';
import { ManualClock } from '../core/clock.ts';
import { type Deck, DeskInChargeError, type SeekerEvent, type ServicePart } from '../core/types.ts';
import { itemFromDeck } from '../plan/deck.ts';
import { MemoryPresenter } from '../presenter/memory.ts';
import { SpeakerError } from '../speaker/claude.ts';
import { Budget, SpeakerSlides, type SpeakerSlidesOptions } from '../speaker/follower.ts';
import { FakeReader } from '../speaker/testing.ts';
import { settle, TestAudio, TestGuide } from '../testing/fakes.ts';
import { Engine, eventsOf } from './engine.ts';

const song = (id: string) => ({
  id,
  title: id,
  slides: [
    { text: `${id} first`, label: 'Verse 1' },
    { text: `${id} second`, label: 'Chorus' },
  ],
});
const NEWS = [
  'Welcome',
  'Picnic on Saturday',
  'Old notice',
  'Choir practice',
  'Prayer list',
  'Find out more',
];
const decks = () => [
  song('alpha'),
  { id: 'news', title: 'Announcements', slides: NEWS.map((text, at) => ({ text, enabled: at !== 2 })) },
  { id: 'talk', title: 'Sermon', slides: [{ text: 'Luke 15' }, { text: 'The first point' }] },
  song('gamma'),
];

const engines: Engine[] = [];
afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.stop();
});

interface Setup {
  armed?: boolean;
  /** `false`: as it is without the setting. */
  speaker?: false | Partial<SpeakerSlidesOptions>;
  reader?: FakeReader;
  own?: ReturnType<typeof decks>;
}

async function begin({ armed = true, speaker = {}, reader = new FakeReader(), own = decks() }: Setup = {}) {
  const presenter = new MemoryPresenter(own);
  const clock = new ManualClock();
  const guide = new TestGuide();
  const budget = new Budget(0.25);
  const engine = new Engine({
    plan: { id: 'plan', title: 'Sunday', items: [] },
    presenter,
    audio: new TestAudio(),
    clock,
    createBrain: () => new ScriptedBrain([]),
    createGuide: () => guide,
    adoptDeck: itemFromDeck,
    policy: { armed },
    ...(speaker
      ? {
          speaker: new SpeakerSlides({
            parts: ['announcements'],
            reader: async () => reader,
            pictures: { of: async (deck) => deck.slides.map((slide) => Buffer.from(slide.text)) },
            shrink: async (picture) => picture,
            budget,
            ...speaker,
          }),
        }
      : {}),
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
  /** Somebody speaks for two seconds, which is one question. */
  const say = async (text: string, times = 1) => {
    for (let i = 0; i < times; i += 1) {
      guide.say({ type: 'transcript', source: 'room', text, final: true, streamId: 'words' });
      await pass(2);
    }
  };
  const part = async (name: ServicePart) => {
    guide.say({ type: 'part', part: name, atMs: 0 });
    await settle();
  };
  const sing = async (itemId: string, index: number) => {
    guide.say({ type: 'due', itemId, index, atMs: 0, reason: 'sung', sure: 0.9 });
    await settle();
    await clock.advance(1);
    await settle();
  };
  /** Up to the announcements, with their deck open and its follower at work. */
  const announce = async () => {
    await sing('alpha', 1);
    await part('announcements');
    await pass(1);
  };
  const shown = () => presenter.commands.map(({ deckId, index }) => `${deckId} ${index}`);
  const errors = () => eventsOf(events, 'error').map(({ message }) => message);
  const notes = () => eventsOf(events, 'note').map(({ text }) => text);
  const answers = () => eventsOf(events, 'speaker.answer');
  return {
    ...{ engine, presenter, clock, guide, reader, budget, events, pass, say, part, sing, announce },
    ...{ shown, errors, notes, answers },
  };
}

describe('without the setting', () => {
  it('leaves the announcements to people, and looks no more often than before', async () => {
    const r = await begin({ speaker: false });
    r.reader.always = 2;
    await r.announce();
    let looks = 0;
    const currentIndex = r.presenter.currentIndex.bind(r.presenter);
    r.presenter.currentIndex = (deck) => {
      looks += 1;
      return currentIndex(deck);
    };
    await r.say('we have a picnic', 5);
    expect(looks).toBe(10); // the regular look, once a second
    r.presenter.operatorGoTo(3);
    await r.pass(6);
    await r.sing('gamma', 0);
    expect(r.shown()).toEqual(['alpha 1', 'news 0', 'gamma 0']);
    expect(r.reader.asked).toHaveLength(0);
    expect(r.reader.prayingAsked).toHaveLength(0);
    expect(r.answers()).toEqual([]);
    expect(r.errors()).toEqual([]);
  });
});

describe('following the announcements', () => {
  it('puts up the slide the speaker has come to, counting only the slides that are shown', async () => {
    const r = await begin();
    await r.announce();
    r.reader.answers = [1, 2, 2];
    await r.say('good morning');
    await r.say('we have a picnic');
    expect(r.shown()).toEqual(['alpha 1', 'news 0', 'news 1']);
    r.reader.always = 3; // the fourth of the deck: the third is hidden
    await r.say('the choir meets on Tuesday', 2);
    expect(r.shown().at(-1)).toBe('news 3');
    const sent = [...NEWS.filter((_, at) => at !== 2), 'Luke 15', 'The first point'];
    expect(r.reader.asked[0]!.slides.map(({ words }) => words)).toEqual(sent);
    expect(r.errors()).toEqual([]);
  });

  it('asks with everything said so far, and the slide that is up', async () => {
    const r = await begin();
    await r.announce();
    r.reader.always = 2;
    await r.say('first of all good morning');
    await r.pass(4);
    await r.say('bring a blanket');
    const last = r.reader.asked.at(-1)!;
    expect(last.lines.map((line) => line.slice(line.indexOf(']') + 2))).toEqual([
      'first of all good morning',
      '(silence)',
      '(silence)',
      'bring a blanket',
    ]);
    expect(last.lines[0]).toMatch(/^\[0:0\d\] /);
    expect(last.question).toMatch(/^On the screen: slide 2, for 0 min \d s\. The last 30 seconds: /);
    expect(last.question).toContain('"first of all good morning bring a blanket"');
    expect(r.reader.asked).toHaveLength(2); // none while nothing was said
  });

  it('needs more answers alike to jump, and more still to go back', async () => {
    const r = await begin();
    await r.announce();
    r.reader.always = 4;
    await r.say('first of all pray for them');
    expect(r.shown().at(-1)).toBe('news 0');
    await r.say('pray for them');
    expect(r.shown().at(-1)).toBe('news 4');
    r.reader.always = 2;
    await r.say('the picnic again', 2);
    expect(r.shown().at(-1)).toBe('news 4');
    await r.say('the picnic again');
    expect(r.shown().at(-1)).toBe('news 1');
  });

  it('goes on when a person opened the deck', async () => {
    const r = await begin();
    await r.sing('alpha', 1);
    r.presenter.operatorOpen('news', 0);
    await r.pass(3);
    expect(r.engine.status().item?.title).toBe('Announcements');
    r.reader.answers = [2, 3];
    r.reader.always = 3;
    await r.say('we have a picnic');
    await r.say('the choir', 3);
    expect(r.shown()).toEqual(['alpha 1', 'news 1', 'news 3']);
    expect(eventsOf(r.events, 'operator.override')).toEqual([]); // its own slides are no person's
    expect(r.engine.status().currentIndex).toBe(3);
  });

  it('only says what it would show while it is not armed', async () => {
    const r = await begin({ armed: false });
    r.presenter.operatorOpen('news', 0);
    await r.pass(3);
    r.reader.always = 2;
    await r.say('we have a picnic', 12);
    expect(r.shown()).toEqual([]);
    const would = r.notes().filter((text) => text.startsWith('Not armed'));
    expect(would).toEqual(['Not armed: slide 2 of "Announcements" would be shown for what is said']);
  });

  it('leaves the sermon alone', async () => {
    const r = await begin();
    r.reader.always = 2;
    await r.announce();
    await r.part('sermon');
    await r.pass(1);
    const asked = r.reader.asked.length;
    await r.say('the first point is this', 5);
    expect(r.shown().at(-1)).toBe('talk 0');
    expect(r.reader.asked).toHaveLength(asked);
  });
});

describe('the welcome', () => {
  it('stays up until the first item is opened, whatever is answered before', async () => {
    const r = await begin();
    await r.announce();
    r.reader.always = 2;
    await r.say('good morning and welcome', 5);
    expect(r.shown()).toEqual(['alpha 1', 'news 0']);
    await r.say('this coming');
    expect(r.shown()).toEqual(['alpha 1', 'news 0', 'news 1']);
  });

  it('is not waited for when an item was opened before the first answer that moves', async () => {
    const r = await begin();
    await r.announce();
    r.reader.answers = [1, 1, 1];
    r.reader.always = 2;
    await r.say('first of all');
    await r.say('welcome', 2);
    await r.say('bring a blanket');
    expect(r.shown().at(-1)).toBe('news 1');
  });

  it('gives way half a minute after a move was first refused', async () => {
    const r = await begin();
    await r.announce();
    r.reader.answers = [1, 1, 1];
    r.reader.always = 2;
    await r.say('good morning', 3); // these do not count
    await r.say('bring a blanket', 15);
    expect(r.shown().at(-1)).toBe('news 0');
    await r.say('bring a blanket');
    expect(r.shown().at(-1)).toBe('news 1');
  });

  it('is waited for only once', async () => {
    const r = await begin();
    await r.announce();
    r.reader.always = 1;
    await r.say('good morning');
    r.presenter.operatorGoTo(1);
    await r.pass(8);
    r.presenter.operatorGoTo(0);
    await r.pass(8);
    await r.say('good morning again', 2);
    expect(r.shown()).toEqual(['alpha 1', 'news 0']);
    r.reader.always = 2;
    await r.say('the picnic');
    expect(r.shown().at(-1)).toBe('news 1');
  });

  it('does not hold up the sermon', async () => {
    const r = await begin();
    await r.announce();
    r.reader.always = 6;
    await r.say('there was a man', 2);
    expect(r.shown().at(-1)).toBe('talk 0');
  });
});

describe('where the announcements end and the sermon begins', () => {
  it('opens the sermon after two answers alike that name one of its slides, and tells the listener', async () => {
    const r = await begin();
    await r.announce();
    r.reader.answers = [1, 6, 1, 6];
    r.reader.always = 6;
    await r.say('today we hear about a son', 4);
    expect(r.shown()).toEqual(['alpha 1', 'news 0']);
    expect(r.guide.told).toEqual(['leave the sermon']);
    await r.say('there was a man who had two sons');
    expect(r.shown()).toEqual(['alpha 1', 'news 0', 'talk 0']);
    expect(r.guide.told).toEqual(['leave the sermon', 'sermon', 'listen for the sermon']);
    expect(eventsOf(r.events, 'service.part').map(({ part }) => part)).toEqual(['announcements', 'sermon']);
    expect(r.answers().at(-1)).toMatchObject({ index: null, sermon: true });
    const asked = r.reader.asked.length;
    await r.say('the younger one', 4);
    expect(r.reader.asked).toHaveLength(asked);
    expect(r.errors()).toEqual([]);
  });

  it('tells the model which slides are the sermon\u2019s, and never shows the second', async () => {
    const r = await begin();
    await r.announce();
    r.reader.answers = [5];
    r.reader.always = 7;
    await r.say('find out more', 3);
    expect(r.reader.asked[0]!.about).toMatch(/^Slides 6 and 7 are not announcements/);
    expect(r.shown().at(-1)).toBe('talk 0');
  });

  it('does not open it over a person who has just moved', async () => {
    const r = await begin();
    await r.announce();
    r.reader.always = 6;
    await r.say('there was a man');
    r.reader.hold = true;
    await r.say('who had two sons');
    r.presenter.operatorGoTo(4); // not seen yet
    r.reader.release();
    await settle();
    expect(r.shown()).toEqual(['alpha 1', 'news 0']);
    expect(r.presenter.screen).toMatchObject({ index: 4 });
    await r.say('and the younger one', 6);
    expect(r.shown().at(-1)).toBe('talk 0');
  });

  it('is over when a person opens the sermon', async () => {
    const r = await begin();
    await r.sing('alpha', 1);
    r.presenter.operatorOpen('news', 0);
    await r.pass(3);
    r.reader.always = 1;
    await r.say('good morning');
    r.presenter.operatorOpen('talk', 0);
    await r.pass(3);
    expect(r.guide.told.toSorted().slice(-2)).toEqual(['listen for the sermon', 'sermon']);
    expect(r.shown()).toEqual(['alpha 1']);
  });

  it('leaves it to the listener again while there are no answers', async () => {
    const r = await begin();
    await r.announce();
    expect(r.guide.told).toEqual([]); // nothing answered yet
    r.reader.answers = [1, new SpeakerError('no'), 1];
    r.reader.always = new SpeakerError('no');
    await r.say('good morning', 3);
    expect(r.guide.told).toEqual(['leave the sermon']);
    await r.say('good morning', 3);
    expect(r.guide.told).toEqual(['leave the sermon', 'listen for the sermon']);
    r.reader.always = 1;
    await r.say('good morning', 6);
    expect(r.guide.told.at(-1)).toBe('leave the sermon');
    await r.part('sermon'); // what the listener says counts all the same
    expect(r.shown().at(-1)).toBe('talk 0');
  });

  it('leaves it to the listener when the sermon has no pictures, and follows the announcements', async () => {
    const sermonPictures = { of: async () => [null, null] };
    const r = await begin({ speaker: { sermonPictures } });
    await r.announce();
    r.reader.always = 2;
    await r.say('we have a picnic', 3);
    expect(r.shown().at(-1)).toBe('news 1');
    expect(r.reader.asked[0]!.slides).toHaveLength(5);
    expect(r.reader.asked[0]!.about).toBeUndefined();
    expect(r.guide.told).toEqual([]);
    expect(r.notes().filter((text) => text.includes('no picture of the first slides'))).toHaveLength(1);
    expect(r.errors()).toEqual([]);
  });

  it('does not open it into a prayer: asks again until nobody prays', async () => {
    const r = await begin();
    await r.announce();
    await r.say('long ago said');
    await r.pass(40);
    r.reader.always = 6;
    r.reader.praying = [true, true, true];
    await r.say('father we thank you', 2);
    expect(r.reader.prayingAsked).toEqual(['"father we thank you father we thank you"']);
    await r.say('and we ask you', 5);
    expect(r.reader.prayingAsked).toHaveLength(3); // four seconds apart
    expect(r.shown()).toEqual(['alpha 1', 'news 0']);
    expect(r.guide.told).toEqual(['leave the sermon']); // the listener may still find the edge
    await r.say('amen so there was a man', 2);
    expect(r.reader.prayingAsked).toHaveLength(4);
    expect(r.shown().at(-1)).toBe('talk 0');
    expect(r.notes().filter((text) => text.includes('somebody prays'))).toHaveLength(1);
    expect(r.budget.spentUsd).toBeCloseTo((r.reader.asked.length + 4) * r.reader.costUsd);
    expect(r.errors()).toEqual([]);
  });

  it('does not wait for a prayer when that is not answered', async () => {
    for (const praying of [[new SpeakerError('no')], [true, new SpeakerError('no', { charged: true })]]) {
      const r = await begin();
      await r.announce();
      r.reader.always = 6;
      r.reader.praying = [...praying];
      await r.say('father we thank you', 2 * praying.length);
      expect(r.shown().at(-1)).toBe('talk 0');
      expect(r.errors()).toEqual([]);
    }
  });

  it('opens a sermon that waits when it has to give up', async () => {
    const r = await begin();
    await r.announce();
    r.reader.answers = [6, 6];
    r.reader.always = new SpeakerError('the key is not accepted', { forGood: true });
    r.reader.praying = Array.from({ length: 20 }, () => true);
    await r.say('father we thank you', 3);
    expect(r.shown().at(-1)).toBe('talk 0');
    expect(r.errors()).toHaveLength(1);
  });

  it('lets the listener open it during a prayer, and a person stay with the announcements', async () => {
    const heard = await begin();
    const moved = await begin();
    for (const r of [heard, moved]) {
      await r.announce();
      r.reader.answers = [6, 6];
      r.reader.always = 1;
      r.reader.praying = [true, true];
      await r.say('father we thank you', 2);
      expect(r.shown()).toEqual(['alpha 1', 'news 0']);
    }
    await heard.part('sermon');
    expect(heard.shown().at(-1)).toBe('talk 0');
    const asked = heard.reader.prayingAsked.length;
    await heard.say('there was a man', 6);
    expect(heard.reader.prayingAsked).toHaveLength(asked);
    expect(heard.shown().filter((slide) => slide === 'talk 0')).toHaveLength(1);

    moved.reader.always = 5;
    moved.presenter.operatorGoTo(5);
    await moved.say('and one more thing', 8);
    expect(moved.shown()).toEqual(['alpha 1', 'news 0']);
  });

  it('shows nothing of it while Seeker only watches', async () => {
    const r = await begin({ armed: false });
    r.presenter.operatorOpen('news', 0);
    await r.pass(3);
    r.reader.always = 6;
    await r.say('there was a man', 4);
    expect(r.shown()).toEqual([]);
    expect(r.guide.told).toContain('sermon');
  });
});

describe('a person', () => {
  it('goes first: nothing is asked or shown for a while, and their slide is where it goes on from', async () => {
    const r = await begin();
    await r.announce();
    r.reader.always = 2;
    r.presenter.operatorGoTo(4);
    await r.say('we have a picnic', 2);
    expect(r.reader.asked).toHaveLength(0);
    expect(r.notes()).toContain('A person moved to slide 5 of "Announcements"');
    await r.say('we have a picnic', 2);
    expect(r.shown()).toEqual(['alpha 1', 'news 0']);
    expect(r.reader.asked.at(-1)!.question).toContain('On the screen: slide 4,');
  });

  it('goes first when they move while the question is out', async () => {
    const r = await begin();
    await r.announce();
    r.reader.hold = true;
    r.reader.always = 2;
    await r.say('we have a picnic');
    expect(r.reader.asked).toHaveLength(1);
    r.presenter.operatorGoTo(3); // not seen yet
    r.reader.release();
    await settle();
    expect(r.shown()).toEqual(['alpha 1', 'news 0']);
    expect(r.presenter.screen.index).toBe(3);
  });

  it('is not taken back to the slide they went away from until the model has agreed with them', async () => {
    const r = await begin();
    await r.announce();
    r.reader.answers = [2];
    r.reader.always = 2;
    await r.say('we have a picnic');
    r.presenter.operatorGoTo(3);
    await r.pass(7);
    await r.say('we have a picnic', 6);
    expect(r.presenter.screen.index).toBe(3);
    r.reader.answers = [3];
    await r.say('the choir');
    await r.say('back to the picnic', 3);
    expect(r.presenter.screen.index).toBe(1);
  });

  it('who goes back to a slide that Seeker showed is a person too', async () => {
    const r = await begin();
    await r.announce();
    r.reader.answers = [2];
    r.reader.always = null;
    await r.say('we have a picnic');
    r.presenter.operatorGoTo(4);
    await r.pass(7);
    r.presenter.operatorGoTo(1);
    await r.pass(1);
    expect(r.notes().filter((text) => text.startsWith('A person moved'))).toHaveLength(2);
  });

  it('who chooses another item in the console ends it', async () => {
    const r = await begin();
    await r.announce();
    r.reader.always = 2;
    await r.engine.selectItem(r.engine.plan.items.find(({ title }) => title === 'alpha')!.id);
    await r.say('we have a picnic', 3);
    expect(r.shown()).toEqual(['alpha 1', 'news 0']);
  });
});

describe('taking the screen back', () => {
  it('ends it, and an answer that comes later is only written down', async () => {
    const r = await begin();
    await r.announce();
    r.reader.hold = true;
    r.reader.always = 2;
    await r.say('we have a picnic');
    await r.sing('gamma', 0);
    expect(r.reader.signals[0]!.aborted).toBe(true);
    r.reader.release();
    await settle();
    await r.say('a song', 5);
    expect(r.shown()).toEqual(['alpha 1', 'news 0', 'gamma 0']);
    expect(r.answers()).toMatchObject([{ index: 1, shown: 0, late: true }]);
    expect(r.reader.asked).toHaveLength(1);
  });

  it('comes after a slide that is on its way, never before it', async () => {
    const r = await begin();
    await r.announce();
    const goTo = r.presenter.goTo.bind(r.presenter);
    let arrive: () => void = () => undefined;
    r.presenter.goTo = async (deck, index) => {
      if (deck.id === 'news') await new Promise<void>((resolve) => (arrive = resolve));
      await goTo(deck, index);
    };
    r.reader.always = 2;
    await r.say('we have a picnic');
    await r.part('sermon');
    expect(r.shown().at(-1)).toBe('news 0');
    arrive();
    await settle();
    expect(r.shown().slice(-2)).toEqual(['news 1', 'talk 0']);
  });

  it('leaves nothing running when the service is stopped', async () => {
    const r = await begin();
    await r.announce();
    r.reader.hold = true;
    await r.say('we have a picnic');
    await r.engine.stop();
    expect(r.reader.signals[0]!.aborted).toBe(true);
    r.reader.release();
    const asked = r.reader.asked.length;
    await r.say('and more', 5);
    expect(r.reader.asked).toHaveLength(asked);
  });
});

describe('when it does not work', () => {
  const told = 'Seeker leaves these slides alone, and a person moves them: ';

  it('says that there is no key, once, and leaves the slides alone', async () => {
    const reader = async () => {
      throw new SpeakerError('there is no key in the environment variable SOME_KEY', { forGood: true });
    };
    const r = await begin({ speaker: { reader } });
    await r.announce();
    await r.say('we have a picnic', 5);
    expect(r.errors()).toEqual([`${told}there is no key in the environment variable SOME_KEY`]);
    expect(r.shown()).toEqual(['alpha 1', 'news 0']);
    await r.sing('gamma', 0);
    expect(r.shown().at(-1)).toBe('gamma 0');
  });

  it('says which slides have no picture, and asks nothing', async () => {
    const pictures = {
      of: async () => [Buffer.from('1'), null, null, null, Buffer.from('5'), Buffer.from('6')],
    };
    const r = await begin({ speaker: { pictures } });
    await r.announce();
    await r.say('we have a picnic', 3);
    expect(r.errors()[0]).toContain(`${told}"Announcements" has no picture for 2 of 5 slides (2, 4)`);
    expect(r.reader.asked).toHaveLength(0);
  });

  it('says so when the pictures cannot be made small', async () => {
    const shrink = async () => {
      throw new Error('ffmpeg: not found');
    };
    const r = await begin({ speaker: { shrink } });
    await r.announce();
    expect(r.errors()[0]).toContain(
      'for 5 of 5 slides (1, 2, 4, 5, 6): ffmpeg: not found. Export its slides',
    );
  });

  it('goes by the words of the slides when it is told to', async () => {
    const pictures = {
      of: async () => {
        throw new Error('none');
      },
    };
    const r = await begin({ speaker: { pictures, withoutPictures: true } });
    await r.announce();
    r.reader.always = 2;
    await r.say('we have a picnic');
    expect(r.shown().at(-1)).toBe('news 1');
    expect(r.reader.asked[0]!.slides).toHaveLength(5); // the sermon's are not sent without pictures
    expect(r.reader.asked[0]!.slides.every(({ picture }) => picture === null)).toBe(true);
  });

  it('waits longer after each failure, says it once, and says when it works again', async () => {
    const r = await begin();
    await r.announce();
    r.reader.always = new SpeakerError('Anthropic cannot be reached', { charged: true });
    await r.say('we have a picnic', 15);
    expect(r.errors()).toHaveLength(1);
    expect(r.reader.asked.length).toBeLessThan(6);
    expect(r.budget.spentUsd).toBeGreaterThan(0); // it may have been charged
    r.reader.always = 2;
    await r.say('we have a picnic', 16);
    expect(r.notes()).toContain('Anthropic answers again: the slides are followed');
    expect(r.shown().at(-1)).toBe('news 1');
  });

  it('asks again two seconds after a single failure, which only the journal tells', async () => {
    const r = await begin();
    await r.announce();
    r.reader.answers = [new SpeakerError('Anthropic answered 429')];
    r.reader.always = 2;
    await r.say('we have a picnic', 2);
    expect(r.reader.asked).toHaveLength(2);
    expect(r.shown().at(-1)).toBe('news 1');
    expect(r.answers()).toMatchObject([
      { index: null, failed: 'Anthropic answered 429', costUsd: 0 },
      { index: 1 },
    ]);
    expect(r.errors()).toEqual([]);
    expect(r.notes().filter((text) => text.includes('Anthropic'))).toEqual([]);
  });

  it('counts both when a question was sent twice and neither was answered', async () => {
    const spent: number[] = [];
    for (const times of [1, 2]) {
      const r = await begin();
      await r.announce();
      r.reader.answers = [new SpeakerError('no answer', { charged: true, times })];
      r.reader.always = 1;
      await r.say('we have a picnic', 1);
      spent.push(r.answers()[0]!.costUsd);
    }
    expect(spent[0]).toBeGreaterThan(0);
    expect(spent[1]).toBeCloseTo(2 * spent[0]!, 9);
  });

  it('stops before more is spent than was allowed', async () => {
    const r = await begin({ speaker: { budget: new Budget(0.004) } });
    await r.announce();
    r.reader.always = 1;
    await r.say('good morning', 10);
    expect(r.reader.asked).toHaveLength(3);
    expect(r.answers().at(-1)!.spentUsd).toBeLessThanOrEqual(0.004);
    expect(r.errors()).toEqual([`${told}the $0.00 for this service are spent`]);
  });

  it('never sends more than 60,000 tokens', async () => {
    const r = await begin();
    await r.announce();
    r.reader.always = 1;
    await r.say('word '.repeat(40_000));
    expect(r.reader.asked).toHaveLength(0);
    expect(r.errors()).toEqual([`${told}there is too much to send by now`]);
  });

  it('keeps its hands off while the desk is in charge, and says why once', async () => {
    const r = await begin();
    await r.announce();
    r.reader.always = 2;
    r.presenter.failNext = new DeskInChargeError('The desk is driving the screens');
    await r.say('we have a picnic', 2);
    expect(r.shown().at(-1)).toBe('news 0');
    expect(r.notes()).toContain('The desk is driving the screens');
    expect(r.errors()).toEqual([]);
    await r.say('we have a picnic', 5);
    expect(r.shown().at(-1)).toBe('news 1');
  });
});

describe('with the follower on this computer', () => {
  const slides = [
    { text: 'Welcome to our Sunday service' },
    { text: 'Picnic in the park, Saturday noon' },
    { text: 'Choir rehearsal, Tuesday evening' },
  ];
  const picnic = 'on saturday a picnic in the park';
  const text = ['Good morning.', 'Our picnic. Bring a sandwich and a frisbee.'];
  const own = [song('alpha'), { id: 'news', title: 'Announcements', slides }, decks()[2]!, song('gamma')];
  const noKey = async () => {
    throw new SpeakerError('there is no key');
  };

  it('goes on without the model when there is no key, and says so', async () => {
    const onThisComputer = { text: async () => null };
    const r = await begin({ own, speaker: { reader: noKey, onThisComputer } });
    await r.announce();
    await r.say(picnic, 3);
    expect(r.shown().at(-1)).toBe('news 1');
    expect(r.errors()).toEqual(['The slides are followed on this computer alone: there is no key']);
    expect(r.guide.told).toEqual([]); // the listener listens for the sermon
  });

  it('goes by the words on the pictures where the slides have none', async () => {
    const news = { id: 'news', title: 'Announcements', slides: slides.map(() => ({ text: '' })) };
    const pictures = { of: async (deck: Deck) => deck.slides.map((_, at) => Buffer.from(`${at}`)) };
    const words = { of: async (raw: Buffer[]) => raw.map((picture) => slides[Number(picture)]!.text) };
    const r = await begin({
      own: [song('alpha'), news, decks()[2]!, song('gamma')],
      speaker: { reader: noKey, pictures, words: words as never, onThisComputer: { text: async () => null } },
    });
    await r.announce();
    await r.say(picnic, 3);
    expect(r.shown().at(-1)).toBe('news 1');
  });

  it('leaves it to the model while it answers, when there is no text', async () => {
    const r = await begin({ own, speaker: { onThisComputer: { text: async () => null } } });
    await r.announce();
    r.reader.always = null;
    await r.say(picnic, 5);
    expect(r.shown().at(-1)).toBe('news 0');
    r.reader.always = new SpeakerError('no answer');
    await r.say(picnic, 5);
    expect(r.shown().at(-1)).toBe('news 1');
    expect(r.errors()[0]).toContain('Until it does, the slides are followed on this computer alone');
  });

  it('decides when it has the text, which the model does not get', async () => {
    const r = await begin({ own, speaker: { onThisComputer: { text: async () => text } } });
    await r.announce();
    r.reader.answers = [2]; // enough for the model alone
    r.reader.always = 1;
    await r.say('good morning');
    expect(r.shown().at(-1)).toBe('news 0');
    r.reader.always = null;
    await r.say('bring a sandwich and a frisbee', 3);
    expect(r.shown().at(-1)).toBe('news 1');
    expect(JSON.stringify(r.reader.asked.map(({ slides: sent, about }) => [sent, about]))).not.toContain(
      'frisbee',
    );
  });

  it('asks the model by the slide it would show itself, until a person moves', async () => {
    const r = await begin({ own, speaker: { onThisComputer: { text: async () => text } } });
    await r.announce();
    r.reader.always = 1;
    await r.say('bring a sandwich and a frisbee to the picnic in the park on saturday', 4);
    expect(r.shown().at(-1)).toBe('news 1');
    expect(r.reader.asked.at(-1)!.question).toMatch(/^On the screen: slide 1, for 0 min [6-9] s/);
    r.reader.answers = [2];
    r.reader.always = 2;
    await r.say('bring a sandwich', 2);
    expect(r.reader.asked.at(-1)!.question).toMatch(/^On the screen: slide 2, for 0 min 2 s/);
    r.presenter.operatorGoTo(2);
    await r.say('the choir', 4);
    expect(r.reader.asked.at(-1)!.question).toContain('On the screen: slide 3,');
  });

  it('still hands over to the sermon by the model\u2019s answers', async () => {
    const r = await begin({ own, speaker: { onThisComputer: { text: async () => text } } });
    await r.announce();
    r.reader.always = 4;
    await r.say('there was a man who had two sons', 3);
    expect(r.shown().at(-1)).toBe('talk 0');
  });

  it('lets a person go first, and does not go back to the slide they left', async () => {
    const r = await begin({ own, speaker: { reader: noKey, onThisComputer: { text: async () => text } } });
    await r.announce();
    await r.say(picnic, 3);
    r.presenter.operatorGoTo(2);
    await r.say(picnic, 10);
    expect(r.presenter.screen.index).toBe(2);
  });

  describe('and what will probably be said', () => {
    const none = { text: async () => null };
    const frisbee = 'bring a sandwich and a frisbee';
    /** Writes it at once, or says why not. `kept`: as it is after a restart. */
    const writer = (answer: Error | null = null, kept = new Map<string, string[]>()) => {
      const asked: (readonly string[])[] = [];
      const said = {
        of: async (words: readonly string[]) => kept.get(words.join()) ?? null,
        prepare: async (words: readonly string[]) => {
          if (kept.has(words.join())) return false;
          asked.push(words);
          if (answer) throw answer;
          kept.set(words.join(), ['good morning everybody', `${frisbee} everybody`, 'we need some tenors']);
          return true;
        },
      };
      return { asked, kept, said: said as never };
    };

    it('has it written at the start of the service, and goes by it only while the model is silent', async () => {
      const { asked, said } = writer();
      const r = await begin({ own, speaker: { said, onThisComputer: none } });
      expect(asked).toEqual([slides.map(({ text: words }) => words)]);
      expect(r.notes().filter((note) => note.includes('probably'))).toEqual([
        'Prepared what will probably be said for "Announcements", for when Anthropic does not answer',
      ]);
      await r.announce();
      await r.say(frisbee, 5);
      expect(r.shown().at(-1)).toBe('news 0');
      r.reader.always = new SpeakerError('no answer');
      await r.say(frisbee, 5);
      expect(r.shown().at(-1)).toBe('news 1');
      const told = JSON.stringify([
        r.events.filter(({ type }) => type === 'note'),
        r.reader.asked[0]!.slides,
      ]);
      expect(told).not.toContain('frisbee');
    });

    it('does not have it written again after a restart', async () => {
      const { asked, said } = writer(null, writer().kept);
      const first = await begin({ own, speaker: { said, onThisComputer: none } });
      await first.engine.stop();
      const r = await begin({ own, speaker: { said, reader: noKey, onThisComputer: none } });
      expect(asked).toHaveLength(1);
      await r.announce();
      await r.say(frisbee, 5);
      expect(r.shown().at(-1)).toBe('news 1');
    });

    it('goes by the words of the slides when it could not be written', async () => {
      const { said } = writer(new Error('no answer'));
      const r = await begin({ own, speaker: { said, reader: noKey, onThisComputer: none } });
      expect(r.notes().at(-1)).toContain('could not be prepared: no answer');
      await r.announce();
      await r.say(frisbee, 5);
      expect(r.shown().at(-1)).toBe('news 0');
      await r.say(picnic, 3);
      expect(r.shown().at(-1)).toBe('news 1');
    });

    it('does without it where there is a text, also one that cannot be used', async () => {
      const broken = async () => {
        throw new Error('the text is old');
      };
      for (const given of [async () => ['Good morning.', 'Our picnic.'], broken]) {
        const { asked, kept, said } = writer();
        kept.set('something else', []);
        const r = await begin({ own, speaker: { said, reader: noKey, onThisComputer: { text: given } } });
        kept.set(slides.map(({ text: words }) => words).join(), ['', frisbee, '']);
        await r.announce();
        await r.say(frisbee, 5);
        expect(asked).toEqual([]);
        expect(r.shown().at(-1)).toBe('news 0');
      }
    });
  });

  it('says what is wrong with the text and goes on without it', async () => {
    const broken = async () => {
      throw new Error('the text is old');
    };
    const r = await begin({ own, speaker: { onThisComputer: { text: broken } } });
    await r.announce();
    r.reader.always = 2;
    await r.say('we have a picnic');
    expect(r.shown().at(-1)).toBe('news 1');
    expect(r.notes()).toContain('The slides are followed without it: the text is old');
  });

  it('stops with the announcements', async () => {
    const r = await begin({ own, speaker: { reader: noKey, onThisComputer: { text: async () => text } } });
    await r.announce();
    await r.sing('gamma', 0);
    await r.say(picnic, 5);
    expect(r.shown().at(-1)).toBe('gamma 0');
  });
});

it('adds what it cost to the cost of the service, and goes on counting after a restart', async () => {
  const r = await begin();
  r.budget.resume(0.1);
  await r.announce();
  r.reader.always = 1;
  await r.say('good morning', 3);
  expect(r.answers().at(-1)!.spentUsd).toBeCloseTo(0.103, 9);
  expect((await r.engine.stop()).estimatedCostUsd).toBeCloseTo(0.003, 9);
});
