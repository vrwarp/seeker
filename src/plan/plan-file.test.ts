import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Deck } from '../core/types.ts';
import { PlanError } from './errors.ts';
import { deckMatches, loadPlanFile, parsePlan, resolvePending } from './plan-file.ts';

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'seeker-plan-'));
  await mkdir(join(dir, 'lyrics'));
  await mkdir(join(dir, 'sermon'));
  await writeFile(
    join(dir, 'lyrics', 'blessed-assurance.txt'),
    `[Verse 1]
Blessed assurance Jesus is mine
O what a foretaste of glory divine

[Chorus]
This is my story this is my song
Praising my Savior all the day long

[Verse 2]
Perfect submission perfect delight
Visions of rapture now burst on my sight
`,
  );
  await writeFile(join(dir, 'lyrics', 'order.txt'), 'V1\nC\nV2\nC x2\n');
  await writeFile(
    join(dir, 'sermon', 'light.md'),
    '# The Light Has Come\n\n## Slide 1: Opening\nWhy we fear the dark.\n\n## Slide 2: Isaiah 9:2\n> The people that walked in darkness have seen a great light.\n',
  );
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const errorOf = async (data: unknown): Promise<PlanError> => {
  const error = await parsePlan(data, dir).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(PlanError);
  return error as PlanError;
};

