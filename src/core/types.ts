/**
 * The contracts every Seeker piece is written against.
 *
 * Seeker is a pipeline of swappable parts:
 *
 *   AudioSource → Brain → Follower → Timekeeper → Arbiter (guards) → Presenter
 *
 * fed by a Plan (what the service contains) and watched through an event stream. Nothing in this file does I/O;
 * each part lives in its own folder and depends only on these types.
 */

import type { Clock } from './clock.ts';

// ---------------------------------------------------------------------------------------------------------
// The plan: what the service contains
// ---------------------------------------------------------------------------------------------------------

/** How the words of a cue are expected to be heard. */
export type MatchMode = 'verbatim' | 'semantic';

/** What kind of thing an item is; it selects the prompt and the tracking policy. */
export type ItemKind = 'song' | 'sermon' | 'reading' | 'other';

/**
 * A part of the service that is no song. `after-sermon` is the moment the preacher is done and the screen is Seeker's
 * again; no item belongs to it.
 */
export type ServicePart =
  | 'offering'
  | 'announcements'
  | 'sermon'
  | 'after-sermon'
  | 'communion'
  | 'blessing'
  | 'end';

/** The part of the service it is, and the wall-clock ISO time it began. */
export interface PartSince {
  part: ServicePart;
  at: string;
}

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
  /**
   * Slides of the deck with no words on them, by index. They are no cues: in a song they stand where the band plays
   * alone.
   */
  empty?: number[];
  /** Guidance for the whole item, in plain words. */
  notes?: string;
  /**
   * Which part of the service it belongs to, where the plan says so. `special`: something else that takes a while, such
   * as a baptism or a reading. It opens nothing; where it stands says what Seeker has to wait for.
   */
  part?: ServicePart | 'special';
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

/** What came of a request to blank the screen. */
export interface BlankResult {
  source: ProposalSource;
  /** True when the presenter took the words off. */
  fired: boolean;
  reason: Exclude<DecisionReason, 'out_of_range' | 'jump_too_large' | 'already_sung'> | 'unsupported';
  /** The slide the service is still on. */
  currentIndex: number | null;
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
   * Take the words of `deck` off the screen and leave the background, as for an instrumental. The next `goTo`, to
   * the same slide or another, brings words back. Harmless to repeat; rejects as `goTo` does. Optional: a presenter
   * without it cannot blank.
   */
  blank?(deck: DeckRef): Promise<void>;
  /**
   * What comes after `deck` in the service, or null when nothing does or it cannot say. A video or a timer comes back
   * as a deck without slides. Changes nothing. `goTo` takes the deck it gives. Optional: without it, people open every
   * song themselves.
   */
  deckAfter?(deck: DeckRef): Promise<Deck | null>;
  /**
   * Everything of the service, in order, as `deckAfter` gives it. Changes nothing. Optional: following a whole service
   * needs it.
   */
  runningOrder?(): Promise<Deck[]>;
  /**
   * The words on the slide that is on screen right now. Null when nothing with words is showing or the presenter
   * cannot say. Optional: Seeker uses it only to check that a slide number means the slide it expects.
   */
  screenText?(): Promise<string | null>;
  /**
   * What each slide of `deck` looks like, in its order: picture files as the presenter keeps them, null where it has
   * none. Changes nothing. `only`: the places in the deck that are wanted; null for the others. Optional: only
   * following somebody who speaks needs it.
   */
  slidePictures?(deck: DeckRef, only?: readonly number[]): Promise<(Buffer | null)[]>;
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
  /** The song after this one, when that is what comes next: hearing it means that this one is over. */
  next?: Item;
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

/** From the start of the first word to the end of the last, on the sound's own clock (`AudioFrame.offsetMs`). */
export interface SoundSpan {
  startMs: number;
  endMs: number;
}

export type BrainEvent =
  | { type: 'status'; status: BrainStatus; detail?: string }
  /**
   * Words heard in the room (`room`) or said by the model (`model`). `final` false for interim guesses. `sung`:
   * when they were sung, for a brain that knows; without it only the moment they arrive is known.
   */
  | {
      type: 'transcript';
      source: 'room' | 'model';
      text: string;
      final: boolean;
      streamId: string;
      sung?: SoundSpan;
    }
  /**
   * A brain that keeps the place itself (`Brain.keepsPlace`) says where the song is, for people to see. `word` counts
   * from 0; `inSong` false: these are not the song's words, as in a prayer.
   */
  | { type: 'place'; index: number; word: number; sure: number; inSong: boolean }
  /**
   * And what is due on screen, up to a second ahead: slide `index`, or no words at all when it is null. `atMs` is on
   * the sound's own clock. Answered through `Brain.screenIs` when it does not come about.
   */
  | { type: 'due'; index: number | null; atMs: number; reason: string; sure: number }
  /** The item was sung to its end. A brain with `keepsPlace` says so once a second for as long as it is true. */
  | { type: 'over' }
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
  /**
   * How long after a word is over this brain usually has it, milliseconds, when that is known. A follower or
   * timekeeper that looks ahead needs it to tell how far the singing is beyond the last word heard.
   */
  readonly typicalDelayMs?: number;
  /**
   * True for a brain that follows the item and times its slides by itself, with `place` and `due`. The follower and
   * the timekeeper are then not asked for slides: two of them would pull at one screen.
   */
  readonly keepsPlace?: boolean;
  /** Open the session for one item. Resolves once audio may be pushed. */
  start(context: BrainContext): Promise<void>;
  /** One 100 ms frame. Never blocks; a brain that cannot keep up drops the oldest audio. */
  pushAudio(frame: AudioFrame): void;
  /** Tell the model what came of its proposal, and what is on screen now. */
  resolve(callId: string, decision: Decision): void;
  /** The slide changed for a reason the model did not cause: the tracker, the operator. */
  notifyPosition(currentIndex: number | null, cause: ProposalSource): void;
  /** For a brain with `keepsPlace`: what it asked for did not happen, and this slide is the one on screen. */
  screenIs?(currentIndex: number): void;
  /** Close the session. Resolves with the final usage. */
  stop(): Promise<BrainUsage>;
  on(listener: (event: BrainEvent) => void): () => void;
}

