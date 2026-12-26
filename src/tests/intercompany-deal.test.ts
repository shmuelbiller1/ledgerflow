/** The two halves of an entry between companies, and what a corrected half carries on. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carriedLink, clearingLine, halfId, otherHalfId } from '../areas/reports/domain/intercompanyDeal';
import { buildSelfProvingEliminations } from '../lib/selfBalancingDimensions';
import type { Transaction } from '../types';

const accounts: Record<string, { name: string; role?: string }> = { owed: { name: 'Owed to Alder', role: 'intercompany' }, costs: { name: 'Intercompany costs' }, bank: { name: 'Bank' } };
const accountOf = (id: string) => accounts[id];
const half = { id: 'b1', date: '2026-04-01', status: 'completed', type: 'actual', currency: 'EUR', totalAmountCents: 500, metadata: { isIntercompany: true, sourceWorkspaceId: 'alder', sourceTxId: 'a1' },
  lines: [{ accountId: 'costs', accountName: 'Intercompany costs', amountCents: 500 }, { accountId: 'owed', accountName: 'Owed to Alder', amountCents: -500, description: 'Due To Alder' }] } as unknown as Transaction;

test('a correction stands for the half it corrects, however often it is corrected', () => {
  const lines = [{ accountId: 'costs' }, { accountId: 'owed' }];
  const once = { ...half, id: 'b2', metadata: carriedLink(half, lines, accountOf) } as Transaction;
  const twice = { ...half, id: 'b3', metadata: carriedLink(once, lines, accountOf) } as Transaction;
  for (const correction of [once, twice]) {
    assert.equal(halfId(correction), 'b1');
    assert.equal(otherHalfId(correction), 'a1');
  }
});

test('a correction that holds nothing with the other company is no half any more, and neither is one of an ordinary entry', () => {
  assert.deepEqual(carriedLink(half, [{ accountId: 'bank' }], accountOf), {});
  assert.deepEqual(carriedLink({ ...half, metadata: {} } as Transaction, [{ accountId: 'owed' }], accountOf), {});
});

test('what is owed is read from its own line, also when the cost account has "intercompany" in its name', () => {
  assert.equal(clearingLine(half)?.accountId, 'owed');
  const renamed = { ...half, metadata: carriedLink(half, [{ accountId: 'costs' }, { accountId: 'owed' }], accountOf), lines: half.lines!.map(l => ({ ...l, description: undefined })) } as unknown as Transaction;
  assert.equal(clearingLine(renamed)?.accountId, 'owed');
});

test('a half alone is counted in the currency of the whole check, or not added up when its rate is missing', () => {
  const books = [{ workspaceId: 'birch', currency: 'EUR', transactions: [half] }];
  const at = (exchangeRates?: Record<string, number>) => buildSelfProvingEliminations(books, '2026-12-31', { reportingCurrency: 'JPY', exchangeRates });
  // 5.00 euros at 160 yen
  assert.deepEqual([at({ EUR: 160 }).totalDiscrepancyCents, at({ EUR: 160 }).discrepancyCount], [800, 1]);
  assert.deepEqual([at().totalDiscrepancyCents, at().untranslatedCount, at().selfProving], [0, 1, false]);
});
