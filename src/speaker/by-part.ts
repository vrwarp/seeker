/** Several followers of speakers as one: each has its own parts of the service, and its own money. */

import type { ServicePart, SpeakerContext, SpeakerFollower, SpeakerRun } from '../core/types.ts';
import type { Budget } from './follower.ts';

type Follower = Pick<SpeakerFollower, 'follows' | 'begin'> & { readonly budget: Budget };

export class FollowersByPart implements Pick<SpeakerFollower, 'follows' | 'begin'> {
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

  begin(part: ServicePart, context: SpeakerContext): SpeakerRun {
    const follower = this.#followers.find((each) => each.follows(part));
    if (!follower) throw new Error(`The slides of this part cannot be followed: ${part}`);
    return follower.begin(part, context);
  }
}
