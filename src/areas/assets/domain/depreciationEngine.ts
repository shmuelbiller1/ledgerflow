import type { FixedAsset } from '../../../model/operations';

/**
 * Fixed-asset depreciation (R-06), in integer cents and whole months, no time zones.
 * Convention: depreciation starts in the month after the purchase month and runs for the useful
 * life; the last month takes the rounding difference, so the total is exactly cost − salvage.
 * - straight-line: the same amount every month;
 * - declining-balance (double declining): 2 / (life in months) of the remaining book value each
 *   month, never below salvage, the rest in the last month.
 * The month-end run (src/areas/assets/server/depreciationService.ts) posts, per asset, the
 * difference between depreciationThrough(asset, month) and what was posted before, so running a
 * month twice posts nothing and a missed month is caught up.
 *
 * FA-01: a cost capitalized after purchase (asset.costaddition) depreciates PROSPECTIVELY over the
 * life remaining on the month it was capitalized (IAS 16 ¶55 / IAS 8 ¶36–37): each addition gets its
 * own component schedule from its own month to the end of the original useful life, never a
 * retroactive catch-up to the purchase date. An addition capitalized at or after the end of the
 * original life is expensed in the month it was capitalized.
 */

export interface DepreciationPeriodEntry {
  periodDate: string;
  depreciationAmountCents: number;
  accumulatedDepreciationCents: number;
  bookValueCents: number;
}

const monthIndex = (ymd: string) => {
  const [y, m] = ymd.slice(0, 7).split('-').map(Number);
  return y * 12 + (m - 1);
};

const lifeMonths = (asset: Pick<FixedAsset, 'usefulLifeYears'>) => asset.usefulLifeYears > 0 ? Math.max(1, Math.round(asset.usefulLifeYears * 12)) : 0;

/** F-5: the day depreciation starts. A waiting bought asset starts in its in-service month; legacy assets start after purchase. */
const partMonthStart = (asset: FixedAsset) => asset.placedInService?.partMonth === true && asset.status !== 'in_progress';
const serviceStartDate = (asset: FixedAsset) => partMonthStart(asset) ? (asset.placedInService?.date || asset.purchaseDate) : asset.purchaseDate;

/** The asset's original purchase cost: the current basis minus what was capitalized as additions (FA-01). */
function originalCost(asset: FixedAsset): number {
  const additions = costAdditionsOf(asset).reduce((sum, a) => sum + a.amountCents, 0);
  return Math.max(0, (asset.purchasePriceCents || 0) - additions);
}

/** Depreciation for each month of the useful life (month 1 = the month after the purchase). */
function monthlyAmounts(asset: FixedAsset): number[] {
  const cost = originalCost(asset);
  const salvage = Math.min(asset.salvageValueCents || 0, cost);
  const depreciable = Math.max(0, cost - salvage);
  const months = lifeMonths(asset);
  if (months <= 0) return [];
  const amounts: number[] = [];
  let accumulated = 0;
  for (let n = 1; n <= months; n++) {
    let amount: number;
    if (n === months) {
      amount = depreciable - accumulated;
    } else if (asset.depreciationMethod === 'declining-balance') {
      const book = cost - accumulated;
      amount = Math.min(Math.round((book * 2) / months), depreciable - accumulated);
    } else {
      amount = Math.min(Math.round(depreciable / months), depreciable - accumulated);
    }
    amount = Math.max(0, amount);
    accumulated += amount;
    amounts.push(amount);
  }
  return amounts;
}

