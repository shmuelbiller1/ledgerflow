import { chosenCashFlowSection, chosenKind } from '../../areas/accounting/domain/accountKind';
import { calculateNetIncome, isPostable, isRevenueAccount, isExpenseAccount, lineAmount, isTransactionInDateRange } from "../../lib/txFilters";
import { isUndepositedFundsAccount, openingDebitCents, resolveAccountRole } from "../../lib/accountUtils";
import { byCodeUnit } from "../../lib/codeUnitOrder";
import { isCostOfGoods } from "../../lib/costOfGoods";
import type { Invoice, Bill, Payment, Customer, Vendor, Transaction, ChartAccount, TransactionLine, CreditNote, VendorCredit } from "../../types";
import { INVOICE_IS_ISSUED, BILL_IS_ISSUED } from "./partyReports";
import { storedCustomFields } from "../../lib/customFields";
import { convertMinorUnits } from "../../lib/currencyMinorUnits";
import { LabelExpressionError, scopeCashEntriesToExpression, type ResolvedLabelExpression } from "../../lib/labelExpression";

export { INVOICE_IS_ISSUED, BILL_IS_ISSUED };

/** CUR-1b: the books' currency, for lines without a stored home amount (server callers pass the workspace's) */
/**
 * The entries a profit and loss for startDate..endDate reads: the same dates computeProfitAndLoss applies. A label
 * filter is checked only against these. On cash basis the whole history is loaded for settlement, and an ambiguous
 * label on an older entry refused a later period whose figure it cannot change (Codex on #1349).
 */
export function profitAndLossPeriodEntries<T extends Transaction>(transactions: readonly T[], startDate?: string, endDate?: string): T[] {
  return transactions.filter(tx => isTransactionInDateRange(tx, startDate || "1970-01-01", endDate || "2099-12-31"));
}

export function computeProfitAndLoss(accounts: ChartAccount[], transactions: Transaction[], startDate: string | undefined, endDate: string | undefined, homeCurrency: string | undefined) {
  const start = startDate || "1970-01-01";
  const end = endDate || "2099-12-31";
  const pl: {
    income: { total: number; accounts: Record<string, { name: string; code?: string; balance: number; parentId?: string }> };
    cogs: { total: number; accounts: Record<string, { name: string; code?: string; balance: number; parentId?: string }> };
    expense: { total: number; accounts: Record<string, { name: string; code?: string; balance: number; parentId?: string }> };
    grossProfit: number;
    netIncome: number;
  } = {
    income: { total: 0, accounts: {} },
    cogs: { total: 0, accounts: {} },
    expense: { total: 0, accounts: {} },
    grossProfit: 0,
    netIncome: 0
  };
  accounts.forEach((acc) => {
    const isCogs = isCostOfGoods(acc);
    if (isRevenueAccount(acc)) {
      pl.income.accounts[acc.id] = { name: acc.name, code: acc.code, balance: 0, parentId: acc.parentId };
    } else if (isCogs) {
      pl.cogs.accounts[acc.id] = { name: acc.name, code: acc.code, balance: 0, parentId: acc.parentId };
    } else if (isExpenseAccount(acc)) {
      pl.expense.accounts[acc.id] = { name: acc.name, code: acc.code, balance: 0, parentId: acc.parentId };
    }
  });
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    if (!isTransactionInDateRange(tx, start, end)) continue;
    tx.lines?.forEach((line: TransactionLine) => {
      const amount = lineAmount(line, tx, homeCurrency);
      if (pl.income.accounts[line.accountId]) {
        const val = -amount; 
        pl.income.accounts[line.accountId].balance += val;
        pl.income.total += val;
      } else if (pl.cogs.accounts[line.accountId]) {
        const val = amount;
        pl.cogs.accounts[line.accountId].balance += val;
        pl.cogs.total += val;
      } else if (pl.expense.accounts[line.accountId]) {
        const val = amount;
        pl.expense.accounts[line.accountId].balance += val;
        pl.expense.total += val;
      }
    });
  }
  const totals = calculateNetIncome(transactions, accounts, start, end, homeCurrency);
  pl.grossProfit = totals.grossProfit;
  pl.netIncome = totals.netIncome;
  pl.income.total = totals.income;
  pl.cogs.total = totals.cogs;
  pl.expense.total = totals.expense;
  return pl;
}

/**
 * L-123: what the entries before the ones given add to each account, debit positive, base-currency cents (a
 * balance snapshot plus the entries after it, `balancesAsOf`). Only accounts of the chart: a caller with lines on
 * other accounts reads every entry instead, so the orphaned lines stay listed.
 */
export type OpeningCents = Record<string, number>;

/** The profit those balances carry, by today's chart (the profit and loss's own reading, calculateNetIncome). */
export function openingNetIncome(accounts: ChartAccount[], opening: OpeningCents): number {
  // every line carries its home amount, so no currency is needed
  const lines = Object.entries(opening).map(([accountId, cents]) => ({ accountId, amountCents: cents, baseAmountCents: cents }));
  return calculateNetIncome([{ id: 'opening', date: '1970-01-01', status: 'completed', lines } as unknown as Transaction], accounts, '1970-01-01', '2099-12-31', undefined).netIncome;
}

