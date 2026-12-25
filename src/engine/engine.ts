/**
 * The follow engine: audio in, slides out, a human always in charge.
 *
 *   AudioSource ──▶ Brain ──▶ proposals ─┐
 *                     │                  ├──▶ arbiter (guards) ──▶ Presenter
 *                     └▶ room words ──▶ Tracker ──▶ proposals ─┘        │
 *                                                   operator ──▶────────┘
 *                                    reconcile loop ◀── what is really on screen
 *
 * Three rules hold whichever model is plugged in:
 *
 * 1. Every slide change, from the model, the tracker, the copilot or a button, goes through the same arbiter
 *    and the same guards. Nothing reaches the presenter any other way.
 * 2. The presenter is the truth. A loop keeps reading the slide that is really on screen; a change Seeker did not
 *    ask for is a human, who wins, and automatic sources stay quiet for a while.
 * 3. Disarmed means watching only. Proposals are still judged and recorded ("would have fired"), which is how
 *    Seeker is rehearsed and scored against a human operator before it is trusted.
 *
 * One brain follows one item (a song, the sermon). When the presenter's live deck changes, the engine ends the
 * item and begins the one that matches the new deck.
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
  recordCommand,
  type TrackingState,
  type TriggerPolicy,
} from '../core/guards.ts';
import { checkScreen, type ScreenVerdict } from '../core/screen.ts';
import { detectRepeatCue, PositionTracker } from '../core/tracker.ts';
import {
  type AudioFrame,
  type AudioSource,
  type Brain,
  type BrainEvent,
  type BrainStatus,
  type BrainUsage,
  type Deck,
  type DeckRef,
  type Decision,
  type DecisionReason,
  DeskInChargeError,
  type EngineState,
  type Item,
  type Plan,
  type Presenter,
  type Proposal,
  type ProposalSource,
  type SeekerEvent,
  type SeekerEventListener,
} from '../core/types.ts';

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
}

export interface EngineStatus {
  state: EngineState;
  armed: boolean;
  /** Automatic sources are waiting because a human just moved the slide. */
  yielding: boolean;
  plan: { id: string; title: string; items: { id: string; title: string; kind: string; cues: number }[] };
  item: { id: string; title: string; kind: string; deck?: DeckRef } | null;
  currentIndex: number | null;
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
  tracker: PositionTracker;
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
  /** The tracker's last request and when it was made, so that the next few words do not each repeat it. */
  trackerAsked: { move: string; at: number } | null;
}

