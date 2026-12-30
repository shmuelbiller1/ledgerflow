/** E-3: read-only fixed-asset register by an as-of date, reusing the posted-run ledger. */
import type { ChartAccount, FixedAsset, Transaction } from '../../../types';
import { assetOn } from './assetHistory';
import { depreciationLedger } from './depreciationLedger';
import { validCustomReportPeriod } from '../../../lib/reportCustomPeriod';
import { stockShared } from '../../../locales/areas/stock-shared';

export interface AssetRegisterReportRow {
  id: string;
  tag: string;
  name: string;
  category: string;
  status: string;
  purchaseDate: string;
  costCents: number;
  depreciationCents: number;
  bookValueCents: number;
  /** the labels (branch, project…) it was under on the day */
  dimensions?: Record<string, string>;
}
export interface AssetRegisterCategoryRow {
  category: string;
  count: number;
  costCents: number;
  depreciationCents: number;
  bookValueCents: number;
}
export interface AssetRegisterReport {
  rows: AssetRegisterReportRow[];
  categories: AssetRegisterCategoryRow[];
  totals: { count: number; costCents: number; depreciationCents: number; bookValueCents: number };
  /** assets partly sold after the day whose record does not say what they cost before: they show today's cost */
  historicalChanges: number;
}

/** Cost, account and labels as they were on the day (assetHistory.ts); depreciation from the entries that stood then. */
export function assetRegisterReport(
  assets: readonly FixedAsset[], accounts: readonly ChartAccount[], transactions: readonly Transaction[], asOfDate: string,
): AssetRegisterReport {
  if (!validCustomReportPeriod({ startDate: asOfDate, endDate: asOfDate })) throw new Error(stockShared.t('assetRegisterReport.chooseValidAsDate'));
  const included = assets.filter(a => a.purchaseDate <= asOfDate && (!a.disposedOn || a.disposedOn > asOfDate));
  const accountNames = new Map(accounts.map(a => [a.id, a.name]));
  const depreciated = new Map(depreciationLedger(included, [...transactions], '1900-01-01', asOfDate).map(a => [a.assetId, a]));
  const rows: AssetRegisterReportRow[] = included.map(asset => {
    const data = depreciated.get(asset.id);
    const costCents = data?.costCents ?? asset.purchasePriceCents;
    const depreciationCents = data?.closingCents ?? 0;
    const then = assetOn(asset, asOfDate);
    return {
      id: asset.id, tag: asset.assetTag || '', name: asset.name, purchaseDate: asset.purchaseDate,
      category: accountNames.get(then.assetAccountId || '') || 'Unassigned asset account',
      status: asset.status === 'in_progress' && (!asset.placedInService || asset.placedInService.date > asOfDate) ? (asset.awaitingService ? 'Not yet in service' : 'In progress') : 'Active',
      costCents, depreciationCents, bookValueCents: costCents - depreciationCents,
      ...(then.dimensions ? { dimensions: then.dimensions } : {}),
    };
  }).sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const byCategory = new Map<string, AssetRegisterCategoryRow>();
  for (const row of rows) {
    const group = byCategory.get(row.category) || { category: row.category, count: 0, costCents: 0, depreciationCents: 0, bookValueCents: 0 };
    group.count++;
    group.costCents += row.costCents;
    group.depreciationCents += row.depreciationCents;
    group.bookValueCents += row.bookValueCents;
    byCategory.set(row.category, group);
  }
  const categories = [...byCategory.values()].sort((a, b) => a.category.localeCompare(b.category));
  return {
    rows, categories,
    totals: categories.reduce((t, g) => ({ count: t.count + g.count, costCents: t.costCents + g.costCents, depreciationCents: t.depreciationCents + g.depreciationCents, bookValueCents: t.bookValueCents + g.bookValueCents }), { count: 0, costCents: 0, depreciationCents: 0, bookValueCents: 0 }),
    historicalChanges: included.filter(a => !assetOn(a, asOfDate).known).length,
  };
}
