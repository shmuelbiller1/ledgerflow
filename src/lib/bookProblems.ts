/**
 * Problems the health check and the month-end checklist both look for in the books.
 * Pure: each function reads the records and returns the facts; the callers word them.
 */
import type { ChartAccount, DimensionDefinition, Transaction } from '../types';
import { openingDebitCents, resolveAccountRole } from './accountUtils';
import { plainDimensionName, storedLineDimension } from './dimensionUtils';
import { isPostable, lineAmount, transactionDate } from './txFilters';

export interface CompanyAxis {
  id: string;
  name: string;
}

/** The company axis when the workspace has one or the entries already use its label. */
export function companyAxisOf(dimensions: DimensionDefinition[] | undefined, transactions: readonly Transaction[]): CompanyAxis | null {
  if (dimensions?.length) {
    const axis = dimensions.find(d => d.isWorld) || dimensions.find(d => d.id === 'world');
    if (axis) return { id: axis.id, name: plainDimensionName(axis) || 'Company' };
  }
  const used = transactions.some(tx => (tx.lines || []).some(line => storedLineDimension(line, tx, 'world') !== null));
  return used ? { id: 'world', name: 'Company' } : null;
}

export interface CompanyBalanceProblem {
  id: string;
  company: string;
  axisName: string;
  cents: number;
  transactionId?: string;
}

/** One company's posted lines do not add to zero: its debits and credits differ. */
export function companyOutOfBalanceProblems(
  transactions: Transaction[],
  dimensions: DimensionDefinition[] | undefined,
  baseCurrency: string,
  end?: string,
): CompanyBalanceProblem[] {
  const axis = companyAxisOf(dimensions, transactions);
  if (!axis) return [];
  const totals = new Map<string, { cents: number; transactionId?: string }>();
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    const day = transactionDate(tx);
    if (end && (!day || day > end)) continue;
    for (const line of tx.lines || []) {
      const company = storedLineDimension(line, tx, axis.id);
      if (!company || company === 'Unassigned') continue;
      const row = totals.get(company) || { cents: 0 };
      row.cents += lineAmount(line, tx, baseCurrency);
      if (!row.transactionId) row.transactionId = tx.id;
      totals.set(company, row);
    }
  }
  return [...totals.entries()]
    .filter(([, row]) => row.cents !== 0)
    .map(([company, row]) => ({
      id: `company-out-of-balance-${company}`,
      company,
      axisName: axis.name,
      cents: row.cents,
      transactionId: row.transactionId,
    }));
}

export interface DuplicateEntryProblem {
  id: string;
  date: string;
  amountCents: number;
  accountNames: string[];
  transactionIds: string[];
  firstDescription: string;
  secondDescription: string;
}

/** A scheduled or reversing entry is a deliberate repeat, not a duplicate. */
function isDeliberateRepeat(tx: Transaction): boolean {
  const meta = (tx.metadata || {}) as Record<string, unknown>;
  return Boolean(tx.recurrenceOccurrenceKey) || tx.type === 'reversal' || Boolean(tx.reversalEventId)
    || meta.scheduled === true || Boolean(meta.recurringTemplateId) || Boolean(meta.scheduleId)
    || meta.isReversal === true || Boolean(meta.reversesTransactionId) || Boolean(meta.reverses)
    || Boolean(meta.deliberateRepeat) || Boolean(meta.paymentId) || Boolean(meta.invoiceId)
    || Boolean(meta.billId) || Boolean(meta.documentId)
    || (typeof meta.type === 'string' && /-posting$/.test(meta.type));
}

/** Two or more posted entries on the same date, with the same amount and the same accounts. */
export function duplicateEntryProblems(
  transactions: Transaction[],
  accounts: ChartAccount[] | undefined,
  baseCurrency: string,
  end?: string,
): DuplicateEntryProblem[] {
  const accountName = new Map((accounts || []).map(account => [account.id, account.name]));
  const groups = new Map<string, Transaction[]>();
  for (const tx of transactions) {
    if (!isPostable(tx) || isDeliberateRepeat(tx)) continue;
    const date = transactionDate(tx);
    if (!date || (end && date > end)) continue;
    const lines = tx.lines || [];
    if (lines.length === 0) continue;
    const signature = lines
      .map(line => `${line.accountId}:${Math.trunc(line.amountCents || 0)}`)
      .sort()
      .join('|');
    const key = `${date}|${String(tx.currency || '').toUpperCase()}|${signature}`;
    groups.set(key, [...(groups.get(key) || []), tx]);
  }
  return [...groups.values()]
    .filter(group => group.length > 1)
    .sort((a, b) => transactionDate(a[0]).localeCompare(transactionDate(b[0])) || a[0].id.localeCompare(b[0].id))
    .map(group => {
      const first = group[0];
      const lines = first.lines || [];
      const amountCents = lines.reduce((sum, line) => sum + Math.max(0, lineAmount(line, first, baseCurrency)), 0)
        || Math.abs(Number(first.totalAmountCents) || 0);
      const accountNames = [...new Set(lines.map(line => accountName.get(line.accountId) || line.accountName || line.accountId))];
      return {
        id: `duplicate-entry-${first.id}`,
        date: transactionDate(first),
        amountCents,
        accountNames,
        transactionIds: group.map(tx => tx.id),
        firstDescription: first.description || first.id,
        secondDescription: group[1].description || group[1].id,
      };
    });
}

export interface NegativeSavingsProblem {
  id: string;
  accountId: string;
  accountName: string;
  cents: number;
  transactionId?: string;
}

