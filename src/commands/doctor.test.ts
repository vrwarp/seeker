import { describe, expect, it } from 'vitest';
import { MemoryPresenter } from '../presenter/memory.ts';
import { announcementSlides, sermonSlides, slideNumbers, wholeService } from './doctor.ts';

const deck = {
  id: 'song',
  title: 'Amazing Grace',
  slides: [
    { text: 'Amazing grace how sweet the sound\nthat saved a wretch like me', label: 'Verse 1' },
    { text: 'I once was lost but now am found\nwas blind but now I see', label: 'Verse 1' },
    { text: 'Through many dangers toils and snares\nI have already come', label: 'Verse 3' },
    { text: 'Amen', label: 'Ending' },
  ],
};

async function check(presenter: MemoryPresenter) {
  const live = await presenter.activeDeck();
  if (!live) throw new Error('no deck');
  return slideNumbers(presenter, live);
}

describe('seeker doctor: slide numbers', () => {
  it('passes when the words on screen are those of the slide reported', async () => {
    const presenter = new MemoryPresenter([deck]);
    presenter.operatorGoTo(1);
    expect(await check(presenter)).toEqual({
      level: 'ok',
      detail: 'the words on screen are those of slide 2, as reported',
    });
  });

  it('fails, naming both slides, when the presenter counts differently from its list', async () => {
    const presenter = new MemoryPresenter([deck]);
    presenter.renumber = (index) => (index === 1 ? 2 : index);
    presenter.operatorGoTo(1);
    const result = await check(presenter);
    expect(result?.level).toBe('FAIL');
    expect(result?.detail).toContain('reports slide 2');
    expect(result?.detail).toContain('those of slide 3');
  });

  it('says what to do when there is nothing to compare', async () => {
    const presenter = new MemoryPresenter([deck]);
    expect((await check(presenter))?.level).toBe('note');
    presenter.operatorGoTo(3); // one word on screen cannot tell slides apart
    const result = await check(presenter);
    expect(result).toMatchObject({ level: 'note' });
    expect(result?.detail).toContain('Show a slide with words');
  });

  it('is left out for a presenter that cannot say what is on screen', async () => {
    const presenter = new MemoryPresenter([deck]);
    (presenter as { screenText?: unknown }).screenText = undefined;
    presenter.operatorGoTo(1);
    expect(await check(presenter)).toBeNull();
  });
});

describe('seeker doctor: the whole service', () => {
  const none = { plan: { id: 'p', title: 'P', items: [] }, pending: [] };

  it('says how it reads the running order', async () => {
    const sermon = { id: 'talk', title: 'Sermon', slides: [{ text: 'Luke 15' }] };
    const found = await wholeService(new MemoryPresenter([deck, sermon]), none);
    expect(found.level).toBe('ok');
    expect(found.detail).toBe(
      'Before the sermon: "Amazing Grace". After it: no song. Slides for: sermon "Sermon"',
    );
  });

  it('fails without songs, and with a presenter that has no running order', async () => {
    expect((await wholeService(new MemoryPresenter([]), none)).level).toBe('FAIL');
    const silent = Object.assign(new MemoryPresenter([deck]), { runningOrder: undefined });
    expect((await wholeService(silent, none)).detail).toContain('does not tell Seeker its running order');
  });
});

describe('seeker doctor: the slides of the announcements', () => {
  const draft = { plan: { id: 'p', title: 'Sunday', items: [] }, pending: [] };
  const talk = { id: 'talk', title: 'Sermon', slides: [{ text: 'Luke 15' }] };
  const news = { id: 'news', title: 'Announcements', slides: [{ text: 'Welcome' }, { text: 'Picnic' }] };

  it('says what would be sent, and that the key was not tried', async () => {
    const presenter = new MemoryPresenter([deck, news, talk]);
    const speaker = { check: async () => '2 slides, 2 with a picture' };
    const result = await announcementSlides(presenter, draft, speaker);
    expect(result.level).toBe('ok');
    expect(result.detail).toContain('"Announcements": 2 slides, 2 with a picture');
    expect(result.detail).toContain('sent to Anthropic; the key was not tried');
  });

  it('fails with what is missing, and says when there is nothing to follow', async () => {
    const speaker = {
      check: async () => {
        throw new Error('there is no key in the environment variable SOME_KEY');
      },
    };
    expect(await announcementSlides(new MemoryPresenter([deck, news, talk]), draft, speaker)).toEqual({
      level: 'FAIL',
      detail: 'there is no key in the environment variable SOME_KEY',
    });
    const none = await announcementSlides(new MemoryPresenter([deck, talk]), draft, speaker);
    expect(none.level).toBe('note');
  });
});

describe('seeker doctor: the slides of the sermon', () => {
  const draft = { plan: { id: 'p', title: 'Sunday', items: [] }, pending: [] };
  const talk = { id: 'talk', title: 'Sermon', slides: [{ text: 'Luke 15' }] };

  it('says what would be sent, that it is often wrong, or what is missing', async () => {
    const presenter = new MemoryPresenter([deck, talk]);
    const good = await sermonSlides(presenter, draft, { check: async () => '1 slides, all with a picture' });
    expect(good.level).toBe('ok');
    expect(good.detail).toContain('often wrong');
    expect(good.detail).toContain('sent to Anthropic; the key was not tried');
    const check = async () => Promise.reject(new Error('no key'));
    expect(await sermonSlides(presenter, draft, { check })).toEqual({ level: 'FAIL', detail: 'no key' });
    const none = await sermonSlides(new MemoryPresenter([deck]), draft, { check });
    expect(none).toMatchObject({ level: 'FAIL', detail: expect.stringContaining('no sermon') });
  });
});
