/**
 * ARCH-6: one way to split a line by a label, for every report, pivot and export that groups or filters by
 * labels. A line belongs to the value it carries (`getLineDimension`: its own label, else the entry's); a line
 * split across values (`splitAllocations` naming this label) is shared out by the allocation weights in whole
 * cents (largest remainder, `allocateCents`), in the entry currency and the home currency alike. The parts of a
 * line always add up to the line, so grouping by any label can never gain or lose a cent.
 */
import type { DimensionNode, Transaction, TransactionLine } from '../types';
import { allocateCents } from './Allocation';
import { withPlainKeys, labelIn, labelKey } from './canonicalLineDimensions';
import { getLineDimension, stableLabelValue, storedLineDimension, valuesSharingName } from './dimensionUtils';
import { lineAmount } from './txFilters';

export const UNLABELLED = 'Unassigned';

/**
 * One answer for "which value is this": a line may say a value's code, its name, its other name or any of them in small
 * letters, and a label filter takes them all as that value (labelExpression.ts). A report with a column for each value has
 * to as well, or one branch stands in two columns and neither is its figure. A name that two values share stays as written,
 * in a column of its own: the filter refuses it, and nothing here picks one. A value the list does not know keeps the
 * spelling met first.
 */
export function labelValueReader(dimensionId: string, nodes: readonly DimensionNode[]): (raw: string) => string {
  const read = new Map<string, string>();
  const spelled = new Map<string, string>();
  return raw => {
    let value = read.get(raw);
    if (value === undefined) {
      value = valuesSharingName(raw, dimensionId, nodes).length ? raw : stableLabelValue(raw, dimensionId, nodes);
      const key = value.normalize('NFC').toLowerCase();
      if (!spelled.has(key)) spelled.set(key, value);
      value = spelled.get(key)!;
      read.set(raw, value);
    }
    return value;
  };
}

/** The entries with every line's value for one label given by its code (`labelValueReader`); amounts are untouched. */
export function entriesByValueCode<T extends Transaction>(transactions: readonly T[], dimensionId: string, nodes: readonly DimensionNode[]): T[] {
  const label = dimensionId.normalize('NFC').toLowerCase().trim();
  const read = labelValueReader(label, nodes);
  const coded = (value: string | null | undefined) => (value && value !== UNLABELLED ? read(value) : value);
  return transactions.map(tx => {
    let changed = false;
    const lines = (tx.lines || []).map(line => {
      const own = storedLineDimension(line, tx, label);
      const code = coded(own);
      const splits = sharesOf(line);
      const shares = splits.map(share => {
        const value = share?.dimensions?.[label];
        return value && coded(value) !== value ? { ...share, dimensions: { ...share.dimensions, [label]: coded(value)! } } : share;
      });
      const shared = shares.some((share, i) => share !== splits[i]);
      if (code === own && !shared) return line;
      changed = true;
      return { ...line, ...(code && code !== own ? { dimensions: { ...line.dimensions, [label]: code } } : {}), ...(shared ? { splitAllocations: shares } : {}) };
    });
    return changed ? { ...tx, lines } : tx;
  });
}

const NO_SHARES: NonNullable<TransactionLine['splitAllocations']> = [];
const sharesOf = (line: TransactionLine) => (Array.isArray(line.splitAllocations) ? line.splitAllocations.map(share => (share ? withPlainKeys(share) : share)) : NO_SHARES);

export interface LabelShare { value: string; line: TransactionLine }

function shares(total: number, weights: number[]): number[] | null {
  try {
    // sign-symmetric: -5 splits as the exact negation of +5 ([-3, -2] for [3, 2]), so a reversal (a voided payment's
    // copy) cancels its original part by part (Codex P2 on #1349: the floor-based split left -1 and +1 cent)
    return total < 0 ? allocateCents(-total, weights).map(v => 0 - v) : allocateCents(total, weights);
  } catch {
    return null; // weights that cannot share anything out: the line stays whole
  }
}

/**
 * The line's parts for one label, one per value, in the order the values first appear. With the books' currency, a
 * line with no stored home amount has its converted amount shared out too (as lineAllocationParts), so the values'
 * columns add back to the whole line rather than each part being converted, and rounded, on its own.
 */