/** A savings account is money set aside; its balance should not be below zero. */
export function isSavingsAccount(account: ChartAccount): boolean {
  if (account.type !== 'asset' && resolveAccountRole(account) !== 'cash') return false;
  const words = `${account.name || ''} ${account.subtype || ''} ${account.category || ''}`;
  return /savings?|\u05d7\u05d9\u05e1\u05db\u05d5\u05df|\u05d7\u05e1\u05db\u05d5\u05df|ahorro/i.test(words);
}

/** Savings accounts whose posted balance through `end` is below zero. */
export function negativeSavingsProblems(
  accounts: ChartAccount[] | undefined,
  transactions: Transaction[],
  baseCurrency: string,
  end?: string,
): NegativeSavingsProblem[] {
  const savings = (accounts || []).filter(isSavingsAccount);
  if (savings.length === 0) return [];
  const balances = new Map(savings.map(account => [account.id, openingDebitCents(account)]));
  const firstTx = new Map<string, string>();
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    const day = transactionDate(tx);
    if (end && (!day || day > end)) continue;
    for (const line of tx.lines || []) {
      if (!balances.has(line.accountId)) continue;
      balances.set(line.accountId, (balances.get(line.accountId) || 0) + lineAmount(line, tx, baseCurrency));
      if (!firstTx.has(line.accountId)) firstTx.set(line.accountId, tx.id);
    }
  }
  return savings
    .filter(account => (balances.get(account.id) || 0) < 0)
    .map(account => ({
      id: `negative-savings-${account.id}`,
      accountId: account.id,
      accountName: account.name || account.id,
      cents: balances.get(account.id) || 0,
      transactionId: firstTx.get(account.id),
    }));
}

export interface PersonalCostProblem {
  id: string;
  transactionId: string;
  date: string;
  description: string;
  accountId: string;
  accountName: string;
  sourceAccountId?: string;
  sourceAccountName: string;
  amountCents: number;
}

/** An expense account whose name or category says it is personal, not a business cost. */
export function isPersonalExpenseAccount(account: ChartAccount): boolean {
  if (account.type !== 'expense' && resolveAccountRole(account) !== 'expense') return false;
  const words = `${account.name || ''} ${account.subtype || ''} ${account.category || ''}`;
  return /\b(personal|household|grocer(?:y|ies)|drawings?|private|family|non[- ]?business)\b/i.test(words)
    || /\b(owner['\u2019]?s?\s+draw(?:ing|ings)?)\b/i.test(words);
}

/** Posted entries that take a personal-looking cost out of a business bank, cash or savings account. */
export function personalCostProblems(
  transactions: Transaction[],
  accounts: ChartAccount[] | undefined,
  baseCurrency: string,
  end?: string,
): PersonalCostProblem[] {
  const list = accounts || [];
  const personalIds = new Set(list.filter(isPersonalExpenseAccount).map(account => account.id));
  if (personalIds.size === 0) return [];
  const byId = new Map(list.map(account => [account.id, account]));
  const cashIds = new Set(list.filter(account => resolveAccountRole(account) === 'cash').map(account => account.id));
  const problems: PersonalCostProblem[] = [];
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    const date = transactionDate(tx);
    if (!date || (end && date > end)) continue;
    const lines = tx.lines || [];
    const personal = lines.map((line, index) => ({ line, index, amount: lineAmount(line, tx, baseCurrency) }))
      .filter(({ line, amount }) => personalIds.has(line.accountId) && amount > 0);
    if (personal.length === 0) continue;
    const source = lines.map((line, index) => ({ line, index, amount: lineAmount(line, tx, baseCurrency) }))
      .find(({ line, amount }) => amount < 0 && (cashIds.has(line.accountId) || (!byId.has(line.accountId) && /bank|checking|cash|savings/i.test(line.accountName || ''))));
    if (!source) continue;
    const sourceAccount = byId.get(source.line.accountId);
    const sourceAccountName = sourceAccount?.name || source.line.accountName || source.line.accountId;
    for (const item of personal) {
      const account = byId.get(item.line.accountId);
      problems.push({
        id: `personal-cost-${tx.id}-${item.index}`,
        transactionId: tx.id,
        date,
        description: tx.description || tx.id,
        accountId: item.line.accountId,
        accountName: account?.name || item.line.accountName || item.line.accountId,
        sourceAccountId: source.line.accountId,
        sourceAccountName,
        amountCents: item.amount,
      });
    }
  }
  return problems;
}

export interface MissingCompanyProblem {
  id: string;
  transactionId: string;
  lineIndex: number;
  date: string;
  description: string;
  accountName: string;
  amountCents: number;
  axisName: string;
}

/** Posted entry lines that carry no value on the workspace's company axis. */
export function missingCompanyProblems(
  transactions: Transaction[],
  dimensions: DimensionDefinition[] | undefined,
  accounts: ChartAccount[] | undefined,
  baseCurrency: string,
  end?: string,
): MissingCompanyProblem[] {
  const axis = companyAxisOf(dimensions, transactions);
  if (!axis) return [];
  const accountName = new Map((accounts || []).map(account => [account.id, account.name]));
  const problems: MissingCompanyProblem[] = [];
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    const date = transactionDate(tx);
    if (!date || (end && date > end)) continue;
    for (const [lineIndex, line] of (tx.lines || []).entries()) {
      const company = storedLineDimension(line, tx, axis.id);
      if (company && company !== 'Unassigned') continue;
      problems.push({
        id: `missing-company-${tx.id}-${lineIndex}`,
        transactionId: tx.id,
        lineIndex,
        date,
        description: tx.description || tx.id,
        accountName: accountName.get(line.accountId) || line.accountName || line.accountId,
        amountCents: Math.abs(lineAmount(line, tx, baseCurrency)),
        axisName: axis.name,
      });
    }
  }
  return problems;
}

