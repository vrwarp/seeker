/**
 * The contracts every Seeker piece is written against.
 *
 * Seeker is a pipeline of swappable parts:
 *
 *   AudioSource → Brain (+ Tracker) → Arbiter (guards) → Presenter
 *
 * fed by a Plan (what the service contains) and watched through an event stream. Nothing in this file does I/O;
 * each part lives in its own folder and depends only on these types.
 */

// ---------------------------------------------------------------------------------------------------------
// The plan: what the service contains
// ---------------------------------------------------------------------------------------------------------

/** How the words of a cue are expected to be heard. */
export type MatchMode = 'verbatim' | 'semantic';

/** What kind of thing an item is; it selects the prompt and the tracking policy. */
export type ItemKind = 'song' | 'sermon' | 'reading' | 'other';

/** One slide the presenter can show, with the words that signal it. */
export interface Cue {
  /** 0-based slide index inside the item's deck, as the presenter numbers it. */
  index: number;
  /** Section or group label: "Verse 1", "Chorus", "Point 2". Empty when the deck has none. */
  label: string;
  /** What is heard while this slide belongs on screen: the lyrics, the manuscript passage, the scripture text. */
  text: string;
  /** `verbatim`: sung or read as written. `semantic`: paraphrased, so match the meaning. */
  match: MatchMode;
  /** What the slide shows, when that differs from `text` (a headline slide whose `text` is the speaker's notes). */
  display?: string;
  /** Scripture reference, when the cue is a reading ("John 3:16"). */
  reference?: string;
  /** Free-form guidance for this cue ("shown when the baptism story starts"). */
  hint?: string;
}

/** Presenter-specific locator of a deck: a ProPresenter presentation UUID, an ordo playlist item, a file. */
export interface DeckRef {
  /** Which presenter driver understands this reference. */
  driver: string;
  /** The driver's own identifier for the deck. */
  id: string;
  /** Human-readable name, for logs and the console. */
  name?: string;
}

/** One part of the service that is followed as a unit: a song, the sermon, a reading. */
export interface Item {
  id: string;
  kind: ItemKind;
  title: string;
  cues: Cue[];
  /** Section labels in the expected order of performance. A plan, never a guarantee. */
  arrangement?: string[];
  /** Guidance for the whole item, in plain words. */
  notes?: string;
  deck?: DeckRef;
  /** BCP-47 language the item is spoken or sung in. */
  language?: string;
}

/** The whole service. */
export interface Plan {
  id: string;
  title: string;
  items: Item[];
}

// ---------------------------------------------------------------------------------------------------------
// Proposals and decisions: who wants which slide, and what the guards said
// ---------------------------------------------------------------------------------------------------------

/** Who asked for a slide change. */
export type ProposalSource = 'model' | 'tracker' | 'operator' | 'copilot' | 'script';

/** A request to put one cue on screen. Every source goes through the same arbiter. */
export interface Proposal {
  id: string;
  source: ProposalSource;
  itemId: string;
  /** Target cue index. */
  index: number;
  /** Engine clock, milliseconds. */
  at: number;
  /** Lexical evidence (tracker) or the model's own confidence, 0 to 1, when known. */
  confidence?: number;
  /** Score gap over the best rival explanation (tracker). */
  margin?: number;
  /** Why: a hypothesis name, the model's stated reason, an operator note. */
  reason?: string;
  label?: string;
  /** For a model proposal: the function call to answer. */
  callId?: string;
}

export type DecisionReason =
  | 'ok'
  | 'out_of_range'
  | 'noop_already_current'
  | 'jump_too_large'
  | 'operator_override'
  /** A number from the model for a slide the screen has just moved on from, whose closing words were just heard. */
  | 'already_sung'
  | 'disarmed'
  | 'stale_item'
  | 'desk_in_charge'
  | 'presenter_error';

/** What the arbiter did with a proposal. */
export interface Decision {
  proposal: Proposal;
  allow: boolean;
  reason: DecisionReason;
  /** True when the presenter confirmed the change. False for a refused proposal and for shadow mode. */
  fired: boolean;
  /** The slide on screen after the decision, as far as Seeker knows. */
  currentIndex: number | null;
  /** Proposal to presenter acknowledgement, milliseconds. */
  latencyMs?: number;
}