describe('a plan with every kind of source', () => {
  const data = {
    title: 'Sunday Morning',
    language: 'en',
    items: [
      {
        kind: 'song',
        title: 'Blessed Assurance',
        lyrics: 'lyrics/blessed-assurance.txt',
        arrangement: 'lyrics/order.txt',
      },
      {
        kind: 'song',
        title: 'Doxology',
        language: 'en-GB',
        lyrics: 'Praise God from whom all blessings flow\nPraise Him all creatures here below\n\nAmen',
        arrangement: ['Verse 1', 'Verse 1', 'Verse 2'],
      },
      {
        kind: 'reading',
        title: 'Scripture Reading',
        cues: [
          {
            text: 'For God so loved the world, that he gave his only begotten Son.',
            reference: 'John 3:16',
            label: 'Reading',
          },
          {
            text: 'Now to the story of the two sons.',
            match: 'semantic',
            display: 'The Two Sons',
            hint: 'after the reading',
          },
        ],
      },
      {
        kind: 'song',
        title: 'Amazing Grace',
        slides: 'presenter',
        deck: 'Amazing Grace (Hymn)',
        arrangement: 'V1, V2, V1',
      },
      {
        kind: 'sermon',
        title: 'The Light Has Come',
        slides: 'presenter',
        notes: 'sermon/light.md',
        guidance: 'He tells a story before the first point.',
      },
    ],
  };

  it('builds the items that need nothing from the presenter', async () => {
    const draft = await parsePlan(data, dir);
    expect(draft.plan.title).toBe('Sunday Morning');
    expect(draft.plan.id).toBe('sunday-morning');
    expect(draft.plan.items.map((item) => item.id)).toEqual([
      '01-blessed-assurance',
      '02-doxology',
      '03-scripture-reading',
      '04-amazing-grace',
      '05-the-light-has-come',
    ]);

    const [song, doxology, reading] = draft.plan.items;
    expect(song!.cues.map((cue) => cue.label)).toEqual(['Verse 1', 'Chorus', 'Verse 2']);
    expect(song!.arrangement).toEqual(['Verse 1', 'Chorus', 'Verse 2', 'Chorus', 'Chorus']);
    expect(song!.language).toBe('en');

    expect(doxology!.cues.map((cue) => cue.text)).toEqual([
      'Praise God from whom all blessings flow\nPraise Him all creatures here below',
      'Amen',
    ]);
    expect(doxology!.arrangement).toEqual(['Verse 1', 'Verse 1', 'Verse 2']);
    expect(doxology!.language).toBe('en-GB');

    expect(reading!.cues).toEqual([
      {
        index: 0,
        label: 'Reading',
        text: 'For God so loved the world, that he gave his only begotten Son.',
        match: 'verbatim',
        reference: 'John 3:16',
      },
      {
        index: 1,
        label: '',
        text: 'Now to the story of the two sons.',
        match: 'semantic',
        display: 'The Two Sons',
        hint: 'after the reading',
      },
    ]);
  });

  it('lists the items that wait for the presenter, with what the plan already said about them', async () => {
    const draft = await parsePlan(data, dir);
    expect(draft.plan.items[3]!.cues).toEqual([]);
    expect(draft.plan.items[4]).toMatchObject({
      cues: [],
      notes: 'He tells a story before the first point.',
    });
    expect(draft.pending).toHaveLength(2);
    expect(draft.pending[0]).toEqual({
      itemId: '04-amazing-grace',
      deck: 'Amazing Grace (Hymn)',
      arrangement: ['Verse 1', 'Verse 2', 'Verse 1'],
    });
    expect(draft.pending[1]!.itemId).toBe('05-the-light-has-come');
    expect(draft.pending[1]!.notes).toHaveLength(2);
  });

  it('finishes a waiting item from the live deck: slides, manuscript and arrangement', async () => {
    const draft = await parsePlan(data, dir);
    const hymn: Deck = {
      ref: { driver: 'propresenter', id: 'H-1', name: 'Amazing Grace (Hymn)' },
      title: 'Amazing Grace (Hymn)',
      currentIndex: null,
      slides: [
        { index: 0, text: 'Amazing grace how sweet the sound', label: 'Verse 1', enabled: true },
        { index: 1, text: 'Twas grace that taught my heart to fear', label: 'Verse 2', enabled: true },
      ],
    };
    const song = resolvePending(draft, '04-amazing-grace', hymn);
    expect(song).toMatchObject({
      id: '04-amazing-grace',
      kind: 'song',
      title: 'Amazing Grace',
      deck: hymn.ref,
      language: 'en',
    });
    expect(song.cues.map((cue) => cue.index)).toEqual([0, 1]);
    expect(song.arrangement).toEqual(['Verse 1', 'Verse 2', 'Verse 1']);

    const sermonDeck: Deck = {
      ref: { driver: 'propresenter', id: 'S-1', name: 'Sermon 28 Dec' },
      title: 'Sermon 28 Dec',
      currentIndex: null,
      slides: [
        { index: 0, text: 'THE LIGHT HAS COME', label: '', enabled: true },
        { index: 1, text: 'Isaiah 9:2', label: '', enabled: true },
      ],
    };
    const sermon = resolvePending(draft, '05-the-light-has-come', sermonDeck);
    expect(sermon.kind).toBe('sermon');
    expect(sermon.notes).toBe('He tells a story before the first point.');
    expect(sermon.cues).toEqual([
      {
        index: 0,
        label: 'Opening',
        text: 'Why we fear the dark.',
        match: 'semantic',
        display: 'THE LIGHT HAS COME',
      },
      {
        index: 1,
        label: 'Isaiah 9:2',
        text: 'The people that walked in darkness have seen a great light.',
        match: 'verbatim',
        reference: 'Isaiah 9:2',
        display: 'Isaiah 9:2',
      },
    ]);
    expect(() => resolvePending(draft, '01-blessed-assurance', hymn)).toThrow(/waiting/);
  });

  it('matches a deck to the name the plan expects, whatever the case and punctuation', () => {
    const deck: Deck = {
      ref: { driver: 'x', id: 'UUID-9', name: 'Amazing Grace (Hymn)' },
      title: 'Amazing Grace (Hymn)',
      slides: [],
      currentIndex: null,
    };
    expect(deckMatches('amazing grace hymn', deck)).toBe(true);
    expect(deckMatches('uuid-9', deck)).toBe(true);
    expect(deckMatches('Amazing Grace', deck)).toBe(false);
    expect(deckMatches('', deck)).toBe(false);
  });
});