/**
 * TB-6 (#2086): the profit of the years before this one is Retained Earnings; the profit inside the fiscal year that
 * holds the date is this year's Net Income, the same figure the profit and loss shows for that year.
 *
 * Both come from the one all-time figure the balance sheet already computes, so they add back to it and the sheet
 * still balances: only where the line between them is drawn changes.
 */
export function splitBalanceSheetEarnings(netIncomeAllTime: number, netIncomeThisFiscalYear: number, fiscalYearStart?: string) {
  return {
    retainedEarnings: netIncomeAllTime - netIncomeThisFiscalYear,
    netIncomeThisYear: netIncomeThisFiscalYear,
    ...(fiscalYearStart ? { fiscalYearStart } : {}),
  };
}

/**
 * CUR-1b: the books' currency, for lines without a stored home amount (server callers pass the workspace's).
 * `fiscalYearStart`: the first day of the fiscal year that holds `endDate`; with it the sheet says how much of the
 * profit belongs to earlier years and how much to this one (the profit and loss of that year).
 */
export function computeBalanceSheet(accounts: ChartAccount[], transactions: Transaction[], endDate: string | undefined, opening: OpeningCents | undefined, homeCurrency: string | undefined, fiscalYearStart?: string) {
  const end = endDate || "2099-12-31";

  const balances: Record<string, number> = {};
  accounts.forEach((acc) => {
    // N-13: kept in the account's own direction; the books are debit-positive
    balances[acc.id] = openingDebitCents(acc) + (opening?.[acc.id] || 0);
  });

  const orphanedLines: Array<{ accountId: string; transactionId?: string; date?: string; amountCents: number }> = [];

  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    if (!isTransactionInDateRange(tx, undefined, end)) continue;
    tx.lines?.forEach((line: TransactionLine) => {
      if (balances[line.accountId] !== undefined) {
        balances[line.accountId] += lineAmount(line, tx, homeCurrency);
      } else {
        orphanedLines.push({
          accountId: line.accountId,
          transactionId: tx.id,
          date: tx.date,
          amountCents: lineAmount(line, tx, homeCurrency)
        });
      }
    });
  }

  const netIncome = calculateNetIncome(transactions, accounts, "1970-01-01", end, homeCurrency).netIncome + (opening ? openingNetIncome(accounts, opening) : 0);

  const assets: Record<string, number> = {};
  const liabilities: Record<string, number> = {};
  const equity: Record<string, number> = {};

  let totalAssets = 0;
  let totalLiabilities = 0;
  let totalEquity = 0;

  accounts.forEach((acc) => {
    const bal = balances[acc.id] || 0;
    if (acc.type === 'asset') {
      assets[acc.id] = bal;
      totalAssets += bal;
    } else if (acc.type === 'liability') {
      const val = -bal;
      liabilities[acc.id] = val;
      totalLiabilities += val;
    } else if (acc.type === 'equity') {
      const val = -bal;
      equity[acc.id] = val;
      totalEquity += val;
    }
  });

  // totalEquity stays equity-accounts-only, matching BalanceSheetView.tsx:182
  const totalClaims = totalLiabilities + totalEquity + netIncome;
  const isBalanced = totalAssets === totalClaims;

  // TB-6: this fiscal year's profit is the profit and loss of that year; the rest is what earlier years left behind.
  // Only when the entries given reach the start of the fiscal year: a caller that was handed one day's entries (the
  // year-end snapshot path) cannot know the year from them, and that path splits its profit from its own read.
  const earliest = transactions.reduce((first, tx) => {
    const day = String(tx.date || '').slice(0, 10);
    return !isPostable(tx) || !day ? first : first === '' || day < first ? day : first;
  }, '');
  const split = fiscalYearStart && fiscalYearStart > '1970-01-01' && fiscalYearStart <= end && earliest !== '' && earliest <= fiscalYearStart
    ? splitBalanceSheetEarnings(netIncome, calculateNetIncome(transactions, accounts, fiscalYearStart, end, homeCurrency).netIncome, fiscalYearStart)
    : undefined;

  return {
    assets,
    liabilities,
    equity,
    totalAssets,
    totalLiabilities,
    totalEquity,
    netIncome,
    ...(split ?? {}),
    totalClaims,
    isBalanced,
    orphanedLines
  };
}

/** L-123: the trial balance's opening, gross: each account's debits and credits (both positive) before the entries given. */
export interface OpeningGross { debits: OpeningCents; credits: OpeningCents }

