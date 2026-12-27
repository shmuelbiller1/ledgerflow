/**
 * Asset depreciation ledger (CB-27): for a period, each fixed asset's cost, the depreciation it had
 * before the period, the depreciation posted in it (month by month runs, read from the run entries
 * in force, each naming its assets and amounts, and what a sale posted for the months still due), what left with
 * the parts sold, what it has at the end, and its book value: the figures the books have on those days
 * (assetHistory.ts). What an asset had before its first run here (brought in with it) counts as before. Assets
 * sold or scrapped by the end are marked.
 */
import type { FixedAsset, Transaction } from '../../../types';
import { assetOn, broughtIn, depreciationCharges, depreciationUntil, type DepreciationCharge } from './assetHistory';
import { byCodeUnit } from '../../../lib/codeUnitOrder';

export interface DepreciationLedgerRow {
  assetId: string;
  name: string;
  costCents: number;
  openingCents: number;
  periodCents: number;
  /** depreciation that left in the period with the parts sold or scrapped */
  soldCents: number;
  closingCents: number;
  bookValueCents: number;
  /** months of the period with a run for it (YYYY-MM) */
  months: string[];
  disposedOn?: string;
  /** part of it was sold or scrapped by the end: its cost and depreciation are those of what is left */
  partlyDisposed?: boolean;
}

/** The months whose run still stands at the end of the period. */
function monthsRun(within: readonly DepreciationCharge[]): string[] {
  const left = new Map<string, number>();
  for (const c of within) if (c.run) left.set(c.month, (left.get(c.month) || 0) + c.cents);
  return [...left].filter(([, amount]) => amount > 0).map(([month]) => month).sort(byCodeUnit);
}

export function depreciationLedger(assets: readonly FixedAsset[], transactions: readonly Transaction[], from: string, to: string): DepreciationLedgerRow[] {
  const posted = depreciationCharges(transactions);
  return assets
    .filter(a => String(a.purchaseDate || '').slice(0, 10) <= to && !(a.disposedOn && a.disposedOn < from))
    .map(asset => {
      const charges = posted.get(asset.id) || [];
      const came = broughtIn(asset, charges);
      const within = charges.filter(c => c.date >= from && c.date <= to);
      const openingCents = depreciationUntil(asset, came, charges, date => date < from);
      const periodCents = within.reduce((s, c) => s + c.cents, 0);
      const closingCents = depreciationUntil(asset, came, charges, date => date <= to);
      const { costCents } = assetOn(asset, to);
      return {
        assetId: asset.id, name: asset.name, costCents, openingCents, periodCents, soldCents: openingCents + periodCents - closingCents, closingCents, bookValueCents: costCents - closingCents,
        months: monthsRun(within),
        ...(asset.disposedOn && asset.disposedOn <= to ? { disposedOn: asset.disposedOn } : {}),
        ...((asset.partialDisposals || []).some(p => p.date <= to) ? { partlyDisposed: true } : {}),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
