/**
 * F-18: consolidated statements for the companies (world label values) of one workspace.
 *
 * Each selected company's lines are added as they are, in the books' currency: no currency is
 * converted. A due-from / due-to pair marked on the accounts (both sides must be marked) cancels
 * up to the smaller of the two balances. The excess and any missing side stay in the statement and
 * are listed in the mismatch report. The consolidated balance sheet is checked after elimination;
 * a difference is reported with its amount and currency, never hidden.
 */
import type { ChartAccount, DimensionNode, Transaction } from '../../../types';
import { isPostable, lineAmount, isTransactionInDateRange, isRevenueAccount, isExpenseAccount, calculateNetIncome } from '../../../lib/txFilters';
import { openingDebitCents, resolveAccountRole } from '../../../lib/accountUtils';
import { isCostOfGoods } from '../../../lib/costOfGoods';
import { getLineDimension, stableLabelValue } from '../../../lib/dimensionUtils';

export const INTERCOMPANY_TOLERANCE_CENTS = 100;
export const ELIMINATED_LINE_LABEL = 'Eliminated between companies';

export type IntercompanySide = 'due-from' | 'due-to';
export interface IntercompanyMark {
  side: IntercompanySide;
  /** The company (world value) whose books hold this account's balance. */
  company: string;
  /** The other company in the pair. */
  partnerCompany: string;
}

export type ConsolidatedKind = 'profit-and-loss' | 'balance-sheet' | 'cash-flow' | 'trial-balance';

export interface ConsolidationCompany { id: string; name: string; }
export interface ConsolidationInput {
  kind: ConsolidatedKind;
  accounts: ChartAccount[];
  transactions: Transaction[];
  companies: ConsolidationCompany[];
  currency: string;
  worldAxis?: string;
  nodes?: readonly DimensionNode[];
  startDate?: string;
  endDate?: string;
  toleranceCents?: number;
}

export interface IntercompanyPair {
  /** Company whose books hold the due-from asset (the creditor). */
  companyA: string; companyAName: string;
  /** Company whose books hold the due-to liability (the debtor). */
  companyB: string; companyBName: string;
  fromAccountIds: string[];
  toAccountIds: string[];
  dueFromCents: number;
  dueToCents: number;
  differenceCents: number;
  matchedCents: number;
  bothMarked: boolean;
  withinTolerance: boolean;
  currency: string;
}

export interface ConsolidatedLine {
  id: string;
  label: string;
  code?: string;
  section: 'income' | 'cogs' | 'expense' | 'asset' | 'liability' | 'equity' | 'operating' | 'investing' | 'financing' | 'netChange';
  type?: string;
  byCompany: Record<string, number>;
  gross: number;
  elimination: number;
  consolidated: number;
  /** Trial balance only: gross debit and credit in each company and after elimination. */
  debitByCompany?: Record<string, number>;
  creditByCompany?: Record<string, number>;
}

export interface ConsolidatedTotal {
  byCompany: Record<string, number>;
  gross: number;
  elimination: number;
  consolidated: number;
}

export interface ConsolidatedBalanceCheck {
  balanced: boolean;
  totalAssetsCents: number;
  totalLiabilitiesAndEquityCents: number;
  differenceCents: number;
  currency: string;
  mismatchedPairs: IntercompanyPair[];
}

export interface ConsolidatedStatement {
  kind: ConsolidatedKind;
  currency: string;
  companies: ConsolidationCompany[];
  lines: ConsolidatedLine[];
  totals: Record<string, ConsolidatedTotal>;
  eliminationLine: { label: string; amountCents: number; currency: string };
  pairs: IntercompanyPair[];
  mismatches: IntercompanyPair[];
  balanceCheck?: ConsolidatedBalanceCheck;
  trialBalanceBalanced?: boolean;
}

const norm = (value: string) => value.normalize('NFC').toLowerCase().trim();

/** A company key: the line's world label value resolved to its node id when nodes are known. */
export function companyValueKey(value: string | null | undefined, axis = 'world', nodes: readonly DimensionNode[] = []): string {
  if (!value || value === 'Unassigned') return '';
  return norm(stableLabelValue(value, axis, nodes));
}

