/**
 * QT1 (#1337, PR-017): the browser's pre-save hint counts the same figure the server's API quota meters —
 * this UTC month's journal entries — instead of every row ever loaded, which refused the very first entry
 * on a dense book.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { countMonthJournals } from './monthJournals';
import type { Transaction } from '../types';

const now = new Date('2026-12-11T09:00:00.000Z');
const manual = { entryClass: 'manual' };
const tx = (fields: Partial<Transaction>): Transaction => ({
  id: 'x', uid: 'u', workspaceId: 'ws', date: '2026-12-01', description: '', status: 'completed', type: 'actual',
  totalAmountCents: 100, currency: 'USD', exchangeRate: 1, lines: [{ accountId: 'a', amountCents: 100 }, { accountId: 'b', amountCents: -100 }],
  ...fields,
});

test('QT1: only this UTC month\'s posted journal entries are counted', () => {
  const rows = [
    tx({ id: 'this-1', createdAt: '2026-12-10T23:59:59.000Z', metadata: manual }),
    tx({ id: 'this-2', createdAt: '2026-12-01T00:00:00.000Z', metadata: manual }),
    tx({ id: 'last-month', createdAt: '2026-11-30T23:59:59.000Z', metadata: manual }),
    tx({ id: 'next-month', createdAt: '2027-01-01T00:00:00.000Z', metadata: manual }),
    tx({ id: 'draft', createdAt: '2026-12-05T00:00:00.000Z', status: 'draft', metadata: manual }),
    tx({ id: 'void', createdAt: '2026-12-05T00:00:00.000Z', status: 'void', metadata: manual }),
    tx({ id: 'forecast', createdAt: '2026-12-05T00:00:00.000Z', type: 'forecast', metadata: manual }),
    tx({ id: 'no-created', createdAt: undefined, metadata: manual }),
    // document postings and automated runs are ledger rows too, but the quota does not meter them
    tx({ id: 'invoice-posting', createdAt: '2026-12-06T00:00:00.000Z', metadata: { type: 'invoice-accrual', invoiceId: 'inv-1' } }),
    tx({ id: 'payment-posting', createdAt: '2026-12-06T00:00:00.000Z', metadata: { type: 'payment-posting', paymentId: 'pay-1' } }),
    tx({ id: 'payroll', createdAt: '2026-12-06T00:00:00.000Z', metadata: { type: 'payroll-import' } }),
    tx({ id: 'unmarked', createdAt: '2026-12-06T00:00:00.000Z' }),
  ];
  assert.equal(countMonthJournals(rows, now), 2);
  assert.equal(countMonthJournals([], now), 0);
});

test('QT1: a month boundary is the UTC month, not the viewer\'s local one', () => {
  // 23:30 on 31 December in New York is 04:30 on 1 January in UTC: the new month starts here
  const januaryInUtc = new Date('2027-01-01T04:30:00.000Z');
  const rows = [tx({ createdAt: '2026-12-31T23:45:00.000Z', metadata: manual }), tx({ createdAt: '2027-01-01T04:00:00.000Z', metadata: manual })];
  assert.equal(countMonthJournals(rows, januaryInUtc), 1);
});
