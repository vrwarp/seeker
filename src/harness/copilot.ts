/**
 * The copilot: a text model the operator can talk to, with tools to see what Seeker is doing and to steer it.
 *
 * "Why did slide 7 come up early?" "Go back to the chorus." "Stop changing slides for a minute." The copilot runs
 * as an ordinary Pi Durable conversation: its tool calls are durable tasks, and everything it does to the slides
 * goes through the engine's arbiter like any other request, marked as coming from the copilot.
 *
 * It is separate from the realtime model that listens to the room. Seeker follows a service without it.
 */

import { defineExtension, defineTool, section } from '@earendil-works/pi-durable';
import { num, obj, oneOf, opt, str } from '@earendil-works/pi-schema';
import type { Engine } from '../engine/engine.ts';
import type { RecordData, ServiceState } from './records.ts';

export interface CopilotAccess {
  engine(): Engine | null;
  service(): Promise<ServiceState>;
  records(limit: number): Promise<RecordData[]>;
}

const text = (value: string) => ({ output: [{ type: 'text' as const, text: value }] });
const NOT_LIVE = 'Seeker is not following a service right now.';

/** A slide's place in its item's list, counted from 1, for a deck index. */
function slideNumber(engine: Engine, index: number | null): number | null {
  const status = engine.status();
  const item = engine.plan.items.find((candidate) => candidate.id === status.item?.id);
  if (!item || index === null) return null;
  const at = item.cues.findIndex((cue) => cue.index === index);
  return at < 0 ? null : at + 1;
}

function describe(engine: Engine): string {
  const status = engine.status();
  const showing = slideNumber(engine, status.currentIndex);
  const lines = [
    `Service: ${status.plan.title || '(untitled)'}`,
    `Following: ${status.item ? `"${status.item.title}" (${status.item.kind})` : 'nothing'}`,
    `Slide showing: ${showing === null ? 'unknown' : showing}`,
    `Automatic slide changes: ${status.armed ? 'on (armed)' : 'off (disarmed: watching only)'}${status.yielding ? ', waiting because a person just moved the slide' : ''}`,
    `Model session: ${status.brain}`,
    `Slides changed: ${status.counts.fired} (${
      Object.entries(status.counts.bySource)
        .map(([source, count]) => `${source} ${count}`)
        .join(', ') || 'none'
    }); refused: ${status.counts.refused}; moved by a person: ${status.counts.overrides}`,
    `Elapsed: ${Math.round(status.elapsedMs / 60_000)} min${status.usage ? `; model cost so far about $${status.usage.estimatedCostUsd.toFixed(2)}` : ''}`,
  ];
  return lines.join('\n');
}