export function companyOfLine(line: Transaction['lines'][number], tx: Transaction, axis = 'world', nodes: readonly DimensionNode[] = []): string {
  return companyValueKey(getLineDimension(line, tx, axis), axis, nodes);
}

/** The entries of one company: only lines carrying that company's world value. */
export function companyTransactions<T extends Transaction>(
  transactions: readonly T[],
  company: string,
  options: { axis?: string; nodes?: readonly DimensionNode[] } = {},
): Transaction[] {
  const axis = options.axis || 'world';
  const nodes = options.nodes || [];
  const target = norm(company);
  if (!target) return [];
  const out: Transaction[] = [];
  for (const tx of transactions) {
    const lines = (tx.lines || []).filter(line => companyOfLine(line, tx, axis, nodes) === target);
    if (lines.length) out.push({ ...tx, lines });
  }
  return out;
}

export function isMarkedIntercompanyAccount(account: ChartAccount): account is ChartAccount & { intercompany: IntercompanyMark } {
  const mark = (account as { intercompany?: Partial<IntercompanyMark> }).intercompany;
  return Boolean(mark && (mark.side === 'due-from' || mark.side === 'due-to') && mark.company && mark.partnerCompany && norm(mark.company) !== norm(mark.partnerCompany));
}

type BalanceMap = Map<string, Map<string, number>>;

/** Debit-positive balances of every account in each company. Opening balances count once, in the first company. */
function balancesByCompany(
  accounts: ChartAccount[],
  transactions: Transaction[],
  endDate: string | undefined,
  currency: string,
  companies: ConsolidationCompany[],
  axis: string,
  nodes: readonly DimensionNode[],
): BalanceMap {
  const out: BalanceMap = new Map(companies.map(c => [norm(c.id), new Map()]));
  accounts.forEach((acc, index) => {
    const opening = openingDebitCents(acc);
    if (!opening) return;
    const first = companies[0];
    if (!first) return;
    const map = out.get(norm(first.id))!;
    map.set(acc.id, (map.get(acc.id) || 0) + opening);
    void index;
  });
  for (const tx of transactions) {
    if (!isPostable(tx) || !isTransactionInDateRange(tx, undefined, endDate)) continue;
    for (const line of tx.lines || []) {
      const key = companyOfLine(line, tx, axis, nodes);
      const map = out.get(key);
      if (!map || !accounts.some(a => a.id === line.accountId)) continue;
      map.set(line.accountId, (map.get(line.accountId) || 0) + lineAmount(line, tx, currency));
    }
  }
  return out;
}

function openingNetIncome(accounts: ChartAccount[], currency: string): number {
  const lines = accounts.map(acc => ({ accountId: acc.id, amountCents: openingDebitCents(acc), baseAmountCents: openingDebitCents(acc) }));
  return calculateNetIncome([{ id: 'opening', date: '1970-01-01', status: 'completed', lines } as unknown as Transaction], accounts, '1970-01-01', '2099-12-31', currency).netIncome;
}

/** Net income of every company (all dates through endDate; opening balances count once, in the first company). */
function netIncomeByCompany(
  accounts: ChartAccount[],
  transactions: Transaction[],
  endDate: string | undefined,
  currency: string,
  companies: ConsolidationCompany[],
  axis: string,
  nodes: readonly DimensionNode[],
): Map<string, number> {
  const out = new Map<string, number>();
  for (const company of companies) {
    const own = companyTransactions(transactions, company.id, { axis, nodes });
    const total = calculateNetIncome(own, accounts, '1970-01-01', endDate || '2099-12-31', currency).netIncome;
    out.set(norm(company.id), total);
  }
  const first = companies[0];
  if (first) out.set(norm(first.id), (out.get(norm(first.id)) || 0) + openingNetIncome(accounts, currency));
  return out;
}

