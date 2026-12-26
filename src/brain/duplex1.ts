/**
 * The Duplex 1 brain: Gemini Live Duplex 1 hearing the room and proposing slides.
 *
 * One interaction is opened per item of the plan, because the model's reference text lives in the system
 * instruction and Duplex 1 does not accept a new one mid-session (nor any mid-session text). What the model wants
 * arrives on two channels, a `show_slide` function call and its own speech ("slide 4", which the `callout`
 * profile asks for, or "show_slide(4)", which it has been seen to say instead of calling), read from the
 * transcript; both become proposals for the engine to arbitrate. The model's voice is never played.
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
  /** Extra fields for the create call's `generation_config`, laid over the ones built here. */
  generationConfig?: Record<string, unknown>;
  /** Emit every wire frame as a `wire` event. */
  wire?: boolean;
  /**
   * How many interactions in a row may be lost soon after they were created before the brain gives up on the
   * item. One that held for `settledAfterMs` starts the count again. Default 5.
   */
  maxRecreations?: number;
  /**
   * After a loss, how long to keep trying to create a replacement when the API answers "not now" (a rate limit,
   * no capacity, no network). Default two minutes: long enough to outlast a per-minute limit and a short outage.
   */
  recreateForMs?: number;
  /** An interaction that stayed up this long was a good one. Default 30 seconds. */
  settledAfterMs?: number;
  /**
   * How long a slide number the model said is held when it might be the start of a longer one ("slide 1" of
   * twelve) and no more words come. Default 700 ms; the real API takes about two seconds to say an utterance
   * is over, which is too long to wait.
   */
  spokenSettleMs?: number;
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
  /** Interactions lost in a row, each soon after it was created. */
  #recreations = 0;
  /** When the current interaction went live; null while there is none. */
  #liveSince: number | null = null;
  #recreating = false;
  #stopped = false;
  #spoken = new SpokenCueParser();
  #spokenCalls = 0;
  /** Which interaction asked for each function call still unanswered: an answer goes back there or nowhere. */
  readonly #callers = new Map<string, LiveSession>();
  /** One wait per utterance of the model that ends, for now, in a held slide number. */
  readonly #settling = new Map<string, AbortController>();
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
      // Stopped before it had started: `stop()` has already said how this ended.
      if (!this.#stopped) this.#setStatus('failed', (error as Error).message);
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
    // A call id means something only to the interaction that issued it. If that one has been replaced, its
    // successor never made this call and must not be answered for it.
    const caller = this.#callers.get(callId);
    this.#callers.delete(callId);
    if (!caller || caller !== this.#session) return;
    caller.sendFunctionResult(callId, SHOW_SLIDE, result, false);
  }

  notifyPosition(currentIndex: number | null, _cause: ProposalSource): void {
    // Duplex 1 takes no mid-session text, so the model learns the position from its next function result, or
    // from the seed if its interaction has to be recreated.
    this.#currentIndex = currentIndex;
  }

  async stop(): Promise<BrainUsage> {
    this.#stopped = true;
    this.#forgetSpoken();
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
    // `speech_config.language` is the language the model speaks, not the one it hears. With the `callout`
    // profile its speech is "slide 4", which Seeker reads as English whatever the service is held in.
    const asked = this.#options.language ?? context.item.language;
    const language = asked && this.#profile.style === 'callout' ? 'en-US' : asked;
    const create: CreateInteractionBody = {
      model: this.#options.model ?? DUPLEX_1,
      store: false,
      system_instruction: prompt.systemInstruction,
      tools: prompt.tools,
      generation_config: {
        thinking_level: this.#options.thinkingLevel ?? 'low',
        audio_config: { input_stream: INPUT_AUDIO_MIME },
        // The array form: the docs allow a flat object too, but Google's own starter and SDK types use the array.
        ...(this.#options.voice || language
          ? {
              speech_config: [
                {
                  ...(this.#options.voice ? { voice: this.#options.voice } : {}),
                  language: language ?? 'en-US',
                },
              ],
            }
          : {}),
        ...this.#options.generationConfig,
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
    // Nothing of the previous interaction carries over: its unanswered calls are gone with it, and transcript
    // ids start again from the first, so a number half heard there must not be finished here.
    this.#callers.clear();
    this.#forgetSpoken();
    this.#spoken = new SpokenCueParser(prompt.numbering.count);
    this.#liveSince = null;
    await session.start();
  }

  #onSession(session: LiveSession, event: LiveSessionEvent): void {
    if (session !== this.#session) return; // an interaction that has since been replaced
    switch (event.type) {
      case 'state': {
        if (event.state === 'live') {
          this.#liveSince ??= this.#clock.now();
          this.#setStatus('listening');
        } else if (event.state === 'reconnecting') {
          this.#setStatus('reconnecting', event.detail);
        } else if (event.state === 'lost') {
          void this.#recreate(event.detail ?? 'the interaction was lost');
        }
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
        // In either profile: told not to speak, the model has been seen to say the call it does not make.
        if (event.source === 'model' && event.final) {
          this.#onSpoken(this.#spoken.feed(event.transcriptId, event.text));
          this.#settleLater(event.transcriptId);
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
        if (event.source === 'model') {
          this.#settling.get(event.transcriptId)?.abort();
          this.#settling.delete(event.transcriptId);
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
    if (this.#session) this.#callers.set(callId, this.#session);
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

  /**
   * A number the model just said is being held because it could be the start of a longer one. If no more words
   * come soon, it was the whole number.
   */
  #settleLater(transcriptId: string): void {
    this.#settling.get(transcriptId)?.abort();
    this.#settling.delete(transcriptId);
    if (!this.#spoken.holding(transcriptId)) return;
    const wait = new AbortController();
    this.#settling.set(transcriptId, wait);
    const spoken = this.#spoken;
    void this.#clock
      .sleep(this.#options.spokenSettleMs ?? 700, wait.signal)
      .then(() => {
        if (this.#settling.get(transcriptId) !== wait || spoken !== this.#spoken) return;
        this.#settling.delete(transcriptId);
        this.#onSpoken(spoken.settle(transcriptId));
      })
      .catch(() => undefined);
  }

  #forgetSpoken(): void {
    for (const wait of this.#settling.values()) wait.abort();
    this.#settling.clear();
  }

  /**
   * Replace a lost interaction with a new one that is told where things stand.
   *
   * Two things end the attempt for good, with a fatal error the engine reports: interactions that keep being
   * lost soon after they are created (`maxRecreations` in a row), and an API that will not create one, either
   * because it says so in a way that waiting cannot cure, or because it has said "not now" for `recreateForMs`.
   */
  async #recreate(reason: string): Promise<void> {
    if (this.#stopped || this.#recreating) return;
    this.#recreating = true;
    try {
      const now = this.#clock.now();
      const held = this.#liveSince === null ? 0 : now - this.#liveSince;
      if (held >= (this.#options.settledAfterMs ?? 30_000)) this.#recreations = 0;
      this.#liveSince = null;
      this.#carried = addUsage(this.#carried, this.#latest);
      this.#latest = {};

      const limit = this.#options.maxRecreations ?? 5;
      if (this.#recreations >= limit) {
        this.#giveUp(`${limit} interactions in a row were lost soon after they began: ${reason}`);
        return;
      }
      this.#recreations += 1;
      this.#setStatus('reconnecting', `recreating the interaction (${reason})`);

      const deadline = now + (this.#options.recreateForMs ?? 120_000);
      let wait = 500;
      while (!this.#stopped) {
        try {
          await this.#open(true);
          return;
        } catch (error) {
          if (this.#stopped) return;
          reason = (error as Error).message;
          if (error instanceof LiveApiError && !error.retryable) {
            this.#giveUp(reason, error.code);
            return;
          }
          if (this.#clock.now() + wait > deadline) break;
          await this.#clock.sleep(wait).catch(() => undefined);
          wait = Math.min(15_000, wait * 2);
        }
      }
      if (!this.#stopped) this.#giveUp(reason);
    } finally {
      this.#recreating = false;
    }
  }

  #giveUp(reason: string, code?: string): void {
    this.#setStatus('failed', reason);
    this.#emit({
      type: 'error',
      message: `The Duplex 1 session could not be kept alive: ${reason}`,
      ...(code ? { code } : {}),
      fatal: true,
    });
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
    case 'already_sung':
      return 'That slide has just been sung and the next one is showing. Call for a slide as its words begin.';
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
