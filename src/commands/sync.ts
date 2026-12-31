/** `seeker sync`: shows whoever moves the slides where in their script the speaker is. It moves none itself. */

import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { Io } from '../cli.ts';
import { loadConfig, parseConfig, type SeekerConfig } from '../config/config.ts';
import { JournalWriter } from '../journal/journal.ts';
import { paragraphsOf } from '../speaker/text.ts';
import { startSync } from '../sync/app.ts';

/** Without a configuration there is no presenter, and nothing is sent anywhere. */
const ALONE = { brain: { kind: 'scripted' }, presenter: { kind: 'memory' } };

export async function syncCommand(argv: readonly string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      config: { type: 'string', short: 'c' },
      speaker: { type: 'string' },
      device: { type: 'string' },
      recording: { type: 'string' },
      start: { type: 'string' },
      slides: { type: 'string' },
      said: { type: 'string' },
      port: { type: 'string' },
    },
  });
  if (positionals.length > 1) throw new Error('Name one script. A name with spaces needs quotation marks.');
  const config = values.config ? await loadConfig(values.config) : parseConfig(ALONE, process.cwd());
  if (values.speaker) config.sync.speaker = resolve(values.speaker);
  if (values.port !== undefined) config.sync.port = Number(values.port);
  const startMs = 1000 * seconds(values.start ?? '0');
  config.audio = audioOf(values, startMs) ?? config.audio;

  const said = values.said
    ? (JSON.parse(await readFile(values.said, 'utf8')) as [number, string][])
        .filter(([at]) => 1000 * at >= startMs)
        .map(([at, word]): [number, string] => [at - startMs / 1000, word])
    : undefined;
  const pictures = values.slides && (await stat(values.slides)).isDirectory() ? resolve(values.slides) : null;
  const slides = values.slides && !pictures ? paragraphsOf(await readFile(values.slides, 'utf8')) : undefined;
  const [script] = positionals;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const sessionDir = join(config.data, 'sessions', `${stamp}-sync`);
  const journal = await JournalWriter.open(join(sessionDir, 'events.jsonl'), {
    verbose: config.journal.verbose,
  });
  if (!said) io.out('Loading the speech model (132 MB the first time) …');
  let over = (_code: number): void => undefined;
  const finished = new Promise<number>((done) => {
    over = done;
  });
  // However it is ended, also by closing the terminal.
  const interrupt = () => over(0);
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const signal of signals) process.once(signal, interrupt);
  try {
    const sync = await startSync({
      config,
      sessionDir,
      ...(script ? { script: { path: resolve(script) } } : {}),
      ...(slides ? { slides } : {}),
      ...(pictures ? { pictures } : {}),
      ...(said ? { said } : {}),
      listener: (event) => {
        journal.write(event);
        if (event.type === 'note') io.out(event.text);
        if (event.type === 'error' || event.type === 'brain.error') io.err(`seeker: ${event.message}`);
      },
    });
    io.out(`Open ${sync.console.url}${config.console.token ? '/?token=…' : ''}   (Ctrl+C ends it)`);
    const code = await finished;
    await sync.close();
    return code;
  } finally {
    for (const signal of signals) process.off(signal, interrupt);
    await journal.close();
  }
}

function audioOf(
  { device, recording, said }: { device?: string; recording?: string; said?: string },
  startMs: number,
): SeekerConfig['audio'] | null {
  if ([device, recording, said].filter((one) => one !== undefined).length > 1)
    throw new Error('Name one of --device, --recording and --said.');
  // Else it would listen to the microphone instead.
  if (recording === '' || said === '') throw new Error('The file to play has no name.');
  if (said) return { kind: 'synthetic', wave: 'noise', pace: 'realtime' };
  if (recording) return { kind: 'file', path: resolve(recording), pace: 'realtime', loop: false, startMs };
  return device ? { kind: 'device', device } : null;
}

/** 75, 1:15 or 1:02:03. */
export function seconds(text: string): number {
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(text)) throw new Error(`"${text}" is no time, such as 13:15.`);
  return text.split(':').reduce((sum, part) => 60 * sum + Number(part), 0);
}