// ---------------------------------------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------------------------------------

/** Seeker's one internal audio format: 16 kHz, 16-bit signed little-endian, mono. Duplex 1's input format. */
export const AUDIO_SAMPLE_RATE = 16_000;
export const AUDIO_BYTES_PER_SAMPLE = 2;
/** Frames are 100 ms: 3,200 bytes. The Live Interactions docs use the same chunk in every sample. */
export const AUDIO_FRAME_MS = 100;
export const AUDIO_FRAME_BYTES = (AUDIO_SAMPLE_RATE * AUDIO_BYTES_PER_SAMPLE * AUDIO_FRAME_MS) / 1000;

export interface AudioFrame {
  /** Exactly `AUDIO_FRAME_BYTES` of PCM. */
  pcm: Buffer;
  /**
   * Position of the frame's first sample, milliseconds from the first frame this source gave: always 0, 100,
   * 200 and so on, also for a replay that starts partway into its file.
   */
  offsetMs: number;
}

/**
 * Where the room's sound comes from. One pass per instance: `frames()` is consumed once. Nothing is opened until
 * the first frame is asked for, so a missing file or device shows up there, not when the source is built.
 */
export interface AudioSource {
  /** The kind of source, for logs: `ffmpeg`, `pcm-file`, `stdin`, `synthetic`. */
  readonly id: string;
  /** Human-readable description for logs: the device, the file. */
  describe(): string;
  /**
   * Frames until the source ends or `stop()` is called: at real-time pace from a live input and from a replay,
   * unless a replay was asked to run fast.
   */
  frames(): AsyncIterable<AudioFrame>;
  stop(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------------------
// Presenter
// ---------------------------------------------------------------------------------------------------------

export interface DeckSlide {
  index: number;
  text: string;
  label: string;
  /** False for a slide the presenter skips (disabled in ProPresenter, hidden in ordo). */
  enabled: boolean;
  /** Speaker notes attached to the slide, when the presenter has them. */
  notes?: string;
}

/** The deck a presenter currently has live. */
export interface Deck {
  ref: DeckRef;
  title: string;
  slides: DeckSlide[];
  /** The slide on screen, when the presenter reports one. */
  currentIndex: number | null;
}

export interface PresenterInfo {
  driver: string;
  /** Product and version, for the console ("ProPresenter 7.16"). */
  description: string;
}

/**
 * Thrown by a presenter's `goTo` when it sent nothing because the people at the desk are in charge of the screens
 * right now, and a command would fight them: ordo's operator PC running the room without its hub, for one. It is
 * not a fault. Seeker records that it stood back, with the reason, and carries on listening.
 */
export class DeskInChargeError extends Error {
  override readonly name: string = 'DeskInChargeError';
}

/** The thing that shows slides. ProPresenter in the room; something lighter in tests. */
export interface Presenter {
  readonly driver: string;
  /** Checks the presenter is reachable. Never changes what is on screen. */
  connect(): Promise<PresenterInfo>;
  /** The live deck, or null when nothing is live. */
  activeDeck(): Promise<Deck | null>;
  /** The slide on screen in `deck`, or null when unknown or another deck is live. */
  currentIndex(deck: DeckRef): Promise<number | null>;
  /**
   * Put slide `index` of `deck` on screen. Absolute, so sending it twice is harmless: that is what makes a trigger
   * safe to repeat after a crash. Rejects with `DeskInChargeError` when it held back on purpose, and with any
   * other error when it failed.
   */
  goTo(deck: DeckRef, index: number): Promise<void>;
  /**
   * The words on the slide that is on screen right now. Null when nothing with words is showing or the presenter
   * cannot say. Optional: Seeker uses it only to check that a slide number means the slide it expects.
   */
  screenText?(): Promise<string | null>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------------------
// Brain
// ---------------------------------------------------------------------------------------------------------

/** What a brain is told when it starts following an item. */
export interface BrainContext {
  plan: Plan;
  item: Item;
  /** The slide on screen when following starts, or null when unknown. */
  currentIndex: number | null;
  /** True when Seeker is resuming this item after an interruption rather than starting it. */
  resuming: boolean;
}

export type BrainStatus = 'idle' | 'connecting' | 'listening' | 'reconnecting' | 'closed' | 'failed';

/** Cumulative cost counters, as far as the provider reports them. */
export interface BrainUsage {
  audioSeconds: number;
  audioVideoSeconds: number;
  thinkingInputTokens: number;
  thinkingOutputTokens: number;
  /** Estimate in US dollars from the published price list; 0 when unknown. */
  estimatedCostUsd: number;
}

export type BrainEvent =
  | { type: 'status'; status: BrainStatus; detail?: string }
  /** Words heard in the room (`room`) or said by the model (`model`). `final` false for interim guesses. */
  | { type: 'transcript'; source: 'room' | 'model'; text: string; final: boolean; streamId: string }
  /** The model wants a cue on screen. Answer with `Brain.resolve()`. */
  | { type: 'proposal'; index: number; callId: string; reason?: string; label?: string }
  | { type: 'usage'; usage: BrainUsage }
  | { type: 'error'; message: string; code?: string; fatal: boolean }
  /** One frame on the wire, for the debug view. Audio payloads are replaced by their length. */
  | { type: 'wire'; direction: 'in' | 'out'; event: Record<string, unknown> };

/**
 * A realtime model session that hears the room and proposes slides.
 *
 * The engine does not care how a brain decides: Duplex 1 pushes function calls whenever it likes; a scripted brain
 * replays a timeline. All of them speak this interface, so swapping models is configuration.
 */
export interface Brain {
  readonly id: string;
  /** Open the session for one item. Resolves once audio may be pushed. */
  start(context: BrainContext): Promise<void>;
  /** One 100 ms frame. Never blocks; a brain that cannot keep up drops the oldest audio. */
  pushAudio(frame: AudioFrame): void;
  /** Tell the model what came of its proposal, and what is on screen now. */
  resolve(callId: string, decision: Decision): void;
  /** The slide changed for a reason the model did not cause: the tracker, the operator. */
  notifyPosition(currentIndex: number | null, cause: ProposalSource): void;
  /** Close the session. Resolves with the final usage. */
  stop(): Promise<BrainUsage>;
  on(listener: (event: BrainEvent) => void): () => void;
}

// ---------------------------------------------------------------------------------------------------------
// Events: everything that happens, in one stream
// ---------------------------------------------------------------------------------------------------------

export type EngineState = 'idle' | 'starting' | 'following' | 'stopping' | 'stopped' | 'failed';

export interface HypothesisView {
  index: number;
  label: string;
  reason: string;
  evidence: number;
  prior: number;
  score: number;
}

export type SeekerEventBody =
  | { type: 'engine.state'; state: EngineState; detail?: string }
  | { type: 'engine.armed'; armed: boolean; by: string }
  | { type: 'item.start'; itemId: string; title: string; kind: ItemKind; cues: number; deck?: DeckRef }
  | { type: 'item.end'; itemId: string; reason: string }
  | { type: 'audio.level'; rms: number; peak: number }
  /** A live input stalled and silence was sent in its place for this long. Reported once the input is back. */
  | { type: 'audio.gap'; missingMs: number }
  | { type: 'brain.status'; status: BrainStatus; detail?: string }
  | { type: 'brain.wire'; direction: 'in' | 'out'; event: Record<string, unknown> }
  | { type: 'brain.error'; message: string; code?: string; fatal: boolean }
  | { type: 'transcript'; source: 'room' | 'model'; text: string; final: boolean; streamId: string }
  | { type: 'tracker'; hypotheses: HypothesisView[]; nearBoundary: boolean }
  | { type: 'proposal'; proposal: Proposal }
  | { type: 'decision'; decision: Decision }
  | { type: 'presenter.observed'; index: number | null; deck?: DeckRef }
  /** The words on screen compared with the slide the presenter reports. `shows`: the slide they belong to. */
  | { type: 'presenter.check'; index: number; verdict: 'match' | 'mismatch' | 'unknown'; shows?: number }
  | { type: 'operator.override'; from: number | null; to: number; yieldMs: number }
  | { type: 'usage'; usage: BrainUsage }
  | { type: 'error'; where: string; message: string }
  | { type: 'note'; text: string };

/** One journal line. `t` is milliseconds on the engine clock; `at` is wall-clock ISO time. */
export type SeekerEvent = SeekerEventBody & { seq: number; t: number; at: string };

export type SeekerEventListener = (event: SeekerEvent) => void;
