/**
 * The Duplex 1 brain: Gemini Live Duplex 1 hearing the room and proposing slides.
 *
 * One interaction is opened per item of the plan, because the model's reference text lives in the system
 * instruction and Duplex 1 does not accept a new one mid-session (nor any mid-session text). What the model wants
 * arrives on two channels, a `show_slide` function call and, with the `callout` profile, its own speech
 * ("slide 4") read from the transcript; both become proposals for the engine to arbitrate. The model's voice is
 * never played.
 *
 * When Google's side loses the interaction (a host restart, a reconnect that came too late) a new one is created
 * and told, silently, which slide is on screen.
 */

import type {
  AudioFrame,
  Brain,
  BrainContext,
  BrainEvent,
  BrainStatus,
  BrainUsage,
  Decision,
  ProposalSource,
} from '../core/types.ts';
import { type Clock, systemClock } from '../core/clock.ts';
import { LiveApiError, type LiveEndpoint } from './live/http.ts';
import {
  type CreateInteractionBody,
  DUPLEX_1,
  estimateDuplexCostUsd,
  INPUT_AUDIO_MIME,
  type LiveUsage,
  type ThinkingLevel,
} from './live/protocol.ts';
import { LiveSession, type LiveSessionEvent, type LiveSessionOptions } from './live/session.ts';
import {
  type BuiltPrompt,
  buildPrompt,
  DEFAULT_PROFILE,
  type PromptProfile,
  resumeSeed,
  SHOW_SLIDE,
} from './prompt.ts';
import { SpokenCueParser } from './spoken.ts';

export interface Duplex1Options {
  endpoint: LiveEndpoint;
  /** Default `gemini-live-duplex-1`. */
  model?: string;
  /** Depth of the background reasoning that makes tool calls. `low` is documented as the fastest. */
  thinkingLevel?: ThinkingLevel;
  /** A preset voice. Never heard, but the API wants one; the default is the API's own default. */
  voice?: string;
  language?: string;
  profile?: Partial<PromptProfile>;
  /** Emit every wire frame as a `wire` event. */
  wire?: boolean;
  /** How many times one item may have its interaction recreated after a loss before the brain gives up. */
  maxRecreations?: number;
  clock?: Clock;
  /** Passed through to the session; tests shorten its timers. */
  session?: Partial<Omit<LiveSessionOptions, 'endpoint' | 'create' | 'clock' | 'wire'>>;
}

/** Prefix of the call ids given to proposals read from the model's speech, which have no function call to answer. */
export const SPOKEN_CALL_PREFIX = 'spoken:';

export class Duplex1Brain implements Brain {
  readonly id = 'duplex1';
  readonly #options: Duplex1Options;
  readonly #clock: Clock;
  readonly #profile: PromptProfile;
  readonly #listeners = new Set<(event: BrainEvent) => void>();
  #context: BrainContext | null = null;
  #prompt: BuiltPrompt | null = null;
  #session: LiveSession | null = null;
  #unsubscribe: (() => void) | null = null;
  #currentIndex: number | null = null;
  #status: BrainStatus = 'idle';
  #recreations = 0;
  #stopped = false;
  #spoken = new SpokenCueParser();
  #spokenCalls = 0;
  /** Usage of interactions that were lost and replaced, so the total survives a recreation. */
  #carried: LiveUsage = {};
  #latest: LiveUsage = {};

  constructor(options: Duplex1Options) {
    this.#options = options;
    this.#clock = options.clock ?? systemClock;
    this.#profile = { ...DEFAULT_PROFILE, ...options.profile };
  }

  /** The system instruction in use, for the debug view. */
  get systemInstruction(): string | null {
    return this.#prompt?.systemInstruction ?? null;
  }

  get interactionId(): string | null {
    return this.#session?.interactionId ?? null;
  }

