import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { calculateFilteredTotals, lineAmount, getAbsoluteTotal } from '../lib/txFilters';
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

test('the helpers stay pure: the open books in the browser never change their answer (Codex #1083)', () => {
  win.window = { __ledgerBaseCurrency: 'JPY' };
  assert.equal(lineAmount(line, tx), 160000, 'no currency passed: the documented USD default, not the browser');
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

test('USD books and a stored home amount are unchanged', () => {
  assert.equal(lineAmount(line, tx, 'USD'), 160000);
  assert.equal(lineAmount({ ...line, baseAmountCents: 777 } as TransactionLine, tx, 'JPY'), 777);
});
