/** `seeker plan`: show what Seeker will follow, and what the model would be told. */

import { parseArgs } from 'node:util';
import { buildPlan } from '../app/build.ts';
import { buildPrompt } from '../brain/prompt.ts';
import type { Io } from '../cli.ts';
import { loadConfig } from '../config/config.ts';

export async function planCommand(argv: readonly string[], io: Io): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: { config: { type: 'string', short: 'c' }, prompt: { type: 'boolean' } },
  });
  const config = await loadConfig(values.config ?? 'seeker.config.yaml');
  const draft = await buildPlan(config);
  const { plan } = draft;
  io.out(`${plan.title}`);
  if (plan.items.length === 0) {
    io.out('  No plan file: Seeker will follow whatever deck the presenter has live.');
    return 0;
  }
  const profile = config.brain.kind === 'duplex1' ? config.brain.profile : undefined;
  for (const warning of draft.warnings ?? []) io.out(`  warning: ${warning}`);
  plan.items.forEach((item, at) => {
    const pending = draft.pending.find((entry) => entry.itemId === item.id);
    io.out(`\n${at + 1}. ${item.title}  [${item.kind}]  id: ${item.id}`);
    if (item.arrangement?.length) io.out(`   expected order: ${item.arrangement.join(', ')}`);
    if (pending) {
      io.out(
        `   slides: from the presenter when its deck${pending.deck ? ` "${pending.deck}"` : ''} is live${pending.notes ? `; ${pending.notes.length} blocks of notes to apply` : ''}`,
      );
      return;
    }
    item.cues.forEach((cue, number) => {
      const how = cue.match === 'verbatim' ? 'verbatim' : 'meaning';
      const label = cue.label ? `[${cue.label}] ` : '';
      io.out(
        `   ${String(number + 1).padStart(2)}. ${label}(${how}) ${cue.text.replace(/\s*\n\s*/g, ' / ')}`,
      );
    });
    if (values.prompt) {
      const built = buildPrompt(item, plan.title, profile);
      io.out('\n   --- what the model is told for this item ---');
      for (const line of built.systemInstruction.split('\n')) io.out(`   | ${line}`);
      io.out(`   --- tool: ${built.tools.map((tool) => tool.name).join(', ')} ---`);
    }
  });
  return 0;
}