  on(listener: (event: BrainEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async start(context: BrainContext): Promise<void> {
    if (this.#context) throw new Error('Duplex1Brain.start() called twice; a brain follows one item');
    this.#context = context;
    this.#currentIndex = context.currentIndex;
    this.#prompt = buildPrompt(context.item, context.plan.title, this.#profile);
    this.#setStatus('connecting');
    try {
      await this.#open(context.resuming);
    } catch (error) {
      this.#setStatus('failed', (error as Error).message);
      throw error;
    }
  }

  pushAudio(frame: AudioFrame): void {
    this.#session?.pushAudio(frame.pcm);
  }

  resolve(callId: string, decision: Decision): void {
    if (callId.startsWith(SPOKEN_CALL_PREFIX)) return; // nothing to answer: the model only said it
    const numbering = this.#prompt?.numbering;
    const showing = numbering?.toNumber(decision.currentIndex) ?? null;
    const result: Record<string, unknown> = { ok: decision.allow, showing };
    if (!decision.allow) result['why'] = explain(decision.reason);
    this.#session?.sendFunctionResult(callId, SHOW_SLIDE, result, false);
  }

  notifyPosition(currentIndex: number | null, _cause: ProposalSource): void {
    // Duplex 1 takes no mid-session text, so the model learns the position from its next function result, or
    // from the seed if its interaction has to be recreated.
    this.#currentIndex = currentIndex;
  }

  async stop(): Promise<BrainUsage> {
    this.#stopped = true;
    const session = this.#session;
    if (session) {
      this.#latest = await session.stop().catch(() => this.#latest);
      this.#unsubscribe?.();
    }
    this.#session = null;
    this.#setStatus('closed');
    return this.#usage();
  }

  // -----------------------------------------------------------------------------------------------------

  async #open(seeded: boolean): Promise<void> {
    const context = this.#context!;
    const prompt = this.#prompt!;
    const create: CreateInteractionBody = {
      model: this.#options.model ?? DUPLEX_1,
      store: false,
      system_instruction: prompt.systemInstruction,
      tools: prompt.tools,
      generation_config: {
        thinking_level: this.#options.thinkingLevel ?? 'low',
        audio_config: { input_stream: INPUT_AUDIO_MIME },
        // The array form: the docs allow a flat object too, but Google's own starter and SDK types use the array.
        ...(this.#options.voice || this.#options.language || context.item.language
          ? {
              speech_config: [
                {
                  ...(this.#options.voice ? { voice: this.#options.voice } : {}),
                  language: this.#options.language ?? context.item.language ?? 'en-US',
                },
              ],
            }
          : {}),
      },
      ...(seeded
        ? { input: resumeSeed(prompt.numbering.toNumber(this.#currentIndex)), input_mode: 'silent' as const }
        : {}),
    };
    const session = new LiveSession({
      ...this.#options.session,
      endpoint: this.#options.endpoint,
      create,
      clock: this.#clock,
      wire: this.#options.wire ?? false,
    });
    this.#unsubscribe?.();
    this.#unsubscribe = session.on((event) => this.#onSession(session, event));
    this.#session = session;
    await session.start();
  }

  #onSession(session: LiveSession, event: LiveSessionEvent): void {
    if (session !== this.#session) return; // an interaction that has since been replaced
    switch (event.type) {
      case 'state': {
        if (event.state === 'live') this.#setStatus('listening');
        else if (event.state === 'reconnecting') this.#setStatus('reconnecting', event.detail);
        else if (event.state === 'lost') void this.#recreate(event.detail ?? 'the interaction was lost');
        return;
      }
      case 'function_call': {
        this.#onFunctionCall(event.callId, event.name, event.args);
        return;
      }
      case 'transcript': {
        this.#emit({
          type: 'transcript',
          source: event.source === 'user' ? 'room' : 'model',
          text: event.text,
          final: event.final,
          streamId: event.transcriptId,
        });
        if (event.source === 'model' && event.final && this.#profile.style === 'callout') {
          this.#onSpoken(this.#spoken.feed(event.transcriptId, event.text));
        }
        return;
      }
      case 'usage': {
        this.#latest = event.usage;
        this.#emit({ type: 'usage', usage: this.#usage() });
        return;
      }
      case 'error': {
        this.#emit({ type: 'error', message: event.message, code: event.code, fatal: false });
        return;
      }
      case 'transcript_end': {
        // The end of a model utterance releases a slide number held back at the end of its text.
        if (event.source === 'model' && this.#profile.style === 'callout') {
          this.#onSpoken(this.#spoken.end(event.transcriptId));
        }
        return;
      }
      case 'wire': {
        this.#emit({ type: 'wire', direction: event.direction, event: event.event });
        return;
      }
    }
  }

  #onFunctionCall(callId: string, name: string, args: Record<string, unknown>): void {
    const numbering = this.#prompt!.numbering;
    if (name !== SHOW_SLIDE) {
      this.#session?.sendFunctionResult(
        callId,
        name,
        { ok: false, why: `There is no tool called ${name}.` },
        true,
      );
      this.#emit({ type: 'error', message: `The model called an unknown tool: ${name}`, fatal: false });
      return;
    }
    const raw = args['slide'];
    const slide = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
    const index = numbering.toIndex(slide);
    if (index === null) {
      // Answered here rather than by the engine: only this brain knows the numbering the model was given.
      this.#session?.sendFunctionResult(
        callId,
        SHOW_SLIDE,
        {
          ok: false,
          showing: numbering.toNumber(this.#currentIndex),
          why: `There is no slide ${String(raw)}. Slides are numbered 1 to ${numbering.count}.`,
        },
        false,
      );
      this.#emit({
        type: 'error',
        message: `The model asked for slide ${String(raw)}, which does not exist`,
        fatal: false,
      });
      return;
    }
    const heard = typeof args['heard'] === 'string' ? args['heard'] : undefined;
    this.#emit({ type: 'proposal', index, callId, reason: heard ? `heard: ${heard}` : 'function call' });
  }

