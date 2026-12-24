/**
 * What one unit of an item costs, and how that cost follows the stock. Everything that values stock (a sale, a count, a
 * move, a revaluation, the valuation report) takes the cost from here, so that what is on hand at its unit cost stays
 * equal to what the books carry it at.
 */
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

type Costed = { unitCostCents?: unknown; unitCostMicroCents?: unknown } | null | undefined;

/**
 * INV-02: the moving average is carried at full precision, not rounded to whole cents on the item, so
 * that a sale of a fractionally-priced lot takes the whole lot's value out of inventory. The stored
 * unit cost is still rounded to cents for display; the exact figure lives in `unitCostMicroCents`
 * (unit cost in millionths of a cent), falling back to the rounded value when it is absent.
 */
export function unitCostMicroCentsOf(item: Costed): number {
  const exact = item?.unitCostMicroCents;
  const cents = Math.round(Number(item?.unitCostCents) || 0);
  if (typeof exact === 'number' && Number.isFinite(exact)) {
    // INV-02 P1: a revaluation that updated unitCostCents without syncing unitCostMicroCents
    // leaves the stored micro-cent figure stale. Detect the inconsistency and prefer the
    // rounded cent value the revaluation wrote, rather than the stale micro-cent figure.
    if (Math.round(exact / 1_000_000) !== cents) return cents * 1_000_000;
    return exact;
  }
  return cents * 1_000_000;
}

/** The unit cost in cents, with its fraction: 1000 units at 3.337 are 33.37, not 33.00. For a value, never for display. */
export const exactUnitCost = (item: Costed): number => unitCostMicroCentsOf(item) / 1_000_000;

/** The two cost fields of an item, always written together. */
export const costFields = (microCents: number) => ({ unitCostCents: Math.round(microCents / 1_000_000), unitCostMicroCents: Math.round(microCents) });

/**
 * The moving-average cost after units come in (or go back) at a value: what was on hand (never below zero) at the old
 * cost plus the value, over what is on hand after.
 * INV-02: the stored figure is kept at micro-cent precision rather than rounded to whole cents.
 */
export function movingAverageCents(before: number, costCents: number, valueCents: number, after: number): number {
  return Math.round((Math.max(0, before) * costCents + valueCents) / after);
}

export type CostMove = 'by value' | 'by value unless it is the average' | 'at the average';

/**
 * The average cost while the moves of one request go by; the EG-1 replay (repostService.ts) runs the whole history through
 * the same class, so a replay with nothing backdated finds the very same figures.
 *
 * It follows the value on hand, not each step alone: a bill that is corrected takes its old units out before the new ones
 * come in, and with half of them sold already that passes below zero on the way. What is on hand after is worth what it
 * was before, plus everything that came in, less everything that left.
 */
export class RunningAverage {
  /** in millionths of a cent, as the unit cost is */
  private value: number;
  constructor(public quantity: number, public cost: number) { this.value = Math.max(0, quantity) * cost; }

  move(quantity: number, valueCents: number, how: CostMove): void {
    const after = round6(this.quantity + quantity);
    const isAverage = how === 'at the average' || (how !== 'by value' && Math.round(Math.abs(quantity) * this.cost / 1_000_000) === Math.abs(valueCents));
    if (isAverage) this.value = Math.max(0, after) * this.cost;
    else {
      this.value += valueCents * 1_000_000;
      // a value still below zero on the way (the units of a corrected bill, sold at more than the new price) is made up
      // by the moves to come, so it is kept
      if (after > 0) {
        this.cost = Math.max(0, Math.round(this.value / after));
        if (this.value >= 0) this.value = after * this.cost;
      }
    }
    this.quantity = after;
  }

  /** Between two requests: stock at or below zero is worth nothing, as the item keeps only its quantity and its cost. */
  settle(): void { this.value = Math.max(0, this.quantity) * this.cost; }
}
