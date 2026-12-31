/**
 * The script guide put together: Seeker's engine with its sound, journal and console around `ScriptGuide`, and the
 * presenter's slides beside it, only to look at.
 */

import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAudio, buildPresenter, claude, pictureWords, shorthandGuides } from '../app/build.ts';
import { EarsProcess } from '../brain/ears/process.ts';
import type { SeekerConfig } from '../config/config.ts';
import { ConsoleServer } from '../console/server.ts';
import type { AudioSource, Deck, Presenter, SeekerEventListener } from '../core/types.ts';
import { Engine } from '../engine/engine.ts';
import { FolderPictures, PresenterPictures } from '../speaker/pictures.ts';
import { Budget } from '../speaker/follower.ts';
import { wordsOf } from '../speaker/slides.ts';
import {
  type GuideAnswer,
  type GuideOrder,
  ScriptGuide,
  type ScriptSource,
  type ShownScript,
} from './guide.ts';
import type { ShorthandGuides } from './shorthand.ts';
import { WatchedPresenter } from './watched.ts';

const FOLDER = fileURLToPath(new URL('../../sync', import.meta.url));
/** A script as a PDF, in base64. */
const LARGEST_SCRIPT = 30_000_000;
/** How often the slide that is up is looked at, and how often it is looked for a deck that is new or has changed. */
const LOOK_MS = 1000;
const DECK_MS = 15_000;

export interface SyncOptions {
  config: SeekerConfig;
  script?: ScriptSource;
  /** The words on the sermon's slides, where there is no presenter to give them. */
  slides?: string[];
  /** Or a folder with a picture of each. */
  pictures?: string;
  /** Words that were made out before, for a rehearsal without a model. */
  said?: [number, string][];
  sessionDir: string;
  /** Told of everything that happens. */
  listener?: SeekerEventListener;
  /** For tests. */
  guides?: Pick<ShorthandGuides, 'of'>;
  audio?: AudioSource;
  presenter?: Presenter;
  process?: EarsProcess<GuideOrder, GuideAnswer>;
}

export interface Sync {
  engine: Engine;
  guide: ScriptGuide;
  console: ConsoleServer;
  close(): Promise<void>;
}

/** How the process of the guide is started. */
export function guideCommand(config: SeekerConfig, rehearsal: boolean): { command: string; args: string[] } {
  const { python, speaker } = config.sync;
  return {
    command: python ?? join(FOLDER, '.venv', 'bin', 'python'),
    args: [
      '-m',
      'seeker_sync.serve',
      ...['--library', join(config.data, 'shorthand')],
      ...(speaker ? ['--speaker', speaker] : []),
      ...(rehearsal ? ['--no-model'] : []),
    ],
  };
}

export async function startSync(options: SyncOptions): Promise<Sync> {
  const { config, sessionDir } = options;
  const process =
    options.process ??
    new EarsProcess<GuideOrder, GuideAnswer>(guideCommand(config, options.said !== undefined));
  const guide = new ScriptGuide(process, options.said);
  // The memory presenter only plays; without another there are no slides to look at.
  const real =
    options.presenter ??
    (config.presenter.kind === 'memory' ? null : buildPresenter(config.presenter, emptyPlan()));
  const presenter = new WatchedPresenter(real);
  let engine: Engine | null = null;
  let server: ConsoleServer | null = null;
  let stopExplaining = (): void => undefined;
  try {
    const script = options.script ? await guide.open(options.script) : null;
    const purse = new Budget(config.sync.readPictures?.maxUsd ?? 0);
    const given = options.pictures ? await wordsIn(options.pictures, purse, config) : options.slides;
    if (given) guide.slides(given);
    let reportGap = (_missingMs: number): void => undefined;
    const recordTo = config.journal.recordAudio ? join(sessionDir, 'audio.pcm') : null;
    engine = new Engine({
      plan: {
        ...emptyPlan(),
        title: script?.title ?? 'Script guide',
        items: [
          {
            id: 'script',
            kind: 'sermon',
            title: script?.title ?? 'No script yet',
            cues: (script?.marks.length ? script.marks : [{ text: '' }]).map(({ text }, index) => ({
              index,
              label: `Mark ${index + 1}`,
              text,
              match: 'semantic' as const,
            })),
          },
        ],
      },
      presenter,
      audio: options.audio ?? buildAudio(config.audio, recordTo, (missingMs) => reportGap(missingMs)),
      createBrain: () => guide,
      policy: {
        armed: false,
        followPresenter: false,
        nextSong: false,
        maxSessionMs: config.engine.maxSessionMinutes * 60_000,
      },
    });
    const following = engine;
    reportGap = (missingMs) => following.log.emit({ type: 'audio.gap', missingMs });
    if (options.listener) engine.on(options.listener);
    if (options.pictures)
      engine.log.emit({
        type: 'note',
        text: `The words of ${given?.length} slides were read off their pictures, for $${purse.spentUsd.toFixed(3)}`,
      });
    const explain = explainer(options, guide, (text) => following.log.emit({ type: 'note', text }));
    if (script) explain.of(script);
    stopExplaining = explain.stop;
    const slides = new SlideWatch(presenter, guide, config, (text) =>
      following.log.emit({ type: 'note', text }),
    );
    server = await ConsoleServer.start({
      host: config.console.host,
      port: config.sync.port,
      ...(config.console.token ? { token: config.console.token } : {}),
      staticDir: join(import.meta.dirname, 'static'),
      deps: { engine: () => following },
      actions: {
        'GET /api/script': {
          run: async () => ({
            script: guide.script,
            state: guide.state,
            slides: slides.words ?? given ?? [],
          }),
        },
        'GET /api/screen': { run: async () => ({ slide: slides.screen }) },
        'POST /api/script': {
          largest: LARGEST_SCRIPT,
          run: async ({ name, data }) => {
            if (typeof name !== 'string' || typeof data !== 'string')
              throw new Error('Send a name and the file.');
            explain.of(await guide.open({ name, data }));
          },
        },
        'POST /api/place': {
          run: async ({ word }) => guide.put(typeof word === 'number' ? word : Number.NaN),
        },
        'POST /api/pause': { run: async ({ on }) => guide.pause(on === true) },
      },
    });
    server.attach(engine);
    await engine.start();
    if (real) slides.start();
    const console = server;
    return {
      engine,
      guide,
      console,
      close: async () => {
        slides.stop();
        explain.stop();
        await following.stop('stopped');
        await console.close();
        guide.close();
      },
    };
  } catch (error) {
    stopExplaining();
    await engine?.stop('it did not start').catch(() => undefined);
    await server?.close();
    guide.close();
    throw error;
  }
}

