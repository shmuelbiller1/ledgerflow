import test from 'node:test';
import assert from 'node:assert/strict';
import { endGuestDatabase, guestRows, initializeGuestDatabase, startGuestDatabase } from '../lib/db/guestDatabase';
import { buildGuestSampleBook, loadGuestSampleBook } from '../areas/reports/domain/personalPages/guestSampleBooks';
import { fiveShopsBooks } from './helpers/fiveShops';
import { runGuestReport } from '../areas/reports/ui/guestReport';

function openGuest(): void {
  startGuestDatabase();
  initializeGuestDatabase({ workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } }, chartAccounts: {}, transactions: {}, dimensionNodes: {}, payments: {}, paymentAllocations: {} });
}

test('guest sample books: simple, five shops, complex and empty have the promised shape', () => {
  openGuest();
  try {
    assert.equal(buildGuestSampleBook('simple').tables.transactions?.length, 4);
    const five = loadGuestSampleBook('five-shops');
    assert.equal(five.tables.transactions?.length, fiveShopsBooks('USD').transactions.length);
    assert.equal(five.dimensions[0].id, 'location');
    assert.equal(five.dimensions[0].name, 'Location');
    assert.equal(guestRows('dimensionNodes').length, 5);
    const complex = loadGuestSampleBook('complex');
    assert.ok(complex.tables.transactions!.length >= 5000, 'complex has at least 5,000 entries');
    const txs = guestRows('transactions').map(row => row.data) as Array<Record<string, unknown>>;
    assert.ok(txs.some(tx => tx.currency === 'EUR') && txs.some(tx => tx.currency === 'USD'), 'two currencies');
    assert.ok(txs.some(tx => Array.isArray(tx.lines) && (tx.lines as Array<Record<string, unknown>>).some(line => Array.isArray(line.splitAllocations))), 'split entries');
    assert.ok(txs.some(tx => String(tx.date).startsWith('2025-')) && txs.some(tx => String(tx.date).startsWith('2026-')), 'two years');
    assert.ok(guestRows('bills').some(row => row.data.status === 'unpaid'));
    assert.ok(guestRows('invoices').some(row => row.data.status === 'partially_paid'));
    loadGuestSampleBook('empty');
    assert.equal(guestRows('transactions').length, 0);
    assert.equal(guestRows('chartAccounts').length, 0);
  } finally {
    endGuestDatabase();
  }
});

test('guest My pages reports run locally from the sample books, with labels and cash entries', async () => {
  openGuest();
  try {
    loadGuestSampleBook('five-shops');
    const pl = await runGuestReport('/api/v1/reports/registry/profit-and-loss?workspaceId=guest&startDate=2026-01-01&endDate=2026-12-31&labels=location%3Dalder');
    const income = pl.rows.find(row => row.id === 'acc:shop-income');
    assert.equal(income?.cells.amountCents, 2_310_000, 'Alder Shop sales income: 11 months of 210,000');
    const gl = await runGuestReport('/api/v1/reports/registry/general-ledger?workspaceId=guest&startDate=2026-04-01&endDate=2026-12-31&accountId=shop-electricity&basis=cash');
    const account = gl.rows.find(row => row.id === 'gl:account:shop-electricity');
    assert.ok(Number(account?.cells.runningBalanceCents) > 0, 'cash entries include entries before the period in the running balance');
    assert.equal(gl.scope.basis, 'cash');
  } finally {
    endGuestDatabase();
  }
});
