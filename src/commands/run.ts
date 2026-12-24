/** `seeker run`: follow a service. */

import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildEngine, buildPieces } from '../app/build.ts';
import type { Io } from '../cli.ts';
import { loadConfig } from '../config/config.ts';
import { ConsoleServer } from '../console/server.ts';
import type { Engine } from '../engine/engine.ts';
import { SeekerHarness } from '../harness/harness.ts';
import { toRecord } from '../harness/records.ts';
import { JournalWriter } from '../journal/journal.ts';
import { formatScore, scoreJournal } from '../journal/score.ts';
import { readJournal } from '../journal/journal.ts';
import { MemoryPresenter } from '../presenter/memory.ts';

export async function runCommand(argv: readonly string[], io: Io): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      config: { type: 'string', short: 'c' },
      armed: { type: 'boolean' },
      fresh: { type: 'boolean' },
      'no-console': { type: 'boolean' },
    },
  });
  const config = await loadConfig(values.config ?? 'seeker.config.yaml');
  if (values.armed) config.engine.armed = true;

  const pieces = await buildPieces(config);
  for (const warning of pieces.draft.warnings ?? []) io.err(`seeker: plan: ${warning}`);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const sessionDir = join(config.data, 'sessions', stamp);
  const journal = await JournalWriter.open(join(sessionDir, 'events.jsonl'), {
    verbose: config.journal.verbose,
  });

  let consoleServer: ConsoleServer | null = null;
  let engine: Engine | null = null;
  const copilot = parseCopilot(config.copilot.model);
  const harness = await SeekerHarness.open({
    store: join(config.data, 'seeker.sqlite'),
    copilot,
    host: {
      buildEngine: (resume) => {
        const built = buildEngine(config, pieces, resume, sessionDir);
        built.on(journal.write);
        built.on((event) => {
          const record = toRecord(event);
          if (record) io.out(`${event.at.slice(11, 19)}  ${record.text}`);
        });
        return built;
      },
      onEngine: (live) => {
        engine = live;
        consoleServer?.attach(live);
      },
    },
    onReport: (kind, error) =>
      io.err(`seeker: ${kind}: ${error instanceof Error ? error.message : String(error)}`),
  });

  if (config.console.enabled && !values['no-console']) {
    const memory = pieces.presenter instanceof MemoryPresenter ? pieces.presenter : null;
    consoleServer = await ConsoleServer.start({
      host: config.console.host,
      port: config.console.port,
      ...(config.console.token ? { token: config.console.token } : {}),
      deps: {
        engine: () => engine,
        service: () => harness.service(),
        records: (limit) => harness.records(limit),
        ...(harness.copilotEnabled ? { ask: (question: string) => harness.ask(question) } : {}),
        ...(memory
          ? {
              screen: () => {
                const screen = memory.screen;
                return { index: screen.index, slide: screen.slide, deckTitle: screen.deck?.name ?? null };
              },
            }
          : {}),
        stop: async () => {
          await engine?.stop('stopped from the console');
        },
        info: {
          brain:
            config.brain.kind === 'duplex1'
              ? `${config.brain.model} (${config.brain.profile.style})`
              : 'scripted',
          presenter: config.presenter.kind,
          audio: config.audio.kind,
          copilot: copilot ? `${copilot.provider}/${copilot.modelId}` : 'off',
        },
      },
    });
    io.out(`Console: ${consoleServer.url}${config.console.token ? '/?token=…' : ''}`);
  }

  const interrupt = () => {
    io.out('Stopping…');
    void engine?.stop('interrupted by the operator');
  };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);

  let code = 0;
  try {
    const { resumed } = await harness.follow(pieces.draft.plan.title, { fresh: values.fresh ?? false });
    io.out(
      resumed
        ? 'Resuming the service that was interrupted. (Use --fresh to start over instead.)'
        : `Following "${pieces.draft.plan.title}". ${config.engine.armed ? 'Armed: Seeker will change slides.' : 'Watching only: arm it from the console when it is following well.'}`,
    );
    const result = await harness.finished();
    if (result) {
      io.out(
        `Service over (${result.reason}): ${result.fired} slides changed, ${result.overrides} moved by a person, model cost about $${result.costUsd.toFixed(2)}.`,
      );
    }
  } catch (error) {
    io.err(`seeker: ${(error as Error).message}`);
    code = 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    await consoleServer?.close();
    await harness.close();
    await journal.close();
  }
  if (journal.lines > 0) {
    io.out(`Journal: ${journal.path}`);
    const score = scoreJournal(await readJournal(journal.path));
    if (score.referenceChanges > 0 || score.fired > 0) io.out(formatScore(score));
  }
  return code;
}

function parseCopilot(model: string | null): { provider: string; modelId: string } | null {
  if (!model) return null;
  const slash = model.indexOf('/');
  if (slash <= 0 || slash === model.length - 1) {
    throw new Error(
      `copilot.model must look like provider/model, for example google/gemini-flash-latest; got "${model}"`,
    );
  }
  return { provider: model.slice(0, slash), modelId: model.slice(slash + 1) };
}