/** How long the tracker keeps quiet about a slide it has just asked for, when Seeker is changing slides. */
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
  #loops: Promise<void>[] = [];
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
      const deck = await this.#options.presenter.activeDeck();
      const item = this.#itemFor(deck, true);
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
    this.#abort.abort();
    await this.#options.audio.stop().catch(() => undefined);
    await Promise.allSettled(this.#loops);
    await this.#queue.catch(() => undefined);
    await this.#end(reason);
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
      const named = this.#options.matchDeck?.(deck);
      const byName = named ? this.#plan.items.find((item) => item.id === named) : undefined;
      if (byName) return byName;
      const byDeck = this.#plan.items.find((item) => sameDeck(item.deck, deck.ref));
      if (byDeck) return byDeck;
      const title = deck.title.trim().toLowerCase();
      const byTitle = this.#plan.items.find(
        (item) => !item.deck && item.title.trim().toLowerCase() === title,
      );
      if (byTitle) return byTitle;
      const adopted = this.#options.adoptDeck?.(deck);
      if (adopted) return adopted;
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

    const song = resolved.kind === 'song';
    const tracker = new PositionTracker(
      resolved.cues.map((cue) => ({
        index: cue.index,
        text: cue.text,
        // Outside songs every reading stands alone, so each must be its own section to be a candidate.
        label:
          song || cue.match !== 'verbatim' ? cue.label : cue.label || cue.reference || `reading ${cue.index}`,
        verbatim: cue.match === 'verbatim',
      })),
      song ? (resolved.arrangement ?? null) : null,
    );
    if (tracking.currentIndex !== null) tracker.anchor(tracking.currentIndex);

    // Jumps are normal wherever something is sung or read verbatim; a purely paraphrased item is sequential.
    const nonlinear = song || resolved.cues.some((cue) => cue.match === 'verbatim');
    const policy: TriggerPolicy = {
      yieldMs: this.#policy.yieldMs,
      maxJump: this.#policy.maxJump,
      allowNonlinear: nonlinear,
    };

    const brain = this.#options.createBrain(resolved);
    const following: Following = {
      item: resolved,
      deck: resolved.deck ?? null,
      brain,
      unsubscribe: () => undefined,
      tracker,
      tracking,
      policy,
      indices,
      brainStatus: 'idle',
      screenChecked: null,
      numbering: 'unchecked',
      chosenOver: null,
      trackerAsked: null,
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
      await brain.start({ plan: this.#plan, item: resolved, currentIndex: tracking.currentIndex, resuming });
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

  #onBrain(following: Following, event: BrainEvent): void {
    if (following !== this.#following) return; // an item that has ended
    switch (event.type) {
      case 'status': {
        following.brainStatus = event.status;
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
        });
        if (event.source === 'room' && event.final && event.text.trim() !== '')
          this.#heard(following, event.text);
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

  /** Words heard in the room: feed the tracker and let it speak up when it is sure. */
  #heard(following: Following, text: string): void {
    const { tracker } = following;
    tracker.feed(text);
    const cue = detectRepeatCue(text);
    if (cue) this.log.emit({ type: 'note', text: `Leader cue heard: "${cue}"` });
    const hypotheses = tracker.hypotheses();
    this.log.emit({
      type: 'tracker',
      hypotheses: hypotheses.slice(0, 5).map((hypothesis) => ({
        index: hypothesis.index,
        label: hypothesis.label,
        reason: hypothesis.reason,
        evidence: round(hypothesis.evidence),
        prior: hypothesis.prior,
        score: round(hypothesis.score),
      })),
      nearBoundary: tracker.nearBoundary(),
    });
    if (!this.#policy.trackerAutofire) return;
    // Words of another slide are the stronger sign. Without them, the last words of this slide call for the
    // planned next one.
    let proposal = tracker.propose();
    if (
      proposal &&
      (proposal.confidence < this.#policy.trackerConfidence || proposal.margin < this.#policy.trackerMargin)
    ) {
      proposal = null;
    }
    // The end of a slide is judged by the tracker's own measures: how much of the slide was heard, and how
    // exactly its last words. `trackerConfidence` is about words of another slide, and does not apply.
    if (!proposal && this.#policy.advanceAtSlideEnd) proposal = tracker.atSlideEnd();
    if (!proposal) return;
    // Words arrive one at a time, and each of the next few makes the same case again. Said once is enough:
    // for a moment while Seeker is changing slides (a refusal may lapse), and until the slide on screen
    // changes while it is only watching.
    const move = `${following.tracking.currentIndex}>${proposal.index}`;
    const now = this.#clock.now();
    const asked = following.trackerAsked;
    if (asked && asked.move === move && (!this.#armed || now - asked.at < TRACKER_REPEAT_MS)) return;
    following.trackerAsked = { move, at: now };
    void this.#propose({
      source: 'tracker',
      index: proposal.index,
      confidence: round(proposal.confidence),
      margin: round(proposal.margin),
      reason: proposal.reason,
      label: proposal.label,
    });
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
    const run = this.#queue.then(() => this.#decide(proposal, following));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #decide(proposal: Proposal, following: Following | null): Promise<Decision> {
    this.log.emit({ type: 'proposal', proposal });
    const byHuman =
      proposal.source === 'operator' || proposal.source === 'copilot' || proposal.source === 'script';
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
      following.tracker.endHeard(proposal.index)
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
      const message = (error as Error).message;
      if (error instanceof DeskInChargeError) {
        // Not a fault: the presenter held back because people are driving the screens. Say why once, not for
        // every slide that is held back for the same reason.
        if (this.#heldBack !== message) this.log.emit({ type: 'note', text: message });
        this.#heldBack = message;
        return refuse('desk_in_charge', tracking.currentIndex);
      }
      this.log.emit({ type: 'error', where: 'presenter', message });
      return refuse('presenter_error', tracking.currentIndex);
    }
    if (this.#heldBack !== null) {
      this.#heldBack = null;
      this.log.emit({ type: 'note', text: 'The presenter is taking slides from Seeker again' });
    }
    recordCommand(tracking, proposal.index, this.#clock.now(), byHuman);
    following.tracker.anchor(proposal.index);
    following.brain.notifyPosition(proposal.index, proposal.source);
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
    try {
      for await (const frame of this.#options.audio.frames()) {
        if (this.#abort.signal.aborted) break;
        this.#following?.brain.pushAudio(frame);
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
        if (next) {
          this.log.emit({ type: 'note', text: `The presenter opened "${deck.title}"` });
          void this.#switchTo(next, deck, 'the presenter moved to another deck');
        }
      }
      return;
    }
    const seen = observe(following.tracking, observed, this.#clock.now());
    if (seen.kind !== 'unchanged') {
      this.log.emit({
        type: 'presenter.observed',
        index: observed,
        ...(following.deck ? { deck: following.deck } : {}),
      });
      if (seen.kind === 'override') {
        this.#counts.overrides += 1;
        following.tracker.anchor(seen.to);
        following.brain.notifyPosition(seen.to, 'operator');
        this.log.emit({
          type: 'operator.override',
          from: seen.from,
          to: seen.to,
          yieldMs: following.policy.yieldMs,
        });
      } else if (following.tracker.currentIndex !== seen.index) {
        following.tracker.anchor(seen.index);
      }
    }
    if (observed !== null && observed !== following.screenChecked)
      await this.#checkScreen(following, observed);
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
