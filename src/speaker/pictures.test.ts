import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Deck } from '../core/types.ts';
import { MemoryPresenter } from '../presenter/memory.ts';
import { FolderPictures, PresenterPictures, shrink } from './pictures.ts';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'seeker-pictures-'));
});
afterEach(() => rm(folder, { recursive: true }));

async function deck(...enabled: boolean[]): Promise<Deck> {
  const slides = enabled.map((on, at) => ({ text: `${at}`, enabled: on }));
  return (await new MemoryPresenter([{ id: 'news', title: 'News', slides }]).activeDeck())!;
}

const put = (...names: string[]) => Promise.all(names.map((name) => writeFile(join(folder, name), name)));
const read = async (of: Deck) =>
  (await new FolderPictures(folder).of(of)).map((picture) => picture?.toString() ?? null);

describe('a folder of pictures', () => {
  it('goes by the numbers in the names, and passes other files over', async () => {
    await put('Slide10.png', 'Slide2.JPG', 'Slide1.png', 'notes.txt', '.Slide3.png');
    expect(await read(await deck(true, true, true))).toEqual(['Slide1.png', 'Slide2.JPG', 'Slide10.png']);
  });

  it('may leave out the slides that are not shown', async () => {
    await put('1.png', '2.png');
    expect(await read(await deck(true, false, true))).toEqual(['1.png', null, '2.png']);
  });

  it('is of no use with another number of slides: the pictures would belong to others', async () => {
    await put('1.png', '2.png');
    await expect(read(await deck(true, true, true))).rejects.toThrow('has 2 pictures and "News" 3 slides');
  });

  it('says that it is not there', async () => {
    await expect(new FolderPictures('/no/such').of(await deck(true))).rejects.toThrow('cannot be read');
  });
});

it('says when a presenter has no pictures to give', async () => {
  const pictures = new PresenterPictures(new MemoryPresenter());
  await expect(pictures.of(await deck(true))).rejects.toThrow('memory does not give Seeker the pictures');
});

describe.skipIf(!hasFfmpeg)('making a picture small', () => {
  const draw = (size: string) =>
    spawnSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `color=red:s=${size}`,
      '-frames:v',
      '1',
      '-f',
      'image2pipe',
      '-c:v',
      'png',
      'pipe:1',
    ]).stdout; // prettier-ignore

  it('gives a JPEG within 640 by 360, with its proportions', async () => {
    const small = await shrink(draw('1200x900'));
    expect(small.subarray(0, 2).toString('hex')).toBe('ffd8');
    const frame = small.indexOf(Buffer.from('ffc0', 'hex'));
    expect([small.readUInt16BE(frame + 7), small.readUInt16BE(frame + 5)]).toEqual([480, 360]);
    const smaller = await shrink(draw('1920x1080'), undefined, 240);
    const at = smaller.indexOf(Buffer.from('ffc0', 'hex'));
    expect([smaller.readUInt16BE(at + 7), smaller.readUInt16BE(at + 5)]).toEqual([426, 240]);
  });

  it('rejects what is no picture', async () => {
    await expect(shrink(Buffer.from('no picture'))).rejects.toThrow('could not read the picture');
  });
});