export function lineLabelShares(line: TransactionLine, tx: Transaction | undefined, dimensionId: string, homeCurrency: string | undefined): LabelShare[] {
  const own = getLineDimension(line, tx, dimensionId) || UNLABELLED;
  const allocs = sharesOf(line);
  if (!allocs.some(a => labelIn(a?.dimensions, dimensionId))) return [{ value: own, line }];
  const weights = allocs.map(a => Number(a?.weight) || 0);
  const cents = shares(Math.trunc(Number(line.amountCents) || 0), weights);
  const homeTotal = line.baseAmountCents !== undefined ? Math.trunc(Number(line.baseAmountCents) || 0) : homeCurrency ? lineAmount(line, tx, homeCurrency) : undefined;
  const home = homeTotal === undefined ? null : shares(homeTotal, weights);
  if (!cents || (homeTotal !== undefined && !home)) return [{ value: own, line }];
  const byValue = new Map<string, LabelShare>();
  allocs.forEach((alloc, i) => {
    const value = labelIn(alloc?.dimensions, dimensionId) || own;
    const prev = byValue.get(value);
    const amountCents = (prev ? prev.line.amountCents : 0) + cents[i];
    const baseAmountCents = home ? (prev ? (prev.line.baseAmountCents ?? 0) : 0) + home[i] : undefined;
    const { splitAllocations: _s, ...rest } = line;
    byValue.set(value, { value, line: { ...rest, amountCents, ...(home ? { baseAmountCents } : {}), dimensions: { ...(line.dimensions || {}), [labelKey(dimensionId)]: value } } });
  });
  return [...byValue.values()];
}

/** Each entry split into one copy per value of the label, holding only that value's lines (or line parts). */
export function entriesByLabelValue(transactions: readonly Transaction[], dimensionId: string, homeCurrency: string | undefined): Map<string, Transaction[]> {
  const byValue = new Map<string, Transaction[]>();
  for (const tx of transactions) {
    const parts = new Map<string, TransactionLine[]>();
    for (const line of tx.lines || []) {
      for (const share of lineLabelShares(line, tx, dimensionId, homeCurrency)) parts.set(share.value, [...(parts.get(share.value) || []), share.line]);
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
export function lineAllocationParts(line: TransactionLine, dimensionIds: readonly string[], homeCents?: number): TransactionLine[] {
  const allocs = sharesOf(line);
  if (!allocs.some(a => dimensionIds.some(id => labelIn(a?.dimensions, id)))) return [line];
  const weights = allocs.map(a => Number(a?.weight) || 0);
  const cents = shares(Math.trunc(Number(line.amountCents) || 0), weights);
  // the home amount is split too, never converted part by part: the stored one, else the whole line's converted
  // amount when the caller gives it (Codex P1 on #1349: 2 US cents at 150 yen are 3 yen, but each 1-cent part
  // converted on its own is 2 yen between them, so a filter on both halves lost a yen)
  const homeTotal = line.baseAmountCents !== undefined ? Math.trunc(Number(line.baseAmountCents) || 0) : homeCents;
  const home = homeTotal === undefined ? null : shares(homeTotal, weights);
  if (!cents || (homeTotal !== undefined && !home)) return [line];
  const { splitAllocations: _s, ...rest } = line;
  return allocs.map((alloc, i) => ({
    ...rest,
    amountCents: cents[i],
    ...(home ? { baseAmountCents: home[i] } : {}),
    dimensions: { ...(line.dimensions || {}), ...(alloc?.dimensions || {}) },
  }));
}

/**
 * The same parts as `lineAllocationParts` for a question about labels only: the amounts are left as they are (never sum
 * them), which saves the sharing out when a search asks it of every entry in the books.
 */
export function linePartDimensions(line: TransactionLine, dimensionIds: readonly string[]): TransactionLine[] {
  const allocs = sharesOf(line);
  if (!allocs.some(a => dimensionIds.some(id => labelIn(a?.dimensions, id)))) return [line];
  if (!shares(1, allocs.map(a => Number(a?.weight) || 0))) return [line];
  return allocs.map(alloc => ({ ...line, dimensions: { ...(line.dimensions || {}), ...(alloc?.dimensions || {}) } }));
}
