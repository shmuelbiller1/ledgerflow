/**
 * Labels (branch, project…) of the entries the program makes by itself: a cost or an income spread over months, the
 * depreciation, sale or move of an asset. Nobody types their lines, so each takes the labels of what it comes from.
 */
import { labelKey } from '../../kernel/templates/TransactionTemplates';
import { lineAllocationParts } from '../../lib/labelShares';
import { lineAmount } from '../../lib/txFilters';
import type { Transaction, TransactionLine } from '../../types';
import { lineLabels, sharesOver, type LabelShare } from './creditLabels';

/** Shares with the same labels added together, those that come to nothing left out. */
export function addedUp(shares: readonly LabelShare[]): LabelShare[] {
  const byLabels = new Map<string, LabelShare>();
  for (const share of shares) {
    const key = labelKey(share.dimensions);
    byLabels.set(key, { cents: (byLabels.get(key)?.cents || 0) + share.cents, ...(key ? { dimensions: share.dimensions } : {}) });
  }
  return [...byLabels.values()].filter(s => s.cents !== 0);
}

/** What entries hold on an account in the books' currency (debit positive), per set of labels. */
export function heldByLabels(entries: readonly Transaction[], accountId: string, homeCurrency: string | undefined): LabelShare[] {
  return addedUp(entries.flatMap(entry => (entry.lines || []).filter(l => l.accountId === accountId).flatMap(line => {
    const axes = [...new Set((line.splitAllocations || []).flatMap(a => Object.keys(a?.dimensions || {})))];
    const home = lineAmount(line, entry, homeCurrency);
    return lineAllocationParts({ ...line, baseAmountCents: home }, axes).map(part => ({
      cents: part.baseAmountCents ?? 0, dimensions: lineLabels({ dimensions: { ...entry.dimensions, ...part.dimensions } }),
    }));
  })));
}

/**
 * `cents` taken from where they are held, in proportion. A part held the other way (a discount line of its own) gives
 * nothing: there is nothing there to take.
 */
export function takenFrom(held: readonly LabelShare[], cents: number): LabelShare[] {
  return addedUp(sharesOver(held.map(h => ({ amountCents: h.cents, dimensions: h.dimensions })), cents));
}

/**
 * The same shares given back in parts (a month at a time): each part goes over what every set of labels still has
 * left, so each part adds up to its amount and every set of labels gets back exactly its own, with the last part.
 */
export function givenBack(shares: readonly LabelShare[], parts: readonly number[]): LabelShare[][] {
  let left = [...shares];
  return parts.map(cents => {
    const part = takenFrom(left, cents);
    left = addedUp([...left, ...part.map(p => ({ ...p, cents: -p.cents }))]);
    return part;
  });
}

/** One entry line for each share. */
export const linesOf = (line: Pick<TransactionLine, 'accountId' | 'accountName' | 'description'>, shares: readonly LabelShare[], sign: 1 | -1 = 1) =>
  shares.map(s => ({ ...line, amountCents: sign * s.cents, ...(s.dimensions ? { dimensions: { ...s.dimensions } } : {}) }));
