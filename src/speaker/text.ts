/** The text that was given to whoever makes the announcements. It is read here and compared here, and sent to nobody. */

import { readFile, stat } from 'node:fs/promises';

/** Older than this, it is last week's. */
const OLDEST_MS = 6 * 24 * 60 * 60_000;

/** Its paragraphs: between empty lines, or where there are none, each line. Rejects with what is wrong. */
export async function readParagraphs(path: string, now = Date.now()): Promise<string[]> {
  let text: string;
  let changed: number;
  try {
    text = await readFile(path, 'utf8');
    changed = (await stat(path)).mtimeMs;
  } catch {
    throw new Error(`the text of the announcements cannot be read: ${path}`);
  }
  if (now - changed > OLDEST_MS)
    throw new Error(`the text of the announcements is more than six days old and is not used: ${path}`);
  const paragraphs = paragraphsOf(text);
  if (paragraphs.length === 0) throw new Error(`the text of the announcements is empty: ${path}`);
  return paragraphs;
}

export function paragraphsOf(text: string): string[] {
  const parts = text.trim().split(/\n\s*\n/);
  return (parts.length > 1 ? parts : text.split('\n'))
    .map((part) => part.trim())
    .filter((part) => part !== '');
}
