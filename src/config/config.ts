/**
 * Seeker's configuration: one YAML file that names each piece and its settings.
 *
 * Every piece is swappable here and nowhere else: where the audio comes from, which brain listens, what follows
 * the song and what times the switches, which presenter shows the slides, whether the copilot is on. `${NAME}` is replaced by the environment variable NAME,
 * so keys stay out of the file. Unknown keys are errors: a misspelt setting must not be silently ignored on a
 * Sunday morning.
 */

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

// Google's `high` blocks ask the model to chime in. Seeker's instruction asks it to say nothing but slide numbers,
// and the guide says to remove whichever of two such rules conflicts: so `high` is not offered here.
const steering = z.enum(['default', 'low']);

const audio = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('device'),
    /** The input device as ffmpeg names it; see `seeker devices`. Default: the system default. */
    device: z.string().optional(),
    backend: z.enum(['pulse', 'alsa']).optional(),
  }),
  z.strictObject({
    kind: z.literal('file'),
    path: z.string(),
    pace: z.enum(['realtime', 'fast']).default('realtime'),
    loop: z.boolean().default(false),
    startMs: z.number().nonnegative().default(0),
  }),
  z.strictObject({ kind: z.literal('url'), url: z.string() }),
  z.strictObject({ kind: z.literal('stdin') }),
  z.strictObject({
    kind: z.literal('synthetic'),
    wave: z.enum(['silence', 'sine', 'noise']).default('silence'),
    durationMs: z.number().positive().optional(),
    pace: z.enum(['realtime', 'fast']).default('realtime'),
  }),
]);

/** Where the key for Anthropic is. */
const anthropicKey = {
  /** The environment variable that has the Anthropic key: its name, not the key. */
  keyEnv: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'the name of an environment variable, not the key itself')
    .default('ANTHROPIC_API_KEY'),
  /** Or a file that has the key and nothing else. */
  keyFile: z.string().optional(),
};

