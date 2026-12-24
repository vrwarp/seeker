/**
 * What Duplex 1 is told: the system instruction and the one tool, built from an item of the plan.
 *
 * Google's guidance for this model, which shapes the wording (https://aistudio.google.com/docs/live-api/duplex,
 * read 2026-12-24): write the instruction like coaching a human collaborator, keep it focused and concise, and
 * steer backchannels and interruptions only with the documented blocks, copied verbatim and appended after the
 * persona, backchannel first. There is no listen-only mode: the model may speak, and Seeker never plays it.
 *
 * Two facts about the model make the instruction ask for the same thing twice. Its function calls come from a
 * background reasoning model and "may occasionally be delayed or skipped"; in the first week Google reproduced
 * cases where it said an action was done and never called the tool (googleapis/python-genai issue 3577). So the
 * `callout` profile asks for a function call and, at the same moment, for the slide number said aloud: the model's
 * own speech arrives as a transcript, and Seeker reads the number from it. Either signal is enough.
 *
 * Slides are numbered from 1 in everything the model sees and says; `SlideNumbering` maps back to deck indices.
 */

import type { Cue, Item } from '../core/types.ts';
import type { FunctionTool } from './live/protocol.ts';

/** The documented steering blocks. Verbatim: free-form phrasing is "noticeably weaker". Do not reflow. */
export const KNOBS = {
  backchannelLow:
    'Model backchannel frequency: LOW.\n- Do not emit mid-turn backchannels (e.g., "mm-hmm", "yeah", "right") while the user is speaking; remain completely silent until the user finishes their turn (unless explicitly asked to echo or confirm).',
  backchannelHigh:
    'Model backchannel frequency: HIGH.\n- Actively emit ultra-brief (1-3 words, <= 800ms), context-relevant verbal backchannels (e.g., "mm-hmm", "yeah", "got it", "oh nice") at natural clause boundaries while the user is speaking without spilling over into multi-word sentences or hijacking the floor.',
  interruptionLow:
    'Model interruption frequency: LOW.\n- Never interrupt the user mid-turn, finish their sentences, or chime in during pauses or stalls—even if they state a factual error, planning contradiction, or safety hazard. Always wait until the user completely finishes their turn before responding (unless the user explicitly instructs you to interrupt or count down together).',
  interruptionHigh:
    'Model interruption frequency: HIGH.\n- Engage as an active, collaborative partner while the user is speaking: proactively chime in to flag factual, math, scheduling, or safety issues early, help finish a stalled word, offer brief encouragement, or join countdowns and unison phrases.',
} as const;

export type Steering = 'default' | 'low' | 'high';

export interface PromptProfile {
  /**
   * `callout`: call the tool and say "slide N". `quiet`: call the tool and never speak.
   * `callout` is the default because a skipped function call is otherwise invisible.
   */
  style: 'callout' | 'quiet';
  backchannel: Steering;
  interruption: Steering;
}

export const DEFAULT_PROFILE: PromptProfile = {
  style: 'callout',
  backchannel: 'default',
  interruption: 'default',
};

export const SHOW_SLIDE = 'show_slide';

/** The one tool. Absolute and repeatable, so a call for the slide already showing does no harm. */
export function showSlideTool(slideCount: number): FunctionTool {
  return {
    type: 'function',
    name: SHOW_SLIDE,
    description:
      'Put a slide on the screen. Call it every time what you hear moves to a different slide. ' +
      'Calling it for the slide that is already showing is harmless.',
    parameters: {
      type: 'object',
      properties: {
        slide: { type: 'integer', description: `The slide number from the list, 1 to ${slideCount}.` },
        heard: { type: 'string', description: 'The few words you just heard that belong to this slide.' },
      },
      required: ['slide'],
    },
  };
}

/** Slide numbers as the model knows them (1, 2, 3 ... in list order) against the deck's own indices. */
export class SlideNumbering {
  readonly #indices: number[];

  constructor(item: Item) {
    this.#indices = item.cues.map((cue) => cue.index);
  }

  get count(): number {
    return this.#indices.length;
  }

  /** The deck index for a number the model used, or null when there is no such slide. */
  toIndex(slideNumber: number): number | null {
    if (!Number.isInteger(slideNumber)) return null;
    return this.#indices[slideNumber - 1] ?? null;
  }

  /** The number the model knows a deck index by, or null when that slide is not in the list. */
  toNumber(index: number | null): number | null {
    if (index === null) return null;
    const at = this.#indices.indexOf(index);
    return at < 0 ? null : at + 1;
  }
}

function oneLine(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' / ');
}

function slideLine(cue: Cue, number: number, kind: Item['kind']): string {
  const label = cue.label ? ` [${cue.label}]` : '';
  if (kind === 'song') return `slide ${number}${label}: ${oneLine(cue.text)}`;
  const how = cue.match === 'verbatim' ? `read aloud${cue.reference ? `, ${cue.reference}` : ''}` : 'says';
  const hint = cue.hint ? ` (${cue.hint})` : '';
  const shows = cue.display && cue.display !== cue.text ? ` | the slide shows: ${oneLine(cue.display)}` : '';
  return `slide ${number}${label} (${how}): ${oneLine(cue.text)}${hint}${shows}`;
}