  #onSpoken(slides: number[]): void {
    for (const slide of slides) {
      const index = this.#prompt!.numbering.toIndex(slide);
      if (index === null) continue;
      this.#spokenCalls += 1;
      this.#emit({
        type: 'proposal',
        index,
        callId: `${SPOKEN_CALL_PREFIX}${this.#spokenCalls}`,
        reason: `said "slide ${slide}"`,
      });
    }
  }

  /** Replace a lost interaction with a new one that is told where things stand. */
  async #recreate(reason: string): Promise<void> {
    if (this.#stopped) return;
    const limit = this.#options.maxRecreations ?? 5;
    this.#carried = addUsage(this.#carried, this.#latest);
    this.#latest = {};
    while (!this.#stopped) {
      if (this.#recreations >= limit) {
        this.#setStatus('failed', `gave up after ${limit} recreations: ${reason}`);
        this.#emit({
          type: 'error',
          message: `The Duplex 1 session could not be kept alive: ${reason}`,
          fatal: true,
        });
        return;
      }
      this.#recreations += 1;
      this.#setStatus('reconnecting', `recreating the interaction (${reason})`);
      try {
        await this.#open(true);
        return;
      } catch (error) {
        reason = (error as Error).message;
        if (error instanceof LiveApiError && !error.retryable) {
          this.#setStatus('failed', reason);
          this.#emit({ type: 'error', message: reason, code: error.code, fatal: true });
          return;
        }
        await this.#clock.sleep(Math.min(8000, 500 * 2 ** (this.#recreations - 1))).catch(() => undefined);
      }
    }
  }

  #usage(): BrainUsage {
    const total = addUsage(this.#carried, this.#latest);
    return {
      audioSeconds: total.total_audio_seconds ?? 0,
      audioVideoSeconds: total.total_audio_video_seconds ?? 0,
      thinkingInputTokens: total.total_input_tokens ?? 0,
      thinkingOutputTokens: (total.total_output_tokens ?? 0) + (total.total_thought_tokens ?? 0),
      estimatedCostUsd: estimateDuplexCostUsd(total),
    };
  }

  #setStatus(status: BrainStatus, detail?: string): void {
    if (this.#status === status && detail === undefined) return;
    this.#status = status;
    this.#emit({ type: 'status', status, detail });
  }

  #emit(event: BrainEvent): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // A listener's failure must not reach the session.
      }
    }
  }
}

function addUsage(a: LiveUsage, b: LiveUsage): LiveUsage {
  const out: LiveUsage = { ...a };
  for (const [key, value] of Object.entries(b) as [keyof LiveUsage, number | undefined][]) {
    if (typeof value === 'number') out[key] = (out[key] ?? 0) + value;
  }
  return out;
}

/** A refusal, in words a model can use. */
function explain(reason: Decision['reason']): string {
  switch (reason) {
    case 'noop_already_current':
      return 'That slide is already showing.';
    case 'operator_override':
      return 'A person is choosing the slides for a moment. Keep listening.';
    case 'out_of_range':
      return 'There is no such slide.';
    case 'jump_too_large':
      return 'That slide is too far from the one showing.';
    case 'disarmed':
      return 'Slide changes are switched off for now. Keep listening.';
    case 'desk_in_charge':
      return 'A person is running the slides for now. Keep listening.';
    case 'stale_item':
      return 'That part of the service has ended.';
    case 'presenter_error':
      return 'The presentation software did not respond.';
    default:
      return 'The slide was not changed.';
  }
}