/** CUR-1b: the books' currency, for lines without a stored home amount (server callers pass the workspace's) */
export function computeTrialBalance(accounts: ChartAccount[], transactions: Transaction[], asOfDate: string | undefined, opening: OpeningGross | undefined, homeCurrency: string | undefined) {
  const trialBalance: Record<string, { name: string; code?: string; type: string; debit: number; credit: number; netSigned: number }> = {};
  accounts.forEach((acc) => {
    // N-13: the opening balance is in the account's own direction (netSigned's sign); debit and credit are the books'
    const openingSigned = acc.openingBalanceCents || 0;
    const asDebit = openingDebitCents(acc);
    trialBalance[acc.id] = {
      name: acc.name,
      code: acc.code,
      type: acc.type,
      debit: asDebit > 0 ? asDebit : 0,
      credit: asDebit < 0 ? Math.abs(asDebit) : 0,
      netSigned: openingSigned
    };
    if (opening) {
      const [debit, credit] = [opening.debits[acc.id] || 0, opening.credits[acc.id] || 0];
      const isDebitNature = ['asset', 'expense', 'cost_of_goods'].includes(acc.type);
      trialBalance[acc.id].debit += debit;
      trialBalance[acc.id].credit += credit;
      trialBalance[acc.id].netSigned += isDebitNature ? debit - credit : credit - debit;
    }
  });
  const orphanedLines: Array<{ accountId: string; transactionId?: string; date?: string; amountCents: number }> = [];
  // the fast path's gross opening movement on accounts the chart does not have counts too
  if (opening) {
    for (const id of new Set([...Object.keys(opening.debits), ...Object.keys(opening.credits)])) {
      if (trialBalance[id]) continue;
      const net = (opening.debits[id] || 0) - (opening.credits[id] || 0);
      if ((opening.debits[id] || 0) || (opening.credits[id] || 0)) orphanedLines.push({ accountId: id, amountCents: net });
    }
  }
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    if (asOfDate && !isTransactionInDateRange(tx, undefined, asOfDate)) continue;
    tx.lines?.forEach((line: TransactionLine) => {
      const amount = lineAmount(line, tx, homeCurrency);
      // #802: a line on an account the chart does not have is reported, never silently left out
      if (!trialBalance[line.accountId]) {
        if (amount !== 0) orphanedLines.push({ accountId: line.accountId, transactionId: tx.id, date: tx.date, amountCents: amount });
        return;
      }
      {
        const isDebitNature = ['asset', 'expense', 'cost_of_goods'].includes(trialBalance[line.accountId].type);
        if (amount > 0) {
          trialBalance[line.accountId].debit += amount;
        } else {
          trialBalance[line.accountId].credit += Math.abs(amount);
        }
        trialBalance[line.accountId].netSigned += (isDebitNature ? amount : -amount);
      }
    });
  }
  const totalDebit = Object.values(trialBalance).reduce((sum, acc) => sum + acc.debit, 0);
  const totalCredit = Object.values(trialBalance).reduce((sum, acc) => sum + acc.credit, 0);
  const accountsArray = Object.entries(trialBalance).map(([id, acc]) => ({
    id,
    name: acc.name,
    code: acc.code,
    type: acc.type,
    debit: acc.debit,
    credit: acc.credit,
    netSigned: acc.netSigned
  }));
  // an incomplete trial balance is never presented as balanced, even when the missing lines pair up
  return { accounts: accountsArray, totalDebit, totalCredit, isBalanced: totalDebit === totalCredit && orphanedLines.length === 0, orphanedLines };
}

/** Bank and cash accounts for the cash flow statement, including money received but not yet deposited. */
export function isCashFlowCashAccount(acc: ChartAccount): boolean {
  // the usual number (10xx) counts only while nobody said what the account is
  return resolveAccountRole(acc) === 'cash' || isUndepositedFundsAccount(acc) || (acc.type === 'asset' && !chosenKind(acc) && Boolean(acc.code?.startsWith('10')));
}

/**
 * RCC-1: a label filter's cash flow, the one rule the cash-flow routes, the registry, Flo and the Cash flow screen share.
 * Only posted entries count (a draft or a voided entry never reaches the cash flow, so it cannot make it unanswerable).
 * Throws LabelExpressionError (LABEL_UNSUPPORTED) when an unlabelled cash line serves lines both inside and outside
 * a filter that is not the company label: the books do not say how much of that cash is the filter's (labelExpression.ts).
 * For a company filter, that unlabelled cash is shared across the labelled counterpart parts in whole cents.
 */
export function scopeCashFlowToLabels<T extends Transaction>(accounts: readonly ChartAccount[], transactions: readonly T[], expr: ResolvedLabelExpression | null, homeCurrency: string | undefined, period?: { startDate?: string; endDate?: string }): T[] {
  if (!expr) return [...transactions];
  const cashIds = new Set(accounts.filter(isCashFlowCashAccount).map(a => a.id));
  // an entry with no cash line is never in the cash flow and moves no opening cash, so its labels are not checked
  // (Codex P2 on #1349: an unpaid invoice storing a shared name refused P1's cash flow)
  const withCash = transactions.filter(t => isPostable(t) && (t.lines || []).some(l => cashIds.has(l.accountId)));
  const companyLabel = expr.clauses.some(c => c.isWorld === true);
  const kept = scopeCashEntriesToExpression(withCash, expr, line => cashIds.has(line.accountId), { companyLabel });
  // F-26 P1: for a company filter, an unlabelled bank line serving several companies is split by the labelled
  // counterpart shares (largest remainder), so each company shows its share and the shares add up to the whole;
  // every kept entry keeps its cash line, and no cent of the movement is dropped.
  const scoped = kept.filter(t => (t.lines || []).some(l => cashIds.has(l.accountId)));
  // Codex P1 on #1349: an entry whose kept lines are all cash and do not net to zero moves cash between the filter and
  // the rest — a transfer from one label's cash to another's, or a bank line labelled apart from what it paid for.
  // computeCashFlow classifies cash by its other lines and has none here, so it would drop the movement while the
  // labelled cash balance moves (closing cash ≠ opening + net change). Refused, like the split receipt, never dropped.
  // F-26: a company label never refuses. A company's cash-only movement (a transfer between companies' bank lines)
  // stays in scope and computeCashFlow shows it under operating as an unplaced line, so sections add up to its cash.
  // Only in the period reported: one before it is part of the labelled opening cash, which it moves consistently.
  const transfers = companyLabel ? [] : scoped.filter(t => {
    if (period && !isTransactionInDateRange(t, period.startDate, period.endDate)) return false;
    const lines = t.lines || [];
    // in the books' currency, as computeCashFlow and the labelled opening cash count it (owner review on #1349: a
    // foreign entry with no stored home amounts rounds each line at the books' minor unit, not a dollar's)
    return lines.length > 0 && lines.every(l => cashIds.has(l.accountId)) && lines.reduce((sum, l) => sum + lineAmount(l, t, homeCurrency), 0) !== 0;
  });
  if (transfers.length) {
    const shown = transfers.slice(0, 5).map(t => `${String(t.date || '').slice(0, 10)} ${String(t.id ?? '')}`.trim()).join(', ');
    throw new LabelExpressionError('LABEL_UNSUPPORTED',
      `${transfers.length} entr${transfers.length === 1 ? 'y moves' : 'ies move'} cash on lines inside ${expr.text} that do not net to zero, with every other line of the entry outside it (${shown}${transfers.length > 5 ? ', …' : ''}), so the labelled cash moves with nothing in the filter to say what for (a transfer between labels, or a rounding difference left on cash), which no cash-flow section can show. Give the entry's cash lines one label, or read that cash on the general ledger.`,
      { count: transfers.length, entries: transfers.slice(0, 20).map(t => ({ id: String(t.id ?? ''), date: String(t.date || '').slice(0, 10) })) });
  }
  return scoped;
}

