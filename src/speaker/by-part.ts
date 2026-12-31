/** Several followers of speakers as one: each has its own parts of the service, and its own money. */

import type { Deck, ServicePart, SpeakerContext, SpeakerFollower, SpeakerRun } from '../core/types.ts';
import type { Budget } from './follower.ts';

type Follower = Pick<SpeakerFollower, 'follows' | 'begin' | 'prepare'> & { readonly budget: Budget };

export class FollowersByPart implements Pick<SpeakerFollower, 'follows' | 'begin' | 'prepare'> {
  readonly #followers: readonly Follower[];

  constructor(followers: readonly Follower[]) {
    this.#followers = followers;
  }

  /** What was spent before Seeker went down. Whose it was is not known: each is taken to have spent it. */
  resume(spentUsd: number): void {
    for (const { budget } of this.#followers) budget.resume(spentUsd);
  }

  follows(part: ServicePart): boolean {
    return this.#followers.some((follower) => follower.follows(part));
  }

  async prepare(
    decks: ReadonlyMap<ServicePart, Deck>,
    note: (text: string) => void,
    signal: AbortSignal,
  ): Promise<void> {
    // One after the other: what one has read, the next finds.
    for (const follower of this.#followers) await follower.prepare(decks, note, signal);
  }

  begin(part: ServicePart, context: SpeakerContext): SpeakerRun {
    const follower = this.#followers.find((each) => each.follows(part));
    if (!follower) throw new Error(`The slides of this part cannot be followed: ${part}`);
    return follower.begin(part, context);
  }
}
