/**
 * Follows a whole service on this computer: the songs by their letters, as `EarsBrain` does, and the rest by the words
 * that are spoken. All of that happens in the process behind `EarsProcess`, in `ears/seeker_ears/service.py`; this class
 * speaks for it.
 */

import type {
  AudioFrame,
  BrainUsage,
  Guide,
  GuideContext,
  GuideEvent,
  Item,
  ServicePart,
} from '../../core/types.ts';
import { REASONS, RESTART_MS, SLOW_MS } from './ears.ts';
import type { LookBack } from './look-back.ts';
import {
  slipsIn,
  type EarsAnswer,
  type EarsExpects,
  type EarsPast,
  type EarsProcess,
  type EarsServiceSong,
  type EarsServiceStep,
} from './process.ts';
import { earsSong } from './song.ts';

export class ServiceEars implements Guide {
  readonly id = 'ears';
  readonly #process: EarsProcess;
  readonly #wire: boolean;
  readonly #lookBack: LookBack | undefined;
  /** One song after another is asked about. Nobody is asked any more once the service is over or the process gone. */
  #looking: Promise<void> = Promise.resolve();
  #asking = new AbortController();
  readonly #listeners = new Set<(event: GuideEvent) => void>();
  #unsubscribe: (() => void) | null = null;
  #context: GuideContext | null = null;
  /** The songs as the process numbers them. */
  readonly #songs: Item[] = [];
  #listening = false;
  #frames = 0;
  #slow = 0;
  #restarts = 0;
  #timer: NodeJS.Timeout | null = null;
  /** Where the service was last, for a process that has to begin again. */
  #part: { part: ServicePart; at: number } | null = null;
  #up: { song: number; slide: number } | null = null;
  #now = 0;
  #sermonLeft = false;

  /**
   * `wire`: also emit every answer of the process as it came, for the journal. `lookBack`: who says in which order songs
   * are to be expected that were sung before.
   */
  constructor(process: EarsProcess, options: { wire?: boolean; lookBack?: LookBack } = {}) {
    this.#process = process;
    this.#wire = options.wire ?? false;
    this.#lookBack = options.lookBack;
  }

