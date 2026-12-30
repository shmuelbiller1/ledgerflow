/**
 * F-19: a real year-end close. The rules are here (pure) so the server, the checklist and the
 * health check all read the same closing entries and the same closed-year answer.
 *
 * One closing entry per company (or one for the whole books when there is no company label) is dated
 * the last day of the financial year. Every income and expense account with a balance gets one line
 * that brings its balance to zero; the Retained Earnings account gets the other side. The closing
 * entry goes through the ordinary ledger door, so every posting check applies to it.
 */
import type { ChartAccount, DimensionNode, Transaction, TransactionLine } from '../../../types';
import { lineAmount } from '../../../lib/txFilters';
import { lineLabelShares, UNLABELLED } from '../../../lib/labelShares';
import { addDaysYMD, daysInMonth } from '../../../lib/calendarDate';
import { isLockOf, worldLockOf, type PeriodLockSettings, type WorldLockMap } from '../../../lib/periodLock';

export const RETAINED_EARNINGS_KEY = 'retained earnings';

export interface CompanyClosingScope {
  /** Canonical company value (dimension node id when the books know it). */
  key: string;
  /** Display name and every other spelling that belongs to this company. */
  name?: string;
  names?: string[];
}

export interface ClosingLineSpec {
  accountId: string;
  accountName: string;
  accountCode?: string;
  amountCents: number;
  description: string;
  dimensions?: Record<string, string>;
}

export interface YearEndClosingPlan {
  company: string | null;
  companyName?: string;
  yearStart: string;
  yearEnd: string;
  year: string;
  netIncomeCents: number;
  retainedEarningsAccountId: string;
  retainedEarningsAccountName: string;
  lines: ClosingLineSpec[];
  /** The basic bookkeeping checks, without posting the entry. */
  debitTotalCents: number;
  creditTotalCents: number;
}

const typeOf = (account: { type?: string } | null | undefined) => String(account?.type || '').toLowerCase();

/** A profit-and-loss account: income/revenue, expense or cost of goods. */
export function isProfitAndLossAccount(account: Pick<ChartAccount, 'type'> | null | undefined): boolean {
  const type = typeOf(account);
  return type === 'income' || type === 'revenue' || type === 'expense' || type === 'cost_of_goods';
}

export function isUsableAccount(account: Pick<ChartAccount, 'isArchived' | 'isActive'> | null | undefined): boolean {
  return Boolean(account) && account!.isArchived !== true && account!.isActive !== false;
}

/** An equity account the books already mark as Retained Earnings, by subtype or by its plain name. */
export function isRetainedEarningsAccount(account: Partial<ChartAccount> | null | undefined): boolean {
  if (!isUsableAccount(account as ChartAccount)) return false;
  if (!['equity', 'owners_equity'].includes(typeOf(account))) return false;
  const subtype = String(account?.subtype || '').toLowerCase().replace(/[\s-]+/g, '_');
  return subtype === 'retained_earnings' || /retained\s+earnings/i.test(String(account?.name || ''));
}

/**
 * The account the closing entry uses: the one chosen for Retained Earnings when it is still a
 * usable equity account, else the account the chart already marks as Retained Earnings. Never
 * creates an account, and never guesses a plain capital account when the books have no retained
 * earnings account.
 */
export function retainedEarningsAccountFor(
  accounts: readonly ChartAccount[],
  mappings?: Record<string, string | undefined> | null,
): ChartAccount | undefined {
  const usable = accounts.filter(isUsableAccount);
  const chosenId = Object.entries(mappings || {}).find(([key]) => key.trim().toLowerCase() === RETAINED_EARNINGS_KEY)?.[1];
  if (chosenId) {
    const chosen = usable.find(a => a.id === chosenId && typeOf(a) === 'equity');
    if (chosen) return chosen;
  }
  return usable.find(isRetainedEarningsAccount);
}

