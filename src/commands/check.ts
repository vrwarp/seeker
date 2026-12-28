/** `seeker check`: after a service, where songs were not sung as planned. It reads, and changes nothing. */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { parseArgs, promisify } from 'node:util';
import { earsPython, songLibrary } from '../app/build.ts';
import type { Io } from '../cli.ts';
import { loadConfig } from '../config/config.ts';

export async function checkCommand(argv: readonly string[], io: Io): Promise<number> {
  const { values } = parseArgs({ args: [...argv], options: { config: { type: 'string', short: 'c' } } });
  const { brain, data } = await loadConfig(values.config ?? 'seeker.config.yaml');
  if (brain.kind !== 'ears') {
    io.out('Nothing to compare: only the listener on this computer (brain.kind: ears) keeps what was sung.');
    return 0;
  }
  const library = songLibrary(data);
  if (brain.remember === false) {
    io.out('brain.remember is false, so nothing is kept of the songs heard now.');
    if (!existsSync(library)) return 0;
    io.out('This is from songs kept before that:\n');
  }
  // The recordings are numpy's, so Python reads them.
  const { stdout } = await promisify(execFile)(earsPython(brain), ['-m', 'seeker_ears.check', library]);
  io.out(stdout.trimEnd());
  return 0;
}
