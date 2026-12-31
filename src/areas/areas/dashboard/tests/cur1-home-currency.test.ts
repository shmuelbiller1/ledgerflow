import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { calculateFilteredTotals, lineAmount, getAbsoluteTotal } from '../lib/txFilters';
import { summarizeLedger } from '../stores/useLedgerStore';
import { computeChartsData } from '../lib/chartsData';
import { computeExpenseByCategory, computeIncomeBySource, computeMonthlyAverages, computeTagReport, computeTopExpensesAndIncome } from '../lib/reportGenerators';
import { explainNetProfit } from '../lib/algorithms/number-explainer';
import { runContinuousCloseCheck } from '../lib/algorithms/continuous-close';
import type { Transaction, TransactionLine } from '../types';

// 10.00 EUR at 160 yen per euro, with no stored home amount (an older entry)
const line = { accountId: 'a', amountCents: 1000, exchangeRate: 160 } as TransactionLine;
const tx = { id: 't', date: '2026-11-01', currency: 'EUR', exchangeRate: 160, lines: [line, { accountId: 'b', amountCents: -1000, exchangeRate: 160 }] } as unknown as Transaction;
const win = globalThis as unknown as { window?: { __ledgerBaseCurrency?: string } };
afterEach(() => { delete win.window; });

test('CUR-1 (#1081): a foreign line in JPY books is 1,600 yen, not 100x that', () => {
  assert.equal(lineAmount(line, tx, 'JPY'), 1600);
  assert.equal(getAbsoluteTotal(tx, 'JPY'), 1600);
});

test('CUR-1: KWD books get fils (three decimals), not a tenth of them', () => {
  // 10.00 EUR at 0.33 dinar per euro = 3.300 KWD = 3300 fils
  const kwd = { ...line, exchangeRate: 0.33 } as TransactionLine;
  assert.equal(lineAmount(kwd, { ...tx, exchangeRate: 0.33 } as Transaction, 'KWD'), 3300);
});

test('CUR-1: algorithm helpers receive the reporting currency for foreign legacy lines', () => {
  const eur: Transaction = {
    ...tx,
    id: 'eur-algorithm',
    date: '2026-11-01',
    currency: 'EUR',
    exchangeRate: 0.16,
    status: 'completed',
    type: 'income',
    lines: [
      { accountId: 'sales', amountCents: -10_000, exchangeRate: 0.16 },
      { accountId: 'cash', amountCents: 10_000, exchangeRate: 0.16 },
    ],
  } as Transaction;
  const explained = explainNetProfit([eur], '2026-11', [
    { id: 'sales', type: 'income' }, { id: 'cash', type: 'asset' },
  ] as never, 'JPY');
  assert.equal(explained.revenue, 16);
  const close = runContinuousCloseCheck([eur], 'JPY');
  assert.equal(close.totalDebitsCents, 16);
  assert.equal(close.totalCreditsCents, 16);
});

test('the helpers stay pure: the open books in the browser never change their answer (Codex #1083)', () => {
  win.window = { __ledgerBaseCurrency: 'JPY' };
  assert.equal(lineAmount(line, tx, 'USD'), 160000, 'no currency passed: the documented USD default, not the browser');
});

test('CUR-1: the Journal Sheet converts with the books\' currency', async () => {
  const { computeJournalSheet } = await import('../server/reports/itemReports');
  const sheet = computeJournalSheet([{ ...tx, status: 'posted' } as unknown as Transaction], [], undefined, undefined, 'JPY');
  assert.equal(sheet.entries[0]?.debitCents, 1600);
});

test('CUR-1: the totals bar converts with the books\' currency', () => {
  const income = { ...tx, type: 'income', status: 'posted' } as unknown as Transaction;
  assert.equal(calculateFilteredTotals([income], undefined, 'JPY').totalExposure, 1600);
});

test('CUR-1: the financial chart receives the books currency for legacy foreign lines', () => {
  const sale = { ...tx, id: 'chart-eur', status: 'posted', type: 'income', lines: [
    { accountId: 'sales', amountCents: -1000, exchangeRate: 160 },
    { accountId: 'cash', amountCents: 1000, exchangeRate: 160 },
  ] } as unknown as Transaction;
  const chart = computeChartsData([sale], [
    { id: 'sales', type: 'revenue', name: 'Sales' }, { id: 'cash', type: 'asset', name: 'Bank' },
  ] as never, 6, undefined, 'JPY');
  assert.equal(chart.months[0]?.revenueCents, 1600);
  assert.equal(chart.totalCashCents, 1600);
});

test('CUR-1: report generators convert legacy line amounts into the books minor units', () => {
  const expense = { ...tx, id: 'legacy-expense', date: '2026-01-10', status: 'posted', type: 'expense', currency: 'EUR', exchangeRate: 160,
    lines: [{ accountId: 'expense', amountCents: 1000, exchangeRate: 160, category: 'Office', tags: ['office'] }, { accountId: 'cash', amountCents: -1000, exchangeRate: 160 }] } as unknown as Transaction;
  const sale = { ...tx, id: 'legacy-sale', date: '2026-01-11', status: 'posted', type: 'income', currency: 'EUR', exchangeRate: 160,
    lines: [{ accountId: 'revenue', amountCents: -1000, exchangeRate: 160 }, { accountId: 'cash', amountCents: 1000, exchangeRate: 160 }] } as unknown as Transaction;
  const accounts = [
    { id: 'expense', type: 'expense', name: 'Office' },
    { id: 'revenue', type: 'revenue', name: 'Sales' },
    { id: 'cash', type: 'asset', name: 'Bank' },
  ] as never;
  assert.equal(computeExpenseByCategory(accounts, [expense], undefined, undefined, 'JPY')[0]?.totalAmountCents, 1600);
  assert.equal(computeIncomeBySource(accounts, [sale], undefined, undefined, 'JPY')[0]?.totalAmountCents, 1600);
  assert.equal(computeTopExpensesAndIncome(accounts, [expense], 20, undefined, undefined, 'JPY').topExpenses[0]?.amountCents, 1600);
  assert.equal(computeMonthlyAverages(accounts, [expense, sale], 2026, 'JPY').monthlyData[0]?.expenseCents, 1600);
  assert.equal(computeMonthlyAverages(accounts, [expense, sale], 2026, 'JPY').monthlyData[0]?.incomeCents, 1600);
  assert.equal(computeTagReport(accounts, [expense], undefined, undefined, 'JPY')[0]?.expenseCents, 1600);
});

test('CUR-1: the ledger store summary uses the books currency for legacy foreign lines', () => {
  const income = { ...tx, type: 'income', status: 'posted' } as unknown as Transaction;
  const accounts = [
    { id: 'a', type: 'asset' },
    { id: 'b', type: 'income' },
  ] as unknown as import('../types').ChartAccount[];
  const summary = summarizeLedger([income], accounts, 'JPY');
  assert.equal(summary.totalIncome, 1600);
  assert.equal(summary.totalBalance, 1600);
});

test('USD books and a stored home amount are unchanged', () => {
  assert.equal(lineAmount(line, tx, 'USD'), 160000);
  assert.equal(lineAmount({ ...line, baseAmountCents: 777 } as TransactionLine, tx, 'JPY'), 777);
});