export function createCopilotExtension(access: CopilotAccess) {
  const status = defineTool({
    name: 'seeker_status',
    description:
      'What Seeker is doing now: the item it follows, the slide showing, whether it is armed, counts and cost.',
    parameters: obj({}),
    replay: 'safe',
    execute: async () => {
      const engine = access.engine();
      if (engine) return text(describe(engine));
      const service = await access.service();
      return text(
        service.status === 'ended'
          ? `${NOT_LIVE} The last service ("${service.planTitle}") ended at ${service.endedAt}: ${service.fired} slides changed, about $${service.costUsd.toFixed(2)}.`
          : NOT_LIVE,
      );
    },
  });

  const plan = defineTool({
    name: 'seeker_plan',
    description:
      'The service plan: its items, and the numbered slides of the item being followed (or of the item named).',
    parameters: obj({
      item: opt(str({ description: 'An item id or title. Default: the item being followed.' })),
    }),
    replay: 'safe',
    execute: async (args) => {
      const engine = access.engine();
      if (!engine) return text(NOT_LIVE);
      const current = engine.status().item?.id;
      const wanted = args.item?.trim().toLowerCase();
      const item = engine.plan.items.find((candidate) =>
        wanted
          ? candidate.id.toLowerCase() === wanted || candidate.title.toLowerCase() === wanted
          : candidate.id === current,
      );
      const items = engine.plan.items
        .map(
          (candidate) =>
            `- ${candidate.title} (${candidate.kind}, ${candidate.cues.length} slides)${candidate.id === current ? '  <- following' : ''}`,
        )
        .join('\n');
      if (!item) return text(`Items:\n${items}`);
      const slides = item.cues
        .map(
          (cue, at) =>
            `${at + 1}. ${cue.label ? `[${cue.label}] ` : ''}${cue.text.replace(/\s*\n\s*/g, ' / ')}`,
        )
        .join('\n');
      return text(`Items:\n${items}\n\nSlides of "${item.title}":\n${slides}`);
    },
  });

  const recent = defineTool({
    name: 'seeker_recent',
    description:
      'The latest entries of the record: slide changes with their source and reason, refusals, what the person at the desk did, errors.',
    parameters: obj({
      count: opt(num({ description: 'How many entries, newest last. Default 15, at most 100.' })),
    }),
    replay: 'safe',
    execute: async (args) => {
      const count = Math.max(1, Math.min(100, Math.round(args.count ?? 15)));
      const records = await access.records(count);
      if (records.length === 0) return text('The record is empty.');
      return text(records.map((record) => `${record.at.slice(11, 19)} ${record.text}`).join('\n'));
    },
  });

  const show = defineTool({
    name: 'seeker_show_slide',
    description:
      'Put a slide of the item being followed on screen, by its number in seeker_plan. Use it only when the person asks for a slide.',
    parameters: obj({ slide: num({ description: 'The slide number, counted from 1.' }) }),
    replay: 'safe', // absolute: asking twice shows the same slide
    execute: async (args) => {
      const engine = access.engine();
      if (!engine) return { ...text(NOT_LIVE), isError: true };
      const status = engine.status();
      const item = engine.plan.items.find((candidate) => candidate.id === status.item?.id);
      const cue = item?.cues[Math.round(args.slide) - 1];
      if (!item || !cue) {
        return {
          ...text(
            `There is no slide ${args.slide}; "${item?.title ?? 'the item'}" has ${item?.cues.length ?? 0}.`,
          ),
          isError: true,
        };
      }
      const decision = await engine.goTo(cue.index, 'copilot');
      if (decision.fired) return text(`Slide ${args.slide} is now showing.`);
      if (decision.reason === 'noop_already_current') return text(`Slide ${args.slide} was already showing.`);
      return { ...text(`Slide ${args.slide} was not shown: ${decision.reason}.`), isError: true };
    },
  });

  const step = defineTool({
    name: 'seeker_step',
    description: 'Move one slide forward or back in the item being followed.',
    parameters: obj({ direction: oneOf(['next', 'previous']) }),
    // Not replay-safe: running it twice would move two slides.
    execute: async (args) => {
      const engine = access.engine();
      if (!engine) return { ...text(NOT_LIVE), isError: true };
      const decision = await engine.step(args.direction === 'next' ? 1 : -1, 'copilot');
      const showing = slideNumber(engine, decision.currentIndex);
      if (decision.fired) return text(`Slide ${showing} is now showing.`);
      return {
        ...text(`Not moved: ${decision.reason}. Slide ${showing ?? 'unknown'} is showing.`),
        isError: true,
      };
    },
  });

  const arm = defineTool({
    name: 'seeker_arm',
    description: 'Let Seeker change slides by itself (arm), or make it watch only (disarm).',
    parameters: obj({ armed: oneOf(['on', 'off']) }),
    replay: 'safe',
    execute: async (args) => {
      const engine = access.engine();
      if (!engine) return { ...text(NOT_LIVE), isError: true };
      if (args.armed === 'on') engine.arm('copilot');
      else engine.disarm('copilot');
      return text(
        args.armed === 'on'
          ? 'Armed: Seeker changes slides by itself.'
          : 'Disarmed: Seeker is watching only.',
      );
    },
  });

  return defineExtension({
    name: 'seeker',
    tools: [status, plan, recent, show, step, arm],
    sections: [
      section(
        'role',
        () =>
          [
            "You are Seeker's copilot. Seeker listens to a live church service and keeps the right slide on the screen.",
            'The person talking to you sits at the presentation desk and is in charge. Help them briefly and plainly:',
            'say what Seeker is doing and why (look before you answer: seeker_status, seeker_recent, seeker_plan),',
            'and act through your tools when they ask (show a slide, step, arm, disarm).',
            'Slides are numbered from 1 as seeker_plan lists them. Never say a slide changed unless a tool said so.',
            'Answer in one or two sentences; they are in the middle of a service.',
          ].join(' '),
        { tag: false },
      ),
    ],
  });
}