// ---------------------------------------------------------------------------------------------------------
// Guide: where are we in the service?
// ---------------------------------------------------------------------------------------------------------

/** What a guide is told when the service begins. */
export interface GuideContext {
  songs: Item[];
  /** How many of them come before the sermon. */
  beforeSermon: number;
  communion: boolean;
  /** Announcements are made after the last song before the sermon. */
  announcements: boolean;
  /** Something else comes between that song and the announcements. */
  special?: boolean;
  /** Something comes between the last song of all and the blessing. */
  late?: boolean;
}

export type GuideEvent =
  | Extract<BrainEvent, { type: 'status' | 'transcript' | 'error' | 'wire' }>
  | (Extract<BrainEvent, { type: 'place' | 'due' }> & { itemId: string })
  /** A part of the service begins: the slides that belong to it, or nobody's. */
  | { type: 'part'; part: ServicePart; atMs: number };

/**
 * Follows a whole service, where a brain follows one item. It hears everything, says which song is sung and what is due
 * on screen, the first slide before the singing included, and when somebody else has the screen. The engine then needs
 * no brain for each item.
 */
export interface Guide {
  readonly id: string;
  start(context: GuideContext): Promise<void>;
  pushAudio(frame: AudioFrame): void;
  /** A person put this slide of a song up. */
  moved(item: Item, index: number): void;
  /**
   * A person opened what belongs to this part. `sinceMs`: it has been this part since then, on the clock of the sound,
   * so below 0 when that was before this guide began to listen.
   */
  opened(part: ServicePart, sinceMs?: number): void;
  /**
   * While on, somebody else listens for the sermon after the announcements as well, and `opened` says so if it was first.
   * This guide goes on listening; only a long talk does not count as the sermon so soon.
   */
  leaveSermon(on: boolean): void;
  /** What it asked for did not happen: this is still up, or with null something that is no song. */
  screenIs(itemId: string | null, index: number): void;
  stop(): Promise<BrainUsage>;
  on(listener: (event: GuideEvent) => void): () => void;
}

// ---------------------------------------------------------------------------------------------------------
// Speaker: which slide of a talk?
// ---------------------------------------------------------------------------------------------------------

/** An answer about the slides of a talk, for the journal. Slides by their index in the deck. */
export interface SpeakerReport {
  /** The slide that should be up; null when the answer names none. */
  index: number | null;
  /** It named a slide of the sermon: the announcements are over. */
  sermon?: true;
  /** The one that the question named as up. */
  shown: number;
  /** The screen or the part of the service had changed before it came, so nothing was done with it. */
  late?: true;
  /** There was no answer, for this reason. The cost is then what it may have been. */
  failed?: string;
  tookMs: number;
  promptTokens: number;
  cachedTokens: number;
  costUsd: number;
  /** In this service so far. */
  spentUsd: number;
}