/** Every marked pair and the two sides' balances; matches are cancelled only when both accounts are marked. */
export function analyzeIntercompanyPairs(input: {
  accounts: ChartAccount[];
  transactions: Transaction[];
  currency: string;
  companies?: ConsolidationCompany[];
  worldAxis?: string;
  nodes?: readonly DimensionNode[];
  endDate?: string;
  toleranceCents?: number;
}): IntercompanyPair[] {
  const axis = input.worldAxis || 'world';
  const nodes = input.nodes || [];
  const tolerance = input.toleranceCents ?? INTERCOMPANY_TOLERANCE_CENTS;
  const givenCompanies = input.companies ?? [];
  const selected = givenCompanies.length ? new Set(givenCompanies.map(c => norm(c.id))) : null;
  // without a chosen group (health check, checklist), every company that has a marked side or entries is read
  const discovered = new Map<string, string>();
  if (!givenCompanies.length) {
    for (const account of input.accounts) {
      if (!isMarkedIntercompanyAccount(account)) continue;
      const mark = account.intercompany!;
      discovered.set(norm(mark.company), mark.company);
      discovered.set(norm(mark.partnerCompany), mark.partnerCompany);
    }
    for (const tx of input.transactions) {
      for (const line of tx.lines || []) {
        const value = getLineDimension(line, tx, axis);
        const key = companyValueKey(value, axis, nodes);
        if (key) discovered.set(key, value);
      }
    }
  }
  const companies: ConsolidationCompany[] = givenCompanies.length
    ? givenCompanies
    : [...discovered].map(([id, name]) => ({ id, name }));
  const balances = balancesByCompany(input.accounts, input.transactions, input.endDate, input.currency, companies, axis, nodes);
  const nameOf = new Map(companies.map(c => [norm(c.id), c.name]));
  interface Group { companyA: string; companyB: string; from: string[]; to: string[] }
  const groups = new Map<string, Group>();
  const groupFor = (companyA: string, companyB: string) => {
    const key = `${companyA}|${companyB}`;
    let group = groups.get(key);
    if (!group) {
      group = { companyA, companyB, from: [], to: [] };
      groups.set(key, group);
    }
    return group;
  };
  for (const account of input.accounts) {
    if (!isMarkedIntercompanyAccount(account)) continue;
    const mark = account.intercompany!;
    const own = norm(mark.company);
    const partner = norm(mark.partnerCompany);
    if (!own || !partner || own === partner) continue;
    if (mark.side === 'due-from') {
      if (selected && (!selected.has(own) || !selected.has(partner))) continue;
      groupFor(own, partner).from.push(account.id);
    } else {
      if (selected && (!selected.has(partner) || !selected.has(own))) continue;
      // due-to account of partner owed to own: canonical pair (creditor = partner, debtor = own)
      groupFor(partner, own).to.push(account.id);
    }
  }
  const balanceOf = (company: string, accountId: string) => balances.get(company)?.get(accountId) || 0;
  const pairs: IntercompanyPair[] = [];
  for (const group of groups.values()) {
    const { companyA, companyB } = group;
    const dueFromCents = group.from.reduce((sum, id) => sum + balanceOf(companyA, id), 0);
    const dueToCents = group.to.reduce((sum, id) => sum + (-balanceOf(companyB, id)), 0);
    const bothMarked = group.from.length > 0 && group.to.length > 0;
    const matchedCents = bothMarked && dueFromCents > 0 && dueToCents > 0 ? Math.min(dueFromCents, dueToCents) : 0;
    const differenceCents = dueFromCents - dueToCents;
    pairs.push({
      companyA, companyAName: nameOf.get(companyA) || companyA,
      companyB, companyBName: nameOf.get(companyB) || companyB,
      fromAccountIds: group.from,
      toAccountIds: group.to,
      dueFromCents, dueToCents, differenceCents, matchedCents, bothMarked,
      withinTolerance: bothMarked && Math.abs(differenceCents) <= tolerance,
      currency: input.currency,
    });
  }
  return pairs.sort((a, b) => `${a.companyA}|${a.companyB}`.localeCompare(`${b.companyA}|${b.companyB}`));
}

/** Split each pair's matched amount over its marked accounts (so every line shows its own elimination). */
function eliminationByAccount(pairs: IntercompanyPair[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const pair of pairs) {
    let left = pair.matchedCents;
    for (const id of pair.fromAccountIds) {
      if (left <= 0) break;
      out.set(id, (out.get(id) || 0) + left);
      left = 0;
    }
    left = pair.matchedCents;
    for (const id of pair.toAccountIds) {
      if (left <= 0) break;
      out.set(id, (out.get(id) || 0) + left);
      left = 0;
    }
  }
  return out;
}

function zeroCompanies(companies: ConsolidationCompany[]): Record<string, number> {
  return Object.fromEntries(companies.map(c => [norm(c.id), 0]));
}

