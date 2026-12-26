/**
 * Reading text the way church files really arrive: saved by Word, Notepad or a phone, in whatever encoding the
 * program liked, with whatever line endings.
 */

import { readFile } from 'node:fs/promises';
import { parse as parseYamlDocument } from 'yaml';
import { PlanError } from './errors.ts';

/**
 * Bytes to text. UTF-8 unless a byte-order mark says UTF-16; bytes that are not valid UTF-8 are read as
 * Windows-1252, which is what an old lyric file with curly apostrophes usually is. A byte-order mark is dropped.
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // `stream` changes nothing for one-byte letters, but keeps clear of a shortcut in some Node versions (22.21.1 and
    // 25.2.1 among them) that reads 0x80 to 0x9f, the curly apostrophe included, as control characters.
    return new TextDecoder('windows-1252').decode(bytes, { stream: true });
  }
}

/** The file's bytes, or a `PlanError` that says in plain words why it could not be read. */
export async function readBytes(path: string): Promise<Uint8Array> {
  try {
    return await readFile(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const why = (code && REASONS[code]) ?? (error instanceof Error ? error.message : String(error));
    throw new PlanError(`cannot read ${path}: ${why}`, { cause: error });
  }
}

/** The file as text, decoded by `decodeText`. */
export async function readText(path: string): Promise<string> {
  return decodeText(await readBytes(path));
}

const REASONS: Readonly<Record<string, string>> = {
  ENOENT: 'no such file',
  EISDIR: 'it is a folder, not a file',
  EACCES: 'permission denied',
  EPERM: 'permission denied',
};

/**
 * YAML (and so JSON, which is YAML) to plain data. A syntax error becomes a `PlanError` carrying the parser's own
 * first line, which names the line and column.
 */
export function parseYaml(text: string): unknown {
  try {
    return parseYamlDocument(text);
  } catch (error) {
    const [first = 'syntax error'] = (error instanceof Error ? error.message : String(error)).split('\n');
    throw new PlanError(`not valid YAML: ${first.replace(/:$/, '')}`, { cause: error });
  }
}

/** The text's lines, whichever line endings it was saved with. */
export function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

/**
 * A lowercase, dash-separated form of a title that is safe in an id or a file name: "It's Your Breath (Live)"
 * becomes "its-your-breath-live". Accents are folded; letters of any script are kept. At most 48 characters, so
 * a long title does not make an unwieldy id.
 */
export function slugify(text: string): string {
  const slug = text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/['\u2018\u2019]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  // Cut by code point, so a letter outside the basic plane is never left as half a pair.
  return Array.from(slug).slice(0, 48).join('').replace(/-+$/, '');
}
