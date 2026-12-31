/**
 * The composition root: where a configuration file becomes running pieces.
 *
 * Every piece of Seeker is chosen here and nowhere else. Adding a brain, a follower, a timekeeper, an audio source
 * or a presenter means one more case in one of these functions and one more variant in `config.ts`; nothing else in
 * the program knows which one is plugged in.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { createAudioSource, withKeepalive } from '../audio/index.ts';
import { Duplex1Brain } from '../brain/duplex1.ts';
import { EarsBrain } from '../brain/ears/ears.ts';
import { EarsProcess } from '../brain/ears/process.ts';
import { LookBack } from '../brain/ears/look-back.ts';
import { ServiceEars } from '../brain/ears/service.ts';
import { ScriptedBrain, type ScriptStep } from '../brain/scripted.ts';
import type {
  AnnouncementsConfig,
  SermonConfig,
  AudioConfig,
  BrainConfig,
  FollowerName,
  LookBackConfig,
  PresenterConfig,
  SeekerConfig,
  TimekeeperName,
} from '../config/config.ts';
import { ConfigError } from '../config/config.ts';
import type { AudioSource, Brain, Deck, Guide, Item, PartSince, Plan, Presenter } from '../core/types.ts';
import { DEFAULT_ENGINE_POLICY, Engine, type EngineOptions, type EnginePolicy } from '../engine/engine.ts';
import { TrackerFollower } from '../follower/tracker.ts';
import { recordAudio } from '../journal/journal.ts';
import { deckMatches, itemFromDeck, loadPlanFile, type PlanDraft, resolvePending } from '../plan/index.ts';
import type { DeckItems } from '../plan/running-order.ts';
import { MemoryPresenter } from '../presenter/memory.ts';
import { OrdoPresenter } from '../presenter/ordo.ts';
import { ProPresenterPresenter } from '../presenter/propresenter.ts';
import { FollowersByPart } from '../speaker/by-part.ts';
import { SermonSlides } from '../speaker/sermon.ts';
import { SERMON } from '../speaker/sermon-rules.ts';
import { ClaudeReader, mostItCosts, readKey } from '../speaker/claude.ts';
import { Budget, SpeakerSlides } from '../speaker/follower.ts';
import { LOOK_BACK } from '../speaker/rules.ts';
import { SaidWords } from '../speaker/said.ts';
import { readParagraphs } from '../speaker/text.ts';
import { PictureWords } from '../speaker/words.ts';
import { FolderPictures, PresenterPictures, shrink } from '../speaker/pictures.ts';
import { ShorthandGuides } from '../sync/shorthand.ts';
import { AtSlideEndTimekeeper } from '../timekeeper/at-slide-end.ts';

/**
 * The room's sound. Live inputs are wrapped so that a stalled device sends silence instead of nothing; `onGap`
 * is told how much silence stood in, once the input is back.
 */
export function buildAudio(
  config: AudioConfig,
  recordTo: string | null,
  onGap?: (missingMs: number) => void,
): AudioSource {
  let source = createAudioSource(config);
  if (config.kind === 'device' || config.kind === 'url' || config.kind === 'stdin')
    source = withKeepalive(source, onGap ? { onGap } : {});
  return recordTo ? recordAudio(source, recordTo) : source;
}

/** The Python that `ears/` is installed in. */
export function earsPython(config: Extract<BrainConfig, { kind: 'ears' }>): string {
  return config.python ?? fileURLToPath(new URL('../../ears/.venv/bin/python', import.meta.url));
}

/** Where songs heard are kept for the next time. */
export function songLibrary(data: string): string {
  return join(data, 'songs');
}

/** How the listener is started. */
export function earsArguments(
  config: Extract<BrainConfig, { kind: 'ears' }>,
  /** Where songs heard are kept for the next time. */
  library?: string,
): string[] {
  return [
    '-m',
    'seeker_ears.serve',
    ...(config.model ? ['--model', config.model] : []),
    ...(library && config.remember !== false ? ['--library', library] : []),
    ...(config.wholeService ? ['--service'] : []),
    ...(config.wholeService && config.watcher === false ? ['--no-watcher'] : []),
    ...(config.wholeService && config.secondEar ? ['--second-ear'] : []),
  ];
}

