/** P2-6: the files other programs save, read as they are: headings, groups, footers, dates and sums. All names are fictional. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readReportFile, trialBalanceDay, writtenDay } from '../lib/movedReports';
import { compareImport, readSourceTrialBalance } from '../lib/importAcceptance';
import { LEAVE_OUT, planOpening } from '../lib/openingFromTrialBalance';
import { readUnpaidReport } from '../lib/unpaidReport';
import { createWorkbook } from '../lib/excelExport';
import { makeChartAccount } from './fixtures';

const account = (id: string, name: string, type: string, category: string) => makeChartAccount({ id, name, type: type as never, category, code: '' });
const CHART = [
  account('bank', 'Bank', 'asset', 'Cash'), account('ar', 'Accounts Receivable', 'asset', 'Receivables'), account('loan', 'Loan', 'liability', 'Loans'),
  account('obe', 'Opening Balance Equity', 'equity', 'Equity'), account('sales', 'Sales', 'income', 'Sales'), account('rent', 'Rent', 'expense', 'Expenses'),
];

test('the day written on the report, and only when it is certain', () => {
  assert.equal(trialBalanceDay([['Fern Studio'], ['Trial Balance'], ['As of December 31, 2025']]), '2025-12-31');
  assert.equal(trialBalanceDay([['As at 31 December 2025']]), '2025-12-31');
  assert.equal(trialBalanceDay([['As of 2025-12-31']]), '2025-12-31');
  assert.equal(trialBalanceDay([['As of 03/04/2025']]), '', 'March or April: the person says');
  assert.equal(writtenDay('February 30, 2026'), '');
});

test('an Excel trial balance: empty columns first, a sum Excel worked out, headings and the footer', async () => {
  const workbook = await createWorkbook();
  const sheet = workbook.addWorksheet('Trial Balance');
  sheet.addRow(['', '', 'Debit', 'Credit']);
  sheet.addRow(['', 'Bank', 0.1 + 0.2, null]);
  sheet.addRow(['', 'Assets', null, null]);
  sheet.addRow(['', 'Loan', null, 0.3]);
  sheet.addRow(['', 'TOTAL', 0.3, 0.3]);
  sheet.addRow(['', 'Accrual Basis Wednesday, July 1, 2026', null, null]);
  const rows = await readReportFile(new File([await workbook.xlsx.writeBuffer() as ArrayBuffer], 'Trial balance.XLSX'));
  const read = readSourceTrialBalance(rows, 'USD');
  assert.deepEqual(read.lines.map(l => [l.account, l.debitCents]), [['Bank', 30], ['Loan', -30]]);
  assert.deepEqual(read.problems, []);
});

test('what is asked for: the file less what is here, this year’s result too, never what customers owe', () => {
  const source = readSourceTrialBalance([['Account', 'Debit', 'Credit'], ['Bank', '100.00', ''], ['Accounts receivable (A/R)', '50.00', ''], ['Rent', '20.00', ''],
    ['Old loan', '', '70.00'], ['Sales', '', '60.00'], ['Odds and ends', '', '40.00']], 'USD');
  const here = [{ id: 'bank', debit: 3_000, credit: 0 }, { id: 'obe', debit: 0, credit: 3_000 }];
  const open = planOpening(source, CHART, here, {});
  assert.deepEqual(open.unknown.map(l => l.account), ['Old loan', 'Odds and ends']);
  const plan = planOpening(source, CHART, here, { '|old loan': 'loan', '|odds and ends': LEAVE_OUT });
  assert.deepEqual(plan.unknown, []);
  assert.deepEqual(plan.balances, [
    { accountId: 'bank', amountCents: 7_000 }, { accountId: 'rent', amountCents: 2_000 }, { accountId: 'loan', amountCents: 7_000 }, { accountId: 'sales', amountCents: 6_000 },
  ], 'each on its own usual side');
});

test('a note or loan receivable takes its own opening balance; only a customer receivable waits for invoices', () => {
  const chart = [
    account('bank', 'Bank', 'asset', 'Cash'), account('ar', 'Accounts Receivable', 'asset', 'Receivables'),
    account('note', 'Notes/Loan Receivable', 'asset', 'Receivables'), account('loan', 'Loan', 'liability', 'Loans'),
    account('capital', 'Owner Capital', 'equity', 'Equity'),
  ];
  const source = readSourceTrialBalance([
    ['Account', 'Debit', 'Credit'], ['Bank', '200.00', ''], ['Accounts receivable (A/R)', '50.00', ''],
    ['Notes/Loan Receivable', '80.00', ''], ['Loan', '', '30.00'], ['Owner Capital', '', '300.00'],
  ], 'USD');
  const plan = planOpening(source, chart, [], {});
  assert.deepEqual(plan.unknown, []);
  assert.deepEqual(plan.balances, [
    { accountId: 'bank', amountCents: 20_000 }, { accountId: 'note', amountCents: 8_000 },
    { accountId: 'loan', amountCents: 3_000 }, { accountId: 'capital', amountCents: 30_000 },
  ], 'the note receivable is its own asset, not the customers’ account');
});

test('two old accounts joined on purpose agree; joined by a repeated name they do not', () => {
  const source = readSourceTrialBalance([['Account', 'Debit', 'Credit'], ['Bank', '10.00', ''], ['Till', '5.00', ''], ['Loan', '', '15.00']], 'USD');
  const here = [{ id: 'bank', debit: 1_500, credit: 0 }, { id: 'loan', debit: 0, credit: 1_500 }];
  assert.equal(compareImport(source, CHART, here).accepted, false);
  const joined = compareImport(source, CHART, here, undefined, { '|till': 'bank' });
  assert.deepEqual([joined.accepted, joined.problems, joined.differences], [true, [], []]);
});

test('QuickBooks "Open Invoices": the customer above the lines, totals between, a payment not used yet', () => {
  const read = readUnpaidReport([
    ['Fern Studio'], ['Open Invoices'], ['As of June 30, 2026'], [],
    ['', 'Date', 'Transaction type', 'Num', 'Term', 'Due date', 'Open balance'],
    ['Oak Cafe'], ['', '05/20/2026', 'Invoice', '1001', 'Net 30', '06/19/2026', '1,800.00'], ['', '06/01/2026', 'Payment', '', '', '06/01/2026', '-25.00'], ['Total for Oak Cafe', '', '', '', '', '', '$1,775.00'],
    ['Mill Studio'], ['', '06/25/2026', 'Invoice', '1002', '', '07/25/2026', '120.50'], ['Total for Mill Studio', '', '', '', '', '', '$120.50'],
    ['TOTAL', '', '', '', '', '', '$1,895.50'],
  ]);
  assert.deepEqual(read, { askOrder: false, credits: 1, lines: [
    ['Oak Cafe', '1001', '2026-05-20', '2026-06-19', '1,800.00'], ['Mill Studio', '1002', '2026-06-25', '2026-07-25', '120.50'],
  ] });
});

test('"Unpaid Bills" with the supplier in a column and no number; dates in letters; dates that fit both ways', () => {
  assert.deepEqual(readUnpaidReport([['Invoice Date', 'Due Date', 'Contact', 'Total'], ['5 Jun 2026', '5 Jul 2026', 'Glass Works', '310.000']])?.lines,
    [['Glass Works', '2026-06-05', '2026-06-05', '2026-07-05', '310.000']]);
  const both = [['Date', 'Num', 'Vendor', 'Due date', 'Open balance'], ['03/04/2026', 'G-7', 'Glass Works', '04/04/2026', '10']];
  assert.equal(readUnpaidReport(both)?.askOrder, true);
  assert.equal(readUnpaidReport(both, 'month')?.lines[0][2], '2026-03-04');
  assert.equal(readUnpaidReport(both, 'day')?.lines[0][2], '2026-04-03');
  assert.equal(readUnpaidReport([['Date', 'Num', 'Vendor', 'Open balance'], ['25.06.2026', 'G-8', 'Glass Works', '10']])?.lines[0][2], '2026-06-25');
  assert.equal(readUnpaidReport([['Customer', 'Total'], ['Oak Cafe', '5']]), null, 'a summary has no invoices in it');
});

test('nothing owed is written without a minus', () => {
  const source = readSourceTrialBalance([['Account', 'Debit', 'Credit'], ['Bank', '5.00', ''], ['Sales', '', '5.00']], 'USD');
  for (const check of compareImport(source, CHART, []).checks) {
    assert.ok(!Object.is(check.sourceCents, -0) && !Object.is(check.ledgerCents, -0) && !Object.is(check.differenceCents, -0), check.key);
  }
});
