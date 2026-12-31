/**
 * The follow engine: audio in, slides out, a human always in charge.
 *
 *   AudioSource ──▶ Brain ──▶ proposals ─┐
 *                     │                  ├──▶ arbiter (guards) ──▶ Presenter
 *                     └▶ room words ─┐   │                            │
 *                                    ▼   │                            │
 *           Follower ──▶ Timekeeper ─────┘       operator ──▶─────────┤
 *       (where are we)   (when to switch)                             │
 *                              reconcile loop ◀── what is really on screen
 *
 * Three rules hold whichever model is plugged in:
 *
 * 1. Every slide change, from the model, the timekeeper, the copilot or a button, goes through the same arbiter
 *    and the same guards. Nothing reaches the presenter any other way. (The journal calls what the follower and
 *    the timekeeper ask for together `tracker`, whichever two are plugged in.)
 * 2. The presenter is the truth. A loop keeps reading the slide that is really on screen; a change Seeker did not
 *    ask for is a human, who wins, and automatic sources stay quiet for a while. A switch planned for later is
 *    dropped the moment the slide changes in any other way.
 * 3. Disarmed means watching only. Proposals are still judged and recorded ("would have fired"), which is how
 *    Seeker is rehearsed and scored against a human operator before it is trusted.
 *
 * One brain follows one item (a song, the sermon). When the presenter's live deck changes, the engine ends the
 * item and begins the one that matches the new deck.
 *
 * With a guide (`EngineOptions.guide`) one listener follows the whole service instead: it says which song is sung, puts
 * the first slide up before the singing, hands the screen to the preacher and takes it back. Its slides go through the
 * same arbiter, and a person who opens something else is followed as ever.
 *
 * With a speaker follower as well (`EngineOptions.speaker`) the slides of whoever the guide hands the screen to are
 * followed too, from the moment their deck is up until the part is over or Seeker takes the screen back. It waits in the
 * same queue as everything else, and a person who moves a slide goes first.
 */

import { type Clock, systemClock } from '../core/clock.ts';
import { sameDeck } from '../core/deck.ts';
import { EventLog } from '../core/events.ts';
import {
  DEFAULT_TRIGGER_POLICY,
  evaluateTrigger,
  initialTrackingState,
  isYielding,
  observe,
  recordBlank,
  recordCommand,
  type TrackingState,
  type TriggerPolicy,
} from '../core/guards.ts';
import { checkScreen, type ScreenVerdict } from '../core/screen.ts';
import { detectRepeatCue } from '../core/tracker.ts';
import {
  AUDIO_FRAME_MS,
  type AudioFrame,
  type AudioSource,
  type BlankResult,
  type Brain,
  type BrainEvent,
  type BrainStatus,
  type BrainUsage,
  type Deck,
  type DeckRef,
  type DeckSlide,
  type Decision,
  type DecisionReason,
  DeskInChargeError,
  type EngineState,
  type Follower,
  type FollowerContext,
  type Guide,
  type GuideEvent,
  type HeardWords,
  type Item,
  type Plan,
  type PlannedSwitch,
  type Presenter,
  type Proposal,
  type ProposalSource,
  type SeekerEvent,
  type SeekerEventListener,
  type PartSince,
  type ServicePart,
  type SoundSpan,
  type SpeakerFollower,
  type SpeakerRun,
  type Timekeeper,
  type TimekeeperContext,
} from '../core/types.ts';
import { TrackerFollower } from '../follower/tracker.ts';
import { describeOrder, itemForDeck, type RunningOrder, runningOrder } from '../plan/running-order.ts';
import { AtSlideEndTimekeeper } from '../timekeeper/at-slide-end.ts';

export interface EnginePolicy {
  /** Start armed. Off by default: a person arms Seeker once they see it following correctly. */
  armed: boolean;
  /** After a human moves a slide, automatic sources stay quiet this long. */
  yieldMs: number;
  /** For strictly sequential items only: the largest jump an automatic source may make. Null for no limit. */
  maxJump: number | null;
  /** How often the presenter's real slide is read. */
  reconcileMs: number;
  /** Let the tracker put up a slide itself when the words leave no doubt. */
  trackerAutofire: boolean;
  /** Lexical evidence the tracker needs to fire on its own. */
  trackerConfidence: number;
  /** Lead over every rival explanation the tracker needs to fire on its own. */
  trackerMargin: number;
  /**
   * Show the planned next slide as the last words of the one on screen are heard, as a person at the desk does,
   * instead of waiting for the first words of the next. Words that go somewhere else still correct it.
   */
  advanceAtSlideEnd: boolean;
  /**
   * When an item has been sung to its end, open the next one the presenter has: a song at once, anything else once its
   * name is spoken. Only while armed.
   */
  nextSong: boolean;
  /** Follow the presenter from deck to deck. Off: stay on the item given, whatever the presenter shows. */
  followPresenter: boolean;
  /** A hard stop. Sessions are billed by the minute and Duplex 1 is not meant to listen forever. */
  maxSessionMs: number;
  /** How long a `goTo` may take before it counts as failed. */
  presenterTimeoutMs: number;
}

export const DEFAULT_ENGINE_POLICY: EnginePolicy = {
  armed: false,
  yieldMs: DEFAULT_TRIGGER_POLICY.yieldMs,
  maxJump: null,
  reconcileMs: 1000,
  trackerAutofire: true,
  trackerConfidence: 0.9,
  trackerMargin: 0.08,
  advanceAtSlideEnd: true,
  nextSong: true,
  followPresenter: true,
  maxSessionMs: 3 * 60 * 60_000,
  presenterTimeoutMs: 3000,
};

export interface EngineOptions {
  plan: Plan;
  presenter: Presenter;
  audio: AudioSource;
  /** A fresh brain for an item. Called once per item followed. */
  createBrain: (item: Item) => Brain;
  /**
   * What follows the whole service. It needs a presenter that gives its running order with songs in it; without, Seeker
   * goes from item to item with `createBrain`. Called once.
   */
  createGuide?: () => Guide;
  /** What follows the slides of somebody who speaks. It needs the guide. Without it a person moves those. */
  speaker?: Pick<SpeakerFollower, 'follows' | 'begin' | 'prepare'>;
  /** Whether there is communion though no item says so. */
  communion?: boolean;
  /** What keeps the place in an item. Default: the lyric tracker. */
  createFollower?: (context: FollowerContext) => Follower;
  /** What decides when to switch. Default: at the end of a slide, or once the words are on another. */
  createTimekeeper?: (context: TimekeeperContext) => Timekeeper;
  /** Build an item for a deck the plan does not mention. Without it, such decks are not followed. */
  adoptDeck?: (deck: Deck) => Item | null;
  /** Which item of the plan a live deck belongs to, when the plan names decks itself. An item id, or null. */
  matchDeck?: (deck: Deck) => string | null;
  /** Fill in an item whose cues come from the presenter, once its deck is live. */
  resolveItem?: (item: Item, deck: Deck) => Item;
  policy?: Partial<EnginePolicy>;
  clock?: Clock;
  /** Where to start when the presenter gives no hint: an item id. Default: the plan's first item. */
  startItemId?: string;
  /** Resume: the item was already being followed when Seeker went down. */
  resuming?: boolean;
  /** Resume: the part of the service it was then. */
  part?: PartSince;
}

export interface EngineStatus {
  state: EngineState;
  armed: boolean;
  /** Automatic sources are waiting because a human just moved the slide. */
  yielding: boolean;
  plan: { id: string; title: string; items: { id: string; title: string; kind: string; cues: number }[] };
  item: { id: string; title: string; kind: string; deck?: DeckRef } | null;
  currentIndex: number | null;
  /** Seeker took the words of that slide off the screen. */
  blanked: boolean;
  /** Whether the presenter's slide numbers have been seen to mean the slides in the list. */
  numbering: Numbering;
  brain: BrainStatus;
  usage: BrainUsage | null;
  counts: { fired: number; refused: number; overrides: number; bySource: Record<string, number> };
  elapsedMs: number;
}

/**
 * Whether the presenter's slide numbers mean the slides Seeker thinks they mean, as far as the words on screen
 * have shown. `unchecked`: nothing to compare yet, or the presenter cannot say what is on screen.
 */
export type Numbering = 'unchecked' | 'ok' | 'mismatch';

interface Following {
  item: Item;
  deck: DeckRef | null;
  brain: Brain;
  unsubscribe: () => void;
  follower: Follower;
  timekeeper: Timekeeper;
  /** Drops the switch that is planned for later; null when there is none. */
  planned: AbortController | null;
  /** What a brain that keeps the place itself said is due, still waiting for its time. */
  due: Set<AbortController>;
  tracking: TrackingState;
  policy: TriggerPolicy;
  indices: Set<number>;
  brainStatus: BrainStatus;
  /** The slide whose words on screen were last compared with the list; null before the first comparison. */
  screenChecked: number | null;
  /** What those comparisons have shown about the presenter's slide numbers. */
  numbering: Numbering;
  /**
   * The deck that was live when a person chose this item over it. While the presenter still has that deck live,
   * Seeker stays on the person's choice instead of following the presenter back.
   */
  chosenOver: DeckRef | null;
  /** The timekeeper's last request and when it was made, so that the next few words do not each repeat it. */
  trackerAsked: { move: string; at: number } | null;
  /** What comes after this item, once it is over: null before that. `next` is opened when it is named aloud. */
  over: { next: Deck | null; heard: string } | null;
}