const INVESTING_ASSET = /fixed|equipment|property|vehicle|machinery|furniture|building|land|investment|depreciation|intangible/;
const FINANCING_LIABILITY = /long[- ]?term|loan|mortgage|note[s]? payable|bond|debt|lease liabilit/;
const FIXED_ASSET_ACCOUNT = /fixed|equipment|property|vehicle|machinery|furniture|building|land|depreciation/;
const DIVIDEND_ACCOUNT = /dividend/;

/** Where the other side of a cash entry belongs: equity and long-term debt are financing, fixed
 * assets and investments investing, everything else (income, costs, receivables, payables,
 * inventory, tax, short-term balances) operating. */
export type CashFlowSectionKey = 'operating' | 'investing' | 'financing';
export type CashFlowLineCategory =
  | 'fixed-asset-purchases' | 'fixed-asset-sales' | 'other-investing'
  | 'owner-contributions' | 'owner-drawings' | 'loan-received' | 'loan-repayments' | 'dividends'
  | 'operating';
export interface CashFlowLine {
  transactionId: string;
  date: string;
  description: string;
  amount: number;
  section: CashFlowSectionKey;
  category: CashFlowLineCategory;
  labelKey: string;
  accountName?: string;
  /** the cash line could not be placed from its counterpart, so it is shown under operating and marked */
  unplaced?: boolean;
  unplacedReason?: 'no-counterpart' | 'unknown-account' | 'residual';
}
export interface CashFlowCategoryLine {
  key: CashFlowLineCategory;
  labelKey: string;
  amount: number;
  lines: CashFlowLine[];
}
export interface CashFlowSectionResult {
  total: number;
  inflow: number;
  outflow: number;
  items: { name: string; amount: number }[];
  lines: CashFlowLine[];
  categories: CashFlowCategoryLine[];
}
const CATEGORY_LABEL: Record<CashFlowLineCategory, string> = {
  'fixed-asset-purchases': 'cashFlowView.lineFixedAssetPurchases',
  'fixed-asset-sales': 'cashFlowView.lineFixedAssetSales',
  'other-investing': 'cashFlowView.lineOtherInvesting',
  'owner-contributions': 'cashFlowView.lineOwnerContributions',
  'owner-drawings': 'cashFlowView.lineOwnerDrawings',
  'loan-received': 'cashFlowView.lineLoanReceived',
  'loan-repayments': 'cashFlowView.lineLoanRepayments',
  'dividends': 'cashFlowView.lineDividends',
  'operating': 'cashFlowView.operatingActivities',
};
const accountText = (acc: ChartAccount) => `${acc.category || ''} ${acc.subtype || ''} ${acc.name || ''}`.toLowerCase();
const accountLabel = (acc: ChartAccount) => `${acc.code ? `${acc.code} ` : ''}${acc.name || accountText(acc)}`;

/** The fixed line a section movement belongs on, from its counterpart accounts and the cash direction. */
export function cashFlowLineCategory(section: CashFlowSectionKey, amount: number, accounts: readonly ChartAccount[], disposal = false): CashFlowLineCategory {
  if (section === 'investing') {
    const fixedAsset = disposal || accounts.some(a => chosenKind(a) === 'fixed_asset' || (a.type === 'asset' && FIXED_ASSET_ACCOUNT.test(accountText(a))));
    if (fixedAsset) return amount >= 0 ? 'fixed-asset-sales' : 'fixed-asset-purchases';
    return 'other-investing';
  }
  if (section === 'financing') {
    if (accounts.some(a => DIVIDEND_ACCOUNT.test(accountText(a)))) return 'dividends';
    const equity = accounts.some(a => a.type === 'equity');
    const loan = accounts.some(a => a.type === 'liability' && (chosenKind(a) === 'loan' || FINANCING_LIABILITY.test(accountText(a))));
    if (equity && !loan) return amount >= 0 ? 'owner-contributions' : 'owner-drawings';
    if (loan && !equity) return amount >= 0 ? 'loan-received' : 'loan-repayments';
    if (loan && equity) return amount >= 0 ? 'owner-contributions' : 'loan-repayments';
    return amount >= 0 ? 'owner-contributions' : 'owner-drawings';
  }
  return 'operating';
}