/** What a follower of a talk is given for one deck, and how it reaches the engine. */
export interface SpeakerContext {
  /** With the slide that is up. */
  deck: Deck;
  clock: Clock;
  /** The sermon that comes next, where it is for the follower of the announcements to notice that it has begun. */
  sermon?: {
    deck: Deck;
    /** It has begun. Dropped and settled as with `show`. */
    begins(stale: () => boolean): Promise<void>;
    /** Whether the follower can notice it now. The guide listens for it in any case; whoever is first counts. */
    listening(on: boolean): void;
  };
  /** A person has just moved: this is not the time to ask. */
  yielding(): boolean;
  /** Ask for a slide. Dropped when `stale` says so by the time it would come up. Resolves once that is settled. */
  show(index: number, stale: () => boolean): Promise<void>;
  answered(report: SpeakerReport): void;
  note(text: string): void;
  /** It does not work, now or any more. */
  fault(text: string): void;
}

/** One deck being followed. It ends with `stop`; nothing is asked for after that. */
export interface SpeakerRun {
  hear(text: string): void;
  /** The slide that is really up; null for something that is not this deck's. Said again, it changes nothing. */
  screen(index: number | null, byPerson: boolean): void;
  stop(): void;
}

/** Follows the slides of somebody who speaks, where a guide hands the screen over to them. */
export interface SpeakerFollower {
  /** Whether it is to follow the slides of this part of the service. */
  follows(part: ServicePart): boolean;
  /** Whether it could follow this deck. Says what it has, or rejects with what is missing. Asks no model. `sermon`: what comes after it. */
  check(deck: Deck, sermon?: Deck): Promise<string>;
  /**
   * These are the decks of today, before any is up: have ready what takes long. Whatever fails is said with `note`, and
   * tried again when the deck is up.
   */
  prepare(
    decks: ReadonlyMap<ServicePart, Deck>,
    note: (text: string) => void,
    signal: AbortSignal,
  ): Promise<void>;
  /** Never throws because of what is missing: that is said through the context. */
  begin(part: ServicePart, context: SpeakerContext): SpeakerRun;
}

// ---------------------------------------------------------------------------------------------------------
// Follower: where are we in the song?
// ---------------------------------------------------------------------------------------------------------

/** Words heard in the room. All times are on the engine's clock. */
export interface HeardWords {
  text: string;
  /** When the words reached Seeker, which is some time after they were sung. */
  heardAt: number;
  /** When they were sung, from the first word's start to the last one's end, if the brain says so. */
  sung?: { startAt: number; endAt: number };
}

/** A slide that may follow another. */
export interface NextSlide {
  index: number;
  label: string;
  /** How likely it is to be the one that follows, 0 to 1. */
  sure: number;
}

/** One explanation of the words heard: a slide they may be on, and how far into it. */
export interface Place {
  index: number;
  label: string;
  /** The word of the slide heard last, from 0, or null when the follower cannot say. */
  word: number | null;
  /** How many words the slide has. */
  words: number;
  /** How sure the follower is, 0 to 1. */
  sure: number;
  /** Lead over the best other explanation. */
  margin: number;
  /** Why, in a word or two for the journal. */
  reason: string;
  /** What probably comes after this slide, likeliest first. Empty at the end, or when the follower cannot say. */
  next: NextSlide[];
}

/**
 * Whether the words heard belong to the item at all.
 *
 * `off_script`: they do not, and the follower knows it: a prayer before the first line, a word of encouragement
 * between two. That is not the same as being unsure which slide is sung, which is `in_item` with places of
 * little weight. While it lasts nothing is switched, and what was planned is dropped.
 */
export type ItemState = 'in_item' | 'off_script';

/** What a follower makes of everything heard so far. */
export interface FollowerReport {
  state: ItemState;
  /** When the words that led to it were heard. */
  at: number;
  /** When the last of them was sung, if known. */
  sungAt?: number;
  /** The slide on screen, as the follower was last told, or its first one when it was not told yet. */
  shown: number | null;
  /**
   * Where the singing seems to be, likeliest first. More than one when it could be either; may be empty. Off script,
   * where it was left.
   */
  places: Place[];
  /** The follower's reasoning, for the `tracker` line of the journal and the console. */
  journal: { hypotheses: HypothesisView[]; nearBoundary: boolean };
}

/** What a follower is given when an item begins. */
export interface FollowerContext {
  item: Item;
  /** The brain's `typicalDelayMs`. */
  recognizerDelayMs?: number;
}

/**
 * Keeps track of where in an item the room is, from the words heard. One is made for each item followed.
 *
 * It only says where the singing is. Whether and when a slide changes is the timekeeper's business.
 */