/** A capitalized addition's own schedule: the month it was capitalized to the end of the original life. */
function additionMonthlyAmounts(asset: FixedAsset, addition: { date: string; amountCents: number }): Array<{ monthIndex: number; amountCents: number }> {
  const amount = Math.max(0, addition.amountCents || 0);
  // X-09: placing a built asset in service moves its purchaseDate to the in-service day, so the
  // original life always runs from purchaseDate (placedInService.startedOn is when building began)
  const startDate = serviceStartDate(asset);
  const lifeMonthsOfAsset = lifeMonths(asset);
  if (!amount || !startDate || lifeMonthsOfAsset <= 0) return [];
  const lifeEnd = monthIndex(startDate) + lifeMonthsOfAsset; // the original schedule's last month
  // a cost capitalized before the asset was in service (a construction cost dated before purchaseDate,
  // which placing in service moves to the commissioning day) starts with the original schedule's first
  // month, never while the asset is still being built (IAS 16 ¶55). F-5: a bought asset waiting for
  // service starts in the month it is placed in service, so its first part month is month one.
  const start = String(addition.date || '').slice(0, 10) < String(startDate).slice(0, 10) ? monthIndex(startDate) + (partMonthStart(asset) ? 0 : 1) : monthIndex(addition.date);
  const remaining = lifeEnd - start + 1; // months from the addition's month to the life end, inclusive
  if (remaining <= 0) {
    // the original life has run out: the addition is expensed in the month it was capitalized
    return [{ monthIndex: start, amountCents: amount }];
  }
  const amounts: number[] = [];
  let accumulated = 0;
  for (let n = 1; n <= remaining; n++) {
    let part: number;
    if (n === remaining) {
      part = amount - accumulated;
    } else if (asset.depreciationMethod === 'declining-balance') {
      const book = amount - accumulated;
      part = Math.min(Math.round((book * 2) / remaining), amount - accumulated);
    } else {
      part = Math.min(Math.round(amount / remaining), amount - accumulated);
    }
    part = Math.max(0, part);
    accumulated += part;
    amounts.push(part);
  }
  return amounts.map((part, i) => ({ monthIndex: start + i, amountCents: part }));
}

/** The asset's capitalized additions, oldest first. */
function costAdditionsOf(asset: FixedAsset): Array<{ date: string; amountCents: number }> {
  return (Array.isArray(asset.costAdditions) ? asset.costAdditions : [])
    .filter((a): a is { date: string; amountCents: number } => !!a && typeof a.date === 'string' && typeof a.amountCents === 'number' && a.amountCents > 0);
}

/** The original schedule's month amounts keyed by their month index (month 1 = month after purchase, or after placed-in-service). */
function originalSchedule(asset: FixedAsset): Array<{ monthIndex: number; amountCents: number }> {
  // X-09: an asset built before being placed in service depreciates from the day it was placed in
  // service (IAS 16 ¶55) — placeInServiceService sets purchaseDate to that day; placedInService.startedOn
  // records when building began and must not start the schedule
  const startDate = serviceStartDate(asset);
  if (!startDate) return [];
  const start = monthIndex(startDate);
  if (!partMonthStart(asset)) return monthlyAmounts(asset).map((amount, i) => ({ monthIndex: start + i + 1, amountCents: amount }));
  // F-5: a bought asset placed in service starts in that month and that part month takes a share of
  // the month's amount by the days in service; the last month takes the rounding difference.
  const months = lifeMonths(asset);
  if (months <= 0) return [];
  const cost = originalCost(asset);
  const salvage = Math.min(asset.salvageValueCents || 0, cost);
  const depreciable = Math.max(0, cost - salvage);
  if (depreciable <= 0) return [];
  const monthly = Math.round(depreciable / months);
  const [y, m, d] = startDate.slice(0, 10).split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = Math.min(Math.max(d || 1, 1), daysInMonth);
  const inServiceDays = daysInMonth - day + 1;
  const first = months === 1 ? depreciable : Math.round((monthly * inServiceDays) / daysInMonth);
  const out: Array<{ monthIndex: number; amountCents: number }> = [];
  let accumulated = 0;
  for (let i = 0; i < months; i++) {
    let amount: number;
    if (i === months - 1) amount = depreciable - accumulated;
    else if (i === 0) amount = Math.min(first, depreciable - accumulated);
    else amount = Math.min(monthly, depreciable - accumulated);
    amount = Math.max(0, amount);
    accumulated += amount;
    out.push({ monthIndex: start + i, amountCents: amount });
  }
  return out;
}

