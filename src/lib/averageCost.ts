import Decimal from 'decimal.js';
import { roundCents } from './cents';

/**
 * The moving average of an item, in one place. It is kept in millionths of a cent beside the rounded cost (INV-02), and it
 * always says the same as the books: units on hand × average = what the item's moves put into Inventory. So every move that
 * carries a value (a sale, goods coming back, a count, a purchase, or any of them undone) goes through `averageAfter`, also
 * a sale: a lot of 3 for 1.00 leaves at 0.33, 0.34 and 0.33, and the last unit takes what is left.
 */
const MICRO = 1_000_000;
/** metadata.type of an entry that corrects a cost after a backdated change (repostService.ts). */
export const REPOST_COGS_TYPE = 'repost-cogs-adjust';
const round6 = (n: number) => Math.round(n * MICRO) / MICRO;

/** The exact average of an item; its cost in whole cents where that is newer than the exact one, or the only one. */
export function unitCostMicroCentsOf(item: { unitCostCents?: unknown; unitCostMicroCents?: unknown } | null | undefined): number {
  const exact = item?.unitCostMicroCents;
  const cents = Math.round(Number(item?.unitCostCents) || 0);
  // INV-02 P1: a write of the cost in cents alone leaves the exact figure behind
  return typeof exact === 'number' && Number.isFinite(exact) && Math.round(exact / MICRO) === cents ? exact : cents * MICRO;
}

/** The exact average in cents, with its fraction: only to multiply by units, never to show or store. */
export const exactUnitCostCents = (item: Parameters<typeof unitCostMicroCentsOf>[0]): number => unitCostMicroCentsOf(item) / MICRO;

/** What this many units are worth at the average, in whole cents (units going out: below zero). Decimal: 1.005 × 100 is 100.5. */
export const valueOfUnits = (quantity: number, micro: number): number => Math.sign(quantity) * roundCents(new Decimal(Math.abs(quantity)).mul(micro).div(MICRO).toString()) || 0;

/** What an item's stock is worth at its exact average, as the books carry it (nothing below zero on hand). */
export const stockWorthCents = (item: { quantityAtHand?: unknown; unitCostCents?: unknown; unitCostMicroCents?: unknown }): number =>
  Math.max(0, valueOfUnits(Number(item.quantityAtHand) || 0, unitCostMicroCentsOf(item)));

/**
 * The average once `quantity` units moved at a value. With nothing left on hand it stays what it was: the last known cost.
 * Units sold below zero went out at a guess. When goods come in and the guess was too high to leave a value for what is on
 * hand, the goods stand at their own price (counting or revaluing the item then clears the rest).
 */
export function averageAfter(before: number, micro: number, quantity: number, valueCents: number): number {
  const after = round6(before + quantity);
  if (after <= 0) return micro;
  const worth = before * micro + valueCents * MICRO;
  // within half a cent of nothing is nothing: the average itself is rounded
  if (worth > -MICRO / 2) return Math.max(0, Math.round(worth / after));
  return quantity > 0 && valueCents >= 0 ? Math.round((valueCents * MICRO) / quantity) : micro;
}

/** The two cost fields of an item, for its record. */
export const costFields = (micro: number) => ({ unitCostCents: Math.round(micro / MICRO), unitCostMicroCents: micro });