function totalOf(byCompany: Record<string, number>, elimination = 0): ConsolidatedTotal {
  const gross = Object.values(byCompany).reduce((s, v) => s + v, 0);
  return { byCompany, gross, elimination, consolidated: gross - elimination };
}

function lineOf(
  companies: ConsolidationCompany[],
  values: Map<string, number>,
  base: { id: string; label: string; code?: string; section: ConsolidatedLine['section']; type?: string },
  eliminationByCompany?: Map<string, number>,
): ConsolidatedLine {
  const byCompany = zeroCompanies(companies);
  for (const company of companies) byCompany[norm(company.id)] = values.get(norm(company.id)) || 0;
  const elimination = [...(eliminationByCompany?.values() || [])].reduce((s, v) => s + v, 0);
  const gross = Object.values(byCompany).reduce((s, v) => s + v, 0);
  return { ...base, byCompany, gross, elimination, consolidated: gross - elimination };
}

function buildProfitAndLoss(input: ConsolidationInput): ConsolidatedStatement {
  const axis = input.worldAxis || 'world';
  const nodes = input.nodes || [];
  const companies = input.companies;
  const lines: ConsolidatedLine[] = [];
  const totals: Record<string, ConsolidatedTotal> = {};
  const accountMap = new Map(input.accounts.map(a => [a.id, a]));
  const sectionOf = (acc: ChartAccount): 'income' | 'cogs' | 'expense' | null =>
    isRevenueAccount(acc) ? 'income' : isCostOfGoods(acc) ? 'cogs' : isExpenseAccount(acc) ? 'expense' : null;
  const perCompany = new Map<string, Map<string, number>>();
  const totalsByCompany = new Map<string, { income: number; cogs: number; expense: number; netIncome: number }>();
  for (const company of companies) {
    const key = norm(company.id);
    const values = new Map<string, number>();
    const own = companyTransactions(input.transactions, company.id, { axis, nodes });
    let income = 0, cogs = 0, expense = 0;
    for (const tx of own) {
      if (!isPostable(tx) || !isTransactionInDateRange(tx, input.startDate || '1970-01-01', input.endDate || '2099-12-31')) continue;
      for (const line of tx.lines || []) {
        const acc = accountMap.get(line.accountId);
        const section = acc ? sectionOf(acc) : null;
        if (!section) continue;
        const amount = lineAmount(line, tx, input.currency);
        const value = section === 'income' ? -amount : amount;
        values.set(acc!.id, (values.get(acc!.id) || 0) + value);
        if (section === 'income') income += value;
        else if (section === 'cogs') cogs += value;
        else expense += value;
      }
    }
    perCompany.set(key, values);
    totalsByCompany.set(key, { income, cogs, expense, netIncome: income - cogs - expense });
  }
  for (const acc of input.accounts) {
    const section = sectionOf(acc);
    if (!section) continue;
    const values = new Map<string, number>();
    for (const company of companies) values.set(norm(company.id), perCompany.get(norm(company.id))!.get(acc.id) || 0);
    lines.push(lineOf(companies, values, { id: acc.id, label: acc.name, code: acc.code, section, type: acc.type }));
  }
  for (const field of ['income', 'cogs', 'expense', 'netIncome'] as const) {
    const byCompany = zeroCompanies(companies);
    for (const company of companies) byCompany[norm(company.id)] = totalsByCompany.get(norm(company.id))![field];
    totals[field] = totalOf(byCompany);
  }
  totals.grossProfit = totalOf(Object.fromEntries(companies.map(c => {
    const t = totalsByCompany.get(norm(c.id))!;
    return [norm(c.id), t.income - t.cogs];
  })));
  const pairs = analyzeIntercompanyPairs({
    accounts: input.accounts, transactions: input.transactions, currency: input.currency,
    companies, worldAxis: axis, nodes, endDate: input.endDate, toleranceCents: input.toleranceCents,
  });
  return {
    kind: input.kind, currency: input.currency, companies, lines, totals,
    eliminationLine: { label: ELIMINATED_LINE_LABEL, amountCents: 0, currency: input.currency },
    pairs, mismatches: pairs.filter(p => !p.withinTolerance),
  };
}