function action(profile: PromptProfile): string {
  if (profile.style === 'quiet') {
    return [
      'Each time what you hear moves to a different slide, call show_slide with that slide number, at once.',
      'Never speak: no greeting, no comment, no answer to anything you overhear. You are only listening.',
    ].join('\n');
  }
  const lines = [
    'Each time what you hear moves to a different slide, do both of these at once:',
    '1. Call show_slide with that slide number.',
    '2. Say only the word "slide" and the number, like "slide 4".',
    'Say nothing else, ever: no greeting, no comment, no answer to anything you overhear.',
  ];
  // The first real run showed the model keeping its number for the pause after a line. Google's block for
  // interrupting is the documented lever against that, and its guide says to take conflicting rules out of
  // the instruction when a block is used: so with it, the instruction says outright that speaking over the
  // room is wanted.
  if (profile.interruption === 'high') {
    lines.push(
      'Say the number the moment the words of the new slide begin, over the singing or speaking. Do not wait ' +
        'for a pause: nobody hears you.',
    );
  }
  return lines.join('\n');
}

const SONG_RULES = [
  'How to follow the song:',
  '- Change early. The room has to read a line before singing it, so the moment the singers reach the last line of the slide that is showing, show the next one.',
  '- The expected order is a plan, not a promise. Leaders repeat a chorus, skip a verse or jump to the bridge without warning. Follow what you hear, and go back to an earlier slide whenever its words are sung again.',
  '- "One more time", "sing it again" and a band that does not resolve mean the section just sung is coming again: be ready to show its first slide.',
  '- During intros, instrumentals, talking and prayer, do nothing.',
  '- Never show a slide whose words are not being sung. If you are unsure, wait.',
].join('\n');

const SPEECH_RULES = [
  'How to follow the speaker:',
  '- The list says what the speaker plans to say while each slide is up. Speakers paraphrase, reorder and improvise: match the meaning, not the words. Show a slide once the speaker has clearly begun its content.',
  '- Slides marked "read aloud" are read word for word, usually scripture. Show one as soon as its reference is announced or its first words are read, wherever the speaker is in the list. When the reading ends, show the slide the speaker returns to.',
  '- Stories, jokes, announcements and prayers that are not in the list: do nothing, however long they last.',
  '- A late slide is a small delay; a wrong slide distracts the whole room. If you are unsure, wait.',
].join('\n');

function scene(item: Item, planTitle: string): string {
  const where = planTitle ? ` (${planTitle})` : '';
  const heard =
    item.kind === 'song'
      ? `a band and a congregation singing "${item.title}"`
      : item.kind === 'reading'
        ? `someone reading "${item.title}" aloud`
        : `a speaker giving "${item.title}"`;
  const job =
    item.kind === 'song'
      ? 'Your one job is to keep the lyric slide that matches the singing on the screen.'
      : 'Your one job is to keep the slide that matches what is being said on the screen.';
  return [
    `You are the slide operator at a live church service${where}. You hear the room through the sound desk: ${heard}.`,
    `Nobody is speaking to you and nobody can hear you. ${job}`,
  ].join(' ');
}

export interface BuiltPrompt {
  systemInstruction: string;
  tools: FunctionTool[];
  numbering: SlideNumbering;
}

/** The system instruction and tool for following one item. */
export function buildPrompt(
  item: Item,
  planTitle = '',
  profile: PromptProfile = DEFAULT_PROFILE,
): BuiltPrompt {
  const numbering = new SlideNumbering(item);
  const sections: string[] = [scene(item, planTitle), action(profile)];
  sections.push(item.kind === 'song' ? SONG_RULES : SPEECH_RULES);
  if (item.notes?.trim()) sections.push(`About this part of the service:\n${item.notes.trim()}`);
  if (item.kind === 'song' && item.arrangement && item.arrangement.length > 0) {
    sections.push(`EXPECTED ORDER (a plan; the singing is the truth): ${item.arrangement.join(', ')}`);
  }
  sections.push(['SLIDES', ...item.cues.map((cue, at) => slideLine(cue, at + 1, item.kind))].join('\n'));

  // Documented order: the persona first, then the backchannel block, then the interruption block.
  if (profile.backchannel === 'low') sections.push(KNOBS.backchannelLow);
  if (profile.backchannel === 'high') sections.push(KNOBS.backchannelHigh);
  if (profile.interruption === 'low') sections.push(KNOBS.interruptionLow);
  if (profile.interruption === 'high') sections.push(KNOBS.interruptionHigh);

  return { systemInstruction: sections.join('\n\n'), tools: [showSlideTool(numbering.count)], numbering };
}

/**
 * Context for an interaction created in the middle of an item, after the previous one was lost. Sent as the
 * create-time `input` with `input_mode: 'silent'`: the model takes it in without replying.
 */
export function resumeSeed(slideNumber: number | null): string {
  if (slideNumber === null) return 'You are joining partway through. Listen, find the place, and carry on.';
  return `You are joining partway through. Slide ${slideNumber} is on the screen now. Carry on from there.`;
}