/** The process that listens on this computer. */
export function buildEars(config: Extract<BrainConfig, { kind: 'ears' }>, library?: string): EarsProcess {
  return new EarsProcess({ command: earsPython(config), args: earsArguments(config, library) });
}

export interface Listeners {
  /** Makes the brain for one item. */
  createBrain: (item: Item) => Brain;
  /** Makes what follows the whole service, when that is what the configuration asks for. */
  createGuide?: () => Guide;
}

/** A function that makes the brain for one item. */
export async function buildBrainFactory(
  config: BrainConfig,
  options: { wire: boolean; library?: string },
): Promise<(item: Item) => Brain> {
  return (await buildListeners(config, options)).createBrain;
}

/** What says in which order songs are to be expected that were sung before. */
export function buildLookBack(config: LookBackConfig, draft: PlanDraft, data: string): LookBack {
  const { keyEnv, keyFile, maxUsd } = config;
  const byHand = new Set([
    ...draft.pending.filter(({ arrangement }) => arrangement).map(({ itemId }) => itemId),
    ...draft.plan.items.filter(({ arrangement }) => arrangement).map(({ id }) => id),
  ]);
  return new LookBack({
    reader: claude({ keyEnv, keyFile }),
    folder: join(data, 'song-orders'),
    maxUsd,
    mostEachUsd: (past) =>
      mostItCosts({ rules: LOOK_BACK, slides: [], lines: [past], question: LOOK_BACK.question }),
    byHand: (itemId) => byHand.has(itemId),
  });
}

export async function buildListeners(
  config: BrainConfig,
  options: { wire: boolean; library?: string; lookBack?: LookBack },
): Promise<Listeners> {
  if (config.kind === 'scripted') {
    let steps: ScriptStep[] = [];
    if (config.script) {
      const parsed: unknown = parse(await readFile(config.script, 'utf8'));
      if (!Array.isArray(parsed)) throw new ConfigError(`${config.script} must be a list of script steps`);
      steps = parsed as ScriptStep[];
    }
    return { createBrain: () => new ScriptedBrain(steps) };
  }
  if (config.kind === 'ears') {
    const ears = buildEars(config, options.library);
    // The model takes seconds to load: begin now, not when the first song does. What goes wrong is said then.
    ears.ready().catch(() => undefined);
    const how = { wire: options.wire, ...(options.lookBack ? { lookBack: options.lookBack } : {}) };
    return {
      createBrain: () => new EarsBrain(ears, { wire: options.wire }),
      ...(config.wholeService ? { createGuide: () => new ServiceEars(ears, how) } : {}),
    };
  }
  return {
    createBrain: () =>
      new Duplex1Brain({
        endpoint: { apiKey: config.apiKey, ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}) },
        model: config.model,
        thinkingLevel: config.thinkingLevel,
        ...(config.voice ? { voice: config.voice } : {}),
        ...(config.language ? { language: config.language } : {}),
        profile: config.profile,
        session: { stallAfterMs: config.stallSeconds * 1000 },
        ...(config.generationConfig ? { generationConfig: config.generationConfig } : {}),
        wire: options.wire,
      }),
  };
}

/** What keeps the place in an item and what decides when to switch, each by its name. */
export function buildFollowing(names: {
  follower: FollowerName;
  timekeeper: TimekeeperName;
}): Required<Pick<EngineOptions, 'createFollower' | 'createTimekeeper'>> {
  return {
    createFollower: (context) => {
      switch (names.follower) {
        case 'tracker':
          return new TrackerFollower(context);
      }
    },
    createTimekeeper: (context) => {
      switch (names.timekeeper) {
        case 'at-slide-end':
          return new AtSlideEndTimekeeper(context);
      }
    },
  };
}