function buildBalanceSheet(input: ConsolidationInput): ConsolidatedStatement {
  const axis = input.worldAxis || 'world';
  const nodes = input.nodes || [];
  const companies = input.companies;
  const balances = balancesByCompany(input.accounts, input.transactions, input.endDate, input.currency, companies, axis, nodes);
  const netIncome = netIncomeByCompany(input.accounts, input.transactions, input.endDate, input.currency, companies, axis, nodes);
  const pairs = analyzeIntercompanyPairs({
    accounts: input.accounts, transactions: input.transactions, currency: input.currency,
    companies, worldAxis: axis, nodes, endDate: input.endDate, toleranceCents: input.toleranceCents,
  });
  const eliminations = eliminationByAccount(pairs);
  const lines: ConsolidatedLine[] = [];
  const totals: Record<string, ConsolidatedTotal> = {};
  const totalByCompany = new Map<string, { totalAssets: number; totalLiabilities: number; totalEquity: number }>();
  for (const company of companies) totalByCompany.set(norm(company.id), { totalAssets: 0, totalLiabilities: 0, totalEquity: 0 });
  for (const acc of input.accounts) {
    const section: ConsolidatedLine['section'] | null = acc.type === 'asset' ? 'asset' : acc.type === 'liability' ? 'liability' : acc.type === 'equity' ? 'equity' : null;
    if (!section) continue;
    const values = new Map<string, number>();
    for (const company of companies) {
      const raw = balances.get(norm(company.id))?.get(acc.id) || 0;
      const value = section === 'asset' ? raw : -raw;
      values.set(norm(company.id), value);
      const sum = totalByCompany.get(norm(company.id))!;
      if (section === 'asset') sum.totalAssets += value;
      else if (section === 'liability') sum.totalLiabilities += value;
      else sum.totalEquity += value;
    }
    const elim = eliminations.get(acc.id) || 0;
    // an elimination reduces the asset or the liability side where the marked account sits
    const elimination = elim ? new Map([[acc.id, elim]]) : undefined;
    lines.push(lineOf(companies, values, { id: acc.id, label: acc.name, code: acc.code, section, type: acc.type }, elimination));
  }
  for (const field of ['totalAssets', 'totalLiabilities', 'totalEquity', 'netIncome'] as const) {
    const byCompany = zeroCompanies(companies);
    for (const company of companies) {
      const key = norm(company.id);
      byCompany[key] = field === 'netIncome' ? (netIncome.get(key) || 0) : totalByCompany.get(key)![field];
    }
    const totalElim = field === 'totalAssets' || field === 'totalLiabilities'
      ? pairs.reduce((s, p) => s + p.matchedCents, 0)
      : 0;
    totals[field] = totalOf(byCompany, totalElim);
  }
  const totalElim = pairs.reduce((s, p) => s + p.matchedCents, 0);
  const assets = totals.totalAssets.consolidated;
  const claims = totals.totalLiabilities.consolidated + totals.totalEquity.consolidated + totals.netIncome.consolidated;
  const differenceCents = assets - claims;
  const mismatches = pairs.filter(p => !p.withinTolerance);
  return {
    kind: input.kind, currency: input.currency, companies, lines, totals,
    eliminationLine: { label: ELIMINATED_LINE_LABEL, amountCents: totalElim, currency: input.currency },
    pairs, mismatches,
    balanceCheck: {
      balanced: differenceCents === 0,
      totalAssetsCents: assets,
      totalLiabilitiesAndEquityCents: claims,
      differenceCents,
      currency: input.currency,
      mismatchedPairs: mismatches,
    },
  };
}