  on(listener: (event: GuideEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async start(context: GuideContext): Promise<void> {
    this.#context = context;
    this.#songs.push(...context.songs);
    this.#emit({ type: 'status', status: 'connecting' });
    this.#unsubscribe = this.#process.on((answer) => this.#hear(answer));
    try {
      await this.#begin();
    } catch (error) {
      this.#unsubscribe();
      this.#unsubscribe = null;
      this.#emit({ type: 'status', status: 'failed', detail: (error as Error).message });
      throw error;
    }
  }

  pushAudio(frame: AudioFrame): void {
    this.#frames += 1;
    this.#now = frame.offsetMs;
    if (this.#listening) this.#process.sound(frame.offsetMs, frame.pcm);
  }

  moved(item: Item, index: number): void {
    let song = this.#songs.findIndex((known) => known.id === item.id);
    if (song < 0) {
      song = this.#songs.push(item) - 1;
      if (this.#listening) this.#process.order({ type: 'add', song: this.#forEars(item, song) });
    }
    this.#up = { song, slide: index };
    if (song < (this.#context?.beforeSermon ?? 0)) this.#part = null; // the sermon is still to come
    if (this.#listening) this.#process.order({ type: 'moved', song, slide: index });
  }

  opened(part: ServicePart, sinceMs?: number): void {
    // Opening the same thing again does not make the part begin anew.
    if (sinceMs !== undefined || this.#part?.part !== part) this.#part = { part, at: sinceMs ?? this.#now };
    this.#up = null;
    const since = sinceMs === undefined ? {} : { at: sinceMs };
    if (this.#listening) this.#process.order({ type: 'part', part, ...since });
  }

  leaveSermon(on: boolean): void {
    if (on === this.#sermonLeft) return;
    this.#sermonLeft = on;
    if (this.#listening) this.#process.order({ type: 'leave', on });
  }

  screenIs(itemId: string | null, index: number): void {
    const song = this.#songs.findIndex((known) => known.id === itemId);
    if (this.#listening) this.#process.order({ type: 'screen', song: song < 0 ? null : song, slide: index });
  }

  async stop(): Promise<BrainUsage> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#asking.abort();
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    if (this.#listening) this.#process.order({ type: 'stop' });
    this.#listening = false;
    this.#emit({ type: 'status', status: 'closed' });
    return {
      audioSeconds: Math.floor(this.#frames / 10),
      audioVideoSeconds: 0,
      thinkingInputTokens: 0,
      thinkingOutputTokens: 0,
      estimatedCostUsd: 0,
    };
  }

  #forEars(item: Item, song: number): EarsServiceSong {
    return { song, title: item.title, ...earsSong(item) };
  }

  async #begin(): Promise<void> {
    const { device } = await this.#process.ready();
    const context = this.#context;
    if (!this.#unsubscribe || !context) return; // stopped while the model was loading
    const planned = this.#songs.slice(0, context.songs.length);
    this.#asking.abort();
    this.#asking = new AbortController();
    this.#process.order({
      type: 'service',
      songs: planned.map((item, song) => ({
        ...this.#forEars(item, song),
        ...(this.#lookBack?.wants(item.id) ? { lookBack: true as const } : {}),
      })),
      before: context.beforeSermon,
      communion: context.communion,
      announcements: context.announcements,
      ...(context.special ? { special: true } : {}),
      ...(context.late ? { late: true } : {}),
      now: this.#now,
    });
    // After a crash: what part it was, and since when, and then the slide.
    if (this.#part) this.#process.order({ type: 'part', ...this.#part });
    if (this.#sermonLeft) this.#process.order({ type: 'leave', on: true });
    if (this.#up) {
      const { song, slide } = this.#up;
      const added = this.#songs[song];
      if (added && song >= planned.length)
        this.#process.order({ type: 'add', song: this.#forEars(added, song) });
      this.#process.order({ type: 'moved', song, slide });
    }
    this.#listening = true;
    this.#emit({
      type: 'status',
      status: 'listening',
      detail: `to the whole service, on this computer (${device})`,
    });
  }

  #hear(answer: EarsAnswer): void {
    switch (answer.type) {
      case 'service':
        this.#step(answer);
        return;
      case 'slips':
        this.#emit({ type: 'status', status: 'listening', detail: slipsIn(answer) });
        return;
      case 'past':
        this.#looksBack(answer);
        return;
      case 'expects':
        this.#expects(answer);
        return;
      case 'error':
        this.#emit({ type: 'error', message: answer.message, fatal: false });
        return;
      case 'gone':
        this.#again(answer.message);
        return;
      default:
        return;
    }
  }

  #looksBack({ song, slides, sheet, days }: EarsPast): void {
    const lookBack = this.#lookBack;
    const { signal } = this.#asking;
    if (!lookBack) return;
    this.#looking = this.#looking.then(async () => {
      if (signal.aborted) return;
      try {
        const { order, hints } = await lookBack.at({ slides, sheet, days }, signal);
        if (!signal.aborted) this.#process.order({ type: 'expect', song, order, hints });
      } catch (error) {
        if (!signal.aborted)
          this.#say(song, `follows its sheet: no look back at earlier Sundays (${(error as Error).message})`);
      }
    });
  }

  #expects({ song, became, what }: EarsExpects): void {
    if (became === 'used') this.#say(song, `expects ${what.join('; ')}, as on earlier Sundays`);
    else if (became === 'same')
      this.#say(song, 'is expected as on its sheet, by a look back at earlier Sundays');
    else if (became === 'late')
      this.#say(song, 'follows its sheet: the look back at earlier Sundays came too late');
    else this.#say(song, 'follows its sheet: the look back at earlier Sundays was no use');
  }

  #say(song: number, what: string): void {
    const title = this.#songs[song]?.title ?? '';
    this.#emit({ type: 'status', status: 'listening', detail: `"${title}" ${what}` });
  }

  #step(step: EarsServiceStep): void {
    this.#restarts = 0;
    if (this.#wire) this.#emit({ type: 'wire', direction: 'in', event: { ...step } });
    // What is sung is made out better by its letters, what is said by its words.
    const text = step.inSong ? step.heard : step.spoken;
    if (text !== '') {
      const sung = { startMs: step.at - 1200, endMs: step.at - 200 };
      this.#emit({ type: 'transcript', source: 'room', text, final: true, streamId: 'ears:service', sung });
    }
    const song = step.song === null ? undefined : this.#songs[step.song];
    if (song && step.slide !== null) {
      const { slide: index, word, sure, inSong } = step;
      this.#emit({ type: 'place', itemId: song.id, index, word, sure, inSong });
    }
    for (const { at, part } of step.parts) {
      this.#part = { part, at };
      this.#up = null;
      this.#emit({ type: 'part', part, atMs: at });
    }
    for (const due of step.due) {
      const item = this.#songs[due.song];
      if (!item) continue;
      if (due.slide !== null) this.#up = { song: due.song, slide: due.slide };
      const reason = REASONS[due.why] ?? due.why;
      this.#emit({ type: 'due', itemId: item.id, index: due.slide, atMs: due.at, reason, sure: step.sure });
    }
    this.#slow = step.took > SLOW_MS || step.behind > 0 ? this.#slow + 1 : 0;
    if (this.#slow === 5) {
      const message = `This computer is not keeping up: listening to one second takes ${step.took} ms. Slides will be late.`;
      this.#emit({ type: 'error', message, fatal: false });
    }
  }

  /** The process died: start it again and go on where the service was. */
  #again(why: string): void {
    if (!this.#listening) return; // it never started: `start` rejects with the reason
    this.#listening = false;
    this.#emit({ type: 'error', message: `The listener stopped: ${why}`, fatal: false });
    const wait = RESTART_MS[Math.min(this.#restarts, RESTART_MS.length - 1)]!;
    this.#restarts += 1;
    this.#emit({ type: 'status', status: 'reconnecting', detail: why });
    this.#timer = setTimeout(() => {
      this.#begin().catch((error: Error) => {
        this.#listening = true; // so that the next try is made too
        this.#again(error.message);
      });
    }, wait);
  }

  #emit(event: GuideEvent): void {
    for (const listener of [...this.#listeners]) listener(event);
  }
}
