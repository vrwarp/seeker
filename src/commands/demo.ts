/** `seeker demo`: the scripted service, with the console. */

import type { Io } from '../cli.ts';
import { createDemo } from '../console/demo.ts';
import { ConsoleServer } from '../console/server.ts';

export async function runDemo(
  options: { port: number; host: string; armed: boolean },
  io: Io,
): Promise<number> {
  const { engine, presenter } = createDemo({ armed: options.armed });
  const consoleServer = await ConsoleServer.start({
    host: options.host,
    port: options.port,
    deps: {
      engine: () => engine,
      screen: () => {
        const screen = presenter.screen;
        return { index: screen.index, slide: screen.slide, deckTitle: screen.deck?.name ?? null };
      },
      stop: async () => {
        await engine.stop('stopped from the console');
      },
      info: { brain: 'scripted (demo)', presenter: 'in memory', audio: 'scripted room' },
    },
  });
  consoleServer.attach(engine);
  io.out(
    `Seeker demo: open ${consoleServer.url} (and ${consoleServer.url}/screen for the slides). Ctrl+C to stop.`,
  );

  const finished = new Promise<void>((resolve) => {
    engine.on((event) => {
      if (event.type === 'engine.state' && (event.state === 'stopped' || event.state === 'failed')) resolve();
    });
  });
  const interrupt = () => void engine.stop('interrupted');
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  await engine.start();
  await finished;
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
  const status = engine.status();
  io.out(
    `Demo over: ${status.counts.fired} slides changed (${Object.entries(status.counts.bySource)
      .map(([source, count]) => `${source} ${count}`)
      .join(', ')}).`,
  );
  // Leave the console up a moment so the page shows the end, then go.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await consoleServer.close();
  return 0;
}