const brain = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('duplex1'),
    apiKey: z.string().min(1, 'set brain.apiKey, for example to ${GEMINI_API_KEY}'),
    model: z.string().default('gemini-live-duplex-1'),
    thinkingLevel: z.enum(['low', 'medium', 'high']).default('low'),
    voice: z.string().optional(),
    language: z.string().optional(),
    profile: z
      .strictObject({
        style: z.enum(['callout', 'quiet']).default('callout'),
        backchannel: steering.default('default'),
        interruption: steering.default('default'),
      })
      .default({ style: 'callout', backchannel: 'default', interruption: 'default' }),
    /**
     * Replace a connection the API has sent nothing on for this many seconds. Duplex 1 is documented to report
     * usage about every 15 seconds; 0 turns the check off, should that turn out not to hold.
     */
    stallSeconds: z.number().nonnegative().default(45),
    /**
     * Extra fields for the `generation_config` of the create call, laid over the ones Seeker sends. The API is
     * `v1beta` and its pages do not always agree; this is how to try a field without changing the program.
     */
    generationConfig: z.record(z.string(), z.unknown()).optional(),
    /** Another API host, for tests and proxies. */
    baseUrl: z.string().optional(),
  }),
  /** Listens on this computer, without a key; see ears/README.md. */
  z.strictObject({
    kind: z.literal('ears'),
    /** The Python that `ears/` is installed in. Default: its own, in ears/.venv. */
    python: z.string().optional(),
    /** The folder with the model, when it is not where `seeker-ears --download` puts it. */
    model: z.string().optional(),
    /** `false`: keep nothing of the songs heard. Otherwise they are followed better the next time they are sung. */
    remember: z.boolean().optional(),
    /**
     * Follow the whole service and not only the song that is open: the next song's first slide before it is sung, the
     * offering, the way into the sermon and out of it. Needs a presenter that gives its running order (ordo, memory) and
     * the word recognizer; see ears/README.md.
     */
    wholeService: z.boolean().optional(),
    /**
     * `false`: with `wholeService`, no second look at the slide that is up. Otherwise a slide that is clearly not what is
     * sung is replaced, and one that is probably wrong comes off in a pause; see ears/README.md.
     */
    watcher: z.boolean().optional(),
    /**
     * With `wholeService`, true: a better model for spoken words listens as well while the sermon may begin. It has to be
     * fetched once (1.6 GB) and takes about 1.6 GB of memory; see ears/README.md.
     */
    secondEar: z.boolean().optional(),
    /**
     * With `wholeService`: follow the announcements' slides too, by what is said. **This sends the slides of that deck
     * (pictures and words), the first two of the sermon's, and the transcript of the announcements up to the beginning of
     * the sermon to Anthropic**, whose model says which slide should be up and when the sermon has begun. Not there: a person moves those slides, and nothing is sent. Never used in a real service so far; see
     * docs/research/speaker-slides/README.md.
     */
    announcements: z
      .strictObject({
        ...anthropicKey,
        /** What may be spent in one service, in US dollars. After that this computer follows alone, less well. */
        maxUsd: z.number().positive().default(0.25),
        /** A folder with one picture for each slide, in order. Default: what the presenter has. */
        pictures: z.string().optional(),
        /**
         * The text that was given to whoever makes the announcements, as a plain text file: this week's, a paragraph for
         * each item. With it the slides are followed on this computer, and the model's answers are only part of the
         * evidence. It is not sent to anybody.
         */
        text: z.string().optional(),
        /** Slides without pictures: `leave` them to a person, or follow them by their `words`, which was not measured. */
        withoutPictures: z.enum(['leave', 'words']).default('leave'),
      })
      .optional(),
    /**
     * An experiment, with `wholeService`: follow the sermon's slides too. **This sends the slides of the sermon's deck
     * (pictures and words) and the transcript of the sermon to Anthropic**, never notes. It was on the right slide less
     * often than was asked for; see docs/research/speaker-slides/README.md. Not there: the preacher or a person moves
     * those slides, and nothing is sent.
     */
    sermon: z
      .strictObject({
        ...anthropicKey,
        /** What may be spent in one service, in US dollars. After that a person moves the slides. */
        maxUsd: z.number().positive().default(0.25),
        /** A folder with one picture for each slide, in order. Default: what the presenter has. */
        pictures: z.string().optional(),
      })
      .optional(),
    /**
     * With `wholeService`: before the service, have each song that was sung before looked back at, and expect it in the
     * order in which the band is likely to sing it. **This sends the words of its slides (the beginning of each), today's
     * order, and how it was planned, sung and shown on up to four earlier Sundays to Anthropic.** The slides and their order
     * stay as they are, and an order written in the plan file is left alone. Not there: nothing is sent.
     */
    lookBack: z
      .strictObject({
        ...anthropicKey,
        /** What may be spent in one service, in US dollars. After that songs are followed by their sheets. */
        maxUsd: z.number().positive().default(0.25),
      })
      .optional(),
    /** There is communion on the first Sunday of a month, though the running order does not say so. */
    communionOnFirstSundays: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal('scripted'),
    /** A YAML list of `{ atMs, propose }` and `{ atMs, say }` steps; see src/brain/scripted.ts. */
    script: z.string().optional(),
  }),
]);

/** What keeps the place in a song, and what decides when to switch. `src/app/build.ts` makes them. */
export const FOLLOWERS = ['tracker'] as const;
export const TIMEKEEPERS = ['at-slide-end'] as const;
export type FollowerName = (typeof FOLLOWERS)[number];
export type TimekeeperName = (typeof TIMEKEEPERS)[number];

/** One of a few names. An unknown one is answered with the names there are. */
const oneOf = <const T extends readonly [string, ...string[]]>(what: string, names: T) =>
  z.enum(names, {
    error: ({ input }) => `there is no ${what} ${JSON.stringify(input)}; there is ${names.join(', ')}`,
  });

const presenter = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('propresenter'),
    host: z.string().default('127.0.0.1'),
    port: z.number().int().positive().optional(),
    protocol: z.enum(['http', 'https']).default('http'),
    timeoutMs: z.number().positive().default(2000),
  }),
  z.strictObject({
    kind: z.literal('ordo'),
    url: z.string(),
    pin: z.string().min(1, 'set presenter.pin, for example to ${ORDO_PIN}'),
  }),
  /** Slides held in memory and drawn by the console at /screen: for rehearsals and tests. */
  z.strictObject({ kind: z.literal('memory') }),
]);

