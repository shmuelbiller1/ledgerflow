/**
 * What a fixed asset was on a day: its record says what it is now, and keeps what it was before each part was sold and
 * before each move, so the days in between can be read back. Its depreciation comes from the entries: the monthly runs
 * that stand, and what a sale posted for the months still due.
 */
import type { FixedAsset, Transaction } from '../../../types';
import { reversedTransactionIds } from '../../../lib/postingCheck';
import { isPostable } from '../../../lib/txFilters';

export const DEPRECIATION_RUN = 'depreciation-run';
/** The entries that post depreciation: the monthly run, and the sale of an asset or of part of it. */
export const DEPRECIATION_ENTRIES = [DEPRECIATION_RUN, 'asset-disposal', 'asset-partial-disposal'] as const;

const day = (value: unknown) => String(value || '').slice(0, 10);
const cents = (value: unknown) => Math.round(Number(value) || 0);

/** Depreciation posted for one asset by one entry, or taken back (below zero) by the entry that reverses it. */
export interface DepreciationCharge { date: string; month: string; cents: number; run: boolean }

/**
 * The entry that reverses each reversed one, by either link: the reversal's own, or the reversed entry's
 * reversalEventId. `undefined` when the reversal itself was not read: then the day it happened is not known.
 */
function reversalsOf(transactions: readonly Transaction[]): Map<string, Transaction | undefined> {
  const byId = new Map(transactions.map(t => [t.id, t]));
  const out = new Map<string, Transaction | undefined>([...reversedTransactionIds([...transactions])].map(id => [id, undefined]));
  for (const t of transactions) {
    if (t.reversalEventId) out.set(t.id, byId.get(t.reversalEventId));
    const undone = String(t.metadata?.reversesTxId || t.metadata?.reversedTransactionId || '');
    if (undone && isPostable(t)) out.set(undone, t);
  }
  return out;
}

/**
 * Per asset, the depreciation its entries post, each on its day. A reversed one counts until the day it was reversed
 * and is taken back that day, as in the books; it counts for nothing when the entry reversing it was not read.
 */
export function depreciationCharges(transactions: readonly Transaction[]): Map<string, DepreciationCharge[]> {
  const reversals = reversalsOf(transactions);
  const byAsset = new Map<string, DepreciationCharge[]>();
  for (const t of transactions) {
    const type = String(t.metadata?.type ?? '');
    if (!(DEPRECIATION_ENTRIES as readonly string[]).includes(type) || !isPostable(t) || t.metadata?.isReversal) continue;
    const reversal = reversals.get(t.id);
    if (reversals.has(t.id) && !reversal) continue;
    const date = day(t.date), run = type === DEPRECIATION_RUN;
    const month = String((run && t.metadata?.month) || date.slice(0, 7));
    const amounts = run ? (t.metadata?.assets as Array<{ assetId: string; amountCents: number }> | undefined) || [] : [{ assetId: String(t.metadata?.assetId || ''), amountCents: Number(t.metadata?.catchUpCents) }];
    for (const a of amounts) {
      const amount = cents(a.amountCents);
      if (!a.assetId || !amount) continue;
      const list = byAsset.get(a.assetId) || [];
      list.push({ date, month, cents: amount, run }, ...(reversal ? [{ date: day(reversal.date), month, cents: -amount, run }] : []));
      byAsset.set(a.assetId, list);
    }
  }
  return byAsset;
}

/** The depreciation that left with the parts sold by the end of a day (or before it). */
const leftWithParts = (asset: FixedAsset, counts: (date: string) => boolean) =>
  (asset.partialDisposals || []).filter(p => counts(day(p.date))).reduce((sum, p) => sum + cents(p.accumulatedCents), 0);

/** The depreciation an asset came with, before anything was posted for it here: what it carries now less what is posted. */
export function broughtIn(asset: FixedAsset, charges: readonly DepreciationCharge[]): number {
  const posted = charges.reduce((sum, c) => sum + c.cents, 0) - leftWithParts(asset, () => true);
  return Math.max(0, cents(asset.accumulatedDepreciationCents) - posted);
}

/** Depreciation up to a day: what it came with and what was posted, less what left with the parts sold. */
export const depreciationUntil = (asset: FixedAsset, came: number, charges: readonly DepreciationCharge[], counts: (date: string) => boolean) =>
  came + charges.filter(c => counts(c.date)).reduce((sum, c) => sum + c.cents, 0) - leftWithParts(asset, counts);

/**
 * The cost, account and labels of an asset at the end of a day. `known` is false when part of it was sold later and its
 * record does not say what it cost before.
 */
export function assetOn(asset: FixedAsset, date: string): { costCents: number; assetAccountId?: string; dimensions?: Record<string, string>; known: boolean } {
  const later = (d: { date?: string }) => day(d.date) > date;
  // records are kept in the order things happened: the first later one holds what was there on the day
  const sold = (asset.partialDisposals || []).find(later);
  const before = sold?.before;
  const known = !sold || typeof before?.purchasePriceCents === 'number';
  const cost = cents(before?.purchasePriceCents ?? asset.purchasePriceCents);
  const additions = (before ? before.originalCostAdditions : asset.costAdditions) || [];
  const move = (asset.transfers || []).find(later);
  const account = move ? move.before?.assetAccountId : asset.assetAccountId;
  const labels = move && move.before?.dimensions !== undefined ? move.before.dimensions : asset.dimensions;
  return {
    costCents: cost - additions.filter(later).reduce((sum, a) => sum + cents(a.amountCents), 0),
    ...(account ? { assetAccountId: account } : {}), ...(labels ? { dimensions: labels } : {}), known,
  };
}
