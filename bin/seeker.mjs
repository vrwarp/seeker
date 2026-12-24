#!/usr/bin/env node
// Seeker runs its TypeScript sources directly (Node's type stripping); there is no build step.
process.removeAllListeners('warning');
process.on('warning', (warning) => {
  if (warning.name !== 'ExperimentalWarning') console.warn(warning);
});
const { main } = await import('../src/cli.ts');
process.exitCode = await main(process.argv.slice(2));
