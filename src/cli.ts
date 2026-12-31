/**
 * The `seeker` command.
 *
 *   seeker demo                      a scripted service in the console, nothing else needed
 *   seeker run [--config FILE]       follow a service (resumes one that was interrupted)
 *   seeker sync [SCRIPT]             shows the person at the slides where in the script the speaker is
 *   seeker plan [--config FILE]      show the plan and what the model would be told
 *   seeker doctor [--config FILE]    check that every piece is reachable
 *   seeker devices                   list audio inputs
 *   seeker score JOURNAL             compare Seeker's proposals with what the operator did
 *   seeker check [--config FILE]     after a service: where songs were not sung as planned
 *   seeker golden ...                measure the operators and Seeker on songs taken from videos
 */

import { parseArgs } from 'node:util';
import { runDemo } from './commands/demo.ts';

const USAGE = `seeker: keeps the right slide on screen by listening to the room

Usage:
  seeker demo [--port N] [--watch-only]     A scripted service in the console; needs nothing else.
  seeker run [--config FILE] [--armed] [--fresh]
                                            Follow a service. Resumes one that was interrupted
                                            unless --fresh is given.
  seeker sync [SCRIPT] [--speaker FILE] [--device ID | --recording FILE [--start 13:15]]
                                            Show where in their script the speaker is. Changes no
                                            slides; see sync/README.md.
  seeker plan [--config FILE] [--prompt]    Show the plan, and with --prompt what the model is told.
  seeker doctor [--config FILE]             Check the key, the presenter, the audio and ffmpeg.
  seeker devices                            List audio input devices.
  seeker score JOURNAL [--window MS]        Compare Seeker's proposals with what the operator did.
  seeker check [--config FILE]              After a service: where songs were not sung as planned.
                                            Changes nothing; needs brain.kind: ears.
  seeker golden list | mark | review | check | replay | score | compare
                                            Measure the operators and Seeker on songs taken from videos
                                            of services; see golden/README.md.
  seeker version

The configuration file defaults to ./seeker.config.yaml; see seeker.config.example.yaml.`;

export interface Io {
  out(line: string): void;
  err(line: string): void;
}

const consoleIo: Io = { out: (line) => console.log(line), err: (line) => console.error(line) };

/** Run one command. Resolves with the process exit code. */
export async function main(argv: readonly string[], io: Io = consoleIo): Promise<number> {
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case 'demo': {
        const { values } = parseArgs({
          args: rest,
          options: { port: { type: 'string' }, 'watch-only': { type: 'boolean' }, host: { type: 'string' } },
        });
        return await runDemo(
          {
            port: values.port === undefined ? 8484 : Number(values.port),
            host: values.host ?? '127.0.0.1',
            armed: !values['watch-only'],
          },
          io,
        );
      }
      case 'run':
        return await (await import('./commands/run.ts')).runCommand(rest, io);
      case 'sync':
        return await (await import('./commands/sync.ts')).syncCommand(rest, io);
      case 'plan':
        return await (await import('./commands/plan.ts')).planCommand(rest, io);
      case 'doctor':
        return await (await import('./commands/doctor.ts')).doctorCommand(rest, io);
      case 'devices':
        return await (await import('./commands/devices.ts')).devicesCommand(rest, io);
      case 'score':
        return await (await import('./commands/score.ts')).scoreCommand(rest, io);
      case 'check':
        return await (await import('./commands/check.ts')).checkCommand(rest, io);
      case 'golden':
        return await (await import('./commands/golden.ts')).goldenCommand(rest, io);
      case 'version':
      case '--version':
        io.out((await import('./version.ts')).VERSION);
        return 0;
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        io.out(USAGE);
        return 0;
      default:
        io.err(`seeker: there is no command "${command}".\n\n${USAGE}`);
        return 2;
    }
  } catch (error) {
    io.err(`seeker: ${(error as Error).message}`);
    return 1;
  }
}

// Run when started directly (`node src/cli.ts ...`); the bin launcher imports `main` instead.
if (process.argv[1] && import.meta.filename === process.argv[1]) {
  process.exitCode = await main(process.argv.slice(2));
}
