/**
 * D-54: the balance sheet composition chart — what the business owns, and what it owes plus its equity,
 * each split by account category (cash, receivables, fixed assets…; payables, debt, tax…).
 *
 * Pure reshaping of the statement the page already shows (`ServerBalanceSheetData`: the server's answer or
 * the page's own figures): nothing is recalculated. Each side's groups add back exactly to the statement's
 * total — assets to `totalAssets`, the other side to `totalClaims` (liabilities + equity + profit to date, and on the
 * cash basis the payments not yet applied to an invoice or bill, which the statement shows on a line of its own).
 */
import type { ChartAccount } from '../types';
import type { ServerBalanceSheetData } from '../hooks/useFinancialReporting';

export interface CompositionGroup {
  /** stable id: `asset:Cash`, `liability:Debt`, `equity`, `profit` */
  id: string;
  /** the account category as saved ("Fixed Assets"), or a fixed key for the groups below */
  category: string;
  cents: number;
  /** how many accounts are in it (0 for profit to date) */
  accounts: number;
}

export interface BalanceSheetComposition {
  assets: CompositionGroup[];
  claims: CompositionGroup[];
  assetsTotal: number;
  claimsTotal: number;
}

/** Group keys that are not account categories: the label is chosen by the screen (and translated there). */
export const OTHER_ASSETS = '__other_assets__';
export const OTHER_LIABILITIES = '__other_liabilities__';
export const EQUITY_GROUP = '__equity__';
export const PROFIT_TO_DATE = '__profit_to_date__';
export const NOT_APPLIED = '__not_applied__';

function groupBy(side: 'asset' | 'liability', balances: Record<string, number>, byId: Map<string, ChartAccount>, other: string): CompositionGroup[] {
  const groups = new Map<string, CompositionGroup>();
  for (const [accountId, raw] of Object.entries(balances || {})) {
    const cents = Number(raw);
    if (!Number.isFinite(cents) || cents === 0) continue;
    const category = byId.get(accountId)?.category?.trim() || other;
    const key = `${side}:${category}`;
    const group = groups.get(key) || { id: key, category, cents: 0, accounts: 0 };
    group.cents += cents;
    group.accounts += 1;
    groups.set(key, group);
  }
  // largest first; a tie keeps the category name order so the chart does not reshuffle between renders
  return [...groups.values()].filter(group => group.cents !== 0).sort((a, b) => b.cents - a.cents || a.category.localeCompare(b.category));
}

export function balanceSheetComposition(data: ServerBalanceSheetData, accounts: ChartAccount[]): BalanceSheetComposition {
  const byId = new Map(accounts.map(account => [account.id, account]));
  const assets = groupBy('asset', data.assets, byId, OTHER_ASSETS);
  const liabilities = groupBy('liability', data.liabilities, byId, OTHER_LIABILITIES);
  const equityCents = Object.values(data.equity || {}).reduce((sum, value) => sum + (Number.isFinite(Number(value)) ? Number(value) : 0), 0);
  const equityCount = Object.values(data.equity || {}).filter(value => Number(value) !== 0).length;
  const profit = Number.isFinite(Number(data.netIncome)) ? Number(data.netIncome) : 0;
  // cash basis: counted in the statement's claims total but kept out of the liability accounts (Codex on #1170)
  const notApplied = Number.isFinite(Number(data.notApplied)) ? Number(data.notApplied) : 0;
  const claims = [
    ...liabilities,
    ...(notApplied !== 0 ? [{ id: 'not-applied', category: NOT_APPLIED, cents: notApplied, accounts: 0 }] : []),
    ...(equityCents !== 0 ? [{ id: 'equity', category: EQUITY_GROUP, cents: equityCents, accounts: equityCount }] : []),
    ...(profit !== 0 ? [{ id: 'profit', category: PROFIT_TO_DATE, cents: profit, accounts: 0 }] : []),
  ];
  return {
    assets,
    claims,
    assetsTotal: assets.reduce((sum, group) => sum + group.cents, 0),
    claimsTotal: claims.reduce((sum, group) => sum + group.cents, 0),
  };
}

/** The groups a donut can draw (above zero). A negative group (an overdrawn bank, a loss) stays in the table. */
export function drawableGroups(groups: CompositionGroup[]): { drawn: CompositionGroup[]; leftOut: CompositionGroup[] } {
  return { drawn: groups.filter(group => group.cents > 0), leftOut: groups.filter(group => group.cents < 0) };
}
