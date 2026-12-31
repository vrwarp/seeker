import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUDIO_FRAME_BYTES, type GuideEvent, type Item } from '../../core/types.ts';
import { type EarsOrder, EarsProcess } from './process.ts';
import type { ExpectedOrder, LookBack, PastOfSong } from './look-back.ts';
import { ServiceEars } from './service.ts';

const song = (id: string): Item => ({
  id,
  kind: 'song',
  title: id,
  cues: [0, 1, 2].map((index) => ({ index, label: '', text: `${id} ${index}`, match: 'verbatim' as const })),
});
const songs = [song('alpha'), song('beta')];
const context = { songs, beforeSermon: 1, communion: true, announcements: false };

const processes: EarsProcess[] = [];
afterEach(() => {
  for (const process of processes.splice(0)) process.close();
});

function listen(first?: string | { lookBack: LookBack }, ...more: string[]) {
  const args = typeof first === 'string' ? [first, ...more] : more;
  const fake = fileURLToPath(new URL('./fake-ears.mjs', import.meta.url));
  const process = new EarsProcess({ command: globalThis.process.execPath, args: [fake, ...args] });
  processes.push(process);
  const guide = new ServiceEars(process, typeof first === 'object' ? first : {});
  const events: GuideEvent[] = [];
  guide.on((event) => events.push(event));
  let offsetMs = 0;
  const second = () => {
    for (let i = 0; i < 10; i += 1) {
      guide.pushAudio({ pcm: Buffer.alloc(AUDIO_FRAME_BYTES), offsetMs });
      offsetMs += 100;
    }
  };
  const of = <T extends GuideEvent['type']>(type: T) =>
    events.filter((event): event is Extract<GuideEvent, { type: T }> => event.type === type);
  const told = () => of('transcript').flatMap((event) => JSON.parse(event.text) as EarsOrder[]);
  return { guide, second, of, told };
}

