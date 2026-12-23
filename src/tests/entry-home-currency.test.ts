/**
 * LB-15 (#1513): entries without a stored home amount are worked out in the books' own currency, everywhere the same.
 * Yen books, a 100.00 euro expense at 160: 16,000 yen. Read as if the books were in dollars it was 1,600,000.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { balancesAsOf, takeClosingSnapshot } from '../lib/closingSnapshot';
import { buildYearEndPack } from '../lib/yearEndPack';
import { dashboardFigures } from '../lib/dashboardOverview';
import { billExpenseLine } from '../lib/prepaidSchedule';
import { pettyCashBalanceCents } from '../lib/pettyCash';
import { lineAmount } from '../lib/txFilters';
import { checkLedgerEntry, LedgerDoorError } from '../server/services/ledgerDoor';
import type { Bill, Transaction } from '../types';
import { makeChartAccount, makeTransaction } from './fixtures';

const accounts = [
  makeChartAccount({ id: 'bank', name: 'Operating Bank', type: 'asset', category: 'Cash', role: 'cash' } as never),
  makeChartAccount({ id: 'exp', name: 'Office Supplies', type: 'expense', category: 'Expenses', role: 'expense' } as never),
];
const euro = (over: Partial<Transaction> = {}) => makeTransaction({ id: 'eur', workspaceId: 'ws', date: '2026-03-10', status: 'completed', currency: 'EUR', exchangeRate: 160, totalAmountCents: 16_000,
  lines: [{ accountId: 'exp', amountCents: 10_000 }, { accountId: 'bank', amountCents: -10_000 }], ...over } as never);

test('every report of yen books gives a euro entry its yen amount', () => {
  const entry = euro();
  assert.equal(lineAmount(entry.lines[0], entry, 'JPY'), 16_000);
  assert.equal(balancesAsOf(accounts, [entry], '2026-12-31', { homeCurrency: 'JPY' }).balances.exp, 16_000);
  assert.deepEqual(takeClosingSnapshot(accounts, [entry], '2026-12-31', '2027-01-02T00:00:00.000Z', 'JPY').takenAt, '2027-01-02T00:00:00.000Z');
  assert.equal(dashboardFigures(accounts, [entry], { startDate: '2026-01-01', endDate: '2026-12-31' }, 'JPY').expenses, 16_000);
  assert.equal(pettyCashBalanceCents('bank', [entry], 'JPY'), -16_000);
  const pack = JSON.stringify(buildYearEndPack({ year: 2026, currency: 'JPY', accounts, transactions: [entry] } as never));
  assert.match(pack, /16000/);
  assert.doesNotMatch(pack, /1600000/, 'no part of the pack reads it as dollars');
});

test('the part of a euro bill that can be spread over months is in yen', () => {
  const bill = { currency: 'EUR', exchangeRate: 160, amountCents: 10_000, items: [{ accountId: 'exp', amountCents: 10_000 }] } as unknown as Bill;
  assert.equal(billExpenseLine(bill, accounts, 'JPY')?.baseCents, 16_000);
});

test('a backup of yen books is restored with the right total, and with the total older versions stored; another total is refused', () => {
  const check = (totalAmountCents: number) => checkLedgerEntry(euro({ totalAmountCents }) as unknown as Record<string, unknown>, 'JPY');
  assert.doesNotThrow(() => check(16_000));
  assert.doesNotThrow(() => check(1_600_000));
  assert.doesNotThrow(() => check(10_000), 'the entry\'s own currency, as the oldest entries have it');
  assert.throws(() => check(17_000), LedgerDoorError);
});
