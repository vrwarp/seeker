/**
 * Combinations of ears, follower and timekeeper over the same songs, measured by the same rules.
 *
 * Everything is replayed from words already known, so it is free and quick: there is no way from here to a
 * model. The mistakes put in are the same for every combination, song by song.
 */

import type { SeekerEvent } from '../core/types.ts';
import type { EnginePolicy } from '../engine/engine.ts';
import { type Damage, damageHearing, damagePlan, type HeardStep, sungWithout } from './damage.ts';
import { type GoldenSong, itemOf, operatorScreen, truthOf } from './dataset.ts';
import {
  measureSong,
  duringSpeech,
  missingWords,
  shortPauses,
  type SongMeasure,
  total,
  type Totals,
  type Unscripted,
} from './measure.ts';
import { type FollowingParts, replayScripted, screenOf } from './replay.ts';
import { addSpeech, type Speech } from './speech.ts';

export interface Combination {
  ears: string;
  follower: string;
  timekeeper: string;
  parts: FollowingParts;
  /** What these ears heard of a song. */
  heard: (song: GoldenSong) => readonly HeardStep[];
  /** How long after the singing these ears usually have a word, when that is known. */
  delayMs?: number;
}

/** Something that goes wrong, by a name to find it by in the table. */
export interface Case {
  name: string;
  damage: Damage;
  /** How many times each song is sung, each time with other mistakes. */
  times: number;
}

export interface ComparedRow {
  case: string;
  ears: string;
  /** Null for the operator, who needs neither. */
  follower: string | null;
  timekeeper: string | null;
  totals: Totals;
  shortPauses: ReturnType<typeof shortPauses>;
  /** One entry for each stretch of words that are on no slide. */
  missingWords: Unscripted[];
  /** One entry for each prayer and each word of encouragement put in. */
  speech: (Speech & Unscripted)[];
}

export async function compare(
  songs: readonly GoldenSong[],
  cases: readonly Case[],
  combinations: readonly Combination[],
  options: { arrangement: boolean; policy: Partial<EnginePolicy> },
): Promise<ComparedRow[]> {
  const row = (
    names: Pick<ComparedRow, 'case' | 'ears' | 'follower' | 'timekeeper'>,
    measures: readonly SongMeasure[],
    missing: Unscripted[],
    speech: (Speech & Unscripted)[] = [],
  ): ComparedRow => ({
    ...names,
    totals: total(measures),
    shortPauses: shortPauses(measures),
    missingWords: missing,
    speech,
  });

  const rows = [
    row(
      { case: 'as it was', ears: 'operator', follower: null, timekeeper: null },
      songs.map((song) => measureSong(truthOf(song), operatorScreen(song))),
      songs.flatMap((song) => missingWords(truthOf(song), operatorScreen(song))),
    ),
  ];
  for (const { name, damage, times } of cases) {
    for (const { ears, follower, timekeeper, parts, heard, delayMs } of combinations) {
      const measures: SongMeasure[] = [];
      const missing: Unscripted[] = [];
      const spoken: (Speech & Unscripted)[] = [];
      for (let time = 1; time <= times; time += 1) {
        for (const song of songs) {
          // By the song's name and not its place in the list, so that it is the same with fewer songs.
          const seed = `${time}/${song.service}/${song.id}`;
          const right = itemOf(song, { arrangement: true });
          const item = damagePlan(itemOf(song, options), damage, seed, right.arrangement);
          const singing = addSpeech(
            { steps: heard(song), sung: truthOf(song), lengthMs: song.clip.endMs - song.clip.startMs },
            right,
            damage,
            seed,
          );
          const events: SeekerEvent[] = [];
          await replayScripted(damageHearing(singing.steps, damage, seed), singing.lengthMs, {
            item,
            policy: options.policy,
            onEvent: (event) => events.push(event),
            ...parts,
            ...(delayMs === undefined ? {} : { delayMs: delayMs + (damage.delayMs ?? 0) }),
          });
          const sung = sungWithout(singing.sung, item);
          measures.push(measureSong(sung, screenOf(events), { given: true }));
          missing.push(...missingWords(sung, screenOf(events)));
          spoken.push(...duringSpeech(sung, screenOf(events), singing.speech));
        }
      }
      rows.push(row({ case: name, ears, follower, timekeeper }, measures, missing, spoken));
    }
  }
  return rows;
}
