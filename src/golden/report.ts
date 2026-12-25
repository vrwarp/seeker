/** The measures as text: one column for each screen measured, so that Seeker stands beside the operator. */

import type { Totals } from './measure.ts';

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
  const widths = cells[0]!.map((_, at) => Math.max(...cells.map((row) => row[at]!.length)));
  return cells
    .map((row) =>
      row.map((cell, at) => (at === 0 ? cell.padEnd(widths[at]!) : cell.padStart(widths[at]!))).join('   '),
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
