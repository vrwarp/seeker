import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUDIO_FRAME_BYTES, type BrainEvent, type Item } from '../../core/types.ts';
import { EarsBrain } from './ears.ts';
import { type EarsOrder, EarsProcess } from './process.ts';
import { earsSong } from './song.ts';

const cue = (index: number, label: string, text: string) => ({
  index,
  label,
  text,
  match: 'verbatim' as const,
});
const song: Item = {
  id: 'grace',
  kind: 'song',
  title: 'Amazing Grace',
  cues: [
    cue(0, 'Verse 1', 'Amazing grace how sweet the sound'),
    cue(1, 'Verse 1', 'that saved a wretch like me'),
    cue(2, 'Verse 2', 'Twas grace that taught my heart to fear'),
  ],
};

const processes: EarsProcess[] = [];
afterEach(() => {
  for (const process of processes.splice(0)) process.close();
});

function listen(...args: string[]) {
  const fake = fileURLToPath(new URL('./fake-ears.mjs', import.meta.url));
  const process = new EarsProcess({ command: globalThis.process.execPath, args: [fake, ...args] });
  processes.push(process);
  const brain = new EarsBrain(process);
  const events: BrainEvent[] = [];
  brain.on((event) => events.push(event));
  let offsetMs = 0;
  const second = () => {
    for (let i = 0; i < 10; i += 1) {
      brain.pushAudio({ pcm: Buffer.alloc(AUDIO_FRAME_BYTES), offsetMs });
      offsetMs += 100;
    }
  };
  const of = <T extends BrainEvent['type']>(type: T) =>
    events.filter((event): event is Extract<BrainEvent, { type: T }> => event.type === type);
  /** What the process was told, as it repeats it. */
  const told = () => of('transcript').flatMap((event) => JSON.parse(event.text) as EarsOrder[]);
  return { brain, process, events, second, of, told };
}
const context = (item: Item, currentIndex: number | null = null) => ({
  plan: { id: 'p', title: 'P', items: [item] },
  item,
  currentIndex,
  resuming: false,
});