const emptyPlan = () => ({ id: 'script-guide', title: 'Script guide', items: [] });

/**
 * Has a guide to the shorthand of each script written, while the script is already followed: it takes up to a minute, and
 * the place is kept without it too.
 */
function explainer(
  { config, guides }: SyncOptions,
  guide: ScriptGuide,
  note: (text: string) => void,
): { of(script: ShownScript): void; stop(): void } {
  const asked = config.sync.explainShorthand;
  if (!asked) return { of: () => undefined, stop: () => undefined };
  const all = guides ?? shorthandGuides(claude(asked), config.data);
  const purse = new Budget(asked.maxUsd);
  let abort = new AbortController();
  return {
    of: (script) => {
      abort.abort();
      abort = new AbortController();
      const { signal } = abort;
      const before = purse.spentUsd;
      all.of(script, purse, signal).then(
        (found) => {
          if (signal.aborted) return;
          guide.shorthand(found);
          const cost = purse.spentUsd - before;
          note(
            `The shorthand is explained: ${found.length} pieces${cost > 0 ? `, for $${cost.toFixed(3)}` : ', from the last time'}`,
          );
        },
        (error: Error) => {
          if (!signal.aborted) note(`The shorthand is not explained: ${error.message}`);
        },
      );
    },
    stop: () => abort.abort(),
  };
}

/** The words on the pictures in a folder, one for each slide. */
async function wordsIn(folder: string, purse: Budget, config: SeekerConfig): Promise<string[]> {
  const reading = config.sync.readPictures;
  if (!reading)
    throw new Error('Reading the words off pictures needs `sync.readPictures` in the configuration.');
  const pictures = await new FolderPictures(folder).all();
  if (pictures.length === 0) throw new Error(`There are no pictures in ${folder}.`);
  return pictureWords(claude(reading), config.data).of(pictures, purse);
}

/** Looks after the slides: their words for the guide, and which of them is up for the page. */
class SlideWatch {
  readonly #presenter: WatchedPresenter;
  readonly #guide: ScriptGuide;
  readonly #config: SeekerConfig;
  readonly #note: (text: string) => void;
  readonly #abort = new AbortController();
  #deck: Deck | null = null;
  #lookedAt = Number.NEGATIVE_INFINITY;
  #timer: NodeJS.Timeout | null = null;
  #trouble = '';
  words: string[] | null = null;
  /** The place in the deck of the slide that is up; null when it is another deck's, or not known. */
  screen: number | null = null;

  constructor(
    presenter: WatchedPresenter,
    guide: ScriptGuide,
    config: SeekerConfig,
    note: (text: string) => void,
  ) {
    this.#presenter = presenter;
    this.#guide = guide;
    this.#config = config;
    this.#note = note;
  }

  start(): void {
    void this.#look();
  }

  stop(): void {
    this.#abort.abort();
    if (this.#timer) clearTimeout(this.#timer);
  }

  async #look(): Promise<void> {
    try {
      if (performance.now() - this.#lookedAt > DECK_MS) {
        this.#lookedAt = performance.now();
        const deck = await this.#presenter.sermon();
        if (deck && JSON.stringify(deck.slides) !== JSON.stringify(this.#deck?.slides)) {
          this.#deck = deck;
          await this.#take(deck);
        }
      }
      this.screen = this.#deck ? await this.#presenter.shown(this.#deck) : null;
      this.#trouble = '';
    } catch (error) {
      this.screen = null;
      const trouble = `The slides cannot be looked at: ${(error as Error).message}`;
      if (trouble !== this.#trouble && !this.#abort.signal.aborted) this.#note(trouble);
      this.#trouble = trouble;
    }
    if (!this.#abort.signal.aborted) this.#timer = setTimeout(() => void this.#look(), LOOK_MS);
  }

  async #take(deck: Deck): Promise<void> {
    const reading = this.#config.sync.readPictures;
    let raw: (Buffer | null)[] = [];
    let reader = {};
    if (reading) {
      raw = await new PresenterPictures(this.#presenter.real).of(deck).catch(() => []);
      reader = { words: pictureWords(claude(reading), this.#config.data) };
    }
    const purse = new Budget(reading?.maxUsd ?? 0);
    const words = await wordsOf(deck, raw, { ...reader, budget: purse }, this.#note, this.#abort.signal);
    if (this.#abort.signal.aborted) return;
    this.words = words;
    this.#guide.slides(words);
    const without = words.filter((text) => text.trim() === '').length;
    this.#note(
      `The slides of "${deck.title}" are used: ${words.length}${without > 0 ? `, ${without} of them without words` : ''}`,
    );
  }
}