describe('listening to a whole service', () => {
  it('says what has to be waited for, and only then', async () => {
    const plain = listen();
    await plain.guide.start({ ...context, special: false, late: false });
    plain.second();
    await vi.waitFor(() => expect(plain.told()[0]).toBeDefined());
    expect(plain.told()[0]).not.toHaveProperty('special');
    expect(plain.told()[0]).not.toHaveProperty('late');
    const r = listen();
    await r.guide.start({ ...context, announcements: true, special: true, late: true });
    r.second();
    await vi.waitFor(() => expect(r.told()[0]).toMatchObject({ special: true, late: true }));
  });

  it('says what the service consists of and passes on what is due, by song', async () => {
    const r = listen();
    await r.guide.start(context);
    r.second();
    await vi.waitFor(() => expect(r.of('due')).toHaveLength(1));
    expect(r.told()[0]).toMatchObject({
      type: 'service',
      before: 1,
      communion: true,
      announcements: false,
      songs: [
        { song: 0, title: 'alpha', order: [0, 1, 2] },
        { song: 1, title: 'beta' },
      ],
    });
    expect(r.of('due')[0]).toMatchObject({ itemId: 'beta', index: 2, reason: 'ready before it is sung' });
    expect(r.of('place')[0]).toMatchObject({ itemId: 'alpha', index: 0, inSong: false });
    expect(r.of('part')).toEqual([{ type: 'part', part: 'sermon', atMs: 1000 }]);
  });

  it('passes on what people do, a song nobody planned included', async () => {
    const r = listen();
    await r.guide.start(context);
    r.guide.moved(songs[1]!, 1);
    r.guide.moved(song('gamma'), 0);
    r.guide.opened('sermon');
    r.guide.screenIs('beta', 1);
    r.guide.screenIs(null, 0);
    r.second();
    await vi.waitFor(() => expect(r.of('due')).toHaveLength(1));
    expect(r.told().slice(1)).toMatchObject([
      { type: 'moved', song: 1, slide: 1 },
      { type: 'add', song: { song: 2, title: 'gamma' } },
      { type: 'moved', song: 2, slide: 0 },
      { type: 'part', part: 'sermon' },
      { type: 'screen', song: 1, slide: 1 },
      { type: 'screen', song: null, slide: 0 },
    ]);
  });

  it('says since when it has been the sermon, for a guide that begins in the middle of it', async () => {
    const r = listen();
    await r.guide.start(context);
    r.guide.opened('sermon', -1_500_000);
    r.guide.opened('sermon'); // the slides of it are open
    r.second();
    await vi.waitFor(() => expect(r.of('due')).toHaveLength(1));
    expect(r.told().slice(1)).toEqual([
      { type: 'part', part: 'sermon', at: -1_500_000 },
      { type: 'part', part: 'sermon' },
    ]);
  });

  it('begins the sermon anew after somebody went back to a song before it', async () => {
    const r = listen('--die');
    const order = vi.spyOn(processes.at(-1)!, 'order');
    await r.guide.start(context);
    r.guide.opened('sermon', -1_500_000);
    r.guide.moved(songs[0]!, 1);
    r.guide.opened('sermon');
    r.second();
    await vi.waitFor(() => expect(r.of('status').at(-1)?.status).toBe('reconnecting'));
    await vi.waitFor(() => expect(r.of('status').at(-1)?.status).toBe('listening'), { timeout: 5000 });
    expect(order.mock.calls.at(-1)).toEqual([{ type: 'part', part: 'sermon', at: 0 }]);
    await r.guide.stop();
  });

  it('says who listens for the sermon, once, and again to a process that begins anew', async () => {
    const r = listen('--die');
    const order = vi.spyOn(processes.at(-1)!, 'order');
    await r.guide.start({ ...context, announcements: true });
    r.guide.opened('announcements');
    r.guide.leaveSermon(true);
    r.guide.leaveSermon(true);
    r.second();
    await vi.waitFor(() => expect(r.of('status').at(-1)?.status).toBe('reconnecting'));
    await vi.waitFor(() => expect(r.of('status').at(-1)?.status).toBe('listening'), { timeout: 5000 });
    expect(order.mock.calls.filter(([{ type }]) => type === 'leave')).toHaveLength(2);
    expect(order.mock.calls.at(-1)).toEqual([{ type: 'leave', on: true }]);
    await r.guide.stop();
  });

  it('starts the process again when it dies, where the service was', async () => {
    const r = listen('--die');
    await r.guide.start(context);
    r.guide.opened('sermon');
    r.second();
    await vi.waitFor(() => expect(r.of('status').map((event) => event.status)).toContain('reconnecting'));
    await vi.waitFor(() => expect(r.of('status').at(-1)?.status).toBe('listening'), { timeout: 5000 });
    await r.guide.stop();
  });

  it('says when the order of a song is probably wrong', async () => {
    const r = listen('--slips');
    await r.guide.start(context);
    await vi.waitFor(() =>
      expect(r.of('status').at(-1)).toMatchObject({
        status: 'listening',
        detail:
          '"Grace" is probably in the wrong order. The last times, slides 5 and 6 came the other way round; slide 2 was sung before slide 3 and is missing there',
      }),
    );
  });

  describe('looking back at songs', () => {
    /** `wants`: the songs to ask about. `answer`: by the number of the question. */
    function looking(wants: string[], answer: (time: number) => Promise<ExpectedOrder>) {
      const asked: PastOfSong[] = [];
      const lookBack = {
        wants: (id: string) => wants.includes(id),
        at: async (song: PastOfSong) => answer(asked.push(song)),
      } as unknown as LookBack;
      return { asked, ...listen({ lookBack }) };
    }
    const order: ExpectedOrder = { order: [1, 1], hints: [] };
    const details = (r: ReturnType<typeof listen>) => r.of('status').map(({ detail }) => detail);

    it('asks about one after another, and says what is expected', async () => {
      let answer = (_: ExpectedOrder) => {};
      const r = looking(['alpha', 'beta'], () => new Promise((resolve) => (answer = resolve)));
      await r.guide.start(context);
      await vi.waitFor(() => expect(r.asked).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(r.asked).toEqual([{ slides: ['words'], sheet: [1, 0], days: [] }]);
      answer(order);
      await vi.waitFor(() => expect(r.asked).toHaveLength(2));
      answer(order);
      await vi.waitFor(() =>
        expect(details(r).slice(-2)).toEqual([
          '"alpha" expects slide 2 again after slide 3; no slide 1 at the beginning, as on earlier Sundays',
          '"beta" follows its sheet: the look back at earlier Sundays came too late',
        ]),
      );
      await r.guide.stop();
    });

    it('leaves a song alone whose order a person wrote, and goes on after a failure', async () => {
      const r = looking(['alpha', 'beta'], async (time) => {
        if (time === 1) throw new Error('Anthropic cannot be reached');
        return order;
      });
      await r.guide.start(context);
      await vi.waitFor(() => expect(details(r).at(-1)).toContain('"beta" follows its sheet'));
      expect(details(r).at(-2)).toBe(
        '"alpha" follows its sheet: no look back at earlier Sundays (Anthropic cannot be reached)',
      );
      await r.guide.stop();
      const one = looking(['beta'], async () => order);
      const told = vi.spyOn(processes.at(-1)!, 'order');
      await one.guide.start(context);
      await vi.waitFor(() => expect(one.asked).toHaveLength(1));
      const [service] = told.mock.calls[0]!;
      expect('songs' in service && service.songs.map(({ lookBack }) => lookBack)).toEqual([undefined, true]);
      await one.guide.stop();
    });

    it('does nothing with an answer that comes after the service', async () => {
      let answer = (_: ExpectedOrder) => {};
      const r = looking(['alpha', 'beta'], () => new Promise((resolve) => (answer = resolve)));
      const told = vi.spyOn(processes.at(-1)!, 'order');
      await r.guide.start(context);
      await vi.waitFor(() => expect(r.asked).toHaveLength(1));
      await r.guide.stop();
      answer(order);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(r.asked).toHaveLength(1);
      expect(told.mock.calls.map(([{ type }]) => type)).toEqual(['service', 'stop']);
    });

    it('is not there unless it was asked for', async () => {
      const r = listen();
      const told = vi.spyOn(processes.at(-1)!, 'order');
      await r.guide.start(context);
      expect(JSON.stringify(told.mock.calls)).not.toContain('lookBack');
      await r.guide.stop();
    });
  });

  it('says why when the process cannot start', async () => {
    const r = listen('--fail');
    await expect(r.guide.start(context)).rejects.toThrow('not on this computer');
    expect(r.of('status').at(-1)?.status).toBe('failed');
  });
});
