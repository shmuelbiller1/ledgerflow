import type { ChartAccount, DimensionNode, Transaction } from '../types';
import { lineLabelText } from './dimensionUtils';
import { resolveAccountRole } from './accountUtils';

export interface AccountChoice { value: string; label: string }

const cache = new WeakMap<ChartAccount[], WeakMap<Transaction[], AccountChoice[]>>();

/**
 * Accounts to pick a category from (I-23): active, not bank/cash, the ones used most first (then
 * by code). Cached per accounts/transactions list, so every row of a long list shares one sort.
 */
export function categoryChoices(accounts: ChartAccount[], transactions: Transaction[]): AccountChoice[] {
  let byTx = cache.get(accounts);
  if (!byTx) { byTx = new WeakMap(); cache.set(accounts, byTx); }
  const hit = byTx.get(transactions);
  if (hit) return hit;
  const uses = new Map<string, number>();
  for (const tx of transactions) for (const line of tx.lines || []) uses.set(line.accountId, (uses.get(line.accountId) || 0) + 1);
  const choices = accounts
    .filter(a => !a.isArchived && a.isActive !== false && resolveAccountRole(a) !== 'cash')
    .sort((a, b) => (uses.get(b.id) || 0) - (uses.get(a.id) || 0) || String(a.code || '').localeCompare(String(b.code || '')) || a.name.localeCompare(b.name))
    .map(a => ({ value: a.id, label: a.code ? `${a.code} · ${a.name}` : a.name }));
  byTx.set(transactions, choices);
  return choices;
}

/** The one category line of a plain entry (one bank/cash line and one other line), else undefined. */
export function soleCategoryLine(tx: Transaction, accounts: ChartAccount[]) {
  const lines = tx.lines || [];
  if (lines.length !== 2) return undefined;
  const isCash = (accountId: string) => resolveAccountRole(accounts.find(a => a.id === accountId)) === 'cash';
  const cash = lines.filter(l => isCash(l.accountId));
  return cash.length === 1 ? lines.find(l => !isCash(l.accountId)) : undefined;
}

/**
 * Bulk categorize (K-06): the lines of an entry with a new category account and/or project.
 * Bank and cash lines never change account. Only plain entries (exactly one bank/cash line) get a
 * new account, on every other line; transfers and journal entries return null (skip them: which
 * line is "the category" is unknown). A project alone is set on every line.
 */
export function recategorizeLines<L extends { accountId: string; accountName?: string; project?: string }>(
  lines: L[], accounts: ChartAccount[], change: { accountId?: string; accountName?: string; project?: string },
): L[] | null {
  const wantsAccount = change.accountId !== undefined || change.accountName !== undefined;
  const isCash = (accountId: string) => resolveAccountRole(accounts.find(a => a.id === accountId)) === 'cash';
  if (wantsAccount && lines.filter(l => isCash(l.accountId)).length !== 1) return null;
  return lines.map(l => {
    const next = { ...l };
    if (wantsAccount && !isCash(l.accountId)) {
      if (change.accountId !== undefined) next.accountId = change.accountId;
      if (change.accountName !== undefined) next.accountName = change.accountName;
    }
    if (change.project !== undefined) next.project = change.project || undefined;
    return next;
  });
}

const descriptionCache = new WeakMap<Transaction[], string[]>();

/** Descriptions offered while typing one (I-23): the workspace's own, the most used first. */
const lineFieldCache = new WeakMap<Transaction[], WeakMap<readonly DimensionNode[], Map<string, string[]>>>();
const NO_NODES: readonly DimensionNode[] = [];
/**
 * I-23: the values already on the workspace's entry lines for one label field (class, location…), most used
 * first, for help while typing. Cached per transactions list and nodes, like the descriptions. ARCH-2: read from each
 * line's map (an old row's legacy field otherwise), a node id offered as its node's name.
 */
export function lineFieldSuggestions(transactions: Transaction[], field: 'class' | 'location' | 'project' | 'department', nodes: readonly DimensionNode[] = NO_NODES): string[] {
  let byNodes = lineFieldCache.get(transactions);
  if (!byNodes) { byNodes = new WeakMap(); lineFieldCache.set(transactions, byNodes); }
  let byField = byNodes.get(nodes);
  if (!byField) { byField = new Map(); byNodes.set(nodes, byField); }
  const hit = byField.get(field);
  if (hit) return hit;
  const counts = new Map<string, { value: string; n: number }>();
  for (const tx of transactions) {
    for (const line of tx.lines || []) {
      const value = (lineLabelText(line, field, nodes) ?? '').trim();
      if (!value) continue;
      const key = value.toLocaleLowerCase();
      const seen = counts.get(key);
      if (seen) seen.n++; else counts.set(key, { value, n: 1 });
    }
  }
  const list = [...counts.values()].sort((a, b) => b.n - a.n || a.value.localeCompare(b.value)).slice(0, 50).map(c => c.value);
  byField.set(field, list);
  return list;
}

export function descriptionSuggestions(transactions: Transaction[]): string[] {
  const hit = descriptionCache.get(transactions);
  if (hit) return hit;
  const counts = new Map<string, { value: string; n: number }>();
  for (const tx of transactions) {
    const value = (tx.description || '').trim();
    if (!value) continue;
    const key = value.toLocaleLowerCase();
    const seen = counts.get(key);
    if (seen) seen.n++; else counts.set(key, { value, n: 1 });
  }
  const list = [...counts.values()].sort((a, b) => b.n - a.n || a.value.localeCompare(b.value)).slice(0, 50).map(c => c.value);
  descriptionCache.set(transactions, list);
  return list;
}
