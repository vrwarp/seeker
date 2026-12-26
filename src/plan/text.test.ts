import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PlanError } from './errors.ts';
import { decodeText, parseYaml, readBytes, readText, slugify, splitLines } from './text.ts';

describe('decodeText', () => {
  const utf8 = new TextEncoder();

  it('reads UTF-8, with or without a byte-order mark', () => {
    expect(decodeText(utf8.encode('Señor, ten piedad'))).toBe('Señor, ten piedad');
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8.encode('Verse 1')]))).toBe('Verse 1');
  });

  it('reads UTF-16 when the byte-order mark says so', () => {
    const little = new Uint8Array([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00, 0x19, 0x20]);
    const big = new Uint8Array([0xfe, 0xff, 0x00, 0x48, 0x00, 0x69, 0x20, 0x19]);
    expect(decodeText(little)).toBe('Hi\u2019');
    expect(decodeText(big)).toBe('Hi\u2019');
  });

  it('reads bytes that are not UTF-8 as Windows-1252', () => {
    // "It’s" as Notepad saved it in the last century: 0x92 is the curly apostrophe.
    expect(decodeText(new Uint8Array([0x49, 0x74, 0x92, 0x73]))).toBe('It\u2019s');
  });

  it('reads nothing as nothing', () => {
    expect(decodeText(new Uint8Array())).toBe('');
  });
});

describe('reading files', () => {
  let dir = '';
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'seeker-plan-text-'));
    await writeFile(join(dir, 'lyrics.txt'), '\ufeffAmazing grace\r\nhow sweet the sound\r\n');
    await mkdir(join(dir, 'folder'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('returns the bytes and the decoded text', async () => {
    const bytes = await readBytes(join(dir, 'lyrics.txt'));
    expect(bytes[0]).toBe(0xef);
    expect(await readText(join(dir, 'lyrics.txt'))).toBe('Amazing grace\r\nhow sweet the sound\r\n');
  });

  it('says in plain words that a file is not there', async () => {
    const path = join(dir, 'missing.txt');
    await expect(readText(path)).rejects.toThrow(PlanError);
    await expect(readText(path)).rejects.toThrow(`cannot read ${path}: no such file`);
  });

  it('says that a folder is not a file', async () => {
    const path = join(dir, 'folder');
    await expect(readBytes(path)).rejects.toThrow(`cannot read ${path}: it is a folder, not a file`);
  });
});

describe('parseYaml', () => {
  it('parses YAML and JSON alike', () => {
    expect(parseYaml('title: Sunday\nitems:\n  - kind: song\n')).toEqual({
      title: 'Sunday',
      items: [{ kind: 'song' }],
    });
    expect(parseYaml('{"title": "Sunday", "items": []}')).toEqual({ title: 'Sunday', items: [] });
    expect(parseYaml('')).toBeNull();
  });

  it('keeps dates, yes and no as the text a person typed', () => {
    expect(parseYaml('title: 2026-12-27\nanswer: yes\n')).toEqual({ title: '2026-12-27', answer: 'yes' });
  });

  it('reports a syntax error in one line, with where it is', () => {
    expect(() => parseYaml('title: A\ntitle: B\n')).toThrow(PlanError);
    expect(() => parseYaml('title: A\ntitle: B\n')).toThrow(
      'not valid YAML: Map keys must be unique at line 2, column 1',
    );
    expect(() => parseYaml('items:\n\t- kind: song\n')).toThrow(/^not valid YAML: .* at line 2, column 1$/);
  });
});

describe('splitLines', () => {
  it('splits on every kind of line ending', () => {
    expect(splitLines('a\nb\r\nc\rd')).toEqual(['a', 'b', 'c', 'd']);
    expect(splitLines('')).toEqual(['']);
  });
});

describe('slugify', () => {
  it('makes a lowercase, dash-separated name', () => {
    expect(slugify('Amazing Grace')).toBe('amazing-grace');
    expect(slugify('Amazing Grace (Verse 2)')).toBe('amazing-grace-verse-2');
    expect(slugify('  10,000 Thanks — Praise the Lord!  ')).toBe('10-000-thanks-praise-the-lord');
  });

  it('drops apostrophes instead of splitting on them', () => {
    expect(slugify("It's Your Breath")).toBe('its-your-breath');
    expect(slugify('God\u2019s Great Dance Floor')).toBe('gods-great-dance-floor');
  });

  it('folds accents and keeps letters of other scripts', () => {
    expect(slugify('Señor, Ten Piedad')).toBe('senor-ten-piedad');
    expect(slugify('奇异恩典')).toBe('奇异恩典');
  });

  it('is empty when nothing is left', () => {
    expect(slugify('!!!')).toBe('');
    expect(slugify('')).toBe('');
  });

  it('stops at 48 characters without leaving a dash at the end', () => {
    const slug = slugify('The Lord Is My Shepherd I Shall Not Want He Makes Me Lie Down In Green Pastures');
    expect(slug).toBe('the-lord-is-my-shepherd-i-shall-not-want-he-make');
    expect(slugify(`${'a'.repeat(47)} b c`)).toBe('a'.repeat(47));
  });
});
