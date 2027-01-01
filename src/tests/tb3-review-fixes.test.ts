/**
 * TB-3 review fixes (AI #1 on PR #2135):
 *  - a statement never assumes an exchange rate of 1: with no known rate for the customer's currency it stays
 *    in the books' currency with a note; a known rate is taken by date, closest to the statement date;
 *  - month-end health findings that are advice need sign-off; only findings that prove the books are wrong block.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { computeStatement } from '../server/reports/computeReports';
import { buildCloseChecklist, readyToClose } from '../lib/closeChecklist';
import { DATA_CHECKS, blocksMonthEndClose, runDataChecks } from '../lib/dataChecks';
import type { ChartAccount, Customer, Invoice, RecurringTransaction, Transaction } from '../types';

const inv = (id: string, date: string, amountCents: number, currency: string, exchangeRate: number) =>
  ({ id, number: id, customerId: 'c1', date, dueDate: '2026-06-30', status: 'sent', amountCents, currency, exchangeRate }) as unknown as Invoice;

const tx = (id: string, lines: Transaction['lines'], extra: Partial<Transaction> = {}) => ({
  id, workspaceId: 'ws', date: '2026-06-10', description: 'Test entry', status: 'posted', currency: 'USD', lines, ...extra,
}) as Transaction;
const line = (accountId: string, amountCents: number) => ({ accountId, amountCents });
const accounts = [
  { id: 'bank', name: 'Bank', type: 'asset', category: 'Cash', subtype: 'bank', code: '1010' },
  { id: 'expense', name: 'Office expense', type: 'expense', category: 'Operating', code: '5000' },
  { id: 'ar', name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
] as unknown as ChartAccount[];
const checks = (ids: string[]) => DATA_CHECKS.filter(check => ids.includes(check.id));
const context = (transactions: Transaction[], extra: Record<string, unknown> = {}) => ({
  transactions, accounts, invoices: [], bills: [], recurring: [], today: '2026-06-30', baseCurrency: 'USD', ...extra,
});

describe('TB-3 statement rate review fixes', () => {
  test('a EUR customer with only a USD 100.00 invoice gets a USD statement with a note, not EUR 10000', () => {
    const customer = { id: 'c1', name: 'Euro Customer', currency: 'EUR' } as Customer;
    const statement = computeStatement(customer, [inv('I1', '2026-06-01', 10_000, 'USD', 1)], [], [], '2026-06-01', '2026-06-30', 'customer', [], 'USD');
    assert.equal(statement.currency, 'USD');
    assert.equal(statement.endingBalanceCents, 10_000);
    assert.match(statement.currencyNote || '', /No exchange rate for EUR/);
    assert.doesNotMatch(JSON.stringify(statement), /1000000/);
  });

  test('the statement rate comes from the document closest to the statement date, not load order', () => {
    const customer = { id: 'c1', name: 'Euro Customer', currency: 'EUR' } as Customer;
    const oldRate = inv('OLD', '2025-01-01', 10_000, 'EUR', 1);
    const nearRate = inv('NEAR', '2026-06-29', 10_000, 'EUR', 1.2);
    const usd = inv('USD', '2026-06-01', 10_000, 'USD', 1);
    const first = computeStatement(customer, [oldRate, nearRate, usd], [], [], '2026-06-01', '2026-06-30', 'customer', [], 'USD');
    const reversed = computeStatement(customer, [nearRate, oldRate, usd], [], [], '2026-06-01', '2026-06-30', 'customer', [], 'USD');
    assert.equal(first.currency, 'EUR');
    assert.equal(first.currencyNote, undefined);
    assert.equal(first.endingBalanceCents, 20_000 + 8_333, 'two EUR 100.00 invoices plus USD 100.00 at the 29 June rate 1.2 = EUR 83.33, not EUR 100.00');
    assert.equal(reversed.endingBalanceCents, first.endingBalanceCents, 'the load order does not change the rate');
  });
});

describe('TB-3 month-end health review fixes', () => {
  test('negative bank balance, duplicate entry and recurring problem need sign-off, not a block', () => {
    const parking = (id: string) => tx(id, [line('expense', 5_000), line('bank', -5_000)], { description: 'Parking fee' });
    const recurring = { id: 'r1', description: 'Rent', isActive: true, lastErrorCode: 'CARD_DECLINED' } as unknown as RecurringTransaction;
    const found = runDataChecks(context([parking('p1'), parking('p2')], { recurring: [recurring] }), checks(['duplicate-entry', 'negative-bank-balance', 'recurring-problem']));
    assert.deepEqual(found.map(f => f.checkId).sort(), ['duplicate-entry', 'negative-bank-balance', 'recurring-problem']);
    assert.equal(found.some(blocksMonthEndClose), false, 'none of these proves the books are wrong');

    const health = { findings: found.length, blocking: found.filter(blocksMonthEndClose).length };
    const items = buildCloseChecklist({ month: '2026-06', baseCurrency: 'USD', transactions: [parking('p1'), parking('p2')], bankLines: [], invoices: [], bills: [], health });
    const healthItem = items.find(i => i.id === 'health')!;
    assert.equal(healthItem.status, 'attention');
    assert.equal(healthItem.count, 3);
    assert.match(healthItem.detail, /sign this step off with a note/);
    assert.equal(readyToClose(items, {}).ready, false, 'an unsigned advice item still waits for a person');
    const signed = readyToClose(items, { health: { by: 'u1', at: '2026-07-01T00:00:00.000Z', note: 'Both parking fees are real; the bank has an agreed overdraft.' } });
    assert.deepEqual(signed, { ready: true });
  });

  test('an unbalanced entry or a control account mismatch still blocks the month', () => {
    const unbalanced = tx('bad', [line('expense', 5_000), line('bank', -4_000)]);
    const found = runDataChecks(context([unbalanced]), checks(['unbalanced']));
    assert.equal(found.length, 1);
    assert.equal(blocksMonthEndClose(found[0]), true);

    const invoice = inv('I1', '2026-06-01', 10_000, 'USD', 1);
    const control = runDataChecks(context([], { invoices: [invoice] }), checks(['control-balance']));
    assert.equal(control.length, 1);
    assert.equal(control[0].checkId, 'control-balance');
    assert.equal(blocksMonthEndClose(control[0]), true);
    assert.equal(blocksMonthEndClose({ id: 'control-balance-incomplete', checkId: 'control-balance' }), false, 'an incomplete read is not proof the books are wrong');
    assert.equal(blocksMonthEndClose({ id: 'check-error-unbalanced', checkId: 'unbalanced' }), false, 'a check that could not finish is not proof the books are wrong');

    const items = buildCloseChecklist({ month: '2026-06', baseCurrency: 'USD', transactions: [], bankLines: [], invoices: [], bills: [], health: { findings: 1, blocking: 1 } });
    const healthItem = items.find(i => i.id === 'health')!;
    assert.equal(healthItem.status, 'blocker');
    assert.equal(readyToClose(items, { health: { by: 'u1', at: '2026-07-01T00:00:00.000Z', note: 'tried' } }).ready, false);
  });
});
