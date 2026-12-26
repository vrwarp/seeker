/**
 * A self-contained demonstration: a scripted "service" with no microphone, no model and no presenter software.
 *
 * `seeker demo` runs the real engine, tracker, guards and console against an in-memory presenter, with a scripted
 * brain standing in for Duplex 1: it "hears" a hymn line by line and then a short talk. It exists so that someone
 * can see what Seeker does, and so that the console can be worked on, on any laptop in a minute.
 */

import { ScriptedBrain, type ScriptStep } from '../brain/scripted.ts';
import { type Clock, systemClock } from '../core/clock.ts';
import {
  AUDIO_FRAME_BYTES,
  AUDIO_FRAME_MS,
  type AudioFrame,
  type AudioSource,
  type Item,
  type Plan,
} from '../core/types.ts';
import { Engine } from '../engine/engine.ts';
import { MemoryPresenter } from '../presenter/memory.ts';

export const DEMO_SONG: Item = {
  id: '01-amazing-grace',
  kind: 'song',
  title: 'Amazing Grace',
  arrangement: ['Verse 1', 'Chorus', 'Verse 2', 'Chorus'],
  deck: { driver: 'memory', id: '01-amazing-grace', name: 'Amazing Grace' },
  cues: [
    {
      index: 0,
      label: 'Verse 1',
      text: 'Amazing grace how sweet the sound\nThat saved a wretch like me',
      match: 'verbatim',
    },
    {
      index: 1,
      label: 'Verse 1',
      text: 'I once was lost but now am found\nWas blind but now I see',
      match: 'verbatim',
    },
    {
      index: 2,
      label: 'Chorus',
      text: 'Through many dangers toils and snares\nI have already come',
      match: 'verbatim',
    },
    {
      index: 3,
      label: 'Chorus',
      text: 'Tis grace has brought me safe thus far\nAnd grace will lead me home',
      match: 'verbatim',
    },
    {
      index: 4,
      label: 'Verse 2',
      text: 'The Lord has promised good to me\nHis word my hope secures',
      match: 'verbatim',
    },
    {
      index: 5,
      label: 'Verse 2',
      text: 'He will my shield and portion be\nAs long as life endures',
      match: 'verbatim',
    },
  ],
};

export const DEMO_TALK: Item = {
  id: '02-the-light-has-come',
  kind: 'sermon',
  title: 'The Light Has Come',
  deck: { driver: 'memory', id: '02-the-light-has-come', name: 'The Light Has Come' },
  cues: [
    {
      index: 0,
      label: 'Title',
      text: 'Why all of us are a little afraid of the dark',
      match: 'semantic',
      display: 'THE LIGHT HAS COME',
    },
    {
      index: 1,
      label: '',
      text: 'The people walking in darkness have seen a great light',
      match: 'verbatim',
      reference: 'Isaiah 9:2',
    },
    {
      index: 2,
      label: 'Point 1',
      text: 'Light shows us what is really there',
      match: 'semantic',
      display: 'Light reveals',
    },
    {
      index: 3,
      label: 'Point 2',
      text: 'Light heals what it shows',
      match: 'semantic',
      display: 'Light heals',
    },
  ],
};

export const DEMO_PLAN: Plan = { id: 'demo', title: 'Demo service', items: [DEMO_SONG, DEMO_TALK] };

/** What the scripted brain hears and proposes, on the audio's own clock. The tracker does the song by itself. */
const SONG_SCRIPT: ScriptStep[] = [
  { atMs: 2000, say: 'Amazing grace how sweet the sound' },
  { atMs: 6000, say: 'that saved a wretch like me' },
  { atMs: 9000, say: 'I once was lost but now am found' },
  { atMs: 13_000, say: 'was blind but now I see' },
  { atMs: 16_000, say: 'through many dangers toils and snares' },
  { atMs: 20_000, say: 'I have already come' },
  { atMs: 23_000, say: 'tis grace has brought me safe thus far' },
  { atMs: 27_000, say: 'and grace will lead me home' },
  { atMs: 30_000, say: 'the Lord has promised good to me' },
  { atMs: 34_000, say: 'His word my hope secures' },
  { atMs: 37_000, say: 'He will my shield and portion be' },
  { atMs: 41_000, say: 'as long as life endures' },
  { atMs: 44_000, say: 'one more time church' },
  { atMs: 46_000, say: 'through many dangers toils and snares' },
  { atMs: 46_500, say: 'slide 3', source: 'model' },
  { atMs: 50_000, say: 'tis grace has brought me safe thus far and grace will lead me home' },
];