describe('what a lyric sheet implies', () => {
  it('takes the order of a sheet that writes a section out more than once as the arrangement', async () => {
    const draft = await parsePlan(
      {
        title: 'T',
        items: [
          {
            kind: 'song',
            title: 'Song',
            lyrics:
              '[Verse 1]\nBlessed assurance\n\n[Chorus]\nThis is my story\n\n[Verse 2]\nPerfect submission\n\n[Chorus]\nThis is my story\n',
          },
        ],
      },
      dir,
    );
    expect(draft.plan.items[0]!.arrangement).toEqual(['Verse 1', 'Chorus', 'Verse 2', 'Chorus']);
  });

  it('gives no arrangement to a sheet that lists each section once', async () => {
    const draft = await parsePlan(
      {
        title: 'T',
        items: [
          {
            kind: 'song',
            title: 'Song',
            lyrics: '[Verse 1]\nBlessed assurance\n\n[Chorus]\nThis is my story\n',
          },
        ],
      },
      dir,
    );
    expect(draft.plan.items[0]!.arrangement).toBeUndefined();
  });

  it('splits long stanzas when asked', async () => {
    const draft = await parsePlan(
      {
        title: 'T',
        items: [
          { kind: 'song', title: 'Song', lyrics: '[Verse 1]\none\ntwo\nthree\nfour\n', linesPerSlide: 2 },
        ],
      },
      dir,
    );
    expect(draft.plan.items[0]!.cues.map((cue) => cue.text)).toEqual(['one\ntwo', 'three\nfour']);
  });

  it('warns about an arrangement entry that names no section of the song', async () => {
    const draft = await parsePlan(
      {
        title: 'T',
        items: [
          {
            kind: 'song',
            title: 'Song',
            lyrics: '[Verse 1]\nBlessed assurance\n',
            arrangement: 'V1, Bridge',
          },
        ],
      },
      dir,
    );
    expect(draft.warnings?.join('\n')).toMatch(/item 1 "Song".*Bridge/);
  });
});

describe('mistakes, named so they can be fixed', () => {
  it('requires a title and items', async () => {
    expect((await errorOf(null)).message).toContain('the plan is empty');
    expect((await errorOf([])).message).toContain('named fields');
    expect((await errorOf({ items: [{ kind: 'song', title: 'S', lyrics: 'la' }] })).message).toContain(
      'title',
    );
    expect((await errorOf({ title: 'T', items: [] })).problems.join('\n')).toMatch(/items/);
  });

  it('wants exactly one source of words per item', async () => {
    const none = await errorOf({ title: 'T', items: [{ kind: 'song', title: 'Nothing' }] });
    expect(none.message).toMatch(/item 1 "Nothing"/);
    const both = await errorOf({
      title: 'T',
      items: [{ kind: 'song', title: 'Both', lyrics: 'la la', slides: 'presenter' }],
    });
    expect(both.message).toMatch(/item 1 "Both"/);
  });

  it('refuses a field it does not know, so a typo cannot drop an arrangement', async () => {
    const typo = await errorOf({
      title: 'T',
      items: [{ kind: 'song', title: 'S', lyrics: 'la', arangement: 'V1' }],
    });
    expect(typo.message).toContain('arangement');
    expect(
      (await errorOf({ title: 'T', items: [{ kind: 'hymn', title: 'S', lyrics: 'la' }] })).message,
    ).toMatch(/kind/);
  });

  it('names the item and the file when a file is missing, and reports every problem at once', async () => {
    const error = await errorOf({
      title: 'T',
      items: [
        { kind: 'song', title: 'One', lyrics: 'lyrics/missing.txt' },
        { kind: 'sermon', title: 'Two', slides: 'presenter', notes: 'sermon/missing.md' },
      ],
    });
    expect(error.problems).toHaveLength(2);
    expect(error.problems[0]).toMatch(/item 1 "One".*missing\.txt/);
    expect(error.problems[1]).toMatch(/item 2 "Two".*missing\.md/);
  });
});

describe('loadPlanFile', () => {
  it("reads YAML, resolving paths against the file's own folder", async () => {
    await writeFile(
      join(dir, 'service.yaml'),
      'title: 2026\nitems:\n  - kind: song\n    title: Blessed Assurance\n    lyrics: lyrics/blessed-assurance.txt\n',
    );
    const draft = await loadPlanFile(join(dir, 'service.yaml'));
    expect(draft.plan.title).toBe('2026'); // a title that looks like a number is still a name
    expect(draft.plan.items[0]!.cues).toHaveLength(3);
  });

  it('says which file is wrong', async () => {
    await writeFile(join(dir, 'broken.yaml'), 'title: [unclosed\n');
    await expect(loadPlanFile(join(dir, 'broken.yaml'))).rejects.toThrow(/broken\.yaml/);
    await expect(loadPlanFile(join(dir, 'missing.yaml'))).rejects.toThrow(/missing\.yaml/);
  });
});
