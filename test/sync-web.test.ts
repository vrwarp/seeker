import { readFileSync } from 'node:fs';
import { deflateRawSync, gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
// @ts-expect-error: the browser's files are JavaScript
import { expand, fetchModel } from '../sync/web/src/expand.js';
// @ts-expect-error: the same
import { features, words } from '../sync/web/src/features.js';
// @ts-expect-error: the same
import { written } from '../sync/web/src/speaker-file.js';
// @ts-expect-error: the same
import { opened, zip as packed } from '../sync/web/src/zip.js';

const MODEL = new URL('../sync/web/model/', import.meta.url);

describe('the speech model in the browser', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('turns eight bits back into fractions, each weight at a multiple of 16 bytes', () => {
    const model = new Uint8Array([9, 9, 0, 128, 255, 0, 255, 127, 0, 0, 192, 63]);
    const all = new Float32Array(
      expand(
        model,
        [
          { from: 2, count: 3, scale: 0.5, zero: 128, signed: false },
          { from: 5, count: 3, scale: 2, zero: 0, signed: true },
          { from: 8, count: 1 },
        ],
        32,
      ).buffer,
    );
    expect([...all.slice(0, 3)]).toEqual([-64, 0, 63.5]);
    expect([...all.slice(4, 7)]).toEqual([0, -2, 254]);
    expect(all[8]).toBe(1.5);
  });

  it('puts the packed parts together, and tells how far it is', async () => {
    const whole = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
    const pieces = [whole.subarray(0, 600), whole.subarray(600)].map((piece) => gzipSync(piece));
    vi.stubGlobal(
      'fetch',
      async (url: URL) => new Response(new Uint8Array(pieces[Number(url.href.at(-1))]!)),
    );
    const told: number[] = [];
    const parts = [
      { name: 'part-0', at: 0, bytes: 600, packed: pieces[0]!.length },
      { name: 'part-1', at: 600, bytes: 400, packed: pieces[1]!.length },
    ];
    const model = await fetchModel('http://host/model/', { bytes: 1000, parts }, (share: number) =>
      told.push(share),
    );
    expect(model).toEqual(whole);
    expect(told.at(-1)).toBe(1);
    const short = [{ ...parts[0]!, bytes: 601 }];
    await expect(fetchModel('http://host/model/', { bytes: 1000, parts: short })).rejects.toThrow('whole');
  });

  it('has a place in the 8-bit model for every weight the graph leaves out', () => {
    const weights = JSON.parse(readFileSync(new URL('weights.json', MODEL), 'utf8')) as { count: number }[];
    for (const bits of [16, 32]) {
      const graph = gunzipSync(readFileSync(new URL(`graph${bits}.onnx.gz`, MODEL))).toString('latin1');
      const offsets = [...graph.matchAll(/offset[^\d](?:.)(\d+)/gs)].map(([, at]) => Number(at));
      let at = 0;
      const expected = weights.map(({ count }) => {
        const mine = at;
        at += Math.ceil((count * bits) / 8 / 16) * 16;
        return mine;
      });
      expect(offsets).toEqual(expected);
    }
  });

  it('makes 80 bands for every 10 ms, and words of pieces', () => {
    const { data, T } = features(Float32Array.from({ length: 16_000 }, (_, i) => Math.sin(i / 5)));
    expect([T, data.length]).toEqual([100, 8000]);
    expect(data.every(Number.isFinite)).toBe(true);
    const tokens = ['\u2581lo', 'st', '\u2581sheep', '<blk>'];
    const best = [0, 0, 1, 3, 2, 3];
    const scores = Float32Array.from({ length: 24 }, (_, i) => (i % 4 === best[i >> 2] ? 0 : -9));
    expect(words(scores, [1, 6, 4], tokens)).toEqual([
      [0, 'lost'],
      [0.32, 'sheep'],
    ]);
  });
});

describe('a ZIP of the shorthand folder', () => {
  /** One file after the other, then the list of them, as every ZIP has it. */
  function zip(files: Record<string, string>, flags = 0) {
    const [bodies, list]: [Buffer[], Buffer[]] = [[], []];
    let at = 0;
    for (const [path, text] of Object.entries(files)) {
      const [name, body] = [Buffer.from(path), deflateRawSync(text)];
      // The sizes stand only in the list: a Mac writes them so.
      const head = Buffer.alloc(30);
      head.writeUInt32LE(0x04034b50, 0);
      head.writeUInt16LE(name.length, 26);
      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(0x02014b50, 0);
      entry.writeUInt16LE(flags, 8);
      entry.writeUInt16LE(8, 10);
      entry.writeUInt32LE(body.length, 20);
      entry.writeUInt16LE(name.length, 28);
      entry.writeUInt32LE(at, 42);
      bodies.push(head, name, body);
      list.push(entry, name);
      at += 30 + name.length + body.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Object.keys(files).length, 10);
    end.writeUInt32LE(at, 16);
    return new File([new Uint8Array(Buffer.concat([...bodies, ...list, end]))], 'shorthand.zip');
  }
  const json = (name: string) => name.endsWith('.json');

  it('gives its files, without the folder and what a Mac adds', async () => {
    const file = zip({
      'shorthand/': '',
      'shorthand/0a.json': '{"said":"naïve"}',
      'shorthand/.DS_Store': 'x',
      'shorthand/0b.new': 'x',
      '__MACOSX/shorthand/._0a.json': 'x',
    });
    const loose = new File(['{}'], '0c.json');
    expect(await opened([file, loose], json)).toEqual([
      { name: '0a.json', text: '{"said":"naïve"}' },
      { name: '0c.json', text: '{}' },
    ]);
  });

  it('is read again as it was written', async () => {
    const files = [
      { name: '0a.json', text: '{"said":"naïve"}' },
      { name: '0b.json', text: '' },
    ];
    const file = new File([packed(files, 'shorthand')], 'shorthand.ZIP');
    expect(await opened([file], json)).toEqual(files);
  });

  it('says what is wrong with one that cannot be used', async () => {
    await expect(opened([zip({ 'notes.txt': 'x' })], json)).rejects.toThrow('no files from');
    await expect(opened([zip({ 'a.json': '{}' }, 1)], json)).rejects.toThrow('password');
    await expect(opened([new File(['not a zip at all, just words'], 'a.zip')], json)).rejects.toThrow(
      'damaged',
    );
    const whole = new Uint8Array(await zip({ 'a.json': '{"a": 1}'.repeat(50) }).arrayBuffer());
    whole.fill(255, 36, 50);
    await expect(opened([new File([whole], 'a.zip')], json)).rejects.toThrow('damaged');
  });
});

it('writes down how a speaker marks a script, whatever letters are in it', () => {
  const text = written({
    marks: { green: 'slide' },
    readings: ['[number]'],
    said: [
      ['Main', 'big idea'],
      ['4: "#', 'for'],
    ],
  });
  expect(parse(text)).toEqual({
    marks: { green: 'slide' },
    readings: ['[number]'],
    said: { Main: 'big idea', '4: "#': 'for' },
  });
  expect(parse(written({ marks: {}, readings: [], said: [] }))).toBeNull();
});