/** Every scheduled depreciation month of the asset: the purchase schedule plus each addition's own. */
function allSchedule(asset: FixedAsset): Array<{ monthIndex: number; amountCents: number }> {
  if (asset.status === 'in_progress') return [];
  return [
    ...originalSchedule(asset),
    ...costAdditionsOf(asset).flatMap(addition => additionMonthlyAmounts(asset, addition)),
  ].sort((a, b) => a.monthIndex - b.monthIndex);
}

/** Depreciation that should have been posted through the end of a YYYY-MM month. */
export function depreciationThrough(asset: FixedAsset, month: string): number {
  // X-09: still being built: nothing depreciates until it is placed in service
  if (!asset.purchaseDate || asset.status === 'in_progress') return 0;
  const target = monthIndex(`${month}-01`);
  return allSchedule(asset)
    .filter(slot => slot.monthIndex <= target)
    .reduce((sum, slot) => sum + slot.amountCents, 0);
}

/** The full schedule, one entry per month (dated the 1st of the month after each elapsed month). */
export function calculateStraightLineDepreciation(asset: FixedAsset): DepreciationPeriodEntry[] {
  if (asset.status === 'in_progress') return [];
  const cost = asset.purchasePriceCents || 0;
  const salvage = asset.salvageValueCents || 0;
  let accumulated = 0;
  return allSchedule({ ...asset, depreciationMethod: 'straight-line' }).map(slot => {
    accumulated += slot.amountCents;
    return {
      periodDate: `${Math.floor(slot.monthIndex / 12)}-${String((slot.monthIndex % 12) + 1).padStart(2, '0')}-01`,
      depreciationAmountCents: slot.amountCents,
      accumulatedDepreciationCents: accumulated,
      bookValueCents: Math.max(salvage, cost - accumulated),
    };
  });
}

export interface ScheduleMonth { month: string; amountCents: number; accumulatedCents: number; bookValueCents: number; posted: boolean }
export interface ScheduleYear { year: string; amountCents: number; accumulatedCents: number; bookValueCents: number; months: number; posted: boolean }

/**
 * X-02: the whole schedule by the asset's own method, one row per month from the month after the
 * purchase to the end of its life; `posted` for the months the month-end run already covered.
 * FA-01: cost additions appear as their own months on the same schedule.
 */
export function depreciationSchedule(asset: FixedAsset): ScheduleMonth[] {
  if (!asset.purchaseDate || asset.status === 'in_progress') return [];
  const cost = asset.purchasePriceCents || 0;
  const postedThrough = asset.depreciatedThrough ? monthIndex(`${asset.depreciatedThrough}-01`) : -1;
  let accumulated = 0;
  return allSchedule(asset).map(slot => {
    accumulated += slot.amountCents;
    return {
      month: `${Math.floor(slot.monthIndex / 12)}-${String((slot.monthIndex % 12) + 1).padStart(2, '0')}`,
      amountCents: slot.amountCents, accumulatedCents: accumulated, bookValueCents: cost - accumulated,
      posted: slot.monthIndex <= postedThrough,
    };
  });
}

/** The schedule added up by calendar year (amounts for the year; accumulated and book value at its last month). */
export function scheduleByYear(months: ScheduleMonth[]): ScheduleYear[] {
  const years = new Map<string, ScheduleYear>();
  for (const m of months) {
    const year = m.month.slice(0, 4);
    const row = years.get(year) || { year, amountCents: 0, accumulatedCents: 0, bookValueCents: 0, months: 0, posted: true };
    row.amountCents += m.amountCents;
    row.accumulatedCents = m.accumulatedCents;
    row.bookValueCents = m.bookValueCents;
    row.months++;
    row.posted = row.posted && m.posted;
    years.set(year, row);
  }
  return [...years.values()];
}