const engine = z
  .strictObject({
    armed: z.boolean().default(false),
    yieldMs: z.number().nonnegative().default(5000),
    maxJump: z.number().int().positive().nullable().default(null),
    reconcileMs: z.number().positive().default(1000),
    trackerAutofire: z.boolean().default(true),
    trackerConfidence: z.number().min(0).max(1).default(0.9),
    trackerMargin: z.number().min(0).max(1).default(0.08),
    /** Show the planned next slide as the last words of the one on screen are heard. */
    advanceAtSlideEnd: z.boolean().default(true),
    nextSong: z.boolean().default(true),
    followPresenter: z.boolean().default(true),
    maxSessionMinutes: z.number().positive().default(180),
  })
  .default({
    armed: false,
    yieldMs: 5000,
    maxJump: null,
    reconcileMs: 1000,
    trackerAutofire: true,
    trackerConfidence: 0.9,
    trackerMargin: 0.08,
    advanceAtSlideEnd: true,
    nextSong: true,
    followPresenter: true,
    maxSessionMinutes: 180,
  });

/** The script guide, `seeker sync`; see sync/README.md. */
const sync = z.strictObject({
  /** How the speaker marks a script: what the colours mean, and which verses are read from the screen. */
  speaker: z.string().optional(),
  /** The Python that `sync/` is installed in. Default: its own, in sync/.venv. */
  python: z.string().optional(),
  port: z.number().int().min(0).max(65535).default(8585),
  /**
   * Read the words of slides that are only a picture, so that the guide can use them. **This sends the pictures of the
   * sermon's slides to Anthropic**, once; never the script, and nothing that is said. Not there: only slides that have
   * words of their own are used.
   */
  readPictures: z
    .strictObject({
      ...anthropicKey,
      /** What may be spent in one service, in US dollars. */
      maxUsd: z.number().positive().default(0.25),
    })
    .optional(),
  /**
   * Have the model write a guide to the shorthand of each script, once. **This sends the whole script to Anthropic**,
   * once; nothing that is said. Not there: only what was learned from sermons that
   * were followed is known.
   */
  explainShorthand: z
    .strictObject({
      ...anthropicKey,
      /** What may be spent each time the program runs, in US dollars. */
      maxUsd: z.number().positive().default(0.25),
    })
    .optional(),
});

const schema = z.strictObject({
  /** The service plan file. Without one, Seeker follows whatever deck the presenter has live. */
  plan: z.string().optional(),
  audio: audio.default({ kind: 'device' }),
  brain,
  follower: oneOf('follower', FOLLOWERS).default('tracker'),
  timekeeper: oneOf('timekeeper', TIMEKEEPERS).default('at-slide-end'),
  presenter: presenter.default({
    kind: 'propresenter',
    host: '127.0.0.1',
    protocol: 'http',
    timeoutMs: 2000,
  }),
  engine,
  copilot: z
    .strictObject({
      /** `provider/model` as pi-ai names them, for example `google/gemini-flash-latest`. Null turns it off. */
      model: z.string().nullable().default(null),
    })
    .default({ model: null }),
  console: z
    .strictObject({
      enabled: z.boolean().default(true),
      host: z.string().default('127.0.0.1'),
      port: z.number().int().min(0).max(65535).default(8484),
      /** Required when `host` is not a loopback address: the console can change slides. */
      token: z.string().default(''),
    })
    .default({ enabled: true, host: '127.0.0.1', port: 8484, token: '' }),
  journal: z
    .strictObject({
      /** Also write wire frames and audio levels. */
      verbose: z.boolean().default(false),
      /** Keep the room audio beside the journal, for replays. Ask before you record people. */
      recordAudio: z.boolean().default(false),
    })
    .default({ verbose: false, recordAudio: false }),
  sync: sync.default({ port: 8585 }),
  /** Where the durable store, journals and recordings go. */
  data: z.string().default('.seeker'),
});

export type SeekerConfig = z.infer<typeof schema>;
export type AudioConfig = SeekerConfig['audio'];
export type BrainConfig = SeekerConfig['brain'];
export type AnnouncementsConfig = NonNullable<Extract<BrainConfig, { kind: 'ears' }>['announcements']>;
export type LookBackConfig = NonNullable<Extract<BrainConfig, { kind: 'ears' }>['lookBack']>;
export type SermonConfig = NonNullable<Extract<BrainConfig, { kind: 'ears' }>['sermon']>;
export type SyncConfig = SeekerConfig['sync'];
export type PresenterConfig = SeekerConfig['presenter'];