describe('what the listener is told of a song', () => {
  it('has the slides in the order of the arrangement, and the breaks between them', () => {
    const arrangement = [
      ...['Intro', 'Verse 1', 'Turnaround', 'Verse 2', 'Instrumental', 'Instrumental', 'Verse 1'],
      ...['Tag', 'Verse 2', 'Interlude'],
    ];
    expect(earsSong({ ...song, arrangement })).toEqual({
      slides: { 0: song.cues[0]!.text, 1: song.cues[1]!.text, 2: song.cues[2]!.text },
      order: [0, 1, 2, 0, 1, 2],
      planned: true,
      // The intro and the interlude have no slide on one side. "Tag" names words the deck does not have, not a break.
      breaks: [
        [1, 2, 1],
        [2, 0, 2],
      ],
      sections: [0, 2, 3, 5],
      names: ['Verse 1', 'Verse 2', 'Verse 1', 'Verse 2'],
    });
  });

  it('counts bars that are written out as written, and a break that is only named as four', () => {
    const breaks = (...between: string[]) =>
      earsSong({ ...song, arrangement: ['Verse 1', ...between, 'Verse 2'] }).breaks;
    expect(breaks('D///', 'D///')).toEqual([[1, 2, 0.5]]);
    expect(breaks('Turnaround')).toEqual([[1, 2, 1]]);
    expect(breaks('Interlude', '2 bars G')).toEqual([[1, 2, 1.5]]);
    expect(breaks('Instrumental 8 bars')).toEqual([[1, 2, 2]]);
  });

  it('is the deck itself without an arrangement, or with one that names none of its slides', () => {
    expect(earsSong(song)).toMatchObject({ order: [0, 1, 2], planned: false, breaks: [] });
    expect(earsSong({ ...song, arrangement: ['Bridge', 'Turnaround'] })).toMatchObject({
      order: [0, 1, 2],
      planned: false,
    });
  });

  it('says where the sections begin when only the deck does, each round of one by itself', () => {
    const cues = [cue(1, 'V', 'one'), cue(2, 'V', 'two'), cue(3, 'C', 'three'), cue(4, 'C', 'four')];
    const again = [cue(5, 'C', 'three'), cue(6, 'C', 'four'), cue(7, 'B', 'five'), cue(8, 'B', 'five')];
    expect(earsSong({ ...song, cues: [...cues, ...again] })).toMatchObject({
      sections: [0, 2, 4, 6, 7],
      names: ['V', 'C', 'C', 'B', 'B'],
    });
  });

  describe('is planned without an arrangement', () => {
    const deck = (...slides: [label: string, text: string][]) =>
      earsSong({ ...song, cues: slides.map(([label, text], at) => cue(at, label, text)) });
    const [verse, chorus, second]: [string, string][] = [
      ['V1', 'one'],
      ['C', 'two'],
      ['V2', 'three'],
    ];

    it('when the deck has a section again after another one, as it is sung', () => {
      const laidOut = deck(verse!, chorus!, ['C', 'more'], second!, chorus!, ['C', 'more']);
      expect(laidOut).toMatchObject({ planned: true, order: [0, 1, 2, 3, 4, 5], sections: [0, 1, 3, 4] });
      expect(laidOut.names).toEqual(['V1', 'C', 'V2', 'C']);
    });

    it('but not when every section is there once, or only twice in a row', () => {
      expect(deck(verse!, chorus!, second!).planned).toBe(false);
      expect(deck(verse!, chorus!, chorus!, second!).planned).toBe(false);
      expect(deck(verse!, chorus!, ['C', 'more'], chorus!, ['C', 'more'], second!).planned).toBe(false);
      expect(deck(['Blank', 'small print'], verse!, chorus!, ['Blank', 'small print']).planned).toBe(false);
    });

    it('nor when other words have the same label, or nothing says where the sections are', () => {
      expect(deck(['V', 'one'], chorus!, ['V', 'three']).planned).toBe(false);
      expect(deck(['', 'one'], ['', 'two'], ['', 'one']).planned).toBe(false);
    });
  });

  it('knows no sections when the slides have no labels, or all the same one', () => {
    for (const label of ['', 'Song']) {
      const cues = [cue(0, label, 'one'), cue(1, label, 'two'), cue(2, label, 'one')];
      expect(earsSong({ ...song, cues }).sections).toEqual([]);
    }
  });

  it('takes an empty slide between two sections for a break when nobody wrote an arrangement', () => {
    const cues = [cue(1, 'V', 'one'), cue(2, 'V', 'two'), cue(5, 'C', 'three'), cue(7, 'C', 'three')];
    expect(earsSong({ ...song, arrangement: undefined, cues, empty: [0, 3, 4, 6, 8] })).toMatchObject({
      order: [1, 2, 5, 7],
      breaks: [[2, 5, 1]],
    });
  });

  it('does not expect a slide called Blank to be sung, whatever small print is on it', () => {
    const cues = [cue(1, 'V', 'one'), cue(2, 'C', 'two'), cue(3, 'Blank', 'made for Sunday')];
    expect(earsSong({ ...song, arrangement: undefined, cues }).order).toEqual([1, 2]);
  });

  it('keeps to the arrangement when there is one, whatever slides are empty', () => {
    const cues = [cue(1, 'V', 'one'), cue(3, 'C', 'two')];
    expect(earsSong({ ...song, arrangement: ['V', 'C'], cues, empty: [2] }).breaks).toEqual([]);
  });
});