/** The thing that shows slides. The in-memory one is built from the plan, so it needs a plan with slides. */
export function buildPresenter(config: PresenterConfig, plan: Plan): Presenter {
  switch (config.kind) {
    case 'propresenter':
      return new ProPresenterPresenter({
        host: config.host,
        ...(config.port ? { port: config.port } : {}),
        protocol: config.protocol,
        timeoutMs: config.timeoutMs,
      });
    case 'ordo':
      return new OrdoPresenter({ url: config.url, pin: config.pin });
    case 'memory': {
      const withSlides = plan.items.filter((item) => item.cues.length > 0);
      if (withSlides.length === 0) {
        throw new ConfigError(
          "presenter.kind is memory, which shows the plan's own slides, but the plan has none: give its items lyrics or cues",
        );
      }
      return MemoryPresenter.fromItems(withSlides);
    }
  }
}

/** The plan from the configured file, or an empty one when Seeker is to follow whatever the presenter opens. */
export async function buildPlan(config: SeekerConfig): Promise<PlanDraft> {
  if (config.plan) return loadPlanFile(config.plan);
  const today = new Date().toISOString().slice(0, 10);
  return { plan: { id: `service-${today}`, title: `Service ${today}`, items: [] }, pending: [] };
}

export const claude =
  ({ keyEnv, keyFile }: { keyEnv: string; keyFile?: string | undefined }) =>
  async () =>
    new ClaudeReader(await readKey({ env: keyEnv, ...(keyFile ? { file: keyFile } : {}) }));

/** Reads the words of slides that are only a picture, and keeps them in the data folder. */
export const pictureWords = (reader: () => Promise<ClaudeReader>, data: string) =>
  new PictureWords({ reader, shrink, folder: join(data, 'slide-words') });

/** Writes a guide to the shorthand of a script, and keeps it in the data folder. */
export const shorthandGuides = (reader: () => Promise<ClaudeReader>, data: string) =>
  new ShorthandGuides(reader, join(data, 'shorthand-guides'));

/** What follows the slides of the announcements. The key is read when they begin, not before. */
export function buildSpeaker(config: AnnouncementsConfig, presenter: Presenter, data: string): SpeakerSlides {
  const { keyEnv, keyFile, maxUsd, pictures, text, withoutPictures } = config;
  const reader = claude({ keyEnv, keyFile });
  return new SpeakerSlides({
    parts: ['announcements'],
    reader,
    words: pictureWords(reader, data),
    pictures: pictures ? new FolderPictures(pictures) : new PresenterPictures(presenter),
    sermonPictures: new PresenterPictures(presenter),
    shrink,
    budget: new Budget(maxUsd),
    withoutPictures: withoutPictures === 'words',
    said: new SaidWords({ writer: reader, folder: join(data, 'slide-said') }),
    onThisComputer: { text: async () => (text ? readParagraphs(text) : null) },
  });
}

/** What follows the slides of the sermon. */
export function buildSermon(config: SermonConfig, presenter: Presenter, data: string): SermonSlides {
  const { keyEnv, keyFile, maxUsd, pictures } = config;
  const reader = claude({ keyEnv, keyFile });
  return new SermonSlides({
    reader,
    words: pictureWords(reader, data),
    pictures: pictures ? new FolderPictures(pictures) : new PresenterPictures(presenter),
    shrink: (picture, signal) => shrink(picture, signal, SERMON.pictureHeight),
    budget: new Budget(maxUsd),
  });
}

export interface Pieces {
  draft: PlanDraft;
  presenter: Presenter;
  /** Only when the configuration asks for it. */
  speaker?: FollowersByPart;
  createBrain: (item: Item) => Brain;
  createGuide?: () => Guide;
}