function buildTrialBalance(input: ConsolidationInput): ConsolidatedStatement {
  const axis = input.worldAxis || 'world';
  const nodes = input.nodes || [];
  const companies = input.companies;
  const pairs = analyzeIntercompanyPairs({
    accounts: input.accounts, transactions: input.transactions, currency: input.currency,
    companies, worldAxis: axis, nodes, endDate: input.endDate, toleranceCents: input.toleranceCents,
  });
  const eliminations = eliminationByAccount(pairs);
  const debitNature = (type: string) => ['asset', 'expense', 'cost_of_goods'].includes(type);
  interface Row { debit: Map<string, number>; credit: Map<string, number>; net: Map<string, number> }
  const rows = new Map<string, Row>();
  const totalsByCompany = new Map<string, { debit: number; credit: number }>();
  for (const company of companies) totalsByCompany.set(norm(company.id), { debit: 0, credit: 0 });
  for (const acc of input.accounts) {
    rows.set(acc.id, { debit: new Map(), credit: new Map(), net: new Map() });
  }
  // openings count once, in the first company (as computeTrialBalance reads them)
  const first = companies[0];
  if (first) {
    for (const acc of input.accounts) {
      const row = rows.get(acc.id)!;
      const asDebit = openingDebitCents(acc);
      const key = norm(first.id);
      row.debit.set(key, asDebit > 0 ? asDebit : 0);
      row.credit.set(key, asDebit < 0 ? -asDebit : 0);
      row.net.set(key, acc.openingBalanceCents || 0);
      const t = totalsByCompany.get(key)!;
      t.debit += asDebit > 0 ? asDebit : 0;
      t.credit += asDebit < 0 ? -asDebit : 0;
    }
  }
  for (const tx of input.transactions) {
    if (!isPostable(tx) || !isTransactionInDateRange(tx, undefined, input.endDate)) continue;
    const company = companyOfLine((tx.lines || [])[0] || { accountId: '' }, tx, axis, nodes);
    void company;
    for (const line of tx.lines || []) {
      const key = companyOfLine(line, tx, axis, nodes);
      if (!totalsByCompany.has(key)) continue;
      const acc = input.accounts.find(a => a.id === line.accountId);
      const row = rows.get(line.accountId);
      if (!acc || !row) continue;
      const amount = lineAmount(line, tx, input.currency);
      const debit = row.debit.get(key) || 0;
      const credit = row.credit.get(key) || 0;
      row.debit.set(key, debit + (amount > 0 ? amount : 0));
      row.credit.set(key, credit + (amount < 0 ? -amount : 0));
      row.net.set(key, (row.net.get(key) || 0) + (debitNature(acc.type) ? amount : -amount));
      const t = totalsByCompany.get(key)!;
      if (amount > 0) t.debit += amount; else t.credit += -amount;
    }
  }
  const lines: ConsolidatedLine[] = [];
  for (const acc of input.accounts) {
    const row = rows.get(acc.id)!;
    const byCompany = zeroCompanies(companies);
    const debitByCompany = zeroCompanies(companies);
    const creditByCompany = zeroCompanies(companies);
    for (const company of companies) {
      const key = norm(company.id);
      byCompany[key] = row.net.get(key) || 0;
      debitByCompany[key] = row.debit.get(key) || 0;
      creditByCompany[key] = row.credit.get(key) || 0;
    }
    const elimination = eliminations.get(acc.id) || 0;
    const gross = Object.values(byCompany).reduce((s, v) => s + v, 0);
    lines.push({
      id: acc.id, label: acc.name, code: acc.code, section: acc.type === 'asset' ? 'asset' : acc.type === 'liability' ? 'liability' : acc.type === 'equity' ? 'equity' : acc.type === 'income' || acc.type === 'revenue' ? 'income' : acc.type === 'cost_of_goods' ? 'cogs' : 'expense',
      type: acc.type, byCompany, gross, elimination, consolidated: gross - elimination,
      debitByCompany, creditByCompany,
    });
  }
  const totalElim = pairs.reduce((s, p) => s + p.matchedCents, 0);
  const totals: Record<string, ConsolidatedTotal> = {};
  for (const field of ['totalDebit', 'totalCredit'] as const) {
    const byCompany = zeroCompanies(companies);
    for (const company of companies) {
      const key = norm(company.id);
      byCompany[key] = field === 'totalDebit' ? totalsByCompany.get(key)!.debit : totalsByCompany.get(key)!.credit;
    }
    totals[field] = totalOf(byCompany, totalElim);
  }
  return {
    kind: input.kind, currency: input.currency, companies, lines, totals,
    eliminationLine: { label: ELIMINATED_LINE_LABEL, amountCents: totalElim, currency: input.currency },
    pairs, mismatches: pairs.filter(p => !p.withinTolerance),
    trialBalanceBalanced: totals.totalDebit.consolidated === totals.totalCredit.consolidated,
  };
}