describe('listening on this computer', () => {
  it('passes on what was heard, where the song is and what is due', async () => {
    const r = listen();
    await r.brain.start(context(song, 0));
    expect(r.of('status').map((event) => event.status)).toEqual(['connecting', 'listening']);
    r.second();
    await vi.waitFor(() => expect(r.of('due')).toHaveLength(2));
    expect(r.told()).toEqual([
      {
        type: 'start',
        song: expect.any(Number),
        title: 'Amazing Grace',
        shown: 0,
        next: [],
        ...earsSong(song),
      },
    ]);
    expect(r.of('place')).toEqual([{ type: 'place', index: 0, word: 3, sure: 0.9, inSong: true }]);
    expect(r.of('due')).toEqual([
      { type: 'due', index: 1, atMs: 1250, reason: 'on the measure', sure: 0.9 },
      { type: 'due', index: null, atMs: 1700, reason: 'break', sure: 0.9 },
    ]);
    expect(r.of('wire')).toEqual([]);
    expect(await r.brain.stop()).toMatchObject({ audioSeconds: 1, estimatedCostUsd: 0 });
  });

  it('tells the process of slides other people chose, and not of its own', async () => {
    const r = listen();
    await r.brain.start(context(song));
    r.brain.notifyPosition(1, 'tracker');
    r.brain.notifyPosition(2, 'operator');
    r.brain.screenIs(0);
    r.second();
    await vi.waitFor(() => expect(r.told()).toHaveLength(3));
    expect(r.told().slice(1)).toEqual([
      { type: 'moved', slide: 2 },
      { type: 'screen', slide: 0 },
    ]);
  });

  it('serves one song after another with one process, and forgets the one before', async () => {
    const r = listen();
    await r.brain.start(context(song));
    await r.brain.stop();
    const next = new EarsBrain(r.process);
    const due: BrainEvent[] = [];
    next.on((event) => event.type === 'due' && due.push(event));
    await next.start(context(song));
    for (let i = 0; i < 10; i += 1)
      next.pushAudio({ pcm: Buffer.alloc(AUDIO_FRAME_BYTES), offsetMs: 100 * i });
    await vi.waitFor(() => expect(due).toHaveLength(2));
    expect(r.of('due')).toEqual([]);
  });

  it('says so, once, when this computer is too slow', async () => {
    const r = listen();
    await r.brain.start(context(song));
    for (let i = 0; i < 8; i += 1) r.second();
    await vi.waitFor(() => expect(r.of('place')).toHaveLength(8));
    expect(r.of('error').map((event) => event.message)).toEqual([expect.stringContaining('not keeping up')]);
  });

  it('starts again at the slide on screen when the process dies', async () => {
    const r = listen('--die');
    await r.brain.start(context(song, 0));
    r.brain.notifyPosition(2, 'operator');
    r.second();
    await vi.waitFor(() =>
      expect(r.of('status').map((event) => event.status)).toEqual([
        'connecting',
        'listening',
        'reconnecting',
        'listening',
      ]),
    );
    expect(r.of('error')).toHaveLength(1);
    expect(r.of('error')[0]!.fatal).toBe(false);
    await r.brain.stop();
  });

  it('says when the order of a song is probably wrong', async () => {
    const r = listen('--slips');
    await r.brain.start(context(song));
    await vi.waitFor(() =>
      expect(r.of('status').at(-1)).toMatchObject({
        status: 'listening',
        detail:
          '"Grace" is probably in the wrong order. The last times, slides 5 and 6 came the other way round; slide 2 was sung before slide 3 and is missing there',
      }),
    );
  });

  it('gives the reason when it cannot start', async () => {
    const r = listen('--fail');
    await expect(r.brain.start(context(song))).rejects.toThrow('the listening model is not on this computer');
    const none = new EarsProcess({ command: '/nowhere/python', args: [] });
    await expect(none.ready()).rejects.toThrow('could not run /nowhere/python');
  });

  it('leaves a sermon alone', async () => {
    const r = listen('--fail');
    await r.brain.start(context({ ...song, kind: 'sermon' }));
    r.second();
    expect(r.of('status')).toEqual([
      { type: 'status', status: 'listening', detail: expect.stringContaining('only songs') },
    ]);
    await r.brain.stop();
  });
});
