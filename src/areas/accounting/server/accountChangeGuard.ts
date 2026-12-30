import type { DocumentData, Firestore, Transaction as DbTransaction } from '../../../server/db/firestore';
import type { PeriodLockSettings, PostingWorlds } from '../../../lib/periodLock';
import { postingLock, worldValuesOfEntry } from '../../../lib/periodLock';
import type { Transaction as LedgerEntry } from '../../../model/ledger';
import type { ChartAccount } from '../../../types';
import { isPostable, lineAmount, transactionDate } from '../../../lib/txFilters';
import { isDebitNatureType, openingDebitCents } from '../../../lib/accountUtils';
import { formatMoneyCode } from '../../../lib/moneyFormat';
import { convertMinorUnits } from '../../../lib/currencyMinorUnits';
import { replaceAccountId } from '../../../lib/accountMerge';
import {
  archiveRefusal, isKindChange, kindChangeBreaksGrouping, kindChangeRefusal, kindChangeWarning, reportsAffectedByKind,
  type AccountForGuard,
} from '../domain/accountChangeGuard';

export interface AccountChangeRequest {
  archived?: boolean;
  type?: string;
  subtype?: string | null;
}

export interface AccountChangeImpact {
  entries: number;
  balanceCents: number;
  currency: string;
  earliestDate: string | null;
  latestDate: string | null;
  openItems: number;
  recurring: number;
  budgetLines: number;
  assetSchedules: number;
}

export interface AccountChangeCheck {
  impact: AccountChangeImpact;
  refusal?: string;
  warning?: string;
  kindChanged: boolean;
  breaksGrouping?: boolean;
  unlockedEntries?: number;
  reports?: string[];
}

type Row = Record<string, unknown>;

async function allRows(db: Firestore, tx: DbTransaction | undefined, collection: string, workspaceId: string): Promise<Array<{ id: string; data: Row }>> {
  const query = db.collection(collection).where('workspaceId', '==', workspaceId);
  const snap = await (tx ? tx.get(query) : query.get());
  return snap.docs.map(doc => ({ id: doc.id, data: doc.data() as Row }));
}

