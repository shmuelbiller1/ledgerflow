/**
 * The advanced overview shows figures counted from the entries. It used to add up all time for "90D" and "365D" and
 * divide by the days, draw a "health", "stability" and "velocity" score, and say VERIFIED without a check.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { booksOverview } from '../lib/booksOverview';
import { farFromUsual } from '../lib/farFromUsual';
import { SYSTEM_COMMANDS } from '../config/registry';
import { useLedgerStore } from '../stores/useLedgerStore';
import ForensicAuditor from '../components/reporting/ForensicAuditor';
import type { ChartAccount, Transaction } from '../types';

afterEach(() => { cleanup(); useLedgerStore.setState({ transactions: [] }); });

const accounts = [
  { id: 'bank', type: 'asset', category: 'Cash', role: 'cash', name: 'Bank', balanceCents: 120_000 },
  { id: 'inc', type: 'income', name: 'Sales' }, { id: 'rent', type: 'expense', name: 'Rent' },
] as unknown as ChartAccount[];
let n = 0;
const entry = (date: string, account: string, cents: number, more: object = {}) => ({
  id: `t${++n}`, date, description: 'x', status: 'posted', totalAmountCents: Math.abs(cents),
  lines: [{ accountId: account, amountCents: cents }, { accountId: 'bank', amountCents: -cents }], ...more,
}) as unknown as Transaction;
const look = (transactions: Transaction[], days: number, currency = 'USD') => booksOverview({ transactions, accounts, currency, today: '2026-06-30', days });

test('the days chosen are the days counted, first and last day included', () => {
  const books = [entry('2025-01-01', 'inc', -900_000), entry('2026-04-01', 'inc', -70_000), entry('2026-04-02', 'inc', -50_000), entry('2026-06-01', 'rent', 20_000), entry('2026-05-31', 'rent', 5_000), entry('2026-07-01', 'rent', 99_000)];
  assert.equal(look(books, 30).costsCents, 20_000, '1 to 30 June');
  const quarter = look(books, 90);
  assert.deepEqual([quarter.incomeCents, quarter.costsCents, quarter.profitCents, quarter.marginPercent], [50_000, 25_000, 25_000, 50], '2 April to 30 June');
  assert.equal(quarter.cashMonths, null, 'income covers the costs: no runway to state');
  assert.equal(look(books, 365).incomeCents, 120_000);
  assert.deepEqual(quarter.months.map(m => m.label).filter((_, i) => i === 0 || i === 11), ['2025-07', '2026-06']);
  assert.deepEqual(quarter.months[11], { id: '2026-06', label: '2026-06', income: 0, costs: 20_000 });
});

test('how long the cash lasts counts income too, and only the days the books have', () => {
  const books = [entry('2026-05-01', 'inc', -40_000), entry('2026-05-01', 'rent', 100_000), entry('2026-06-30', 'rent', 60_250)];
  const year = look(books, 365);
  assert.equal(year.monthlyLossCents, Math.round(120_250 / (61 / 30.4375)), '61 days of books, not 365');
  assert.ok(Math.abs(year.cashMonths! - 2) < 0.01);
  assert.equal(look([], 30).cashMonths, null);
});

test('a foreign entry counts in the books\' currency; one that does not add up is counted; a draft is not', () => {
  const euro = entry('2026-06-10', 'rent', 10_000, { currency: 'EUR', exchangeRate: 1.2 });
  const bad = entry('2026-06-11', 'rent', 500, { lines: [{ accountId: 'rent', amountCents: 500 }, { accountId: 'bank', amountCents: -400 }] });
  const seen = look([euro, bad, entry('2026-06-12', 'rent', 7_000, { status: 'draft' })], 30);
  assert.deepEqual([seen.costsCents, seen.entries, seen.unbalanced], [12_500, 2, 1]);
});

test('an amount far from the usual one says both amounts, in the books\' currency', () => {
  const usual = Array.from({ length: 24 }, (_, i) => entry(`2026-0${1 + (i % 5)}-0${1 + (i % 9)}`, 'rent', 9_000 + i * 10));
  const odd = entry('2026-06-01', 'rent', 900_000);
  const found = farFromUsual([...usual, odd], accounts, 'JPY');
  assert.deepEqual(found.map(f => f.transactionId), [odd.id]);
  assert.match(found[0].reason, /^Rent: ¥900,000 here, ¥9,1\d0 is the usual amount\.$/);
  assert.deepEqual(farFromUsual(usual.slice(0, 9), accounts, 'JPY'), []);
});

test('the entry checks: too few entries are said to be too few, never "verified"', () => {
  useLedgerStore.setState({ transactions: [entry('2026-06-01', 'rent', 100)] });
  render(<ForensicAuditor />);
  assert.match(screen.getByRole('status').textContent || '', /^1 entries with an amount: at least 50 are needed/);
  assert.equal(document.body.textContent?.match(/verified|nominal|active|p-val/i), null);
});

test('the entry checks: a spread far from the usual one is said to differ', () => {
  useLedgerStore.setState({ transactions: Array.from({ length: 60 }, () => entry('2026-06-01', 'rent', 90_000)) });
  render(<ForensicAuditor />);
  assert.match(document.body.textContent || '', /differ from the usual spread by more than chance/);
});

test('the integrity command opens the health check (it opened nothing)', () => {
  assert.equal(SYSTEM_COMMANDS.find(c => c.id === 'run-audit')?.actionId, 'open-health-check');
});
