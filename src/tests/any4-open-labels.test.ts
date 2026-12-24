/**
 * #1319 ANY-11: what each label still has open on a document. Goods sent back at a standard cost put lines on Inventory and
 * on the price difference too; only the lines on what suppliers are owed say whose the credit is. By hand: a bill of
 * 200.00 for each shop, a credit of 200.00 that took 100.00 off each, so the next 200.00 is 100.00 and 100.00.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { documentOpen, takeFrom } from '../server/services/openAmounts';
import { MemoryDb } from './helpers/commandTestUtils';

const ws = 'w-open', N = { location: 'North' }, S = { location: 'South' };
const line = (accountId: string, amountCents: number, dimensions: Record<string, string>) => ({ accountId, amountCents, dimensions });
const bill = { workspaceId: ws, amountCents: 400_00, amountPaidCents: 200_00, splits: [{ amountCents: 200_00, dimensions: N }, { amountCents: 200_00, dimensions: S }] };

test('a credit takes from the labels it has on what suppliers are owed, not from its other lines', async () => {
  const db = new MemoryDb();
  await db.collection('chartAccounts').doc('ap').set({ workspaceId: ws, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' });
  await db.collection('chartAccounts').doc('stock').set({ workspaceId: ws, name: 'Inventory', type: 'asset', category: 'Inventory', code: '1300' });
  await db.collection('chartAccounts').doc('price').set({ workspaceId: ws, name: 'Purchase Price Variance', type: 'expense', category: 'Expense', code: '5100' });
  await db.collection('transactions').doc('issued').set({
    workspaceId: ws, date: '2026-11-04', status: 'completed', metadata: { type: 'vendor-credit-issuance', vendorCreditId: 'vc' },
    lines: [line('ap', 100_00, N), line('ap', 100_00, S), line('stock', -150_00, N), line('stock', -50_00, S), line('price', 50_00, N), line('price', -50_00, S)],
  });
  await db.collection('paymentAllocations').doc('row').set({ workspaceId: ws, documentId: 'b', documentType: 'bill', kind: 'credit', sourceId: 'vc', date: '2026-11-05', amountCents: 200_00, transactionId: null });
  const chart = (await db.collection('chartAccounts').where('workspaceId', '==', ws).get()).docs.map(d => ({ ...d.data(), id: d.id }));
  const open = await db.runTransaction(tx => documentOpen(db as never, tx, { workspaceId: ws, type: 'bill', id: 'b', document: bill, books: 'EUR', chart: chart as never, ledgerReady: true }));
  assert.deepEqual(takeFrom(open, 200_00), [{ cents: 100_00, base: 100_00, dimensions: N }, { cents: 100_00, base: 100_00, dimensions: S }]);
});