const INVESTING_ASSET = /fixed|equipment|property|vehicle|machinery|furniture|building|land|investment|depreciation|intangible/;
const FINANCING_LIABILITY = /long[- ]?term|loan|mortgage|note[s]? payable|bond|debt|lease liabilit/;

function cashAccount(acc: ChartAccount): boolean {
  return resolveAccountRole(acc) === 'cash' || (acc.type === 'asset' && !acc.subtype && Boolean(acc.code?.startsWith('10')));
}

function cashSection(acc: ChartAccount): 'operating' | 'investing' | 'financing' {
  const text = `${acc.category || ''} ${acc.subtype || ''} ${acc.name || ''}`.toLowerCase();
  if (acc.type === 'equity') return 'financing';
  if (acc.type === 'liability' && FINANCING_LIABILITY.test(text)) return 'financing';
  if (acc.type === 'asset' && INVESTING_ASSET.test(text)) return 'investing';
  return 'operating';
}

function buildCashFlow(input: ConsolidationInput): ConsolidatedStatement {
  const axis = input.worldAxis || 'world';
  const nodes = input.nodes || [];
  const companies = input.companies;
  const byId = new Map(input.accounts.map(a => [a.id, a]));
  const sections = ['operating', 'investing', 'financing'] as const;
  const values = new Map<string, Record<string, number>>(sections.map(s => [s, zeroCompanies(companies)]));
  values.set('netChange', zeroCompanies(companies));
  for (const company of companies) {
    const key = norm(company.id);
    const own = companyTransactions(input.transactions, company.id, { axis, nodes });
    for (const tx of own) {
      if (!isPostable(tx) || !isTransactionInDateRange(tx, input.startDate || '1970-01-01', input.endDate || '2099-12-31')) continue;
      const lines = tx.lines || [];
      const isCash = (line: { accountId: string }) => { const acc = byId.get(line.accountId); return Boolean(acc && cashAccount(acc)); };
      if (!lines.some(isCash)) continue;
      const cashDelta = lines.filter(isCash).reduce((sum, line) => sum + lineAmount(line, tx, input.currency), 0);
      if (cashDelta === 0) continue;
      const nonCash = lines.filter(l => !isCash(l)).map(l => byId.get(l.accountId)).filter((a): a is ChartAccount => Boolean(a));
      if (!nonCash.length) continue;
      const kinds = new Set(nonCash.map(cashSection));
      for (const kind of kinds) {
        const share = kinds.size === 1 ? cashDelta : Math.round(cashDelta * (nonCash.filter(a => cashSection(a) === kind).length / nonCash.length));
        values.get(kind)![key] += share;
        values.get('netChange')![key] += share;
      }
    }
  }
  const lines: ConsolidatedLine[] = [
    ...sections.map(section => lineOf(companies, new Map(Object.entries(values.get(section)!).map(([k, v]) => [k, v])), { id: section, label: section[0].toUpperCase() + section.slice(1), section })),
    lineOf(companies, new Map(Object.entries(values.get('netChange')!).map(([k, v]) => [k, v])), { id: 'netChange', label: 'Net change in cash', section: 'netChange' }),
  ];
  const totals: Record<string, ConsolidatedTotal> = {};
  for (const key of ['operating', 'investing', 'financing', 'netChange'] as const) {
    totals[key] = totalOf(Object.fromEntries(companies.map(c => [norm(c.id), values.get(key)![norm(c.id)] || 0])));
  }
  const pairs = analyzeIntercompanyPairs({
    accounts: input.accounts, transactions: input.transactions, currency: input.currency,
    companies, worldAxis: axis, nodes, endDate: input.endDate, toleranceCents: input.toleranceCents,
  });
  return {
    kind: input.kind, currency: input.currency, companies, lines, totals,
    eliminationLine: { label: ELIMINATED_LINE_LABEL, amountCents: 0, currency: input.currency },
    pairs, mismatches: pairs.filter(p => !p.withinTolerance),
  };
}

export function buildConsolidatedStatement(input: ConsolidationInput): ConsolidatedStatement {
  switch (input.kind) {
    case 'profit-and-loss': return buildProfitAndLoss(input);
    case 'balance-sheet': return buildBalanceSheet(input);
    case 'trial-balance': return buildTrialBalance(input);
    case 'cash-flow': return buildCashFlow(input);
  }
}