function normal(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

function openRecurring(data: Row): boolean {
  if (data.isActive === false) return false;
  const status = normal(data.status);
  return status !== 'completed' && status !== 'paused';
}

function settledEntry(data: LedgerEntry): boolean {
  const row = data as LedgerEntry & { reconciled?: boolean; isReconciled?: boolean; clearanceDate?: string; clearedDate?: string };
  return row.reconciled === true || row.isReconciled === true || row.isCleared === true || row.status === 'reconciled'
    || Boolean(row.clearanceDate) || Boolean(row.clearedDate);
}

/** A line's signed amount in the account's own currency (debit positive). */
function lineInAccountCurrency(line: LedgerEntry['lines'][number], entry: LedgerEntry, accountCurrency: string, bookCurrency: string): number {
  if (!accountCurrency || accountCurrency === bookCurrency) return lineAmount(line, entry, bookCurrency);
  const entryCurrency = String((entry as LedgerEntry & { currency?: string }).currency || bookCurrency);
  if (entryCurrency === accountCurrency) return Number(line.amountCents) || 0;
  const rate = line.exchangeRate ?? entry.exchangeRate ?? 1;
  if (Number.isInteger(line.baseAmountCents) && entryCurrency === bookCurrency) {
    return convertMinorUnits(line.baseAmountCents as number, 1, bookCurrency, accountCurrency);
  }
  return convertMinorUnits(Number(line.amountCents) || 0, rate, entryCurrency, accountCurrency);
}

/**
 * The shared check every path calls before an account is archived or its kind changes.
 * It reads the account's entries, open banking lines, active schedules, budget lines and asset
 * schedules in one place, so the command, REST, import and connector paths cannot drift apart.
 */
export async function checkAccountChange(
  db: Firestore,
  tx: DbTransaction | undefined,
  workspaceId: string,
  actor: string,
  account: AccountForGuard & { id: string },
  change: AccountChangeRequest,
): Promise<AccountChangeCheck> {
  const wsSnap = await (tx ? tx.get(db.collection('workspaces').doc(workspaceId)) : db.collection('workspaces').doc(workspaceId).get());
  const ws = (wsSnap.data() || {}) as Row & PeriodLockSettings;
  const bookCurrency = String(ws.currency || 'USD');
  const accountCurrency = String(account.currency || bookCurrency);
  const entries = await allRows(db, tx, 'transactions', workspaceId);
  const accountId = account.id;

  let signedCents = openingDebitCents(account as ChartAccount);
  let entryCount = 0;
  let openEntries = 0;
  let unlockedEntries = 0;
  let earliestDate = '';
  let latestDate = '';

  for (const row of entries) {
    const entry = { ...row.data, id: row.id } as unknown as LedgerEntry;
    if (!isPostable(entry)) continue;
    const lines = (entry.lines || []).filter(line => line?.accountId === accountId);
    if (lines.length === 0) continue;
    entryCount += 1;
    const date = transactionDate(entry);
    if (date) {
      if (!earliestDate || date < earliestDate) earliestDate = date;
      if (!latestDate || date > latestDate) latestDate = date;
    }
    for (const line of lines) signedCents += lineInAccountCurrency(line, entry, accountCurrency, bookCurrency);
    if (!settledEntry(entry)) openEntries += 1;
    const worlds = worldValuesOfEntry(entry as never, ws as never) as PostingWorlds;
    if (!postingLock(entry.date, ws, actor, worlds)) unlockedEntries += 1;
  }

  const bankLines = await allRows(db, tx, 'bankLines', workspaceId);
  const openBankLines = bankLines.filter(row => row.id !== undefined && String(row.data.status ?? 'pending') === 'pending' && row.data.accountId === accountId).length;

  const recurringRows = await allRows(db, tx, 'recurring', workspaceId);
  const recurring = recurringRows.filter(row => openRecurring(row.data) && replaceAccountId(row.data, accountId, '', '').changes > 0).length;

  const budgetRows = await allRows(db, tx, 'budgets', workspaceId);
  const names = new Set([accountId, account.code, account.name].map(normal).filter(Boolean));
  const budgets = budgetRows.filter(row => {
    const type = normal(row.data.targetType);
    if (type && type !== 'account') return false;
    const target = normal(row.data.targetId);
    return Boolean(target) && names.has(target);
  }).length;

  const assetRows: Array<{ table: string; id: string; data: Row }> = [];
  for (const table of ['assets', 'fixedAssets']) {
    try {
      for (const row of await allRows(db, tx, table, workspaceId)) assetRows.push({ table, ...row });
    } catch {
      // a database that predates one of the asset stores has none of its rows
    }
  }
  const seenAssets = new Set<string>();
  let assetSchedules = 0;
  for (const row of assetRows) {
    const key = `${row.table}/${row.id}`;
    if (seenAssets.has(key)) continue;
    seenAssets.add(key);
    if (replaceAccountId(row.data, accountId, '', '').changes > 0) assetSchedules += 1;
  }

  const rawBalanceCents = signedCents;
  const balanceCents = isDebitNatureType(account.type) ? rawBalanceCents : -rawBalanceCents;
  const openItems = openEntries + openBankLines;
  const impact: AccountChangeImpact = {
    entries: entryCount,
    balanceCents,
    currency: accountCurrency,
    earliestDate: earliestDate || null,
    latestDate: latestDate || null,
    openItems,
    recurring,
    budgetLines: budgets,
    assetSchedules,
  };

  let refusal: string | undefined;
  let warning: string | undefined;
  const name = String(account.name || accountId);

  const archiving = change.archived === true && !account.isArchived && !account.archived;
  if (archiving && (balanceCents !== 0 || openItems > 0 || recurring > 0 || budgets > 0 || assetSchedules > 0)) {
    refusal = archiveRefusal({
      name,
      balance: formatMoneyCode(balanceCents, accountCurrency),
      openItems,
      recurring,
      budgets,
      assets: assetSchedules,
    }) || undefined;
  }

  const kindChanged = isKindChange(account, change);
  let breaksGrouping: boolean | undefined;
  let reports: string[] | undefined;
  if (kindChanged && entryCount > 0) {
    const nextType = change.type ?? account.type;
    const nextSubtype = change.subtype === undefined ? account.subtype : change.subtype;
    breaksGrouping = kindChangeBreaksGrouping(account, nextType, nextSubtype);
    reports = reportsAffectedByKind(account, nextType, nextSubtype);
    const facts = { name, entries: entryCount, reports: reports.join(' and ') };
    if (breaksGrouping && unlockedEntries > 0) refusal = refusal || kindChangeRefusal(facts) || undefined;
    else warning = kindChangeWarning(facts) || undefined;
  }

  return {
    impact,
    ...(refusal ? { refusal } : {}),
    ...(warning ? { warning } : {}),
    kindChanged,
    ...(breaksGrouping !== undefined ? { breaksGrouping } : {}),
    unlockedEntries,
    ...(reports ? { reports } : {}),
  };
}

/** Preview lines for the account screen: what this change affects, in plain order. */
export function changeImpactLines(impact: AccountChangeImpact): string[] {
  return [
    `Entries: ${impact.entries}`,
    `Balance: ${formatMoneyCode(impact.balanceCents, impact.currency)}`,
    `Earliest date: ${impact.earliestDate || '—'}`,
    `Latest date: ${impact.latestDate || '—'}`,
    `Open items: ${impact.openItems}`,
    `Used by active recurring items: ${impact.recurring}, budget lines: ${impact.budgetLines}, asset schedules: ${impact.assetSchedules}`,
  ];
}