/** The financial year end a month-end checklist should show: the year-end month itself and the month after it. */
export function checklistYearEndDate(month: string, fiscalYearStartMonth = 1): string | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const start = Math.min(Math.max(Math.trunc(fiscalYearStartMonth) || 1, 1), 12);
  const endMonth = ((start + 10) % 12) + 1;
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const after = (endMonth % 12) + 1;
  const yearEndMonth = (year: number) => `${year}-${String(endMonth).padStart(2, '0')}-${String(daysInMonth(year, endMonth)).padStart(2, '0')}`;
  if (m === endMonth) return yearEndMonth(y);
  if (m === after) return yearEndMonth(endMonth === 12 ? y - 1 : y);
  return null;
}

/** The most recent completed financial year end before (or on) today: "last year" for the health check. */
export function previousYearEndOn(today: string, fiscalYearStartMonth = 1): string {
  const start = Math.min(Math.max(Math.trunc(fiscalYearStartMonth) || 1, 1), 12);
  const endMonth = ((start + 10) % 12) + 1;
  const y = Number(today.slice(0, 4));
  const thisYearEnd = `${y}-${String(endMonth).padStart(2, '0')}-${String(daysInMonth(y, endMonth)).padStart(2, '0')}`;
  const endYear = today > thisYearEnd ? y : y - 1;
  return `${endYear}-${String(endMonth).padStart(2, '0')}-${String(daysInMonth(endYear, endMonth)).padStart(2, '0')}`;
}

/** The first day of the year whose last day is `yearEnd` (end-of-month aware). */
export function yearStartFor(yearEnd: string): string {
  const y = Number(yearEnd.slice(0, 4));
  const m = Number(yearEnd.slice(5, 7));
  const previousEnd = `${y - 1}-${String(m).padStart(2, '0')}-${String(daysInMonth(y - 1, m)).padStart(2, '0')}`;
  return addDaysYMD(previousEnd, 1);
}

