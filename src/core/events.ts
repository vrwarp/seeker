/**
 * The event log: everything that happens while Seeker follows a service, in order, with times.
 *
 * One stream feeds the journal file, the console, the durable record and the tests. A late listener can ask for
 * the recent past, which is how a console that connects mid-service fills its screen.
 */

import { type Clock, systemClock } from './clock.ts';
import type { SeekerEvent, SeekerEventBody, SeekerEventListener } from './types.ts';

export class EventLog {
  readonly #clock: Clock;
  readonly #origin: number;
  readonly #listeners = new Set<SeekerEventListener>();
  readonly #recent: SeekerEvent[] = [];
  readonly #keep: number;
  #seq = 0;

  constructor(clock: Clock = systemClock, keep = 2000) {
    this.#clock = clock;
    this.#origin = clock.now();
    this.#keep = keep;
  }

  /** Milliseconds since the log began, on the engine clock. */
  now(): number {
    return Math.round(this.#clock.now() - this.#origin);
  }

  emit(body: SeekerEventBody): SeekerEvent {
    this.#seq += 1;
    const event = {
      ...body,
      seq: this.#seq,
      t: this.now(),
      at: this.#clock.wall().toISOString(),
    } as SeekerEvent;
    // Wire frames are numerous and only useful live; they are not kept for late listeners.
    if (event.type !== 'brain.wire' && event.type !== 'audio.level') {
      this.#recent.push(event);
      if (this.#recent.length > this.#keep) this.#recent.splice(0, this.#recent.length - this.#keep);
    }
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // One listener's failure must not silence the others.
      }
    }
    return event;
  }

  on(listener: SeekerEventListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Events after `afterSeq`, oldest first, as far back as the log remembers. */
  recent(afterSeq = 0): SeekerEvent[] {
    return this.#recent.filter((event) => event.seq > afterSeq);
  }
}
