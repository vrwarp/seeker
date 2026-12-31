import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type ExpectedOrder, LookBack, type PastOfSong, pastInWords } from './look-back.ts';

const SONG: PastOfSong = {
  slides: ['Amazing grace', 'I once was lost'],
  sheet: [1, 2],
  days: [
    {
      sheet: [1, 2],
      sung: [
        [1, null, null],
        [2, 9, 1],
        [2, null, 0],
      ],
    },
    { sheet: null, sung: [[1, null, null]] },
  ],
};
const ANSWER: ExpectedOrder = { order: [1, 2, 2], hints: [{ after: [1, 2], expect: 2, sheet_says: 1 }] };
const never = new AbortController().signal;

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'seeker-look-back-'));
});
afterEach(() => rm(folder, { recursive: true }));

function begin(answer: ExpectedOrder | Error = ANSWER, maxUsd = 0.25) {
  const asked: string[] = [];
  const reader = {
    expected: async (past: string) => {
      asked.push(past);
      if (answer instanceof Error) throw answer;
      return { expected: answer, costUsd: 0.003 };
    },
  };
  const kept = join(folder, 'song-orders');
  const lookBack = () =>
    new LookBack({ reader: async () => reader, folder: kept, maxUsd, mostEachUsd: () => 0.01 });
  return { asked, kept, lookBack };
}

describe('looking back at a song', () => {
  it('tells how it was planned, sung and shown', () => {
    expect(pastInWords(SONG)).toBe(
      [
        'The slides of the song:',
        '1: Amazing grace',
        '2: I once was lost',
        '',
        'The last time it was sung. Sheet of that day: 1 2',
        'Really sung (slide, pause after it if over 5 s, and what the program did, where that is known):',
        '1, 2 (pause 9 s) (program showed 1), 2 (program showed nothing)',
        '',
        'The time before it was sung. Sheet of that day: not known',
        'Really sung (slide, pause after it if over 5 s, and what the program did, where that is known):',
        '1',
        '',
        'Sheet of the coming Sunday: 1 2',
      ].join('\n'),
    );
  });

  it('is asked for once, also after a restart, and again when anything is different', async () => {
    const { asked, lookBack } = begin();
    const first = lookBack();
    expect(await first.at(SONG, never)).toEqual(ANSWER);
    expect(await first.at(SONG, never)).toEqual(ANSWER);
    expect(await lookBack().at(SONG, never)).toEqual(ANSWER);
    expect(asked).toEqual([pastInWords(SONG)]);
    await first.at({ ...SONG, sheet: [1, 2, 2] }, never);
    expect(asked).toHaveLength(2);
  });

  it('asks again when what was kept cannot be read', async () => {
    const { asked, kept, lookBack } = begin();
    await lookBack().at(SONG, never);
    const [file] = await readdir(kept);
    await writeFile(join(kept, file!), '{"order":[1,"2"],"hints":[]}');
    expect(await lookBack().at(SONG, never)).toEqual(ANSWER);
    expect(asked).toHaveLength(2);
  });

  it('keeps nothing of a failure, and counts it as paid', async () => {
    const { asked, lookBack } = begin(new Error('no answer'), 0.025);
    const one = lookBack();
    await expect(one.at(SONG, never)).rejects.toThrow('no answer');
    await expect(one.at(SONG, never)).rejects.toThrow('no answer');
    await expect(one.at(SONG, never)).rejects.toThrow('the money for this service is spent');
    expect(asked).toHaveLength(2);
  });

  it('counts what an answer did cost', async () => {
    const { asked, lookBack } = begin(ANSWER, 0.0165);
    const one = lookBack();
    for (const sheet of [[1], [2], [1, 1]]) await one.at({ ...SONG, sheet }, never);
    await expect(one.at({ ...SONG, sheet: [2, 2] }, never)).rejects.toThrow('spent');
    expect(asked).toHaveLength(3);
  });
});