/** A configuration problem, worded for the person who has to fix the file. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Replace `${NAME}` by environment variables throughout a parsed document. Unset variables are errors. */
export function substituteEnv(value: unknown, env: Record<string, string | undefined>, path = ''): unknown {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
      const found = env[name];
      if (found === undefined || found === '') {
        throw new ConfigError(
          `${path || 'configuration'} refers to \${${name}}, but that environment variable is not set`,
        );
      }
      return found;
    });
  }
  if (Array.isArray(value)) return value.map((item, at) => substituteEnv(item, env, `${path}[${at}]`));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        substituteEnv(item, env, path ? `${path}.${key}` : key),
      ]),
    );
  }
  return value;
}

/** Validate a parsed configuration document. Relative paths are resolved against `baseDir`. */
export function parseConfig(
  document: unknown,
  baseDir: string,
  env: Record<string, string | undefined> = process.env,
): SeekerConfig {
  const substituted = substituteEnv(document ?? {}, env);
  const result = schema.safeParse(substituted);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `  ${issue.path.join('.') || '(top level)'}: ${issue.message}`,
    );
    throw new ConfigError(`The configuration is not valid:\n${problems.join('\n')}`);
  }
  const config = result.data;
  const at = (path: string) => resolve(baseDir, path);
  if (config.plan) config.plan = at(config.plan);
  if (config.audio.kind === 'file') config.audio.path = at(config.audio.path);
  if (config.brain.kind === 'scripted' && config.brain.script) config.brain.script = at(config.brain.script);
  if (config.brain.kind === 'ears') {
    // A bare `python3` is looked for on the PATH.
    if (config.brain.python?.includes('/')) config.brain.python = at(config.brain.python);
    if (config.brain.model && !config.brain.model.startsWith('~'))
      config.brain.model = at(config.brain.model);
    const { announcements, sermon, lookBack } = config.brain;
    if (announcements && !config.brain.wholeService)
      throw new ConfigError('brain.announcements needs brain.wholeService: true, which finds them');
    if (sermon && !config.brain.wholeService)
      throw new ConfigError('brain.sermon needs brain.wholeService: true, which finds it');
    if (lookBack && !config.brain.wholeService)
      throw new ConfigError(
        'brain.lookBack needs brain.wholeService: true, which knows the songs beforehand',
      );
    if (lookBack && config.brain.remember === false)
      throw new ConfigError('brain.lookBack needs what is kept of the songs: take out brain.remember: false');
    if (lookBack?.keyFile) lookBack.keyFile = at(lookBack.keyFile);
    if (sermon?.keyFile) sermon.keyFile = at(sermon.keyFile);
    if (sermon?.pictures) sermon.pictures = at(sermon.pictures);
    if (announcements?.keyFile) announcements.keyFile = at(announcements.keyFile);
    if (announcements?.pictures) announcements.pictures = at(announcements.pictures);
    if (announcements?.text) announcements.text = at(announcements.text);
  }
  if (config.sync.speaker) config.sync.speaker = at(config.sync.speaker);
  if (config.sync.python?.includes('/')) config.sync.python = at(config.sync.python);
  if (config.sync.readPictures?.keyFile)
    config.sync.readPictures.keyFile = at(config.sync.readPictures.keyFile);
  if (config.sync.explainShorthand?.keyFile)
    config.sync.explainShorthand.keyFile = at(config.sync.explainShorthand.keyFile);
  config.data = at(config.data);
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(config.console.host);
  if (config.console.enabled && !loopback && config.console.token === '') {
    throw new ConfigError(
      `console.host is ${config.console.host}, which other machines can reach: set console.token so that not everyone on the network can change the slides`,
    );
  }
  return config;
}

/** Read and validate a configuration file. */
export async function loadConfig(
  path: string,
  env: Record<string, string | undefined> = process.env,
): Promise<SeekerConfig> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    throw new ConfigError(
      `There is no configuration file at ${path}. Copy seeker.config.example.yaml and edit it.`,
    );
  }
  let document: unknown;
  try {
    document = parse(text);
  } catch (error) {
    throw new ConfigError(`${path} is not valid YAML: ${(error as Error).message}`);
  }
  return parseConfig(document, dirname(resolve(path)), env);
}
