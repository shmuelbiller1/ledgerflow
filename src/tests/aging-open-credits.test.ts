import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { DocumentData } from '../server/db/firestore';
import { openAgingCreditsCents } from '../server/reports/agingCredits';

const row = (data: Record<string, unknown>): DocumentData => data as DocumentData;
const credit = (more: Record<string, unknown> = {}) => row({
  id: 'cn', workspaceId: 'ws', customerId: 'customer', date: '2026-03-10', status: 'open', currency: 'USD',
  amountCents: 10_000, remainingCents: 10_000, ...more,
});
const allocation = (more: Record<string, unknown> = {}) => row({
  sourceType: 'creditNote', sourceId: 'cn', date: '2026-03-15', amountCents: 8_500,
  currency: 'USD', settlementRate: 1, baseSettledCents: 8_500, ...more,
});
const refund = (more: Record<string, unknown> = {}) => row({
  id: 'refund', date: '2026-03-20', status: 'completed', currency: 'USD',
  metadata: { type: 'credit-refund', refundOfCreditId: 'cn', creditKind: 'customer', documentAmountCents: 3_000 },
  lines: [{ accountId: 'ar', amountCents: -3_000 }, { accountId: 'cash', amountCents: 3_000 }],
  ...more,
});

describe('open credit aging calculations', () => {
  test('an application after the cutoff is put back, and an application on the cutoff counts', () => {
    const books = [credit({ remainingCents: 1_500 })];
    const allocations = [allocation()];
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-31', 'USD', allocations, []), 1_500);
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-15', 'USD', allocations, []), 1_500);
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-14', 'USD', allocations, []), 10_000);
  });

  test('a refund reduces the open credit only from its own date', () => {
    const books = [credit({ remainingCents: 7_000 })];
    const transactions = [refund()];
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-31', 'USD', [], transactions), 7_000);
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-19', 'USD', [], transactions), 10_000);
  });

  test('a refund reversal restores the credit only from the reversal date', () => {
    const books = [credit()];
    const transactions = [
      refund({ reversalEventId: 'reversal' }),
      row({ id: 'reversal', date: '2026-03-25', status: 'completed', metadata: { isReversal: true, reversesTxId: 'refund' }, lines: [] }),
    ];
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-22', 'USD', [], transactions), 7_000);
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-26', 'USD', [], transactions), 10_000);
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-19', 'USD', [], transactions), 10_000);
  });

  test('a voided credit remains visible before its reversal date', () => {
    const books = [credit({ status: 'void' })];
    const transactions = [row({
      id: 'credit-reversal', date: '2026-03-25', status: 'completed',
      metadata: { type: 'credit-note-reversal', creditNoteId: 'cn', isReversal: true, reversesTxId: 'issue' }, lines: [],
    })];
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-24', 'USD', [], transactions), 10_000);
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-25', 'USD', [], transactions), 0);
  });

  test('the credit side of a foreign-currency application keeps its own rate', () => {
    const books = [credit({ currency: 'EUR', exchangeRate: 2, amountCents: 1_000, remainingCents: 500 })];
    const allocations = [allocation({ amountCents: 500, currency: 'EUR', settlementRate: 2, baseSettledCents: 1_000 })];
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-31', 'USD', allocations, []), 1_000);
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-14', 'USD', allocations, []), 2_000);
  });

  test('a legacy remainder without dated rows remains the fallback', () => {
    assert.equal(openAgingCreditsCents([credit({ remainingCents: 5_000 })], 'ar', '2026-03-14', 'USD', [], []), 5_000);
  });

  test('a missing stored remainder still honors dated applications', () => {
    const books = [credit({ remainingCents: undefined })];
    const allocations = [allocation()];
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-31', 'USD', allocations, []), 1_500);
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-14', 'USD', allocations, []), 10_000);
  });

  test('an issuance entry dates a legacy credit that has no document date', () => {
    const books = [credit({ date: '', remainingCents: 10_000 })];
    const transactions = [row({
      id: 'issue', date: '2026-03-20', status: 'completed',
      metadata: { type: 'credit-note-issuance', creditNoteId: 'cn' }, lines: [],
    })];
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-19', 'USD', [], transactions), 0);
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-20', 'USD', [], transactions), 10_000);
  });

  test('KWD uses its own minor units and the actual application rounding', () => {
    const books = [credit({ currency: 'KWD', exchangeRate: 3.25, amountCents: 1_000, remainingCents: 250 })];
    const allocations = [allocation({ amountCents: 750, currency: 'KWD', settlementRate: 3.25, baseSettledCents: 244 })];
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-31', 'USD', allocations, []), 81);
    assert.equal(openAgingCreditsCents(books, 'ar', '2026-03-14', 'USD', allocations, []), 325);
  });
});
