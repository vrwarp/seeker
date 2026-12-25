import { describe, expect, it } from 'vitest';
import { measureSong, type Passage, type ScreenChange, total } from './measure.ts';

/** A passage of six seconds whose last word starts a second before its end. */
const sung = (slide: number | null, startMs: number, ms = 6000): Passage => ({
  slide,
  startMs,
  lastWordMs: startMs + ms - 1000,
  endMs: startMs + ms,
});
const at = (t: number, slide: number | null): ScreenChange => ({ t, slide });
/** Slides 0, 1 and 2, sung one after the other from ten seconds in. */
const THREE = [sung(0, 10_000), sung(1, 16_000), sung(2, 22_000)];
const arrivals = (song: ReturnType<typeof measureSong>) => song.passages.map((result) => result.arrival);

describe('when a slide arrives', () => {
  it('is ahead at half a second before the first word, and on time until half a second after', () => {
    const song = measureSong(THREE, [at(9500, 0), at(15_501, 1), at(22_500, 2)]);
    expect(arrivals(song)).toEqual(['ahead', 'in_time', 'in_time']);
    expect(song.passages.map((result) => result.leadMs)).toEqual([500, 499, -500]);
    expect(song.losses).toEqual([]);
    expect(song.time.rightMs).toBe(song.time.sungMs);
  });

  it('is late a moment after that, and the recovery counts from the half-second mark', () => {
    const song = measureSong(THREE, [at(9500, 0), at(18_000, 1), at(21_500, 2)]);
    expect(arrivals(song)).toEqual(['ahead', 'late', 'ahead']);
    expect(song.losses).toEqual([{ passage: 1, markMs: 16_500, recoveryMs: 1500, offSlide: false }]);
    expect(song.time.lateMs).toBe(1500);
    expect(song.wrong).toEqual([]);
  });

  it('asks for nothing when the same slide is sung again', () => {
    const song = measureSong(
      [sung(0, 10_000), sung(0, 16_000), sung(1, 22_000)],
      [at(9000, 0), at(21_500, 1)],
    );
    expect(arrivals(song)).toEqual(['ahead', 'held', 'ahead']);
    expect(total([song]).changes).toBe(2);
  });

  it('gives no credit for the slide a replay began with', () => {
    const song = measureSong(THREE, [at(0, 0), at(15_500, 1), at(21_500, 2)], { given: true });
    expect(arrivals(song)).toEqual(['given', 'ahead', 'ahead']);
  });
});

describe('a wrong slide', () => {
  it('counts once, for as long as it was up while words were sung', () => {
    const song = measureSong(THREE, [at(9500, 0), at(15_500, 7), at(19_000, 1), at(21_500, 2)]);
    expect(song.wrong).toEqual([{ t: 15_500, slide: 7, exposedMs: 2500 }]);
    expect(song.time.wrongMs).toBe(2500);
    expect(song.losses[0]?.recoveryMs).toBe(2500);
  });

  it('is not one passed through, one that only came too soon, or one over an instrumental', () => {
    const through = measureSong(THREE, [at(9500, 0), at(16_600, 5), at(16_800, 1), at(21_500, 2)]);
    expect(through.wrong).toEqual([]);
    const early = measureSong(THREE, [at(9500, 0), at(13_000, 1), at(21_500, 2)]);
    expect(early.wrong).toEqual([]);
    expect(early.time.earlyMs).toBe(2000);
    expect(arrivals(early)).toEqual(['ahead', 'ahead', 'ahead']);
    const idle = measureSong([sung(0, 10_000), sung(1, 30_000)], [at(9500, 0), at(18_000, 5), at(29_000, 1)]);
    expect(idle.wrong).toEqual([]);
  });

  it('is not the slide before staying too long, however long', () => {
    const song = measureSong(THREE, [at(9500, 0)]);
    expect(song.wrong).toEqual([]);
    expect(song.time.lateMs).toBe(9000);
  });
});

describe('getting lost', () => {
  it('is one loss until the screen is right again, whichever passage that is on', () => {
    const song = measureSong(THREE, [at(9500, 0), at(23_500, 2)]);
    expect(arrivals(song)).toEqual(['ahead', 'never', 'late']);
    expect(song.losses).toEqual([{ passage: 1, markMs: 16_500, recoveryMs: 7000, offSlide: false }]);
  });

  it('is never recovered when the song ends first', () => {
    const totals = total([measureSong(THREE, [at(9500, 0), at(15_500, 1), at(30_000, 2)])]);
    expect(totals).toMatchObject({ losses: 1, recovered: 0, neverRecovered: 1, neverRecoveredOffSlide: 0 });
  });

  it('is counted apart when words that are on no slide had a part in it', () => {
    const passages = [sung(0, 10_000), sung(null, 16_000), sung(2, 22_000)];
    const totals = total([measureSong(passages, [at(9500, 0)])]);
    expect(totals).toMatchObject({ neverRecovered: 0, neverRecoveredOffSlide: 1, changes: 2 });
    expect(totals.offSlide).toEqual({ count: 1, ms: 6000, songsEndingSo: 0 });
  });

  it('does not blame the screen for words that are on no slide', () => {
    const song = measureSong([sung(0, 10_000), sung(null, 16_000)], [at(9500, 0)]);
    expect(song.losses).toEqual([]);
    expect(song.time.sungMs).toBe(4500);
    expect(song.offSlide.toTheEnd).toBe(true);
  });
});

it('keeps a passage with doubtful timing as context and does not judge it', () => {
  const song = measureSong(
    [THREE[0]!, { ...THREE[1]!, sure: false }, THREE[2]!],
    [at(9500, 0), at(21_500, 2)],
  );
  expect(arrivals(song)).toEqual(['ahead', 'not_judged', 'ahead']);
  expect(song.losses).toEqual([]);
  expect(total([song]).notJudged).toBe(1);
});

it('accounts for every moment of singing between the marks and the last words', () => {
  const song = measureSong(THREE, [
    at(9500, 0),
    at(13_000, 1),
    at(15_000, null),
    at(17_500, 7),
    at(18_500, 1),
  ]);
  const { sungMs, ...parts } = song.time;
  expect(Object.values(parts).reduce((sum, ms) => sum + ms, 0)).toBe(sungMs);
});