/** Every YYYY-MM in the year from `yearStart` through `yearEnd`, inclusive. */
export function monthsInYear(yearStart: string, yearEnd: string): string[] {
  const out: string[] = [];
  let y = Number(yearStart.slice(0, 4));
  let m = Number(yearStart.slice(5, 7));
  const endKey = yearEnd.slice(0, 7);
  while (`${y}-${String(m).padStart(2, '0')}` <= endKey && out.length < 24) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

export function closingYearLabel(yearEnd: string): string {
  return yearEnd.slice(0, 4);
}

const inYear = (date: string | undefined, yearStart: string, yearEnd: string) => {
  const day = String(date || '').slice(0, 10);
  return Boolean(day) && day >= yearStart && day <= yearEnd;
};

/** An entry posted by the F-19 year-end close (not the old figures-only CA-07 marker). */
export function isYearEndClosingEntry(tx: Partial<Transaction> | null | undefined): boolean {
  const meta = (tx?.metadata || {}) as Record<string, unknown>;
  return meta.yearEndClose === true && meta.yearEndCloseReversal !== true;
}

export function isYearEndReversalEntry(tx: Partial<Transaction> | null | undefined): boolean {
  const meta = (tx?.metadata || {}) as Record<string, unknown>;
  return meta.yearEndCloseReversal === true || (typeof meta.reversesTxId === 'string' && meta.reversesTxId !== '' && Boolean(meta.yearEndClose || meta.yearEnd));
}

export interface YearEndCloseStatus {
  closed: boolean;
  yearEnd: string;
  closedAt?: string;
  entryIds: string[];
  closedBy?: string;
  companies: string[];
}

/**
 * Whether a year end is closed, reading the posted closing entries themselves. A closing entry
 * counts only while no later reversal entry takes it back; that is also what makes a reopened
 * year read as open everywhere (checklist, health check, and the next close).
 */
export function yearEndCloseStatus(
  transactions: readonly Transaction[],
  yearEnd: string,
  company?: { key: string; names?: string[] } | null,
): YearEndCloseStatus {
  const ground = isYearEndClosingEntry;
  const matchesCompany = (tx: Transaction) => {
    if (!company) return true;
    const meta = (tx.metadata || {}) as Record<string, unknown>;
    const said = typeof meta.company === 'string' ? meta.company : '';
    const values = said ? [said] : [];
    for (const line of tx.lines || []) {
      const dims = line.dimensions as Record<string, unknown> | undefined;
      if (dims) values.push(...Object.values(dims).filter((v): v is string => typeof v === 'string'));
    }
    return values.some(v => isLockOf(company.key, { names: company.names || [] }, v) || v === company.key);
  };
  const closing = transactions.filter(tx =>
    ground(tx) && String(tx.metadata?.yearEnd ?? tx.date ?? '').slice(0, 10) === yearEnd && matchesCompany(tx));
  const reversedIds = new Set(transactions
    .filter(tx => isYearEndReversalEntry(tx))
    .map(tx => String((tx.metadata || {}).reversesTxId || '')).filter(Boolean));
  const active = closing.filter(tx => !reversedIds.has(String(tx.id || '')) && tx.status !== 'void');
  const first = active[0];
  const meta = (first?.metadata || {}) as Record<string, unknown>;
  return {
    closed: active.length > 0,
    yearEnd,
    ...(first ? { closedAt: typeof first.createdAt === 'string' ? first.createdAt : undefined } : {}),
    entryIds: active.map(tx => String(tx.id || '')).filter(Boolean),
    ...(typeof meta.closedBy === 'string' ? { closedBy: meta.closedBy } : {}),
    companies: [...new Set(active.map(tx => String((tx.metadata || {}).company || '')).filter(Boolean))],
  };
}

/** The active closing entries of a financial year, per company. */
export function activeYearEndClosings(
  transactions: readonly Transaction[],
  yearEnd: string,
): Array<{ tx: Transaction; company: string | null }> {
  const reversedIds = new Set(transactions
    .filter(tx => isYearEndReversalEntry(tx))
    .map(tx => String((tx.metadata || {}).reversesTxId || '')).filter(Boolean));
  return transactions
    .filter(tx => isYearEndClosingEntry(tx) && String(tx.metadata?.yearEnd ?? tx.date ?? '').slice(0, 10) === yearEnd
      && !reversedIds.has(String(tx.id || '')) && tx.status !== 'void')
    .map(tx => ({ tx, company: typeof tx.metadata?.company === 'string' && tx.metadata.company ? tx.metadata.company : null }));
}

export interface BuildClosingInput {
  accounts: readonly ChartAccount[];
  transactions: readonly Transaction[];
  yearStart: string;
  yearEnd: string;
  homeCurrency?: string;
  /** The company label axis, when the books have one. */
  axis?: string | null;
  /** Close one company; leave empty to close every company in the books. */
  company?: CompanyClosingScope | null;
  /** Canonical spelling of a company value written on an entry. */
  canonicalCompany?: (value: string) => string;
  retainedEarningsAccount?: ChartAccount;
  companyName?: (key: string) => string;
}

/**
 * The closing plans for a year: one per company with profit-and-loss balances (or one plan for the
 * whole books when there is no company label / when closing the whole books with no axis), each
 * with one line per income/expense account and the Retained Earnings line.
 */
export function buildYearEndClosingPlans(input: BuildClosingInput): YearEndClosingPlan[] {
  const { accounts, transactions, yearStart, yearEnd, homeCurrency, axis, company } = input;
  const byId = new Map(accounts.map(a => [a.id, a]));
  const retained = input.retainedEarningsAccount || accounts.find(a => isRetainedEarningsAccount(a));
  if (!retained) return [];
  const canonical = input.canonicalCompany || ((value: string) => value);
  const target = company || null;
  const balances = new Map<string | null, Map<string, number>>();

  const matchesTarget = (written: string) => {
    if (!target) return true;
    if (!written || written === UNLABELLED) return false;
    return isLockOf(target.key, { names: target.names || [] }, written) || written === target.key;
  };

  for (const tx of transactions) {
    if (!tx || tx.status === 'draft' || tx.status === 'void') continue;
    if (!inYear(tx.date, yearStart, yearEnd)) continue;
    // the old figures-only CA-07 marker is not a ledger entry, and the shared reader ignores it
    if ((tx.metadata || {}).isYearEndClose === true) continue;
    for (const line of tx.lines || []) {
      const account = byId.get(line.accountId);
      if (!account || !isProfitAndLossAccount(account)) continue;
      const shares = axis ? lineLabelShares(line, tx, axis, homeCurrency) : [{ value: UNLABELLED, line }];
      for (const share of shares) {
        let key: string | null = null;
        if (target) {
          if (!matchesTarget(share.value)) continue;
          key = target.key;
        } else if (axis) {
          key = !share.value || share.value === UNLABELLED ? null : canonical(share.value);
        }
        const cents = lineAmount(share.line, tx, homeCurrency);
        if (!cents) continue;
        const perAccount = balances.get(key) || new Map<string, number>();
        perAccount.set(account.id, (perAccount.get(account.id) || 0) + cents);
        balances.set(key, perAccount);
      }
    }
  }

  const plans: YearEndClosingPlan[] = [];
  const keys = [...balances.keys()].sort((a, b) => String(a ?? '').localeCompare(String(b ?? '')));
  for (const key of keys) {
    if (target && key !== target.key) continue;
    const perAccount = balances.get(key)!;
    const plLines: ClosingLineSpec[] = [];
    let sum = 0;
    const ordered = [...perAccount.entries()]
      .map(([id, cents]) => ({ account: byId.get(id)!, cents }))
      .filter(row => row.account && row.cents !== 0)
      .sort((a, b) => String(a.account.code || a.account.name).localeCompare(String(b.account.code || b.account.name), 'en', { numeric: true }));
    for (const { account, cents } of ordered) {
      sum += cents;
      const amountCents = -cents;
      if (!amountCents) continue;
      plLines.push({
        accountId: account.id,
        accountName: account.name,
        ...(account.code ? { accountCode: account.code } : {}),
        amountCents,
        description: `Close ${account.name} to Retained Earnings`,
        ...(axis && key ? { dimensions: { [axis]: key } } : {}),
      });
    }
    if (!plLines.length) continue;
    const netIncomeCents = -sum;
    const retainedAmount = sum;
    if (retainedAmount !== 0) {
      plLines.push({
        accountId: retained.id,
        accountName: retained.name,
        ...(retained.code ? { accountCode: retained.code } : {}),
        amountCents: retainedAmount,
        description: `${netIncomeCents >= 0 ? 'Net profit' : 'Net loss'} for ${closingYearLabel(yearEnd)} to Retained Earnings`,
        ...(axis && key ? { dimensions: { [axis]: key } } : {}),
      });
    }
    if (plLines.length < 2) continue;
    const debitTotalCents = plLines.reduce((n, l) => n + Math.max(0, l.amountCents), 0);
    const creditTotalCents = plLines.reduce((n, l) => n + Math.max(0, -l.amountCents), 0);
    const companyName = key ? input.companyName?.(key) || key : undefined;
    plans.push({
      company: axis ? key : null,
      ...(companyName ? { companyName } : {}),
      yearStart, yearEnd, year: closingYearLabel(yearEnd),
      netIncomeCents,
      retainedEarningsAccountId: retained.id,
      retainedEarningsAccountName: retained.name,
      lines: plLines,
      debitTotalCents,
      creditTotalCents,
    });
  }
  return plans;
}

/** Every line of an entry, opposite in amount, keeping its accounts and company labels. */
export function reversalLinesFor(lines: readonly TransactionLine[]): Array<Partial<TransactionLine>> {
  return lines.map((line, index) => ({
    ...line,
    id: `line-${index + 1}`,
    amountCents: -(Number(line.amountCents) || 0),
    ...(Number.isSafeInteger(line.baseAmountCents) ? { baseAmountCents: -(line.baseAmountCents as number) } : {}),
    description: `${line.description ? `${line.description} — ` : ''}Reversal`,
  }));
}

export interface CompanyBalanceDifference {
  company: string | null;
  companyName?: string;
  differenceCents: number;
}

/**
 * The per-company debit-minus-credit sum through `throughDate`. A company with a non-zero sum is
 * unbalanced and blocks the close, naming that company.
 */
export function companyBalanceDifferences(input: {
  transactions: readonly Transaction[];
  throughDate: string;
  axis?: string | null;
  homeCurrency?: string;
  canonicalCompany?: (value: string) => string;
  company?: CompanyClosingScope | null;
  companyName?: (key: string) => string;
}): CompanyBalanceDifference[] {
  const { transactions, throughDate, axis, homeCurrency, company } = input;
  const canonical = input.canonicalCompany || ((value: string) => value);
  const sums = new Map<string | null, number>();
  for (const tx of transactions) {
    if (!tx || tx.status === 'draft' || tx.status === 'void') continue;
    if (!inYear(tx.date, '0000-01-01', throughDate)) continue;
    if ((tx.metadata || {}).isYearEndClose === true) continue;
    for (const line of tx.lines || []) {
      const shares = axis ? lineLabelShares(line, tx, axis, homeCurrency) : [{ value: UNLABELLED, line }];
      for (const share of shares) {
        let key: string | null = null;
        if (company) {
          if (!share.value || share.value === UNLABELLED) continue;
          if (!(isLockOf(company.key, { names: company.names || [] }, share.value) || share.value === company.key)) continue;
          key = company.key;
        } else if (axis) {
          key = !share.value || share.value === UNLABELLED ? null : canonical(share.value);
        }
        sums.set(key, (sums.get(key) || 0) + lineAmount(share.line, tx, homeCurrency));
      }
    }
  }
  return [...sums.entries()]
    .filter(([key, difference]) => difference !== 0 && (!company || key === company.key))
    .map(([key, differenceCents]) => ({
      company: key,
      ...(key ? { companyName: input.companyName?.(key) || key } : {}),
      differenceCents,
    }));
}

/** A workspace copy whose period locks let a server-built close/reversal post on `date` only. */
export function openValidationWorkspace<T extends PeriodLockSettings & Record<string, unknown>>(
  ws: T,
  date: string,
  company?: string | null,
): T {
  const before = addDaysYMD(date, -1);
  const openLock = (lock?: { lockDate?: string | null; softLockDate?: string | null; lockException?: unknown } | null) => {
    const next = { ...(lock || {}) };
    if (next.lockDate && next.lockDate >= date) next.lockDate = before;
    if (next.softLockDate && next.softLockDate >= date) next.softLockDate = before;
    if (next.lockException) next.lockException = null;
    return next;
  };
  const copy: Record<string, unknown> = { ...ws };
  if (typeof ws.lockDate === 'string' && ws.lockDate >= date) copy.lockDate = before;
  if (typeof ws.softLockDate === 'string' && ws.softLockDate >= date) copy.softLockDate = before;
  if (ws.lockException) copy.lockException = null;
  if (ws.worldPeriodLocks && typeof ws.worldPeriodLocks === 'object') {
    const locks: Record<string, unknown> = {};
    for (const [key, lock] of Object.entries(ws.worldPeriodLocks as WorldLockMap || {})) {
      locks[key] = company && key !== company ? lock : openLock(lock);
    }
    copy.worldPeriodLocks = locks;
  }
  return copy as T;
}

/** The company names a link in an entry may use, from the book's existing lock or its dimension nodes. */
export function companyNamesFor(
  code: string,
  axis: string,
  nodes: readonly DimensionNode[],
  worldPeriodLocks?: WorldLockMap,
): string[] {
  const lock = worldLockOf(worldPeriodLocks, code)?.[1];
  const node = nodes.find(n => n.id === code);
  return [...new Set([...(lock?.names || []), ...(node ? [node.description, ...(node.aliases || [])] : [])]
    .filter((name): name is string => typeof name === 'string' && name.trim() !== '' && name.trim() !== code))];
}
