/**
 * D-55: the cash runway chart — the cash balance month by month if spending carries on at the average burn,
 * from the bank balances now until it runs out. The same two figures as the "Cash Runway" card
 * (`computeChartsData`: total cash in the cash accounts, average monthly operating expenses), so the chart
 * and the card always agree: the line reaches zero at `runwayMonths`.
 */
import { addToDateISO } from './calendarDate';

export const RUNWAY_MAX_MONTHS = 36;

export interface RunwayPoint {
  id: string;
  /** YYYY-MM */
  label: string;
  /** projected cash at the start of the month, minor units of the books */
  cents: number;
  [key: string]: string | number;
}

export interface RunwayProjection {
  points: RunwayPoint[];
  /**
   * the month the cash runs out in (YYYY-MM): the last month that starts with cash, whose spending takes it to zero
   * or below. Null if the cash outlasts the chart or there is no burn. (Not the first month starting below zero,
   * which is a month later: Codex on #1170.)
   */
  runsOutIn: string | null;
  /** true when there is cash and spending but it lasts past the chart's last month */
  beyondChart: boolean;
}

/**
 * `startMonth` (YYYY-MM) holds today's cash; each later month starts `avgBurnCents` lower. The projection stops
 * at the first month that starts at or below zero (that point is drawn, so the line meets the axis), or after
 * `maxMonths` months. No cash or no spending: no projection.
 */
export function cashRunwayProjection(totalCashCents: number, avgBurnCents: number, startMonth: string, maxMonths = RUNWAY_MAX_MONTHS): RunwayProjection {
  const none = { points: [], runsOutIn: null, beyondChart: false };
  if (!/^\d{4}-\d{2}$/.test(startMonth) || !Number.isFinite(totalCashCents) || !Number.isFinite(avgBurnCents)) return none;
  if (totalCashCents <= 0 || avgBurnCents <= 0) return none;
  const points: RunwayPoint[] = [];
  for (let k = 0; k <= maxMonths; k++) {
    const label = addToDateISO(`${startMonth}-01`, { months: k }).slice(0, 7);
    const cents = totalCashCents - k * avgBurnCents;
    points.push({ id: label, label, cents });
    if (cents <= 0) return { points, runsOutIn: points[points.length - 2].label, beyondChart: false };
  }
  return { points, runsOutIn: null, beyondChart: true };
}
