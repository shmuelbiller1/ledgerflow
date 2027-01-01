import { chosenCashFlowSection, chosenKind } from '../../areas/accounting/domain/accountKind';
import { calculateNetIncome, isPostable, isRevenueAccount, isExpenseAccount, lineAmount, isTransactionInDateRange } from "../../lib/txFilters";
import { isUndepositedFundsAccount, openingDebitCents, resolveAccountRole } from "../../lib/accountUtils";
import { byCodeUnit } from "../../lib/codeUnitOrder";
import { isCostOfGoods } from "../../lib/costOfGoods";
import type { Invoice, Bill, Payment, Customer, Vendor, Transaction, ChartAccount, TransactionLine, CreditNote, VendorCredit } from "../../types";
import { INVOICE_IS_ISSUED, BILL_IS_ISSUED } from "./partyReports";
import { storedCustomFields } from "../../lib/customFields";
import { convertMinorUnits } from "../../lib/currencyMinorUnits";
import { writtenOffBaseCents } from "../../lib/documentMath";
import { dayNumber } from "../../lib/calendarDate";
import { isUnexplainedCashLine, markUnexplainedCashLine, scopeCashEntriesToExpression, type ResolvedLabelExpression } from "../../lib/labelExpression";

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
 * Cash the filter cannot attribute (an unlabelled bank line serving lines inside and outside the filter, or kept cash
 * lines that do not net to zero because the other side is outside it) is marked as unexplained cash, never a refusal.
 * computeCashFlow shows the rest on its usual lines and that cash on its own named line.
 */
export function scopeCashFlowToLabels<T extends Transaction>(accounts: readonly ChartAccount[], transactions: readonly T[], expr: ResolvedLabelExpression | null, homeCurrency: string | undefined, period?: { startDate?: string; endDate?: string }): T[] {
  if (!expr) return [...transactions];
  const cashIds = new Set(accounts.filter(isCashFlowCashAccount).map(a => a.id));
  // an entry with no cash line is never in the cash flow and moves no opening cash, so its labels are not checked
  // (Codex P2 on #1349: an unpaid invoice storing a shared name refused P1's cash flow)
  const withCash = transactions.filter(t => isPostable(t) && (t.lines || []).some(l => cashIds.has(l.accountId)));
  const scoped = scopeCashEntriesToExpression(withCash, expr, line => cashIds.has(line.accountId));
  // An entry whose kept lines are all cash and do not net to zero moves cash between the filter and the rest — a
  // transfer from one label's cash to another's, or a bank line labelled apart from what it paid for. There are no
  // noncash lines to say what the cash was for, so mark it as unexplained cash rather than drop it or refuse the
  // whole report. Only the period reported is classified; an earlier one is part of the labelled opening cash.
  return scoped.map(t => {
    if (period && !isTransactionInDateRange(t, period.startDate, period.endDate)) return t;
    const lines = t.lines || [];
    // in the books' currency, as computeCashFlow and the labelled opening cash count it (owner review on #1349: a
    // foreign entry with no stored home amounts rounds each line at the books' minor unit, not a dollar's)
    const allCash = lines.length > 0 && lines.every(l => cashIds.has(l.accountId));
    if (!allCash || lines.reduce((sum, l) => sum + lineAmount(l, t, homeCurrency), 0) === 0) return t;
    return { ...t, lines: lines.map(markUnexplainedCashLine) };
  });
}

const INVESTING_ASSET = /fixed|equipment|property|vehicle|machinery|furniture|building|land|investment|depreciation|intangible/;
const FINANCING_LIABILITY = /long[- ]?term|loan|mortgage|note[s]? payable|bond|debt|lease liabilit/;

/** Where the other side of a cash entry belongs: equity and long-term debt are financing, fixed
 * assets and investments investing, everything else (income, costs, receivables, payables,
 * inventory, tax, short-term balances) operating. */