const TALK_SCRIPT: ScriptStep[] = [
  { atMs: 0, say: 'Good morning everyone. When I was small I would not sleep without the hall light on' },
  {
    atMs: 6000,
    say: 'Turn with me to Isaiah chapter nine. The people walking in darkness have seen a great light',
  },
  { atMs: 14_000, say: 'Here is the first thing. Light does not change the room, it shows you the room' },
  { atMs: 15_000, propose: 2, reason: 'heard: light shows you the room' },
  { atMs: 24_000, say: 'And the second thing: what light shows, light can heal' },
  { atMs: 25_000, propose: 3, reason: 'heard: what light shows, light can heal' },
];

/** Silence at real-time pace, for as long as it is asked for. The demo's "room". */
/**
 * The demo's room. Nothing listens to it (the scripted brain is handed its words), but the console's level
 * meter does, so unless asked to be silent it hums: soft noise that swells and fades like a room of people.
 */
class DemoAudio implements AudioSource {
  readonly id = 'demo';
  readonly #clock: Clock;
  readonly #durationMs: number;
  readonly #silent: boolean;
  #stopped = false;
  #seed = 0x2f6e2b1;

  constructor(clock: Clock, durationMs: number, silent: boolean) {
    this.#clock = clock;
    this.#durationMs = durationMs;
    this.#silent = silent;
  }

  #frame(offsetMs: number): Buffer {
    const pcm = Buffer.alloc(AUDIO_FRAME_BYTES);
    if (this.#silent) return pcm;
    // Loudness rises and falls every couple of seconds, between about -30 and -16 dBFS.
    const swell = 0.03 + 0.12 * (0.5 + 0.5 * Math.sin((2 * Math.PI * offsetMs) / 2300));
    for (let at = 0; at < pcm.length; at += 2) {
      this.#seed = (Math.imul(this.#seed, 1664525) + 1013904223) >>> 0;
      pcm.writeInt16LE(Math.round((this.#seed / 0xffffffff - 0.5) * 2 * swell * 32767), at);
    }
    return pcm;
  }

  describe(): string {
    return 'a scripted room (no microphone)';
  }

  async *frames(): AsyncIterable<AudioFrame> {
    const started = this.#clock.now();
    for (let offsetMs = 0; offsetMs < this.#durationMs && !this.#stopped; offsetMs += AUDIO_FRAME_MS) {
      const wait = started + offsetMs - this.#clock.now();
      if (wait > 0) await this.#clock.sleep(wait).catch(() => undefined);
      yield { pcm: this.#frame(offsetMs), offsetMs };
    }
  }

  async stop(): Promise<void> {
    this.#stopped = true;
  }
}

export interface Demo {
  engine: Engine;
  presenter: MemoryPresenter;
}

/**
 * Build the demo. The song plays first; after `talkAfterMs` the "operator" opens the talk's deck, which the
 * engine follows, as it would in a real service.
 */
export function createDemo(
  options: {
    clock?: Clock;
    durationMs?: number;
    talkAfterMs?: number;
    armed?: boolean;
    /** A room with no sound at all, to see what the console makes of that. */
    silent?: boolean;
  } = {},
): Demo {
  const clock = options.clock ?? systemClock;
  const talkAfterMs = options.talkAfterMs ?? 56_000;
  const presenter = MemoryPresenter.fromItems(DEMO_PLAN.items);
  const engine = new Engine({
    plan: DEMO_PLAN,
    presenter,
    audio: new DemoAudio(clock, options.durationMs ?? 90_000, options.silent ?? false),
    clock,
    policy: { armed: options.armed ?? true, reconcileMs: 500 },
    createBrain: (item) =>
      new ScriptedBrain(
        item.id === DEMO_SONG.id
          ? SONG_SCRIPT
          : // The talk's script is written from its own start; shift it to where the audio is by then.
            TALK_SCRIPT.map((step) => ({ ...step, atMs: step.atMs + talkAfterMs + 2000 })),
      ),
  });
  // The person at the desk: puts up the first slide, and later opens the talk.
  void (async () => {
    await clock.sleep(1000).catch(() => undefined);
    if (engine.state === 'following') presenter.operatorGoTo(0);
    await clock.sleep(talkAfterMs - 1000).catch(() => undefined);
    if (engine.state === 'following') presenter.operatorOpen(DEMO_TALK.id, 0);
  })();
  return { engine, presenter };
}
