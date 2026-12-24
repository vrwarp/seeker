/** `seeker score`: compare what Seeker proposed with what the operator did. */

import { parseArgs } from 'node:util';
import type { Io } from '../cli.ts';
import { readJournal } from '../journal/journal.ts';
import { formatScore, referenceFromJournal, scoreJournal } from '../journal/score.ts';

export async function scoreCommand(argv: readonly string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: { window: { type: 'string' }, reference: { type: 'string' }, json: { type: 'boolean' } },
  });
  const path = positionals[0];
  if (!path) {
    io.err('seeker score: name a journal file (…/events.jsonl).');
    return 2;
  }
  const events = await readJournal(path);
  // Another journal can serve as the reference: the same recording replayed against a different brain.
  const reference = values.reference ? referenceFromJournal(await readJournal(values.reference)) : undefined;
  const windowMs = values.window === undefined ? 8000 : Number(values.window);
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    io.err('seeker score: --window is a number of milliseconds.');
    return 2;
  }
  const score = scoreJournal(events, reference, windowMs);
  io.out(values.json ? JSON.stringify(score, null, 2) : formatScore(score));
  return 0;
}