export function cashFlowSection(acc: ChartAccount): CashFlowSectionKey {
  const text = accountText(acc);
  if (acc.type === 'equity') return 'financing';
  // what the person said the account is comes before the words in its name (CE-01)
  const said = chosenCashFlowSection(acc);
  if (said) return said;
  if (acc.type === 'liability' && FINANCING_LIABILITY.test(text)) return 'financing';
  if (acc.type === 'asset' && INVESTING_ASSET.test(text)) return 'investing';
  return 'operating';
}

/**
 * Cash flow statement, direct method: every posted entry that moves a bank/cash account, split by
 * what the money was for (the entry's other lines, cashFlowSection), in the base currency. Net
 * change is therefore the change in cash over the period; transfers between cash accounts and
 * entries without cash (accruals, depreciation) don't count. One function for the server report and
 * the Cash Flow screen: the server used to take only income, expense, receivables and payables
 * lines from every entry, so tax, inventory and the like were missing and its total didn't match
 * the cash at the bank.
 */
/** CUR-1b: the books' currency, for lines without a stored home amount (server callers pass the workspace's) */
export function computeCashFlow(accounts: ChartAccount[], transactions: Transaction[], startDate: string | undefined, endDate: string | undefined, homeCurrency: string | undefined) {
  const start = startDate ? String(startDate) : "1970-01-01";
  const end = endDate ? String(endDate) : "2099-12-31";
  const byId = new Map(accounts.map((a) => [a.id, a]));

  const emptySection = (): CashFlowSectionResult => ({ total: 0, inflow: 0, outflow: 0, items: [], lines: [], categories: [] });
  const cashFlow: {
    operating: CashFlowSectionResult;
    investing: CashFlowSectionResult;
    financing: CashFlowSectionResult;
    netChange: number;
    unplaced: { count: number; amount: number };
  } = {
    operating: emptySection(), investing: emptySection(), financing: emptySection(), netChange: 0,
    unplaced: { count: 0, amount: 0 },
  };

  transactions.forEach((tx) => {
    if (!isPostable(tx) || !isTransactionInDateRange(tx, start, end)) return;
    const lines = tx.lines || [];
    const isCash = (line: TransactionLine) => {
      const acc = byId.get(line.accountId);
      return Boolean(acc && isCashFlowCashAccount(acc));
    };
    if (!lines.some(isCash)) return;
    const lineDate = String(tx.date || '').slice(0, 10);
    const record = (sectionKey: CashFlowSectionKey, amount: number, accounts: readonly ChartAccount[], disposal = false, unplacedReason?: CashFlowLine['unplacedReason'], forcedCategory?: CashFlowLineCategory) => {
      const section = cashFlow[sectionKey];
      const category = forcedCategory ?? cashFlowLineCategory(sectionKey, amount, accounts, disposal);
      const names = accounts.map(accountLabel).filter(Boolean);
      const line: CashFlowLine = {
        transactionId: String(tx.id ?? ''), date: lineDate, description: String(tx.description || ''),
        amount, section: sectionKey, category, labelKey: CATEGORY_LABEL[category],
        ...(names.length ? { accountName: names.join(', ') } : {}),
        ...(unplacedReason ? { unplaced: true, unplacedReason } : {}),
      };
      section.lines.push(line);
      const bucket = section.categories.find(c => c.key === category);
      if (bucket) { bucket.amount += amount; bucket.lines.push(line); }
      else section.categories.push({ key: category, labelKey: CATEGORY_LABEL[category], amount, lines: [line] });
      return line;
    };

    // #803: selling a fixed asset is one investing movement of cash; its gain or loss and catch-up
    // depreciation are not cash received, so they are not spread over the operating section
    const kind = String((tx.metadata as { type?: unknown } | undefined)?.type || '');
    if (kind === 'asset-disposal' || kind === 'asset-partial-disposal') {
      const cash = lines.filter(isCash).reduce((sum, line) => sum + lineAmount(line, tx, homeCurrency), 0);
      if (cash !== 0) {
        cashFlow.investing.total += cash;
        if (cash > 0) cashFlow.investing.inflow += cash;
        else cashFlow.investing.outflow += -cash;
        cashFlow.investing.items.push({ name: tx.description, amount: cash });
        const counterpart = lines.filter(l => !isCash(l)).map(l => byId.get(l.accountId)).filter((a): a is ChartAccount => Boolean(a));
        record('investing', cash, counterpart, true);
      }
      return;
    }

    // RP-04: only the cash legs of an entry are cash flows. A partly financed acquisition pays
    // $2,000 cash and owes $8,000 on a loan: the statement shows the $2,000 investing outflow and
    // leaves the $8,000 noncash financing out of the cash sections (it is a separate disclosure).
    // The noncash legs classify the entry: when every noncash leg agrees on a section the cash
    // movement goes there; when they disagree each section carries its own signed share (below).
    const cashLines = lines.filter(isCash);
    const cashDelta = cashLines.reduce((sum, line) => sum + lineAmount(line, tx, homeCurrency), 0);
    if (cashDelta === 0) return;
    const nonCashLines = lines.filter(l => !isCash(l));
    const nonCashAccounts = nonCashLines.map(l => byId.get(l.accountId));
    const sectionLines = nonCashAccounts.filter((a): a is ChartAccount => Boolean(a));
    const sections = new Set(sectionLines.map(a => cashFlowSection(a)));
    type SectionKey = CashFlowSectionKey;
    const assign = (sectionKey: SectionKey, amount: number, accounts: readonly ChartAccount[], unplacedReason?: CashFlowLine['unplacedReason'], category?: CashFlowLineCategory) => {
      if (amount === 0) return;
      const section = cashFlow[sectionKey];
      section.total += amount;
      if (amount > 0) section.inflow += amount;
      else section.outflow += -amount;
      if (section !== cashFlow.operating) section.items.push({ name: tx.description, amount });
      record(sectionKey, amount, accounts, false, unplacedReason, category);
    };
    if (sections.size === 0) {
      // F-26: a cash-only entry (for example a transfer between companies' bank lines under a company filter) still
      // moves this scope's cash; it stays in the statement under operating and is marked as unplaced.
      assign('operating', cashDelta, [], 'no-counterpart');
      return;
    }
    if (sections.size === 1) {
      const onlySection = [...sections][0] as SectionKey;
      // F-26 P2: one entry can have counterparts in two categories of the same flow section (an owner
      // contribution and a loan, or equipment and shares). Split the cash by each counterpart's own amount and
      // category so neither category absorbs the other.
      if (onlySection === 'financing' || onlySection === 'investing') {
        const byCategory = new Map<CashFlowLineCategory, { amount: number; accounts: ChartAccount[] }>();
        for (const l of nonCashLines) {
          const a = byId.get(l.accountId);
          if (!a || cashFlowSection(a) !== onlySection) continue;
          const flow = -lineAmount(l, tx, homeCurrency);
          if (flow === 0) continue;
          const category = cashFlowLineCategory(onlySection, flow, [a]);
          const part = byCategory.get(category);
          if (part) { part.amount += flow; part.accounts.push(a); }
          else byCategory.set(category, { amount: flow, accounts: [a] });
        }
        const total = [...byCategory.values()].reduce((sum, part) => sum + part.amount, 0);
        if (byCategory.size > 1 && total === cashDelta) {
          for (const [category, part] of byCategory) assign(onlySection, part.amount, part.accounts, undefined, category);
          return;
        }
      }
      assign(onlySection, cashDelta, sectionLines);
      return;
    }
    // counterparts in several sections: each section's cash flow is the signed opposite of its own
    // noncash legs, so a loan received net of a fee is +100 financing and -10 operating (not a
    // proportional split of the net 90 that turns the fee into an inflow), and equipment bought with a
    // bank fee is -100 investing and -10 operating. A financing leg running against the cash (a loan
    // that funded part of an acquisition) is noncash financing: it is netted into the investing outflow
    // it paid for, so only the cash actually paid shows (RP-04), and no financing inflow is invented.
    const flows = new Map<SectionKey, number>();
    const accountsBySection = new Map<SectionKey, ChartAccount[]>();
    const unplacedBySection = new Map<SectionKey, CashFlowLine['unplacedReason']>();
    for (const l of nonCashLines) {
      const a = byId.get(l.accountId);
      const sec: SectionKey = a ? cashFlowSection(a) : 'operating';
      if (!a) unplacedBySection.set('operating', 'unknown-account');
      else accountsBySection.set(sec, [...(accountsBySection.get(sec) || []), a]);
      flows.set(sec, (flows.get(sec) || 0) - lineAmount(l, tx, homeCurrency));
    }
    const financing = flows.get('financing') || 0;
    if (flows.has('investing') && financing !== 0 && Math.sign(financing) !== Math.sign(cashDelta)) {
      flows.set('investing', (flows.get('investing') || 0) + financing);
      flows.delete('financing');
      accountsBySection.set('investing', [...(accountsBySection.get('investing') || []), ...(accountsBySection.get('financing') || [])]);
      accountsBySection.delete('financing');
    }
    // the parts add up to the change in cash exactly; whatever difference (lines on unknown accounts, an
    // unbalanced entry) stays with the largest part and is marked unplaced in that section
    const parts = [...flows.entries()];
    const drift = cashDelta - parts.reduce((sum, [, v]) => sum + v, 0);
    if (drift !== 0 && parts.length > 0) {
      const largest = parts.reduce((best, p, i) => (Math.abs(p[1]) > Math.abs(parts[best][1]) ? i : best), 0);
      parts[largest] = [parts[largest][0], parts[largest][1] + drift];
      if (!unplacedBySection.has(parts[largest][0])) unplacedBySection.set(parts[largest][0], 'residual');
    }
    for (const [sec, amount] of parts) assign(sec, amount, accountsBySection.get(sec) || [], unplacedBySection.get(sec));
  });

  cashFlow.netChange = cashFlow.operating.total + cashFlow.investing.total + cashFlow.financing.total;
  const unplacedLines = [...cashFlow.operating.lines, ...cashFlow.investing.lines, ...cashFlow.financing.lines].filter(l => l.unplaced);
  cashFlow.unplaced = { count: unplacedLines.length, amount: unplacedLines.reduce((sum, l) => sum + l.amount, 0) };

  return cashFlow;
}

