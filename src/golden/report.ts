/** The measures as text: one column for each screen measured, so that Seeker stands beside the operator. */

import type { ComparedRow } from './compare.ts';
import { percentile, type Totals, type Unscripted } from './measure.ts';

export function formatTotals(columns: readonly { name: string; totals: Totals }[]): string {
  const of = (part: number, whole: number) =>
    `${part}${whole > 0 ? ` (${Math.round((100 * part) / whole)}%)` : ''}`;
  const rows: [string, (t: Totals) => string][] = [
    ['Songs', (t) => String(t.songs)],
    ['Slide changes the singing called for', (t) => String(t.changes)],
    ['  on time', (t) => of(t.ahead + t.inTime, t.changes)],
    ['    half a second ahead or more', (t) => of(t.ahead, t.changes)],
    ['    from there to half a second after', (t) => of(t.inTime, t.changes)],
    ['  late', (t) => of(t.late, t.changes)],
    ['  not up before the singing moved on', (t) => of(t.never, t.changes)],
    ['Lead over the first word, median', (t) => signed(t.medianLeadMs)],
    ['  nine in ten at least', (t) => signed(t.worstTenthLeadMs)],
    ['Wrong slides shown', (t) => String(t.wrongSlides)],
    ['Times the half-second mark was missed and lost', (t) => String(t.losses)],
    ['  recovered', (t) => of(t.recovered, t.losses)],
    ['    after the mark, median', (t) => seconds(t.medianRecoveryMs)],
    ['    nine in ten within', (t) => seconds(t.worstTenthRecoveryMs)],
    ['  never recovered', (t) => of(t.neverRecovered, t.losses)],
    ['  never recovered, words on no slide involved', (t) => of(t.neverRecoveredOffSlide, t.losses)],
    ['While words were sung: right slide', (t) => share(t.time.rightMs, t)],
    ['  the one before, still up', (t) => share(t.time.lateMs, t)],
    ['  the next one, too soon', (t) => share(t.time.earlyMs, t)],
    ['  a wrong one', (t) => share(t.time.wrongMs, t)],
    ['  none', (t) => share(t.time.blankMs, t)],
  ];
  const cells = [
    ['', ...columns.map((column) => column.name)],
    ...rows.map(([label, value]) => [label, ...columns.map((column) => value(column.totals))]),
  ];
  return aligned(cells, 1);
}

/** One line for each combination, for telling at a glance which works best. */
export function formatComparison(rows: readonly ComparedRow[]): string {
  const missed = ({ late, never, changes }: { late: number; never: number; changes: number }) =>
    changes === 0 ? 'n/a' : `${Math.round((100 * (late + never)) / changes)}% of ${changes}`;
  const columns: [string, (row: ComparedRow) => string][] = [
    ['case', (row) => row.case],
    ['ears', (row) => row.ears],
    ['follower', (row) => row.follower ?? ''],
    ['timekeeper', (row) => row.timekeeper ?? ''],
    ['late or never', ({ totals }) => missed(totals)],
    ['after short pauses', (row) => missed(row.shortPauses)],
    ['median lead', ({ totals }) => signed(totals.medianLeadMs)],
    ['wrong a song', ({ totals }) => (totals.wrongSlides / Math.max(1, totals.songs)).toFixed(1)],
    ['wrong time', ({ totals }) => share(totals.time.wrongMs, totals)],
    ['recovery', ({ totals }) => seconds(totals.medianRecoveryMs)],
    ['worst tenth', ({ totals }) => seconds(totals.worstTenthRecoveryMs)],
    ['never recovered', ({ totals }) => `${totals.neverRecovered} of ${totals.losses}`],
  ];
  return aligned([columns.map(([name]) => name), ...rows.map((row) => columns.map(([, of]) => of(row)))], 4);
}

/** What the screen did while words were sung that are on no slide. Empty when there were none anywhere. */
export const formatMissingWords = (rows: readonly ComparedRow[]): string =>
  formatUnscripted('words on no slide', rows, (row) => row.missingWords);

/** The same while somebody spoke. */
export const formatSpeech = (rows: readonly ComparedRow[]): string =>
  formatUnscripted('during speech', rows, (row) => row.speech);

function formatUnscripted(
  title: string,
  rows: readonly ComparedRow[],
  of: (row: ComparedRow) => readonly Unscripted[],
): string {
  const some = rows.filter((row) => of(row).length > 0);
  if (some.length === 0) return '';
  const each = (stretches: readonly Unscripted[], pick: (stretch: Unscripted) => number) =>
    (stretches.reduce((sum, stretch) => sum + pick(stretch), 0) / stretches.length).toFixed(1);
  const back = (stretches: readonly Unscripted[], q: number) =>
    seconds(
      percentile(
        stretches.flatMap(({ backMs }) => (backMs === null ? [] : [backMs])),
        q,
      ),
    );
  const figures: [string, (stretches: readonly Unscripted[]) => string][] = [
    ['times', (all) => String(all.length)],
    ['changes in each', (all) => each(all, ({ changes }) => changes)],
    ['to a wrong slide', (all) => each(all, ({ astray }) => astray)],
    ['none wrong', (all) => `${all.filter(({ astray }) => astray === 0).length} of ${all.length}`],
    ['right slide after', (all) => back(all, 0.5)],
    ['worst tenth', (all) => back(all, 0.9)],
    [
      'never',
      (all) => {
        const returns = all.filter((stretch) => stretch.returns);
        return `${returns.filter(({ backMs }) => backMs === null).length} of ${returns.length}`;
      },
    ],
  ];
  return aligned(
    [
      [title, 'ears', 'follower', 'timekeeper', ...figures.map(([name]) => name)],
      ...some.map((row) => [
        row.case,
        row.ears,
        row.follower ?? '',
        row.timekeeper ?? '',
        ...figures.map(([, figure]) => figure(of(row))),
      ]),
    ],
    4,
  );
}

/** Columns lined up: the first `names` of them on the left, figures on the right. */
function aligned(cells: readonly string[][], names: number): string {
  const widths = cells[0]!.map((_, at) => Math.max(...cells.map((row) => row[at]!.length)));
  return cells
    .map((row) =>
      row.map((cell, at) => (at < names ? cell.padEnd(widths[at]!) : cell.padStart(widths[at]!))).join('   '),
    )
    .map((line) => line.trimEnd())
    .join('\n');
}

const share = (ms: number, t: Totals) =>
  t.time.sungMs === 0 ? 'n/a' : `${((100 * ms) / t.time.sungMs).toFixed(1)}%`;

const seconds = (ms: number | null) => (ms === null ? 'n/a' : `${(ms / 1000).toFixed(1)} s`);

const signed = (ms: number | null) =>
  ms === null
    ? 'n/a'
    : Math.abs(ms) < 50
      ? 'none'
      : `${(Math.abs(ms) / 1000).toFixed(1)} s ${ms > 0 ? 'ahead' : 'after'}`;