export interface Follower {
  readonly id: string;
  /** The slide on screen as the follower has it: see `FollowerReport.shown`. */
  readonly shown: number | null;
  /** Take in words just heard and say where that puts the singing. */
  hear(words: HeardWords): FollowerReport;
  /**
   * The slide on screen changed, whoever changed it, or is known for the first time (`by` null). Called for the
   * changes this follower led to as well.
   */
  moved(index: number, by: ProposalSource | null, at: number): void;
  /**
   * Whether the closing words of a slide are the last ones heard, or were a moment ago. This is how the arbiter
   * tells a number the model says for a slide that is over from a request to go back to it.
   */
  justSung(index: number): boolean;
}

// ---------------------------------------------------------------------------------------------------------
// Timekeeper: when to switch?
// ---------------------------------------------------------------------------------------------------------

/** The settings a person has over the timekeeper, whichever one it is. From the engine's policy. */
export interface TimekeeperSettings {
  /** How sure the words must be to go to a slide they are already on (`trackerConfidence`). */
  confidence: number;
  /** And how far ahead of any other explanation (`trackerMargin`). */
  margin: number;
  /** Whether a slide may be shown before any of its words are heard (`advanceAtSlideEnd`). */
  showAhead: boolean;
}

export interface TimekeeperContext {
  item: Item;
  /** The brain's `typicalDelayMs`. */
  recognizerDelayMs?: number;
  settings: TimekeeperSettings;
}

/** "Show slide `index` at time `at`." */
export interface PlannedSwitch {
  index: number;
  /** On the engine's clock. Now, or a time already gone, means at once. */
  at: number;
  /** These four are written in the journal with the proposal. */
  confidence: number;
  margin: number;
  reason: string;
  label: string;
}

/**
 * Decides when to switch, from the follower's reports and the clock. One is made for each item followed.
 *
 * It never sets a timer: it says what is wanted and when, and the engine keeps the time, on its own clock.
 */
export interface Timekeeper {
  readonly id: string;
  /**
   * Asked after every report. The answer is the whole plan from here on and takes the place of the one before:
   * the same switch again keeps it, another one replaces it, and null cancels it.
   *
   * What is planned is only a wish. When its time comes it goes through the arbiter like every other request, and
   * the engine drops it when the slide changes in any other way first.
   *
   * A report that is `off_script` must be answered with null. The engine holds to that whatever the answer.
   */
  decide(report: FollowerReport, now: number): PlannedSwitch | null;
  /** The slide on screen changed. What was planned is already dropped; this is for whatever else it keeps. */
  moved?(index: number, by: ProposalSource, at: number): void;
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
  /**
   * Another part of the service begins, or with null the songs before the sermon go on. `since`: when it began, as
   * wall-clock ISO time, if that was not now.
   */
  | { type: 'service.part'; part: ServicePart | null; since?: string }
  | { type: 'audio.level'; rms: number; peak: number }
  /** A live input stalled and silence was sent in its place for this long. Reported once the input is back. */
  | { type: 'audio.gap'; missingMs: number }
  | { type: 'brain.status'; status: BrainStatus; detail?: string }
  | { type: 'brain.wire'; direction: 'in' | 'out'; event: Record<string, unknown> }
  | { type: 'brain.error'; message: string; code?: string; fatal: boolean }
  | {
      type: 'transcript';
      source: 'room' | 'model';
      text: string;
      final: boolean;
      streamId: string;
      sung?: SoundSpan;
    }
  /** `offScript` is only there when the follower says the words are not the item's. */
  | { type: 'tracker'; hypotheses: HypothesisView[]; nearBoundary: boolean; offScript?: true }
  | { type: 'proposal'; proposal: Proposal }
  | { type: 'decision'; decision: Decision }
  | { type: 'presenter.observed'; index: number | null; deck?: DeckRef }
  /** Somebody asked for the words to be taken off the screen, and what came of it. */
  | { type: 'blank'; result: BlankResult }
  /** The words on screen compared with the slide the presenter reports. `shows`: the slide they belong to. */
  | { type: 'presenter.check'; index: number; verdict: 'match' | 'mismatch' | 'unknown'; shows?: number }
  | { type: 'operator.override'; from: number | null; to: number; yieldMs: number }
  | ({ type: 'speaker.answer' } & SpeakerReport)
  | { type: 'usage'; usage: BrainUsage }
  | { type: 'error'; where: string; message: string }
  | { type: 'note'; text: string };

/** One journal line. `t` is milliseconds on the engine clock; `at` is wall-clock ISO time. */
export type SeekerEvent = SeekerEventBody & { seq: number; t: number; at: string };

export type SeekerEventListener = (event: SeekerEvent) => void;