/** CUR-1b: the books' currency, for lines without a stored home amount (server callers pass the workspace's) */
/** Entries of one day in the order they were entered, so an entry that takes another back never stands before it. */
function byDayThenEntered(a: Transaction, b: Transaction): number {
  const entered = (tx: Transaction) => (typeof tx.createdAt === 'string' ? tx.createdAt : '');
  const undoes = (tx: Transaction) => String((tx.metadata as Record<string, unknown> | undefined)?.reversesTxId ?? '');
  return byCodeUnit(String(a.date || '').slice(0, 10), String(b.date || '').slice(0, 10)) || byCodeUnit(entered(a), entered(b))
    || Number(undoes(a) !== '') - Number(undoes(b) !== '') || byCodeUnit(a.id, b.id);
}

export function computeGeneralLedger(accounts: ChartAccount[], transactions: Transaction[], startDate: string | undefined, endDate: string | undefined, targetAccountId: string | undefined, opening: OpeningCents | undefined, homeCurrency: string | undefined) {
  const start = startDate || "1970-01-01";
  const end = endDate || "2099-12-31";

  const targetAccounts = targetAccountId
    ? accounts.filter((a) => a.id === targetAccountId)
    : accounts;

  // put in order once, not again for every account
  const periodTxs = transactions.filter((tx) => isPostable(tx) && isTransactionInDateRange(tx, start, end)).sort(byDayThenEntered);

  const resultAccounts = targetAccounts.map((acc) => {
    let openingBalanceCents = acc.openingBalanceCents || 0;
    const isDebitNature = ['asset', 'expense', 'cost_of_goods'].includes(acc.type);
    // L-123: the entries before the period, summed already (the transactions given then start at the period)
    if (opening) openingBalanceCents += isDebitNature ? (opening[acc.id] || 0) : -(opening[acc.id] || 0);

    // Compute prior period postings
    transactions.forEach((tx) => {
      if (!isPostable(tx)) return;
      if (tx.date && tx.date < start) {
        tx.lines?.forEach((line: TransactionLine) => {
          if (line.accountId === acc.id) {
            const amt = lineAmount(line, tx, homeCurrency);
            openingBalanceCents += isDebitNature ? amt : -amt;
          }
        });
      }
    });


    let runningBalanceCents = openingBalanceCents;
    let periodDebitsCents = 0;
    let periodCreditsCents = 0;
    const entries: {
      transactionId: string;
      date: string;
      description: string;
      reference: string;
      debitCents: number;
      creditCents: number;
      runningBalanceCents: number;
      /** what the entry holds in the owner's own fields, when it holds any */
      own?: Record<string, unknown>;
    }[] = [];

    periodTxs.forEach((tx) => {
      const own = storedCustomFields(tx), hasOwn = Object.keys(own).length > 0;
      tx.lines?.forEach((line: TransactionLine) => {
        if (line.accountId === acc.id) {
          const amt = lineAmount(line, tx, homeCurrency);
          const debitCents = amt > 0 ? amt : 0;
          const creditCents = amt < 0 ? Math.abs(amt) : 0;

          periodDebitsCents += debitCents;
          periodCreditsCents += creditCents;

          const netEffect = isDebitNature ? amt : -amt;
          runningBalanceCents += netEffect;

          entries.push({
            transactionId: tx.id || '',
            date: tx.date || '',
            description: tx.description || '',
            reference: (tx.reference || '').trim() || line.description || '',
            debitCents,
            creditCents,
            runningBalanceCents,
            ...(hasOwn ? { own } : {}),
          });
        }
      });
    });

    return {
      accountId: acc.id,
      accountCode: acc.code || '',
      accountName: acc.name,
      type: acc.type,
      category: acc.category || '',
      openingBalanceCents,
      periodDebitsCents,
      periodCreditsCents,
      endingBalanceCents: runningBalanceCents,
      entries
    };
  });

  return {
    startDate: start,
    endDate: end,
    accounts: resultAccounts
  };
}