/** The deck of somebody who speaks, being followed. */
interface Speaking {
  deck: Deck;
  run: SpeakerRun;
  /** What is on the screen of it, and who put it there. The item followed may be the song before. */
  tracking: TrackingState;
  /** What was last said would be shown, while Seeker only watches: once is enough. */
  would: string | null;
}

/** Stands in for the brain of an item while a guide follows the service: passes on what happens on the screen. */
class GuidedBrain implements Brain {
  readonly id = 'guided';
  readonly keepsPlace = true;
  readonly #guide: Guide;
  readonly #item: Item;

  constructor(guide: Guide, item: Item) {
    this.#guide = guide;
    this.#item = item;
  }

  async start(): Promise<void> {}
  pushAudio(): void {}
  resolve(): void {}
  on(): () => void {
    return () => undefined;
  }

  notifyPosition(currentIndex: number | null, cause: ProposalSource): void {
    if (this.#item.kind !== 'song' || currentIndex === null || cause === 'tracker') return;
    this.#guide.moved(this.#item, currentIndex);
  }

  screenIs(currentIndex: number): void {
    if (this.#item.kind === 'song') this.#guide.screenIs(this.#item.id, currentIndex);
  }

  async stop(): Promise<BrainUsage> {
    return zeroUsage();
  }
}

/** What people read when a part of the service begins. */
const PARTS: Record<ServicePart, string> = {
  offering: 'The offering',
  announcements: 'Announcements: the screen is the speaker\u2019s',
  sermon: 'The sermon: the screen is the preacher\u2019s',
  'after-sermon': 'The sermon is over: Seeker has the screen again',
  communion: 'Communion',
  blessing: 'The blessing',
  end: 'The end of the service',
};

/** Once one of these has begun, the songs before the sermon are over. */
const PAST_THE_SONGS = new Set<ServicePart | null>([
  'announcements',
  'sermon',
  'after-sermon',
  'communion',
  'blessing',
  'end',
]);

/** No part of a service lasts longer: what was saved before that is of another service. */
const LONGEST_PART_MS = 3 * 60 * 60_000;

/**
 * Started with the preacher's slides up, and nothing saved: the sermon is taken to have lasted this long. It ends with a
 * prayer once it has been long enough, and counting from now, a sermon that is nearly over would never get there.
 */
const SERMON_SO_FAR_MS = 10 * 60_000;

/** How long the timekeeper keeps quiet about a slide it has just asked for, when Seeker is changing slides. */
const TRACKER_REPEAT_MS = 1500;

export class Engine {
  readonly log: EventLog;
  readonly #options: EngineOptions;
  readonly #policy: EnginePolicy;
  readonly #clock: Clock;
  #plan: Plan;
  #state: EngineState = 'idle';
  #armed: boolean;
  /** Why the presenter last held a slide back for the people at the desk; null when it is taking slides. */
  #heldBack: string | null = null;
  #following: Following | null = null;
  #usage: BrainUsage | null = null;
  /** Usage of items already finished, so the running total covers the whole service. */
  #spent: BrainUsage = zeroUsage();
  #abort = new AbortController();
  #queue: Promise<unknown> = Promise.resolve();
  #proposals = 0;
  #switching = false;
  #retryAt = 0;
  #retryDelayMs = 5000;
  #startedAt: number | null = null;
  #stoppedAt: number | null = null;
  /** The engine's clock at the start of the sound (frame offset 0); null before any has come. */
  #soundOrigin: number | null = null;
  #loops: Promise<void>[] = [];
  #guide: Guide | null = null;
  #order: RunningOrder | null = null;
  #guideStatus: BrainStatus = 'idle';
  /** What the guide wants, one after another. A person who moves makes a new turn, and the old one's rest is dropped. */
  #guided: Promise<void> = Promise.resolve();
  #guideTurn = 0;
  /** Seeker is changing decks itself: that is no news to the guide. */
  #guiding = false;
  /** The deck that was last seen live, or opened by Seeker, while a guide is followed. */
  #lastDeck: DeckRef | null = null;
  /** Somebody speaks, and their deck was not opened because Seeker only watched. Null once a person opened anything. */
  #notOpened: ServicePart | null = null;
  /** The part of the service it is, while a guide is followed. */
  #part: ServicePart | null = null;
  #speaking: Speaking | null = null;
  /** Seeker took the screen back from whoever speaks, or a person chose something else: their slides are over. */
  #takenBack = false;
  readonly #soundListeners = new Set<(frame: AudioFrame) => void>();
  readonly #counts = { fired: 0, refused: 0, overrides: 0, bySource: {} as Record<string, number> };

  constructor(options: EngineOptions) {
    this.#options = options;
    this.#policy = { ...DEFAULT_ENGINE_POLICY, ...options.policy };
    this.#clock = options.clock ?? systemClock;
    this.#plan = options.plan;
    this.#armed = this.#policy.armed;
    this.log = new EventLog(this.#clock);
  }

  on(listener: SeekerEventListener): () => void {
    return this.log.on(listener);
  }

  /** The room's sound as Seeker takes it in, frame by frame, for somebody who wants to listen along. */
  onSound(listener: (frame: AudioFrame) => void): () => void {
    this.#soundListeners.add(listener);
    return () => this.#soundListeners.delete(listener);
  }

  get state(): EngineState {
    return this.#state;
  }

  get armed(): boolean {
    return this.#armed;
  }

  get plan(): Plan {
    return this.#plan;
  }

  status(): EngineStatus {
    const following = this.#following;
    return {
      state: this.#state,
      armed: this.#armed,
      yielding: following ? isYielding(following.tracking, following.policy, this.#clock.now()) : false,
      plan: {
        id: this.#plan.id,
        title: this.#plan.title,
        items: this.#plan.items.map((item) => ({
          id: item.id,
          title: item.title,
          kind: item.kind,
          cues: item.cues.length,
        })),
      },
      item: following
        ? {
            id: following.item.id,
            title: following.item.title,
            kind: following.item.kind,
            ...(following.deck ? { deck: following.deck } : {}),
          }
        : null,
      currentIndex: following?.tracking.currentIndex ?? null,
      blanked: following?.tracking.blanked ?? false,
      numbering: following?.numbering ?? 'unchecked',
      brain: following?.brainStatus ?? 'idle',
      usage: this.#totalUsage(),
      counts: { ...this.#counts, bySource: { ...this.#counts.bySource } },
      elapsedMs:
        this.#startedAt === null ? 0 : Math.round((this.#stoppedAt ?? this.#clock.now()) - this.#startedAt),
    };
  }

  // -----------------------------------------------------------------------------------------------------
  // Lifecycle
  // -----------------------------------------------------------------------------------------------------

  /** Connect the presenter, begin the first item and start listening. Rejects when any of that fails. */
  async start(): Promise<void> {
    if (this.#state !== 'idle') throw new Error(`Engine.start() in state ${this.#state}`);
    this.#setState('starting');
    this.#startedAt = this.#clock.now();
    try {
      const info = await this.#options.presenter.connect();
      this.log.emit({ type: 'note', text: `Presenter: ${info.description}` });
      await this.#beginGuide();
      const deck = await this.#options.presenter.activeDeck();
      this.#takeUpPart(deck);
      const item = this.#itemFor(deck, true);
      if (deck && this.#guide && !item) this.#deckOpened(deck);
      if (item && this.#canBegin(item, deck)) {
        await this.#begin(item, deck, this.#options.resuming ?? false);
      } else if (this.#policy.followPresenter) {
        // Started before the service: nothing is live yet. The reconcile loop begins when a deck opens.
        this.log.emit({ type: 'note', text: 'Waiting for the presenter to open a deck' });
      } else {
        throw new Error(
          'Nothing to follow: the plan has no item with slides and the presenter is not being followed',
        );
      }
    } catch (error) {
      this.#stoppedAt = this.#clock.now();
      this.#setState('failed', (error as Error).message);
      await this.#guide?.stop().catch(() => undefined);
      await this.#options.presenter.close().catch(() => undefined);
      throw error;
    }
    this.#setState('following');
    this.log.emit({ type: 'engine.armed', armed: this.#armed, by: 'start' });
    this.#loops = [this.#audioLoop(), this.#reconcileLoop(), this.#sessionGuard()];
  }

  /** Stop listening, close the model session and let go of the presenter. Resolves with the usage. */
  async stop(reason = 'stopped'): Promise<BrainUsage> {
    if (this.#state === 'stopped' || this.#state === 'idle') return this.#totalUsage() ?? zeroUsage();
    this.#setState('stopping', reason);
    this.#cancelPlanned(this.#following);
    this.#cancelDue(this.#following);
    this.#endSpeaking();
    this.#abort.abort();
    await this.#options.audio.stop().catch(() => undefined);
    await Promise.allSettled(this.#loops);
    await this.#guided;
    await this.#queue.catch(() => undefined);
    await this.#end(reason);
    const usage = await this.#guide?.stop().catch(() => null);
    if (usage) this.#spent = addUsage(this.#spent, usage);
    await this.#options.presenter.close().catch(() => undefined);
    this.#stoppedAt = this.#clock.now();
    this.#setState('stopped', reason);
    return this.#totalUsage() ?? zeroUsage();
  }

  // -----------------------------------------------------------------------------------------------------
  // Controls: the human's hands
  // -----------------------------------------------------------------------------------------------------

  arm(by = 'operator'): void {
    if (this.#armed) return;
    this.#armed = true;
    this.log.emit({ type: 'engine.armed', armed: true, by });
    const missed = this.#notOpened;
    if (missed && missed === this.#part) this.#inTurn(0, (stale) => this.#openPart(missed, stale));
    // Until now nothing that was asked for came up: from here on the brain has to go by the real screen.
    const following = this.#following;
    const showing = following?.tracking.currentIndex;
    if (following && showing !== null && showing !== undefined) following.brain.screenIs?.(showing);
  }

  disarm(by = 'operator'): void {
    if (!this.#armed) return;
    this.#armed = false;
    this.log.emit({ type: 'engine.armed', armed: false, by });
  }

  /** A person asks for a slide through Seeker. Never held back by the yield or by being disarmed. */
  goTo(
    index: number,
    source: Extract<ProposalSource, 'operator' | 'copilot' | 'script'> = 'operator',
  ): Promise<Decision> {
    return this.#propose({ source, index, reason: 'requested' });
  }

  /**
   * Take the words off the screen until the next slide is shown. A person is never held back; an automatic source is
   * when Seeker is not armed, or a person has just moved.
   */
  blank(source: ProposalSource = 'operator'): Promise<BlankResult> {
    const following = this.#following;
    if (isHuman(source)) {
      this.#dropPlans(following);
      if (this.#speaking) this.#speaking.tracking.overrideAt = this.#clock.now();
    }
    const run = this.#queue.then(() => this.#blank(source, following));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** The next or previous slide of the item, in the order the item lists them. */
  step(
    delta: 1 | -1,
    source: Extract<ProposalSource, 'operator' | 'copilot'> = 'operator',
  ): Promise<Decision> {
    const following = this.#following;
    const order = following ? following.item.cues.map((cue) => cue.index) : [];
    const at = following ? order.indexOf(following.tracking.currentIndex ?? Number.NaN) : -1;
    const target = at < 0 ? (delta > 0 ? order[0] : order[order.length - 1]) : order[at + delta];
    return this.#propose({ source, index: target ?? -1, reason: delta > 0 ? 'next' : 'previous' });
  }

  /**
   * Follow another item of the plan now, because a person says so. When the presenter still has another item's
   * deck live, Seeker stays on the person's choice until the presenter moves: to this item's deck (a slide of it
   * is shown, by Seeker or by hand) or on to a third.
   */
  async selectItem(itemId: string): Promise<void> {
    const item = this.#plan.items.find((candidate) => candidate.id === itemId);
    if (!item) throw new Error(`The plan has no item ${itemId}`);
    if (this.#speaking && !sameDeck(item.deck, this.#speaking.deck.ref)) this.#takeBack();
    await this.#switchTo(item, null, 'selected', true);
  }

  // -----------------------------------------------------------------------------------------------------
  // Items
  // -----------------------------------------------------------------------------------------------------

  /**
   * The item to follow for a live deck: the one the plan ties to that deck, the one with the deck's title, or the
   * deck adopted as an item of its own. At the start (`initial`) an item asked for by name comes first; and when
   * the presenter is not being followed, the first item that already has its slides.
   */
  #itemFor(deck: Deck | null, initial = false): Item | null {
    if (initial && this.#options.startItemId) {
      const wanted = this.#options.startItemId;
      const start = this.#plan.items.find((item) => item.id === wanted);
      if (start) return start;
    }
    if (deck) {
      const inOrder = this.#order?.songs.find((song) => sameDeck(song.deck.ref, deck.ref));
      if (inOrder) return inOrder.item;
      const item = itemForDeck(this.#plan, deck, this.#options);
      if (item) return item;
    }
    // Without the presenter to go by, start on the first item that has its slides. When the presenter is being
    // followed, nothing begins until it opens a deck Seeker knows: listening earlier would cost money and show
    // nothing.
    if (initial && !this.#policy.followPresenter) {
      return this.#plan.items.find((item) => item.cues.length > 0) ?? null;
    }
    return null;
  }

  /** Whether an item can be followed now: it has its slides, or the live deck can supply them. */
  #canBegin(item: Item, deck: Deck | null): boolean {
    if (item.cues.length > 0) return true;
    if (!deck || !this.#options.resolveItem) return false;
    return !item.deck || sameDeck(item.deck, deck.ref);
  }

  async #begin(item: Item, deck: Deck | null, resuming: boolean): Promise<void> {
    let resolved = item;
    if (deck && item.deck && !sameDeck(item.deck, deck.ref)) deck = null; // the live deck is another item's
    if (deck && this.#options.resolveItem && item.cues.length === 0) {
      resolved = this.#options.resolveItem(item, deck);
    }
    // The presenter's own reference to the deck, spelled its way: that is what it is asked about from here on.
    if (deck) resolved = { ...resolved, deck: deck.ref };
    if (resolved.cues.length === 0) throw new Error(`"${resolved.title}" has no slides to follow`);
    // Keep the plan in step with what is actually followed, so the console and the record show real cues.
    const at = this.#plan.items.findIndex((candidate) => candidate.id === resolved.id);
    const items = [...this.#plan.items];
    if (at >= 0) items[at] = resolved;
    else items.push(resolved);
    this.#plan = { ...this.#plan, items };

    const indices = new Set(resolved.cues.map((cue) => cue.index));
    const tracking = initialTrackingState(Math.max(...indices) + 1);
    const live = deck && sameDeck(deck.ref, resolved.deck) ? deck.currentIndex : null;
    if (live !== null && indices.has(live)) tracking.currentIndex = live;

    // Jumps are normal wherever something is sung or read verbatim; a purely paraphrased item is sequential.
    const nonlinear = resolved.kind === 'song' || resolved.cues.some((cue) => cue.match === 'verbatim');
    const policy: TriggerPolicy = {
      yieldMs: this.#policy.yieldMs,
      maxJump: this.#policy.maxJump,
      allowNonlinear: nonlinear,
    };

    const brain: Brain = this.#guide
      ? new GuidedBrain(this.#guide, resolved)
      : this.#options.createBrain(resolved);
    const context: FollowerContext = {
      item: resolved,
      ...(brain.typicalDelayMs === undefined ? {} : { recognizerDelayMs: brain.typicalDelayMs }),
    };
    const follower = this.#options.createFollower?.(context) ?? new TrackerFollower(context);
    if (tracking.currentIndex !== null) follower.moved(tracking.currentIndex, null, this.#clock.now());
    const timing: TimekeeperContext = {
      ...context,
      settings: {
        confidence: this.#policy.trackerConfidence,
        margin: this.#policy.trackerMargin,
        showAhead: this.#policy.advanceAtSlideEnd,
      },
    };
    const timekeeper = this.#options.createTimekeeper?.(timing) ?? new AtSlideEndTimekeeper(timing);
    const following: Following = {
      item: resolved,
      deck: resolved.deck ?? null,
      brain,
      unsubscribe: () => undefined,
      follower,
      timekeeper,
      planned: null,
      due: new Set(),
      tracking,
      policy,
      indices,
      brainStatus: this.#guide ? this.#guideStatus : 'idle',
      screenChecked: null,
      numbering: 'unchecked',
      chosenOver: null,
      trackerAsked: null,
      over: null,
    };
    following.unsubscribe = brain.on((event) => this.#onBrain(following, event));
    this.#following = following;
    this.log.emit({
      type: 'item.start',
      itemId: resolved.id,
      title: resolved.title,
      kind: resolved.kind,
      cues: resolved.cues.length,
      ...(resolved.deck ? { deck: resolved.deck } : {}),
    });
    try {
      if (deck && this.#guide && !this.#guiding) this.#deckOpened(deck, resolved, live);
      const next =
        brain.keepsPlace && !this.#guide && resolved.deck ? await this.#songAfter(resolved.deck) : null;
      await brain.start({
        plan: this.#plan,
        item: resolved,
        currentIndex: tracking.currentIndex,
        resuming,
        ...(next ? { next } : {}),
      });
    } catch (error) {
      following.unsubscribe();
      this.#following = null;
      this.log.emit({
        type: 'item.end',
        itemId: resolved.id,
        reason: `the brain did not start: ${(error as Error).message}`,
      });
      throw error;
    }
  }

  async #end(reason: string): Promise<void> {
    const following = this.#following;
    if (!following) return;
    this.#following = null;
    this.#cancelPlanned(following);
    this.#cancelDue(following);
    const usage = await following.brain.stop().catch(() => null);
    following.unsubscribe();
    if (usage) this.#spent = addUsage(this.#spent, usage);
    this.#usage = null;
    this.log.emit({ type: 'item.end', itemId: following.item.id, reason });
    this.log.emit({ type: 'usage', usage: this.#totalUsage() ?? zeroUsage() });
  }

  /** End the current item and begin another. Audio heard in between is not sent anywhere. */
  async #switchTo(item: Item, deck: Deck | null, reason: string, chosen = false): Promise<void> {
    if (this.#switching) return;
    this.#switching = true;
    try {
      await this.#queue.catch(() => undefined);
      await this.#end(reason);
      const liveDeck = deck ?? (await this.#options.presenter.activeDeck().catch(() => null));
      const matching = liveDeck && item.deck && !sameDeck(liveDeck.ref, item.deck) ? null : liveDeck;
      await this.#begin(item, matching, false);
      if (chosen && liveDeck && !matching && this.#following) this.#following.chosenOver = liveDeck.ref;
    } catch (error) {
      this.log.emit({ type: 'error', where: 'item', message: (error as Error).message });
    } finally {
      this.#switching = false;
    }
  }

  // -----------------------------------------------------------------------------------------------------
  // Brain events
  // -----------------------------------------------------------------------------------------------------

  #onBrain(following: Following | null, event: BrainEvent): void {
    if (following !== this.#following) return; // an item that has ended
    if (following) {
      this.#onItem(following, event);
      return;
    }
    // A guide listens before any item is open.
    if (
      event.type === 'status' ||
      event.type === 'transcript' ||
      event.type === 'error' ||
      event.type === 'wire'
    )
      this.#onItem(null, event);
  }

  #onItem(following: Following, event: BrainEvent): void;
  #onItem(following: null, event: Extract<GuideEvent, BrainEvent>): void;
  #onItem(following: Following | null, event: BrainEvent): void {
    switch (event.type) {
      case 'status': {
        if (following) following.brainStatus = event.status;
        this.log.emit({
          type: 'brain.status',
          status: event.status,
          ...(event.detail ? { detail: event.detail } : {}),
        });
        return;
      }
      case 'transcript': {
        this.log.emit({
          type: 'transcript',
          source: event.source,
          text: event.text,
          final: event.final,
          streamId: event.streamId,
          ...(event.sung ? { sung: event.sung } : {}),
        });
        if (event.source === 'room' && event.final) this.#speaking?.run.hear(event.text);
        if (!following || event.source !== 'room' || !event.final) return;
        this.#listenForNext(following, event.text);
        if (event.text.trim() !== '' && !following.brain.keepsPlace)
          this.#heard(following, event.text, event.sung);
        return;
      }
      case 'place': {
        if (!following) return;
        const label = following.item.cues.find((cue) => cue.index === event.index)?.label ?? '';
        this.log.emit({
          type: 'tracker',
          hypotheses: [
            {
              index: event.index,
              label,
              reason: `word ${event.word + 1}`,
              evidence: round(event.sure),
              prior: 1,
              score: round(event.sure),
            },
          ],
          nearBoundary: false,
          ...(event.inSong ? {} : { offScript: true }),
        });
        return;
      }
      case 'due': {
        if (following && this.#policy.trackerAutofire) void this.#keepDue(following, event);
        return;
      }
      case 'over': {
        if (following) void this.#songOver(following);
        return;
      }
      case 'proposal': {
        void this.#propose({
          source: 'model',
          index: event.index,
          callId: event.callId,
          ...(event.reason ? { reason: event.reason } : {}),
        });
        return;
      }
      case 'usage': {
        this.#usage = event.usage;
        this.log.emit({ type: 'usage', usage: this.#totalUsage() ?? event.usage });
        return;
      }
      case 'error': {
        this.log.emit({
          type: 'brain.error',
          message: event.message,
          fatal: event.fatal,
          ...(event.code ? { code: event.code } : {}),
        });
        return;
      }
      case 'wire': {
        this.log.emit({ type: 'brain.wire', direction: event.direction, event: event.event });
        return;
      }
    }
  }

  /** Sung to its end: go on to the next song, or wait to hear what comes instead. */
  async #songOver(following: Following): Promise<void> {
    const presenter = this.#options.presenter;
    if (!this.#policy.nextSong || !this.#armed || following.over || this.#switching) return;
    if (!following.deck || !presenter.deckAfter) return;
    // A person who has just moved knows better. It is said again in a second.
    if (isYielding(following.tracking, following.policy, this.#clock.now())) return;
    const over = { next: null as Deck | null, heard: '' };
    following.over = over;
    try {
      const next = await presenter.deckAfter(following.deck);
      if (following !== this.#following || !next) return;
      if (this.#songOf(next)) {
        await this.#open(following, next);
        return;
      }
      over.next = next;
      await this.blank('tracker');
      const named =
        nameWords(next).length > 0 ? ' It opens when it is named, or by hand.' : ' Open it by hand.';
      this.log.emit({
        type: 'note',
        text: `"${following.item.title}" is over. Next is "${next.title}", which is no song.${named}`,
      });
    } catch (error) {
      following.over = null;
      this.log.emit({ type: 'error', where: 'next song', message: (error as Error).message });
    }
  }

  /** After a song, before something that is no song: "now we move into a time of offering". */
  #listenForNext(following: Following, text: string): void {
    const over = following.over;
    if (!over?.next || !this.#armed) return;
    // The words come in pieces that may break anywhere.
    over.heard = (over.heard + letters(text)).slice(-200);
    const next = over.next;
    if (!nameWords(next).some((word) => over.heard.includes(word))) return;
    over.next = null;
    void this.#open(following, next).catch((error: Error) =>
      this.log.emit({ type: 'error', where: 'next song', message: error.message }),
    );
  }

  async #songAfter(ref: DeckRef): Promise<Item | null> {
    if (!this.#policy.nextSong) return null;
    const deck = await this.#options.presenter.deckAfter?.(ref).catch(() => null);
    return deck ? this.#songOf(deck) : null;
  }

  #songOf(deck: Deck): Item | null {
    const item = this.#itemFor(deck);
    return item?.kind === 'song' && this.#canBegin(item, deck) ? item : null;
  }

  /**
   * Open what comes next. A song shows no words yet: its empty first slide, or none. Anything else shows its slide, and
   * the song after it is listened for behind it: its first slide comes up when it is sung.
   */
  async #open(following: Following, next: Deck): Promise<void> {
    await this.#queue.catch(() => undefined);
    if (following !== this.#following || !this.#armed) return;
    const show = async (deck: Deck, index: number) => {
      await withTimeout(
        this.#options.presenter.goTo(deck.ref, index),
        this.#policy.presenterTimeoutMs,
        'The presenter did not answer in time',
      );
      deck.currentIndex = index;
    };
    const slides = next.slides.filter((slide) => slide.enabled);
    const first = slides[0];
    let item = this.#songOf(next);
    let deck = next;
    let live: DeckRef | null = following.deck;
    this.log.emit({ type: 'note', text: `"${following.item.title}" is over: opening "${next.title}"` });
    try {
      if (item) {
        if (first && first.text.trim() === '') await show(next, first.index);
        else await this.#blank('tracker', following);
      } else if (first) {
        await show(next, builtUp(slides).index);
        live = next.ref;
        const after = await this.#options.presenter.deckAfter?.(next.ref);
        item = after ? this.#songOf(after) : null;
        if (after && item) deck = after;
      }
    } catch (error) {
      this.#presenterRefused(error as Error);
      following.over = null; // tried again in a second
      return;
    }
    if (!item || following !== this.#following) return;
    await this.#switchTo(item, deck, 'the song is over');
    if (this.#following && sameDeck(this.#following.deck, deck.ref)) this.#following.chosenOver = live;
  }

  /** Words heard in the room: the follower says where that puts us, and the timekeeper what to do about it. */
  #heard(following: Following, text: string, sung?: SoundSpan): void {
    const now = this.#clock.now();
    const origin = this.#soundOrigin;
    const words: HeardWords = {
      text,
      heardAt: now,
      ...(sung && origin !== null
        ? { sung: { startAt: origin + sung.startMs, endAt: origin + sung.endMs } }
        : {}),
    };
    const report = following.follower.hear(words);
    const cue = detectRepeatCue(text);
    if (cue) this.log.emit({ type: 'note', text: `Leader cue heard: "${cue}"` });
    this.log.emit({
      type: 'tracker',
      hypotheses: report.journal.hypotheses.slice(0, 5).map((hypothesis) => ({
        index: hypothesis.index,
        label: hypothesis.label,
        reason: hypothesis.reason,
        evidence: round(hypothesis.evidence),
        prior: hypothesis.prior,
        score: round(hypothesis.score),
      })),
      nearBoundary: report.journal.nearBoundary,
      ...(report.state === 'off_script' ? { offScript: true } : {}),
    });
    if (!this.#policy.trackerAutofire) return;
    const wanted = following.timekeeper.decide(report, now);
    this.#cancelPlanned(following); // the answer takes the place of whatever was planned before
    if (!wanted || report.state === 'off_script') return;
    if (wanted.at > now) void this.#keepTime(following, wanted);
    else this.#switchNow(following, wanted);
  }

  /** Wait for the time of a planned switch, then ask for it, unless it was dropped in the meantime. */
  async #keepTime(following: Following, wanted: PlannedSwitch): Promise<void> {
    const plan = new AbortController();
    following.planned = plan;
    if (!(await this.#timeCame(following, wanted.at, plan.signal))) return;
    following.planned = null;
    this.#switchNow(following, wanted);
  }

  /**
   * A slide, or no words, that a brain which keeps the place itself says is due. Several may be waiting at once, and
   * one that comes up does not drop the rest: the brain counted on it. A person who moves the slide drops them all.
   */
  async #keepDue(following: Following, due: Extract<BrainEvent, { type: 'due' }>): Promise<void> {
    const at = (this.#soundOrigin ?? this.#clock.now()) + due.atMs;
    const plan = new AbortController();
    following.due.add(plan);
    const came = await this.#timeCame(following, at, plan.signal);
    following.due.delete(plan);
    if (!came) return;
    if (due.index === null) {
      await this.blank('tracker');
      return;
    }
    const decision = await this.#propose({
      source: 'tracker',
      index: due.index,
      confidence: round(due.sure),
      reason: due.reason,
      label: following.item.cues.find((cue) => cue.index === due.index)?.label ?? '',
    });
    // While Seeker only watches, the brain goes on as if its slides came up: that is what is being watched.
    if (decision.fired || decision.reason === 'disarmed' || following !== this.#following) return;
    if (decision.currentIndex !== null) following.brain.screenIs?.(decision.currentIndex);
    else this.#guide?.screenIs(null, 0);
  }

  /** Wait until `at` and until the screen is settled. False when the plan was dropped in the meantime. */
  async #timeCame(following: Following, at: number, signal: AbortSignal): Promise<boolean> {
    try {
      await this.#clock.sleep(at - this.#clock.now(), signal);
    } catch {
      return false;
    }
    // The plan was made for the slide that was up at the time. A person may have moved on since, at the desk,
    // without the regular look at the screen having noticed: look now rather than take the screen from them.
    if (following.deck) {
      const observed = await this.#options.presenter.currentIndex(following.deck).catch(() => null);
      if (signal.aborted) return false;
      this.#noticed(following, observed);
    }
    // And let whatever was asked for first be settled: a change of slide among it drops this plan.
    for (let settled: unknown = null; settled !== this.#queue && !signal.aborted; ) {
      settled = this.#queue;
      await settled;
    }
    return !signal.aborted;
  }

  #cancelPlanned(following: Following | null): void {
    following?.planned?.abort();
    if (following) following.planned = null;
  }

  #cancelDue(following: Following | null): void {
    for (const plan of following?.due ?? []) plan.abort();
  }

  /** A person took the screen: nothing that was to come up before that comes up any more. */
  #dropPlans(following: Following | null): void {
    this.#cancelPlanned(following);
    this.#cancelDue(following);
    this.#guideTurn += 1;
  }

  /** Ask the arbiter for the switch the timekeeper wants. */
  #switchNow(following: Following, wanted: PlannedSwitch): void {
    // Words arrive one at a time, and each of the next few makes the same case again. Said once is enough:
    // for a moment while Seeker is changing slides (a refusal may lapse), and until the slide on screen
    // changes while it is only watching.
    const move = `${following.tracking.currentIndex}>${wanted.index}`;
    const now = this.#clock.now();
    const asked = following.trackerAsked;
    if (asked && asked.move === move && (!this.#armed || now - asked.at < TRACKER_REPEAT_MS)) return;
    following.trackerAsked = { move, at: now };
    void this.#propose({
      source: 'tracker',
      index: wanted.index,
      confidence: round(wanted.confidence),
      margin: round(wanted.margin),
      reason: wanted.reason,
      label: wanted.label,
    });
  }

  /** The slide on screen changed: tell everyone who keeps a place, and drop what was planned for the old one. */
  #moved(following: Following, index: number, by: ProposalSource): void {
    this.#cancelPlanned(following);
    if (isHuman(by)) this.#dropPlans(following);
    const now = this.#clock.now();
    following.follower.moved(index, by, now);
    following.timekeeper.moved?.(index, by, now);
    following.brain.notifyPosition(index, by);
    if (this.#guide && by !== 'tracker' && following.item.kind === 'song') this.#songOpened(following.item);
  }

  // -----------------------------------------------------------------------------------------------------
  // The guide: the whole service
  // -----------------------------------------------------------------------------------------------------

  async #beginGuide(): Promise<void> {
    const { createGuide, presenter } = this.#options;
    if (!createGuide) return;
    const decks = (await presenter.runningOrder?.()) ?? [];
    const order = runningOrder(decks, (deck) => itemForDeck(this.#plan, deck, this.#options, true));
    if (order.songs.length === 0) {
      const why = presenter.runningOrder
        ? 'the running order has no songs Seeker can follow'
        : 'this presenter does not give Seeker its running order';
      this.log.emit({
        type: 'error',
        where: 'whole service',
        message: `Seeker goes from song to song only, and people open every item: ${why}`,
      });
      return;
    }
    const { beforeSermon, announcements, special, late } = order;
    this.log.emit({ type: 'note', text: `Following the whole service. ${describeOrder(order)}` });
    for (const text of order.notes) this.log.emit({ type: 'note', text });
    const guide = createGuide();
    guide.on((event) => this.#onGuide(event));
    await guide.start({
      songs: order.songs.map(({ item }) => item),
      beforeSermon,
      announcements,
      special,
      late,
      communion: order.parts.has('communion') || (this.#options.communion ?? false),
    });
    this.#guide = guide;
    this.#order = order;
    // Not waited for: the songs come first.
    void this.#options.speaker
      ?.prepare(order.parts, (text) => this.log.emit({ type: 'note', text }), this.#abort.signal)
      .catch((error: Error) =>
        this.log.emit({ type: 'error', where: 'speaker slides', message: error.message }),
      );
  }

  #partOf(deck: Deck): ServicePart | undefined {
    return [...(this.#order?.parts ?? [])].find(([, theirs]) => sameDeck(theirs.ref, deck.ref))?.[0];
  }

  /** After a crash: the guide has to know what part it was, and since when, or it waits for the sermon to begin. */
  #takeUpPart(live: Deck | null): void {
    const saved = this.#options.part;
    if (!this.#guide || !this.#order) return;
    const now = this.#clock.wall().getTime();
    const ago = saved ? now - Date.parse(saved.at) : Number.NaN;
    if (!saved || !(ago >= 0 && ago < LONGEST_PART_MS)) {
      if (!live || this.#partOf(live) !== 'sermon') return;
      this.#lastDeck = live.ref;
      this.#guide.opened('sermon', -SERMON_SO_FAR_MS);
      this.#partIs('sermon', new Date(now - SERMON_SO_FAR_MS).toISOString());
      return;
    }
    this.#part = saved.part;
    this.#guide.opened(saved.part, -ago);
    this.log.emit({
      type: 'note',
      text: `Going on where the service was. ${PARTS[saved.part]}`,
    });
    // A song from before the sermon may still be open behind it. Nobody has just gone back to that.
    const { songs, beforeSermon } = this.#order;
    const open = songs.findIndex(({ deck }) => sameDeck(deck.ref, live?.ref));
    if (open >= 0 && open < beforeSermon && PAST_THE_SONGS.has(saved.part)) this.#lastDeck = live!.ref;
  }

  #partIs(part: ServicePart | null, since?: string): void {
    if (part === this.#part) return;
    this.#part = part;
    this.#endSpeaking();
    this.#takenBack = false;
    this.log.emit({ type: 'service.part', part, ...(since ? { since } : {}) });
  }

  /** A person opened a song. It says whether the sermon is still to come. */
  #songOpened(item: Item): void {
    const order = this.#order;
    const at = order?.songs.findIndex((song) => song.item.id === item.id) ?? -1;
    if (!order || at < 0) return;
    if (at < order.beforeSermon) this.#partIs(null);
    else if (this.#part !== 'communion') this.#partIs('after-sermon');
  }

  #onGuide(event: GuideEvent): void {
    switch (event.type) {
      case 'place':
        if (this.#following?.item.id === event.itemId) this.#onBrain(this.#following, event);
        return;
      case 'due':
        if (this.#policy.trackerAutofire)
          this.#inTurn(event.atMs, (stale) => this.#guidedSlide(event, stale));
        return;
      case 'part':
        this.log.emit({ type: 'note', text: PARTS[event.part] });
        this.#partIs(event.part);
        this.#inTurn(event.atMs, (stale) => this.#openPart(event.part, stale));
        return;
      case 'status':
        this.#guideStatus = event.status;
        this.#onBrain(this.#following, event);
        return;
      default:
        this.#onBrain(this.#following, event);
    }
  }

  /** Do what the guide wants at its time, after what it wanted before; not when a person moved in the meantime. */
  #inTurn(atMs: number, act: (stale: () => boolean) => Promise<void>): void {
    const turn = this.#guideTurn;
    const stale = () => turn !== this.#guideTurn || this.#abort.signal.aborted;
    const at = (this.#soundOrigin ?? this.#clock.now()) + atMs;
    this.#guided = this.#guided.then(async () => {
      try {
        if (at > this.#clock.now()) await this.#clock.sleep(at - this.#clock.now(), this.#abort.signal);
        if (!stale()) await act(stale);
      } catch (error) {
        if (!this.#abort.signal.aborted)
          this.log.emit({ type: 'error', where: 'whole service', message: (error as Error).message });
      }
    });
  }

  async #guidedSlide(due: Extract<GuideEvent, { type: 'due' }>, stale: () => boolean): Promise<void> {
    if (this.#following?.item.id !== due.itemId) {
      if (due.index === null || !(await this.#openSong(due.itemId, stale))) return;
    }
    const following = this.#following;
    if (following?.item.id === due.itemId && !stale()) await this.#keepDue(following, due);
  }

  /** Go on to a song whose deck is not open yet. Its slide follows. False when that is not for Seeker to do now. */
  async #openSong(itemId: string, stale: () => boolean): Promise<boolean> {
    const song = this.#order?.songs.find(({ item }) => item.id === itemId);
    // While Seeker only watches, a person opens the songs, and the guide goes on as if it had been obeyed.
    if (!song || !this.#armed) return false;
    const before = this.#following;
    const live = await this.#options.presenter.activeDeck();
    if (stale()) return false;
    const theirs = live !== null && !sameDeck(live.ref, before?.deck) && !sameDeck(live.ref, this.#lastDeck);
    if (theirs || this.#switching || this.#yieldsNow()) {
      this.#guide?.screenIs(null, 0);
      return false;
    }
    this.#takeBack();
    this.log.emit({ type: 'note', text: `Next is "${song.item.title}"` });
    this.#guiding = true;
    try {
      await this.#switchTo(song.item, { ...song.deck, currentIndex: null }, 'the next song');
    } finally {
      this.#guiding = false;
    }
    if (this.#following?.item.id !== itemId) return false;
    if (live && !sameDeck(live.ref, song.deck.ref)) this.#following.chosenOver = live.ref;
    this.#lastDeck = song.deck.ref;
    return true;
  }

  /** Put up what belongs to a part of the service, and leave it to whoever speaks. Without a deck, no words. */
  async #openPart(part: ServicePart, stale: () => boolean): Promise<void> {
    if (part === 'after-sermon') return; // the preacher's last slide stays until there is something to show
    const presenter = this.#options.presenter;
    const deck = this.#order?.parts.get(part);
    const slides = deck?.slides.filter((slide) => slide.enabled) ?? [];
    this.#notOpened = null;
    if (!this.#armed) {
      if (part === 'sermon' || part === 'announcements') this.#notOpened = part;
      return;
    }
    // A person who just moved may be opening it at this very moment.
    while (this.#yieldsNow()) await this.#clock.sleep(this.#policy.reconcileMs, this.#abort.signal);
    // The last slide of whoever spoke before may be on its way.
    if (this.#options.speaker) await this.#queue;
    if (stale() || !this.#armed) return;
    const following = this.#following;
    const live = await presenter.activeDeck();
    if (stale() || (deck && live && sameDeck(live.ref, deck.ref))) return;
    if (!deck || slides.length === 0) {
      const words = following?.deck && live && sameDeck(live.ref, following.deck);
      if (words && part !== 'end') await this.blank('tracker');
      return;
    }
    // Whoever speaks builds up their own slides.
    const first = part === 'sermon' || part === 'announcements' ? slides[0]! : builtUp(slides);
    try {
      await withTimeout(
        presenter.goTo(deck.ref, first.index),
        this.#policy.presenterTimeoutMs,
        'The presenter did not answer in time',
      );
    } catch (error) {
      this.#presenterRefused(error as Error);
      return;
    }
    this.#presenterTook();
    this.#lastDeck = deck.ref;
    if (following) following.chosenOver = deck.ref;
    this.log.emit({ type: 'note', text: `Opened "${deck.title}"` });
    this.#takenBack = false;
  }

  #yieldsNow(): boolean {
    const following = this.#following;
    return following !== null && isYielding(following.tracking, following.policy, this.#clock.now());
  }

  /** A person opened a deck: the guide goes on from there. */
  #deckOpened(deck: Deck, item: Item | null = null, index: number | null = null): void {
    if (!this.#guide || sameDeck(deck.ref, this.#lastDeck)) return;
    this.#lastDeck = deck.ref;
    this.#notOpened = null;
    this.#guideTurn += 1;
    this.#takenBack = false;
    const part = this.#partOf(deck);
    if (part) {
      this.#guide.opened(part);
      this.#partIs(part);
    } else if (item?.kind === 'song' && index !== null) {
      this.#guide.moved(item, index);
      this.#songOpened(item);
    }
  }

  // -----------------------------------------------------------------------------------------------------
  // The speaker: slides of the part that is somebody else's
  // -----------------------------------------------------------------------------------------------------

  /**
   * Look at the slides of whoever speaks: begin to follow them once their deck is up, and notice a person who moves
   * them. In the queue, so that a slide which is on its way is not taken for a person's.
   */
  #lookAtSpeaker(): Promise<void> {
    const { speaker } = this.#options;
    const part = this.#part;
    const deck = part && speaker?.follows(part) ? this.#order?.parts.get(part) : undefined;
    if (!speaker || !part || !deck || this.#takenBack) return Promise.resolve();
    const over = () => this.#part !== part || this.#takenBack || this.#abort.signal.aborted;
    const run = this.#queue.then(async () => {
      if (over()) return;
      const index = await this.#options.presenter.currentIndex(deck.ref);
      if (over()) return;
      if (this.#speaking) {
        this.#sawSpeaker(this.#speaking, index);
        return;
      }
      if (index === null) return;
      const live = await this.#options.presenter.activeDeck();
      if (over() || !live || live.currentIndex === null || !sameDeck(live.ref, deck.ref)) return;
      this.#beginSpeaking(speaker, part, live, live.currentIndex);
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  #beginSpeaking(
    speaker: Pick<SpeakerFollower, 'begin'>,
    part: ServicePart,
    deck: Deck,
    index: number,
  ): void {
    const tracking = initialTrackingState(Math.max(...deck.slides.map((slide) => slide.index)) + 1);
    tracking.currentIndex = index;
    this.log.emit({
      type: 'note',
      text: `Following the slides of "${deck.title}" by what is said. A person who moves one goes first`,
    });
    const sermon = part === 'announcements' ? this.#order?.parts.get('sermon') : undefined;
    const run = speaker.begin(part, {
      deck,
      ...(sermon && !sameDeck(sermon.ref, deck.ref)
        ? {
            sermon: {
              deck: sermon,
              begins: (stale) => this.#sermonBegins(run, stale),
              listening: (on) => this.#guide?.leaveSermon(on),
            },
          }
        : {}),
      clock: this.#clock,
      yielding: () => isYielding(tracking, this.#speakerPolicy(), this.#clock.now()),
      show: (wanted, stale) => this.#showForSpeaker(run, wanted, stale),
      answered: (report) => {
        this.#spent = addUsage(this.#spent, { ...zeroUsage(), estimatedCostUsd: report.costUsd });
        this.log.emit({ type: 'speaker.answer', ...report });
      },
      note: (text) => this.log.emit({ type: 'note', text }),
      fault: (message) => this.log.emit({ type: 'error', where: 'speaker slides', message }),
    });
    this.#speaking = { deck, run, tracking, would: null };
  }

  /** A talk may go anywhere in its deck; how much it takes to get there is for its follower to judge. */
  #speakerPolicy(): TriggerPolicy {
    return { yieldMs: this.#policy.yieldMs, maxJump: null, allowNonlinear: true };
  }

  /** Take in what is really up of the speaker's deck. False when a person has just moved, or it is not up at all. */
  #sawSpeaker(speaking: Speaking, index: number | null): boolean {
    const { tracking, run } = speaking;
    if (index === null) {
      run.screen(null, false);
      return false;
    }
    const now = this.#clock.now();
    if (observe(tracking, index, now).kind === 'unchanged') {
      run.screen(tracking.currentIndex, false);
      return true;
    }
    // Slides Seeker puts up are taken note of before the next look: whatever else is new is a person's, also when
    // they go back to one that Seeker once showed.
    tracking.overrideAt = now;
    run.screen(index, true);
    this.log.emit({ type: 'note', text: `A person moved to slide ${index + 1} of "${speaking.deck.title}"` });
    return false;
  }

  /** Put up a slide for whoever speaks, after everything that was asked for before. */
  #showForSpeaker(run: SpeakerRun, index: number, stale: () => boolean): Promise<void> {
    const shown = this.#queue.then(async () => {
      const speaking = this.#speaking;
      const over = () => stale() || speaking !== this.#speaking || this.#state !== 'following';
      if (!speaking || speaking.run !== run || over()) return;
      const { deck, tracking } = speaking;
      const { presenter } = this.#options;
      // A person may have moved since the last regular look.
      const observed = await presenter.currentIndex(deck.ref);
      if (over() || !this.#sawSpeaker(speaking, observed)) return;
      const verdict = evaluateTrigger(tracking, index, this.#speakerPolicy(), this.#clock.now());
      if (!verdict.allow) return;
      const slide = `slide ${index + 1} of "${deck.title}"`;
      if (!this.#armed) {
        const move = `${tracking.currentIndex}>${index}`;
        if (speaking.would === move) return;
        speaking.would = move;
        this.log.emit({ type: 'note', text: `Not armed: ${slide} would be shown for what is said` });
        return;
      }
      try {
        await withTimeout(
          presenter.goTo(deck.ref, index),
          this.#policy.presenterTimeoutMs,
          'The presenter did not answer in time',
        );
      } catch (error) {
        this.#presenterRefused(error as Error);
        return;
      }
      this.#presenterTook();
      recordCommand(tracking, index, this.#clock.now());
      // When a person opened the deck, it is the item that is followed as well.
      const following = this.#following;
      if (following && sameDeck(following.deck, deck.ref)) {
        recordCommand(following.tracking, index, this.#clock.now());
        this.#moved(following, index, 'model');
      }
      this.#counts.fired += 1;
      this.#counts.bySource['speaker'] = (this.#counts.bySource['speaker'] ?? 0) + 1;
      this.log.emit({ type: 'note', text: `Showed ${slide} for what is said` });
      run.screen(index, false);
    });
    this.#queue = shown.catch(() => undefined);
    return shown.catch((error: Error) => {
      this.log.emit({ type: 'error', where: 'speaker slides', message: error.message });
    });
  }

  /** The follower of the announcements heard the sermon begin: the guide is told, and its deck opened. */
  async #sermonBegins(run: SpeakerRun, stale: () => boolean): Promise<void> {
    const heard = this.#queue.then(async () => {
      const speaking = this.#speaking;
      const over = () => stale() || speaking !== this.#speaking || this.#state !== 'following';
      if (!speaking || speaking.run !== run || over()) return;
      const observed = await this.#options.presenter.currentIndex(speaking.deck.ref);
      // A person who has just moved goes first.
      if (over() || !this.#sawSpeaker(speaking, observed)) return;
      if (isYielding(speaking.tracking, this.#speakerPolicy(), this.#clock.now())) return;
      this.log.emit({ type: 'note', text: `The announcements are over, by what is said. ${PARTS.sermon}` });
      this.#guide?.opened('sermon');
      this.#partIs('sermon');
      this.#inTurn(0, (moved) => this.#openPart('sermon', moved));
    });
    this.#queue = heard.catch(() => undefined);
    await heard.catch((error: Error) => {
      this.log.emit({ type: 'error', where: 'speaker slides', message: error.message });
    });
  }

  /** The screen is no longer theirs, though the part of the service may be the same. */
  #takeBack(): void {
    this.#endSpeaking();
    this.#takenBack = true;
  }

  /** Nothing the follower still has to say is listened to. */
  #endSpeaking(): void {
    this.#speaking?.run.stop();
    this.#speaking = null;
  }

  // -----------------------------------------------------------------------------------------------------
  // The arbiter
  // -----------------------------------------------------------------------------------------------------

  /** Judge one request for a slide and, if it stands, carry it out. Requests are handled one at a time. */
  #propose(request: Omit<Proposal, 'id' | 'itemId' | 'at'>): Promise<Decision> {
    const following = this.#following;
    this.#proposals += 1;
    const proposal: Proposal = {
      ...request,
      id: `p${this.#proposals}`,
      itemId: following?.item.id ?? '',
      at: this.log.now(),
    };
    // A person has asked for a slide: nothing planned before that may still come up, whatever becomes of it.
    if (isHuman(request.source)) this.#dropPlans(following);
    const run = this.#queue.then(() => this.#decide(proposal, following));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #decide(proposal: Proposal, following: Following | null): Promise<Decision> {
    this.log.emit({ type: 'proposal', proposal });
    const byHuman = isHuman(proposal.source);
    const refuse = (reason: DecisionReason, current: number | null): Decision => {
      const decision: Decision = { proposal, allow: false, reason, fired: false, currentIndex: current };
      return this.#record(decision, following);
    };

    if (!following || following !== this.#following || this.#state !== 'following') {
      return refuse('stale_item', this.#following?.tracking.currentIndex ?? null);
    }
    const { tracking } = following;
    if (!following.indices.has(proposal.index)) return refuse('out_of_range', tracking.currentIndex);
    const verdict = evaluateTrigger(tracking, proposal.index, following.policy, this.#clock.now(), byHuman);
    if (!verdict.allow) return refuse(verdict.reason, tracking.currentIndex);
    // The model names a slide after its words, not as they begin: in every real session so far its number came
    // when the slide had been sung to the end. By then Seeker has usually moved on, and the number would send the
    // screen back. So a number for the slide the screen has just left, whose closing words are the last ones
    // heard, is the model catching up, not a request.
    if (
      proposal.source === 'model' &&
      tracking.leftIndex === proposal.index &&
      following.follower.justSung(proposal.index)
    ) {
      return refuse('already_sung', tracking.currentIndex);
    }
    if (!this.#armed && !byHuman) {
      // Shadow mode: the proposal passed every guard and would have fired.
      return this.#record(
        { proposal, allow: false, reason: 'disarmed', fired: false, currentIndex: tracking.currentIndex },
        following,
      );
    }
    if (!following.deck) return refuse('presenter_error', tracking.currentIndex);

    const started = this.#clock.now();
    try {
      await withTimeout(
        this.#options.presenter.goTo(following.deck, proposal.index),
        this.#policy.presenterTimeoutMs,
        'The presenter did not answer in time',
      );
    } catch (error) {
      return refuse(this.#presenterRefused(error as Error), tracking.currentIndex);
    }
    this.#presenterTook();
    recordCommand(tracking, proposal.index, this.#clock.now(), byHuman);
    this.#moved(following, proposal.index, proposal.source);
    return this.#record(
      {
        proposal,
        allow: true,
        reason: 'ok',
        fired: true,
        currentIndex: proposal.index,
        latencyMs: Math.round(this.#clock.now() - started),
      },
      following,
    );
  }

  async #blank(source: ProposalSource, following: Following | null): Promise<BlankResult> {
    const byHuman = isHuman(source);
    const done = (reason: BlankResult['reason'], fired = false): BlankResult => {
      const currentIndex = this.#following?.tracking.currentIndex ?? null;
      const result: BlankResult = { source, fired, reason, currentIndex };
      this.log.emit({ type: 'blank', result });
      return result;
    };
    if (!following || following !== this.#following || this.#state !== 'following') return done('stale_item');
    const { tracking } = following;
    const presenter = this.#options.presenter;
    if (!presenter.blank) return done('unsupported');
    if (!byHuman && isYielding(tracking, following.policy, this.#clock.now()))
      return done('operator_override');
    if (tracking.blanked) return done('noop_already_current');
    if (!this.#armed && !byHuman) return done('disarmed');
    if (!following.deck) return done('presenter_error');
    try {
      await withTimeout(
        presenter.blank(following.deck),
        this.#policy.presenterTimeoutMs,
        'The presenter did not answer in time',
      );
    } catch (error) {
      const refused = this.#presenterRefused(error as Error);
      return done(refused);
    }
    this.#presenterTook();
    recordBlank(tracking, this.#clock.now(), byHuman);
    return done('ok', true);
  }

  /** The presenter did not do what was asked: say why, and tell people being in charge from a fault. */
  #presenterRefused(error: Error): 'desk_in_charge' | 'presenter_error' {
    const { message } = error;
    if (error instanceof DeskInChargeError) {
      // Not a fault: the presenter held back because people are driving the screens. Say why once, not for
      // every slide that is held back for the same reason.
      if (this.#heldBack !== message) this.log.emit({ type: 'note', text: message });
      this.#heldBack = message;
      return 'desk_in_charge';
    }
    this.log.emit({ type: 'error', where: 'presenter', message });
    return 'presenter_error';
  }

  #presenterTook(): void {
    if (this.#heldBack === null) return;
    this.#heldBack = null;
    this.log.emit({ type: 'note', text: 'The presenter is taking slides from Seeker again' });
  }

  #record(decision: Decision, following: Following | null): Decision {
    if (decision.fired) {
      this.#counts.fired += 1;
      const source = decision.proposal.source;
      this.#counts.bySource[source] = (this.#counts.bySource[source] ?? 0) + 1;
    } else {
      this.#counts.refused += 1;
    }
    this.log.emit({ type: 'decision', decision });
    if (decision.proposal.callId && following) following.brain.resolve(decision.proposal.callId, decision);
    return decision;
  }

  // -----------------------------------------------------------------------------------------------------
  // Loops
  // -----------------------------------------------------------------------------------------------------

  async #audioLoop(): Promise<void> {
    let sinceLevel = 0;
    let peak = 0;
    let sumSquares = 0;
    let samples = 0;
    let first: number | null = null;
    try {
      for await (const frame of this.#options.audio.frames()) {
        if (this.#abort.signal.aborted) break;
        // A frame is handed over once it is over. Kept up with each one, so that a slow or stalled input does
        // not leave the two clocks apart.
        first ??= frame.offsetMs;
        this.#soundOrigin = this.#clock.now() - AUDIO_FRAME_MS - (frame.offsetMs - first);
        this.#following?.brain.pushAudio(frame);
        this.#guide?.pushAudio(frame);
        for (const listener of [...this.#soundListeners]) listener(frame);
        ({ peak, sumSquares, samples } = accumulate(frame, peak, sumSquares, samples));
        sinceLevel += 1;
        if (sinceLevel >= 10) {
          this.log.emit({
            type: 'audio.level',
            rms: round(Math.sqrt(sumSquares / Math.max(1, samples)) / 32768),
            peak: round(peak / 32768),
          });
          sinceLevel = 0;
          peak = 0;
          sumSquares = 0;
          samples = 0;
        }
      }
    } catch (error) {
      if (!this.#abort.signal.aborted) {
        this.log.emit({ type: 'error', where: 'audio', message: (error as Error).message });
      }
    }
    if (!this.#abort.signal.aborted) {
      // The source ran out: a file reached its end, or a device went away.
      this.log.emit({ type: 'note', text: `Audio ended: ${this.#options.audio.describe()}` });
      void this.stop('audio ended');
    }
  }

  /** Read the slide that is really on screen; notice the human and the change of deck. */
  async #reconcileLoop(): Promise<void> {
    const signal = this.#abort.signal;
    while (!signal.aborted) {
      try {
        await this.#clock.sleep(this.#policy.reconcileMs, signal);
      } catch {
        return;
      }
      const following = this.#following;
      if (this.#switching) continue;
      try {
        if (following) await this.#reconcile(following);
        else if (this.#policy.followPresenter) await this.#lookForDeck();
        if (this.#options.speaker) await this.#lookAtSpeaker();
      } catch (error) {
        this.log.emit({ type: 'error', where: 'reconcile', message: (error as Error).message });
      }
    }
  }

  /** Nothing is being followed: begin as soon as the presenter has a deck Seeker can follow. */
  async #lookForDeck(): Promise<void> {
    // After a failed attempt (the model session would not open), wait before trying again: every attempt is a
    // request against the API's quota.
    if (this.#clock.now() < this.#retryAt) return;
    const deck = await this.#options.presenter.activeDeck();
    if (!deck || this.#following || this.#switching) return;
    const item = this.#itemFor(deck);
    if (!item) this.#deckOpened(deck);
    if (!item || !this.#canBegin(item, deck)) return;
    this.log.emit({ type: 'note', text: `The presenter opened "${deck.title}"` });
    await this.#switchTo(item, deck, 'a deck went live');
    if (this.#following) {
      this.#retryDelayMs = 5000;
    } else {
      this.#retryAt = this.#clock.now() + this.#retryDelayMs;
      this.#retryDelayMs = Math.min(60_000, this.#retryDelayMs * 2);
    }
  }

  async #reconcile(following: Following): Promise<void> {
    const presenter = this.#options.presenter;
    const observed = following.deck ? await presenter.currentIndex(following.deck) : null;
    if (following !== this.#following) return;
    if (observed !== null) following.chosenOver = null; // the presenter has come to this item's deck
    if (observed === null && this.#policy.followPresenter) {
      // Unknown slide: either nothing was clicked yet, or another deck went live.
      const deck = await presenter.activeDeck();
      if (following !== this.#following) return;
      if (deck && !sameDeck(deck.ref, following.deck)) {
        // A person chose this item while that deck was live; it is not news until the presenter moves.
        if (sameDeck(deck.ref, following.chosenOver)) return;
        const next = this.#itemFor(deck);
        if (!next) this.#deckOpened(deck);
        if (next) {
          this.log.emit({ type: 'note', text: `The presenter opened "${deck.title}"` });
          void this.#switchTo(next, deck, 'the presenter moved to another deck');
        }
      }
      return;
    }
    this.#noticed(following, observed);
    if (observed !== null && observed !== following.screenChecked)
      await this.#checkScreen(following, observed);
  }

  /** Take in a reading of the slide that is really on screen. One that Seeker did not ask for is a person's. */
  #noticed(following: Following, observed: number | null): void {
    const seen = observe(following.tracking, observed, this.#clock.now());
    if (seen.kind === 'unchanged') return;
    this.log.emit({
      type: 'presenter.observed',
      index: observed,
      ...(following.deck ? { deck: following.deck } : {}),
    });
    if (seen.kind === 'override') {
      this.#counts.overrides += 1;
      this.#moved(following, seen.to, 'operator');
      this.log.emit({
        type: 'operator.override',
        from: seen.from,
        to: seen.to,
        yieldMs: following.policy.yieldMs,
      });
    } else if (following.follower.shown !== seen.index) {
      this.#cancelPlanned(following);
      following.follower.moved(seen.index, null, this.#clock.now());
      following.brain.screenIs?.(seen.index);
    }
  }

  /**
   * Compare the words on screen with the slide the presenter reports, once for each slide that comes up, whoever
   * put it there. A presenter whose numbers do not mean what its list of slides suggests would otherwise have
   * Seeker showing wrong slides while every number agreed. Watching a person run the service is enough to find
   * out, before Seeker has changed a single slide.
   */
  async #checkScreen(following: Following, index: number): Promise<void> {
    const presenter = this.#options.presenter;
    const deck = following.deck;
    if (!presenter.screenText || !deck) return;
    following.screenChecked = index;
    const read = async (): Promise<ScreenVerdict> => {
      const words = await presenter.screenText?.().catch(() => null);
      return checkScreen(following.item.cues, index, words ?? '');
    };
    let result = await read();
    if (following !== this.#following) return;
    if (result.verdict === 'mismatch') {
      // Ask again before believing it: the slide may have changed between the two questions.
      const still = await presenter.currentIndex(deck).catch(() => null);
      if (following !== this.#following) return;
      if (still !== index) {
        following.screenChecked = null;
        return;
      }
      result = await read();
      if (following !== this.#following) return;
    }
    this.log.emit({
      type: 'presenter.check',
      index,
      verdict: result.verdict,
      ...(result.verdict === 'mismatch' ? { shows: result.shows } : {}),
    });
    if (result.verdict === 'match' && following.numbering === 'unchecked') following.numbering = 'ok';
    if (result.verdict !== 'mismatch') return;

    const first = following.numbering !== 'mismatch';
    following.numbering = 'mismatch';
    const stopping = this.#armed;
    if (first || stopping) {
      this.log.emit({
        type: 'error',
        where: 'presenter',
        message:
          `The presenter reports slide ${index + 1} of "${following.item.title}", but the words on screen are ` +
          `slide ${result.shows + 1}'s. Its slide numbers do not match the list of slides it gave (an ` +
          'arrangement or a hidden slide can do this), so slides asked for by number would be the wrong ones.' +
          (stopping ? ' Seeker has stopped changing slides.' : ''),
      });
    }
    if (stopping) this.disarm('safety');
  }

  async #sessionGuard(): Promise<void> {
    try {
      await this.#clock.sleep(this.#policy.maxSessionMs, this.#abort.signal);
    } catch {
      return;
    }
    this.log.emit({
      type: 'note',
      text: `Stopping: the session reached its ${Math.round(this.#policy.maxSessionMs / 60_000)} minute limit`,
    });
    void this.stop('session limit reached');
  }

  // -----------------------------------------------------------------------------------------------------

  #totalUsage(): BrainUsage | null {
    if (!this.#usage && this.#spent.audioSeconds === 0 && this.#spent.estimatedCostUsd === 0)
      return this.#usage;
    return addUsage(this.#spent, this.#usage ?? zeroUsage());
  }

  #setState(state: EngineState, detail?: string): void {
    if (this.#state === state) return;
    this.#state = state;
    this.log.emit({ type: 'engine.state', state, ...(detail ? { detail } : {}) });
  }
}

/** Events of one kind out of a list, typed. A convenience for tests and tools that read journals. */
export function eventsOf<T extends SeekerEvent['type']>(
  events: readonly SeekerEvent[],
  type: T,
): Extract<SeekerEvent, { type: T }>[] {
  return events.filter((event): event is Extract<SeekerEvent, { type: T }> => event.type === type);
}

/** Whether a person asked: at the desk, in the console, or through the copilot. */
function isHuman(source: ProposalSource): boolean {
  return source === 'operator' || source === 'copilot' || source === 'script';
}

function zeroUsage(): BrainUsage {
  return {
    audioSeconds: 0,
    audioVideoSeconds: 0,
    thinkingInputTokens: 0,
    thinkingOutputTokens: 0,
    estimatedCostUsd: 0,
  };
}

function addUsage(a: BrainUsage, b: BrainUsage): BrainUsage {
  return {
    audioSeconds: a.audioSeconds + b.audioSeconds,
    audioVideoSeconds: a.audioVideoSeconds + b.audioVideoSeconds,
    thinkingInputTokens: a.thinkingInputTokens + b.thinkingInputTokens,
    thinkingOutputTokens: a.thinkingOutputTokens + b.thinkingOutputTokens,
    estimatedCostUsd: a.estimatedCostUsd + b.estimatedCostUsd,
  };
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function accumulate(
  frame: AudioFrame,
  peak: number,
  sumSquares: number,
  samples: number,
): { peak: number; sumSquares: number; samples: number } {
  const { pcm } = frame;
  for (let offset = 0; offset + 1 < pcm.length; offset += 2) {
    const sample = pcm.readInt16LE(offset);
    const magnitude = Math.abs(sample);
    if (magnitude > peak) peak = magnitude;
    sumSquares += sample * sample;
    samples += 1;
  }
  return { peak, sumSquares, samples };
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

const letters = (text: string): string => text.toLowerCase().replace(/[^\p{L}]/gu, '');

/** The words by which people announce a deck: long ones that are both in its name and on its slides. */
function nameWords(deck: Deck): string[] {
  const shown = deck.slides.map((slide) => letters(slide.text)).join(' ');
  const words = deck.title.split(/[^\p{L}]+/u).map(letters);
  return words.filter((word) => word.length >= 6 && shown.includes(word));
}

/** The last of a run of slides that each add to the one before: an animation, of which the end says everything. */
function builtUp(slides: DeckSlide[]): DeckSlide {
  let at = 0;
  while (slides[at + 1] && letters(slides[at + 1]!.text).startsWith(letters(slides[at]!.text))) at += 1;
  return slides[at]!;
}