export function cashFlowSection(acc: ChartAccount): 'operating' | 'investing' | 'financing' {
  const text = `${acc.category || ''} ${acc.subtype || ''} ${acc.name || ''}`.toLowerCase();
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

  const cashFlow = {
    operating: { total: 0, inflow: 0, outflow: 0, items: [] as { name: string; amount: number }[] },
    investing: { total: 0, inflow: 0, outflow: 0, items: [] as { name: string; amount: number }[] },
    financing: { total: 0, inflow: 0, outflow: 0, items: [] as { name: string; amount: number }[] },
    unexplained: { name: 'Unexplained cash', total: 0, inflow: 0, outflow: 0, items: [] as { name: string; amount: number }[] },
    unexplainedCashCents: 0,
    unexplainedCash: { name: 'Unexplained cash', count: 0, amountCents: 0, entries: [] as { id: string; date: string; amountCents: number }[] },
    netChange: 0
  };

  transactions.forEach((tx) => {
    if (!isPostable(tx) || !isTransactionInDateRange(tx, start, end)) return;
    const lines = tx.lines || [];
    const isCash = (line: TransactionLine) => {
      const acc = byId.get(line.accountId);
      return Boolean(acc && isCashFlowCashAccount(acc));
    };
    if (!lines.some(isCash)) return;

    // Cash the label filter could not attribute to it (a shared unlabelled bank line, or a cash-only transfer between
    // labels) is shown on its own named line, never guessed into a section and never a refusal of the whole report.
    const unexplainedCashLines = lines.filter(line => isCash(line) && isUnexplainedCashLine(line));
    if (unexplainedCashLines.length) {
      const amount = unexplainedCashLines.reduce((sum, line) => sum + lineAmount(line, tx, homeCurrency), 0);
      cashFlow.unexplainedCash.entries.push({ id: String(tx.id ?? ''), date: String(tx.date || '').slice(0, 10), amountCents: amount });
      cashFlow.unexplained.total += amount;
      if (amount > 0) cashFlow.unexplained.inflow += amount;
      else if (amount < 0) cashFlow.unexplained.outflow += -amount;
    }

    // #803: selling a fixed asset is one investing movement of cash; its gain or loss and catch-up
    // depreciation are not cash received, so they are not spread over the operating section
    const kind = String((tx.metadata as { type?: unknown } | undefined)?.type || '');
    if (kind === 'asset-disposal' || kind === 'asset-partial-disposal') {
      const cash = lines.filter(line => isCash(line) && !isUnexplainedCashLine(line)).reduce((sum, line) => sum + lineAmount(line, tx, homeCurrency), 0);
      if (cash !== 0) {
        cashFlow.investing.total += cash;
        if (cash > 0) cashFlow.investing.inflow += cash;
        else cashFlow.investing.outflow += -cash;
        cashFlow.investing.items.push({ name: tx.description, amount: cash });
      }
      return;
    }

    // RP-04: only the cash legs of an entry are cash flows. A partly financed acquisition pays
    // $2,000 cash and owes $8,000 on a loan: the statement shows the $2,000 investing outflow and
    // leaves the $8,000 noncash financing out of the cash sections (it is a separate disclosure).
    // The noncash legs classify the entry: when every noncash leg agrees on a section the cash
    // movement goes there; when they disagree each section carries its own signed share (below).
    const cashLines = lines.filter(line => isCash(line) && !isUnexplainedCashLine(line));
    const cashDelta = cashLines.reduce((sum, line) => sum + lineAmount(line, tx, homeCurrency), 0);
    if (cashDelta === 0) return;
    const nonCashLines = lines.filter(l => !isCash(l));
    const sectionLines = nonCashLines.map(l => byId.get(l.accountId)).filter((a): a is ChartAccount => Boolean(a));
    const sections = new Set(sectionLines.map(a => cashFlowSection(a)));
    type SectionKey = 'operating' | 'investing' | 'financing';
    const assign = (sectionKey: SectionKey, amount: number) => {
      if (amount === 0) return;
      const section = cashFlow[sectionKey];
      section.total += amount;
      if (amount > 0) section.inflow += amount;
      else section.outflow += -amount;
      if (section !== cashFlow.operating) section.items.push({ name: tx.description, amount });
    };
    if (sections.size === 0) return;
    if (sections.size === 1) {
      assign([...sections][0] as SectionKey, cashDelta);
      return;
    }
    // counterparts in several sections: each section's cash flow is the signed opposite of its own
    // noncash legs, so a loan received net of a fee is +100 financing and -10 operating (not a
    // proportional split of the net 90 that turns the fee into an inflow), and equipment bought with a
    // bank fee is -100 investing and -10 operating. A financing leg running against the cash (a loan
    // that funded part of an acquisition) is noncash financing: it is netted into the investing outflow
    // it paid for, so only the cash actually paid shows (RP-04), and no financing inflow is invented.
    const flows = new Map<SectionKey, number>();
    for (const l of nonCashLines) {
      const a = byId.get(l.accountId);
      if (!a) continue;
      const sec = cashFlowSection(a) as SectionKey;
      flows.set(sec, (flows.get(sec) || 0) - lineAmount(l, tx, homeCurrency));
    }
    const financing = flows.get('financing') || 0;
    if (flows.has('investing') && financing !== 0 && Math.sign(financing) !== Math.sign(cashDelta)) {
      flows.set('investing', (flows.get('investing') || 0) + financing);
      flows.delete('financing');
    }
    // the parts add up to the change in cash exactly; whatever difference (lines on unknown accounts, an
    // unbalanced entry) stays with the largest part
    const parts = [...flows.entries()];
    const drift = cashDelta - parts.reduce((sum, [, v]) => sum + v, 0);
    if (drift !== 0 && parts.length > 0) {
      const largest = parts.reduce((best, p, i) => (Math.abs(p[1]) > Math.abs(parts[best][1]) ? i : best), 0);
      parts[largest] = [parts[largest][0], parts[largest][1] + drift];
    }
    for (const [sec, amount] of parts) assign(sec, amount);
  });

  if (cashFlow.unexplained.total !== 0 || cashFlow.unexplainedCash.entries.length > 0) {
    cashFlow.unexplained.items.push({ name: 'Unexplained cash', amount: cashFlow.unexplained.total });
  }
  cashFlow.unexplainedCashCents = cashFlow.unexplained.total;
  cashFlow.unexplainedCash.count = cashFlow.unexplainedCash.entries.length;
  cashFlow.unexplainedCash.amountCents = cashFlow.unexplained.total;
  cashFlow.netChange = cashFlow.operating.total + cashFlow.investing.total + cashFlow.financing.total + cashFlow.unexplained.total;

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
  /** hand-made journal lines on Accounts Receivable that name the customer, in the books' currency (signed) */
  journals?: ReadonlyArray<{ id?: string; customerId?: string; date?: string; reference?: string; amountCents: number }>,
) {
  const start = startDate || "1970-01-01";
  const end = endDate || "2099-12-31";
  const home = homeCurrency ? homeCurrency.toUpperCase() : undefined;
  // TB-3: a statement is in the customer's (vendor's) own currency when one is set, else the books' currency
  const contactCurrency = typeof (contact as { currency?: unknown } | undefined)?.currency === 'string'
    ? String((contact as { currency?: string }).currency).trim().toUpperCase() : '';
  let statementCurrency = contactCurrency || home;
  // a document in another currency counts at its own rate, by each currency's minor units (¥ has none, KWD three)
  const positive = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined);
  const dayOf = (ymd: string) => {
    if (!/^\d{4}-\d{2}-\d{2}/.test(ymd)) return undefined;
    const day = dayNumber(ymd);
    return Number.isFinite(day) ? day : undefined;
  };
  const docDate = (doc: { date?: string; issueDate?: string; paymentDate?: string }) => String(doc.date || doc.issueDate || doc.paymentDate || '').slice(0, 10);
  const sources = [...invoices, ...bills, ...payments, ...credits] as Array<{ id?: string; date?: string; issueDate?: string; paymentDate?: string; currency?: string; exchangeRate?: number; paymentExchangeRate?: number }>;
  // the rate of a currency from the account's documents, taken by date (closest to the statement date, never load order)
  const statementDay = dayOf(end);
  const rateFor = (currency: string) => {
    const rated = sources.flatMap(doc => {
      if (String(doc.currency || '').toUpperCase() !== currency) return [];
      const rate = positive(doc.paymentExchangeRate) ?? positive(doc.exchangeRate);
      return rate ? [{ doc, rate }] : [];
    });
    if (rated.length === 0) return undefined;
    const distance = (doc: { date?: string; issueDate?: string; paymentDate?: string }) => {
      const day = dayOf(docDate(doc));
      return statementDay !== undefined && day !== undefined ? Math.abs(statementDay - day) : Infinity;
    };
    rated.sort((a, b) => distance(a.doc) - distance(b.doc) || docDate(b.doc).localeCompare(docDate(a.doc)) || String(a.doc.id || '').localeCompare(String(b.doc.id || '')));
    return rated[0].rate;
  };
  let currencyNote: string | undefined;
  let statementToBookRate = 1;
  if (home && statementCurrency && statementCurrency !== home) {
    const rate = rateFor(statementCurrency);
    if (rate) {
      statementToBookRate = rate;
    } else {
      // Never assume a rate of 1: with no known rate keep the whole statement in the books' currency and say why.
      currencyNote = `No exchange rate for ${statementCurrency} is known for this account, so the whole statement stays in ${home}, the books' currency.`;
      statementCurrency = home;
    }
  }
  const fromHome = (cents: number) => {
    if (!home || !statementCurrency || statementCurrency === home) return Math.round(cents);
    return convertMinorUnits(cents, 1 / statementToBookRate, home, statementCurrency);
  };
  const inHome = (doc: { currency?: string; exchangeRate?: number }, cents: number | undefined) => {
    const amount = cents || 0;
    if (!statementCurrency) return amount;
    const from = doc.currency ? String(doc.currency).toUpperCase() : undefined;
    if (!from || from === statementCurrency) return amount;
    const rate = positive(doc.exchangeRate) ?? 1;
    if (!home || statementCurrency === home) return convertMinorUnits(amount, rate, from, statementCurrency);
    if (from === home) return convertMinorUnits(amount, 1 / statementToBookRate, home, statementCurrency);
    const inBook = convertMinorUnits(amount, rate, from, home);
    return convertMinorUnits(inBook, 1 / statementToBookRate, home, statementCurrency);
  };
  /** TB-24: a payment values what it cleared at each document's rate and the unapplied part at the payment day's rate. */
  const paymentInHome = (payment: Payment) => {
    const rec = payment as Payment & { paymentExchangeRate?: number; unappliedCents?: number; unappliedBaseCents?: number; allocations?: Array<{ amountCents?: number }> };
    const amount = rec.amountCents || 0;
    if (!statementCurrency) return amount;
    const from = rec.currency ? String(rec.currency).toUpperCase() : undefined;
    if (from && from === statementCurrency) return amount;
    const bookedRate = positive(rec.exchangeRate) ?? 1;
    const dayRate = positive(rec.paymentExchangeRate) ?? bookedRate;
    const split = (currency: string) => {
      const list = Array.isArray(rec.allocations) ? rec.allocations : [];
      const allocated = list.reduce((sum, part) => sum + (Number(part?.amountCents) || 0), 0);
      const clearedCents = Math.min(amount, Math.max(0, allocated));
      const unappliedCents = typeof rec.unappliedCents === 'number' ? Math.max(0, Number(rec.unappliedCents)) : Math.max(0, amount - clearedCents);
      const cleared = convertMinorUnits(clearedCents, bookedRate, currency, home || currency);
      const unapplied = typeof rec.unappliedBaseCents === 'number' && Number.isSafeInteger(rec.unappliedBaseCents) && rec.unappliedBaseCents >= 0
        ? rec.unappliedBaseCents
        : convertMinorUnits(unappliedCents, dayRate, currency, home || currency);
      return cleared + unapplied;
    };
    if (!home || statementCurrency === home) {
      if (!from || from === home) return amount;
      return split(from);
    }
    const inBook = !from || from === home ? amount : split(from);
    return convertMinorUnits(inBook, 1 / statementToBookRate, home, statementCurrency);
  };

  const contactId = contact?.id || '';
  const isCustomer = type === 'customer';

  // Build prior balance
  let openingBalanceCents = 0;

  if (isCustomer) {
    invoices.filter((inv) => inv.customerId === contactId && (inv.date || '') < start && INVOICE_IS_ISSUED.has(inv.status)).forEach((inv) => {
      openingBalanceCents += inHome(inv, inv.amountCents);
    });
    payments.filter((p) => p.contactId === contactId && (p.date || '') < start && p.direction === 'received' && p.status === 'posted').forEach((p) => {
      openingBalanceCents -= paymentInHome(p);
    });
    // A written-off invoice is no longer owed: its write-off came in before the period.
    invoices.filter((inv) => inv.customerId === contactId && INVOICE_IS_ISSUED.has(inv.status) && (!inv.date || inv.date <= end)).forEach((inv) => {
      const baseWritten = (inv as { writtenOffCents?: number }).writtenOffCents ? writtenOffBaseCents(inv, home || statementCurrency || 'USD') : 0;
      if (baseWritten <= 0) return;
      const day = String((inv as { writtenOffAt?: string }).writtenOffAt || inv.date || '').slice(0, 10);
      if (day && day < start) openingBalanceCents -= fromHome(baseWritten);
    });
    (journals || []).filter((j) => j.customerId === contactId).forEach((j) => {
      const day = String(j.date || '').slice(0, 10);
      const amount = fromHome(Number(j.amountCents) || 0);
      if (day && day < start && amount !== 0) openingBalanceCents += amount;
    });
  } else {
    bills.filter((b) => b.vendorId === contactId && (b.date || b.issueDate || '') < start && BILL_IS_ISSUED.has(b.status)).forEach((b) => {
      openingBalanceCents += inHome(b, b.amountCents);
    });
    payments.filter((p) => p.contactId === contactId && (p.date || '') < start && p.direction === 'made' && p.status === 'posted').forEach((p) => {
      openingBalanceCents -= paymentInHome(p);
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
    const amount = paymentInHome(p);
    activityItems.push({
      id: p.id,
      date: p.date || '',
      type: 'Payment',
      reference: p.reference || p.id,
      amountCents: -amount,
      creditCents: amount,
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
    // Write-offs inside the period, at the day each was posted.
    invoices.filter((inv) => inv.customerId === contactId && INVOICE_IS_ISSUED.has(inv.status) && (!inv.date || inv.date <= end)).forEach((inv) => {
      const baseWritten = (inv as { writtenOffCents?: number }).writtenOffCents ? writtenOffBaseCents(inv, home || statementCurrency || 'USD') : 0;
      if (baseWritten <= 0) return;
      const day = String((inv as { writtenOffAt?: string }).writtenOffAt || inv.date || '').slice(0, 10);
      if (!day || day < start || day > end) return;
      const amount = fromHome(baseWritten);
      activityItems.push({ id: `${inv.id}:writeoff`, date: day, type: 'Write-off', reference: inv.number || inv.id, amountCents: -amount, creditCents: amount, debitCents: 0 });
    });
    // Hand-made journals on Accounts Receivable that name the customer, in the period.
    (journals || []).filter((j) => j.customerId === contactId).forEach((j) => {
      const day = String(j.date || '').slice(0, 10);
      const amount = fromHome(Number(j.amountCents) || 0);
      if (!day || day < start || day > end || amount === 0) return;
      activityItems.push({ id: String(j.id || ''), date: day, type: 'Journal', reference: j.reference || String(j.id || ''), amountCents: amount, creditCents: amount < 0 ? -amount : 0, debitCents: amount > 0 ? amount : 0 });
    });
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
    ...(statementCurrency ? { currency: statementCurrency } : {}),
    ...(currencyNote ? { currencyNote } : {}),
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
