/**
 * ARCH-6: one way to split a line by a label, for every report, pivot and export that groups or filters by
 * labels. A line belongs to the value it carries (`getLineDimension`: its own label, else the entry's); a line
 * split across values (`splitAllocations` naming this label) is shared out by the allocation weights in whole
 * cents (largest remainder, `allocateCents`), in the entry currency and the home currency alike. The parts of a
 * line always add up to the line, so grouping by any label can never gain or lose a cent.
 */
import type { Transaction, TransactionLine } from '../types';
import { allocateCents } from './Allocation';
import { getLineDimension } from './dimensionUtils';

export const UNLABELLED = 'Unassigned';

export interface LabelShare { value: string; line: TransactionLine }

function shares(total: number, weights: number[]): number[] | null {
  try {
    return allocateCents(total, weights);
  } catch {
    return null; // weights that cannot share anything out: the line stays whole
  }
}

/** The line's parts for one label, one per value, in the order the values first appear. */
export function lineLabelShares(line: TransactionLine, tx: Transaction | undefined, dimensionId: string): LabelShare[] {
  const own = getLineDimension(line, tx, dimensionId) || UNLABELLED;
  const allocs = Array.isArray(line.splitAllocations) ? line.splitAllocations : [];
  if (!allocs.some(a => a?.dimensions?.[dimensionId])) return [{ value: own, line }];
  const weights = allocs.map(a => Number(a?.weight) || 0);
  const cents = shares(Math.trunc(Number(line.amountCents) || 0), weights);
  const home = line.baseAmountCents === undefined ? null : shares(Math.trunc(Number(line.baseAmountCents) || 0), weights);
  if (!cents || (line.baseAmountCents !== undefined && !home)) return [{ value: own, line }];
  const byValue = new Map<string, LabelShare>();
  allocs.forEach((alloc, i) => {
    const value = alloc?.dimensions?.[dimensionId] || own;
    const prev = byValue.get(value);
    const amountCents = (prev ? prev.line.amountCents : 0) + cents[i];
    const baseAmountCents = home ? (prev ? (prev.line.baseAmountCents ?? 0) : 0) + home[i] : undefined;
    const { splitAllocations: _s, ...rest } = line;
    byValue.set(value, { value, line: { ...rest, amountCents, ...(home ? { baseAmountCents } : {}), dimensions: { ...(line.dimensions || {}), [dimensionId]: value } } });
  });
  return [...byValue.values()];
}

/** Each entry split into one copy per value of the label, holding only that value's lines (or line parts). */
export function entriesByLabelValue(transactions: readonly Transaction[], dimensionId: string): Map<string, Transaction[]> {
  const byValue = new Map<string, Transaction[]>();
  for (const tx of transactions) {
    const parts = new Map<string, TransactionLine[]>();
    for (const line of tx.lines || []) {
      for (const share of lineLabelShares(line, tx, dimensionId)) parts.set(share.value, [...(parts.get(share.value) || []), share.line]);
    }
    for (const [value, lines] of parts) byValue.set(value, [...(byValue.get(value) || []), { ...tx, lines }]);
  }
  return byValue;
}

/**
 * A line's allocation parts for grouping by several labels at once (a pivot's rows and columns): when its
 * `splitAllocations` name any of the labels, one part per allocation, carrying all that allocation's labels
 * and its weight's share in whole cents (both currencies); otherwise the line itself. Parts add back to the line.
 */
export function lineAllocationParts(line: TransactionLine, dimensionIds: readonly string[]): TransactionLine[] {
  const allocs = Array.isArray(line.splitAllocations) ? line.splitAllocations : [];
  if (!allocs.some(a => dimensionIds.some(id => a?.dimensions?.[id]))) return [line];
  const weights = allocs.map(a => Number(a?.weight) || 0);
  const cents = shares(Math.trunc(Number(line.amountCents) || 0), weights);
  const home = line.baseAmountCents === undefined ? null : shares(Math.trunc(Number(line.baseAmountCents) || 0), weights);
  if (!cents || (line.baseAmountCents !== undefined && !home)) return [line];
  const { splitAllocations: _s, ...rest } = line;
  return allocs.map((alloc, i) => ({
    ...rest,
    amountCents: cents[i],
    ...(home ? { baseAmountCents: home[i] } : {}),
    dimensions: { ...(line.dimensions || {}), ...(alloc?.dimensions || {}) },
  }));
}