/** Everything that lasts for the whole run. The audio source and the engine are rebuilt per start. */
export async function buildPieces(config: SeekerConfig): Promise<Pieces> {
  const draft = await buildPlan(config);
  const presenter = buildPresenter(config.presenter, draft.plan);
  const lookBack = config.brain.kind === 'ears' ? config.brain.lookBack : undefined;
  const listeners = await buildListeners(config.brain, {
    wire: config.journal.verbose,
    library: songLibrary(config.data),
    ...(lookBack ? { lookBack: buildLookBack(lookBack, draft, config.data) } : {}),
  });
  const { announcements, sermon } =
    config.brain.kind === 'ears' ? config.brain : { announcements: undefined, sermon: undefined };
  const followers = [
    ...(announcements ? [buildSpeaker(announcements, presenter, config.data)] : []),
    ...(sermon ? [buildSermon(sermon, presenter, config.data)] : []),
  ];
  return {
    draft,
    presenter,
    ...listeners,
    ...(followers.length > 0 ? { speaker: new FollowersByPart(followers) } : {}),
  };
}

/** The engine's settings as the engine takes them. Replays use it too, so that they run what a service would. */
export function enginePolicy(config: SeekerConfig['engine']): EnginePolicy {
  const { maxSessionMinutes, ...policy } = config;
  return {
    ...policy,
    maxSessionMs: maxSessionMinutes * 60_000,
    presenterTimeoutMs: DEFAULT_ENGINE_POLICY.presenterTimeoutMs,
  };
}

/** Whether there is communion today, for a church that has it on the first Sunday of the month. */
export function communionToday(config: BrainConfig, today = new Date()): boolean {
  if (config.kind !== 'ears' || !config.communionOnFirstSundays) return false;
  return today.getDay() === 0 && today.getDate() <= 7;
}

/** How the item of a deck is found, by the plan. */
export function deckItems(draft: PlanDraft): Required<DeckItems> {
  return {
    // A deck the plan does not mention is still followed: its own slides become the item.
    adoptDeck: (deck: Deck) =>
      deck.slides.some((slide) => slide.enabled && slide.text.trim() !== '') ? itemFromDeck(deck) : null,
    // The plan may say which deck an item expects, by name; that beats matching on the item's title.
    matchDeck: (deck: Deck) =>
      draft.pending.find((pending) => pending.deck !== undefined && deckMatches(pending.deck, deck))
        ?.itemId ?? null,
    resolveItem: (item: Item, deck: Deck) =>
      draft.pending.some((pending) => pending.itemId === item.id)
        ? resolvePending(draft, item.id, deck)
        : item,
  };
}

/** An engine for one start (or restart) of the service. */
export function buildEngine(
  config: SeekerConfig,
  pieces: Pieces,
  resume: {
    itemId: string | null;
    armed: boolean;
    resuming: boolean;
    part?: PartSince;
    speakerUsd?: number;
  },
  sessionDir: string,
): Engine {
  const { draft } = pieces;
  if (resume.speakerUsd) pieces.speaker?.resume(resume.speakerUsd);
  // The audio source exists before the engine whose log its gaps belong in.
  let reportGap = (_missingMs: number): void => undefined;
  const options: EngineOptions = {
    plan: draft.plan,
    presenter: pieces.presenter,
    audio: buildAudio(
      config.audio,
      config.journal.recordAudio ? join(sessionDir, 'audio.pcm') : null,
      (missingMs) => reportGap(missingMs),
    ),
    createBrain: pieces.createBrain,
    ...(pieces.createGuide
      ? { createGuide: pieces.createGuide, communion: communionToday(config.brain) }
      : {}),
    ...(pieces.speaker ? { speaker: pieces.speaker } : {}),
    ...buildFollowing(config),
    ...deckItems(draft),
    policy: {
      ...enginePolicy(config.engine),
      armed: resume.resuming ? resume.armed : config.engine.armed,
    },
    resuming: resume.resuming,
    ...(resume.itemId ? { startItemId: resume.itemId } : {}),
    ...(resume.part ? { part: resume.part } : {}),
  };
  const engine = new Engine(options);
  reportGap = (missingMs) => engine.log.emit({ type: 'audio.gap', missingMs });
  return engine;
}