export function computeStatement(
  contact: Customer | Vendor | undefined | null,
  invoices: Invoice[],
  bills: Bill[],
  payments: Payment[],
  startDate: string,
  endDate: string,
  type: 'customer' | 'vendor',
  /** credit notes (customer) or vendor credits (vendor); each counts less what was refunded (L-160) */
  credits: Array<CreditNote | VendorCredit> = [],
  /** #805: the book's currency; every document and payment is converted into it at its own rate */
  homeCurrency: string | undefined,
) {
  const start = startDate || "1970-01-01";
  const home = homeCurrency ? homeCurrency.toUpperCase() : undefined;
  // a document in another currency counts at its own rate, by each currency's minor units (¥ has none, KWD three)
  const inHome = (doc: { currency?: string; exchangeRate?: number }, cents: number | undefined) => {
    const amount = cents || 0;
    const from = doc.currency ? String(doc.currency).toUpperCase() : undefined;
    if (!home || !from || from === home) return amount;
    return convertMinorUnits(amount, typeof doc.exchangeRate === 'number' && doc.exchangeRate > 0 ? doc.exchangeRate : 1, from, home);
  };
  const end = endDate || "2099-12-31";

  const contactId = contact?.id || '';
  const isCustomer = type === 'customer';

  // Build prior balance
  let openingBalanceCents = 0;

  if (isCustomer) {
    invoices.filter((inv) => inv.customerId === contactId && (inv.date || '') < start && INVOICE_IS_ISSUED.has(inv.status)).forEach((inv) => {
      openingBalanceCents += inHome(inv, inv.amountCents);
    });
    payments.filter((p) => p.contactId === contactId && (p.date || '') < start && p.direction === 'received' && p.status === 'posted').forEach((p) => {
      openingBalanceCents -= inHome(p, p.amountCents);
    });
  } else {
    bills.filter((b) => b.vendorId === contactId && (b.date || b.issueDate || '') < start && BILL_IS_ISSUED.has(b.status)).forEach((b) => {
      openingBalanceCents += inHome(b, b.amountCents);
    });
    payments.filter((p) => p.contactId === contactId && (p.date || '') < start && p.direction === 'made' && p.status === 'posted').forEach((p) => {
      openingBalanceCents -= inHome(p, p.amountCents);
    });
  }

  const contactCredits = credits.filter(c => (isCustomer ? (c as CreditNote).customerId : (c as VendorCredit).vendorId) === contactId && c.status !== 'void' && c.status !== 'draft');
  const creditNet = (c: CreditNote | VendorCredit) => inHome(c, c.amountCents) - inHome(c, c.refundedCents);
  contactCredits.filter(c => (c.date || '') < start).forEach(c => { openingBalanceCents -= creditNet(c); });

  // Activity stream in range
  const activityItems: {
    id: string;
    date: string;
    type: string;
    reference: string;
    amountCents: number;
    creditCents: number;
    debitCents: number;
  }[] = [];

  /** A payment in the stream is money against the balance, whichever side of it the contact is on. */
  const pushPaymentActivity = (p: Payment) => {
    activityItems.push({
      id: p.id,
      date: p.date || '',
      type: 'Payment',
      reference: p.reference || p.id,
      amountCents: -inHome(p, p.amountCents),
      creditCents: inHome(p, p.amountCents),
      debitCents: 0
    });
  };

  if (isCustomer) {
    invoices.filter((inv) => inv.customerId === contactId && (inv.date || '') >= start && (inv.date || '') <= end && INVOICE_IS_ISSUED.has(inv.status)).forEach((inv) => {
      activityItems.push({
        id: inv.id,
        date: inv.date || '',
        type: 'Invoice',
        reference: inv.number || inv.id,
        amountCents: inHome(inv, inv.amountCents),
        creditCents: 0,
        debitCents: inHome(inv, inv.amountCents)
      });
    });
    payments.filter((p) => p.contactId === contactId && (p.date || '') >= start && (p.date || '') <= end && p.direction === 'received' && p.status === 'posted').forEach(pushPaymentActivity);
  } else {
    bills.filter((b) => b.vendorId === contactId && (b.date || b.issueDate || '') >= start && (b.date || b.issueDate || '') <= end && BILL_IS_ISSUED.has(b.status)).forEach((b) => {
      activityItems.push({
        id: b.id,
        date: b.date || b.issueDate || '',
        type: 'Bill',
        reference: b.number || b.id,
        amountCents: inHome(b, b.amountCents),
        creditCents: 0,
        debitCents: inHome(b, b.amountCents)
      });
    });
    payments.filter((p) => p.contactId === contactId && (p.date || '') >= start && (p.date || '') <= end && p.direction === 'made' && p.status === 'posted').forEach(pushPaymentActivity);
  }

  contactCredits.filter(c => (c.date || '') >= start && (c.date || '') <= end).forEach(c => {
    const net = creditNet(c);
    activityItems.push({
      id: c.id,
      date: c.date || '',
      type: `${isCustomer ? 'Credit note' : 'Vendor credit'}${net === 0 ? ' (refunded)' : (c.refundedCents || 0) > 0 ? ' (part refunded)' : ''}`,
      reference: c.number || c.id,
      amountCents: net === 0 ? 0 : -net,
      creditCents: net,
      debitCents: 0
    });
  });

  // AUD-01: one order whatever order the rows were read in (the screen's store, the server's query): by date, then
  // documents before payments before credits, then reference (one fixed locale, so a browser and the server set to
  // other languages agree) and id — so each row's running balance is the same
  const rank = (t: string) => (t === 'Invoice' || t === 'Bill' ? 0 : t === 'Payment' ? 1 : 2);
  activityItems.sort((a, b) => (a.date || '').localeCompare(b.date || '') || rank(a.type) - rank(b.type) || a.reference.localeCompare(b.reference, 'en', { numeric: true }) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let runningBalanceCents = openingBalanceCents;
  const entries = activityItems.map(item => {
    runningBalanceCents += item.amountCents;
    return {
      ...item,
      runningBalanceCents
    };
  });

  return {
    contactId,
    contactName: contact?.name || 'Contact',
    type,
    ...(home ? { currency: home } : {}),
    startDate: start,
    endDate: end,
    openingBalanceCents,
    endingBalanceCents: runningBalanceCents,
    entries
  };
}

export {
  toBaseCents,
  computeCustomerBalanceSummary,
  computeVendorBalanceSummary,
  computeTransactionsByCustomer,
  computeTransactionsByVendor,
  computeContactBalanceSummary
} from "./partyReports";
export type {
  CustomerBalanceSummaryRow,
  VendorBalanceSummaryRow,
  PartyTransactionRow,
  ContactBalanceSummaryRow
} from "./partyReports";
