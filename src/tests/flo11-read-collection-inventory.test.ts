import test from 'node:test';
import assert from 'node:assert/strict';
import { READ_COLLECTIONS } from '../server/services/sandboxTools';
import { recordLinksFromTool } from '../lib/assistantRecordLinks';
import { RECORD_TABS } from '../lib/recordLinks';

// New readable collections must get an explicit navigation and privacy decision, not an accidental
// generic link. Internal relations and configuration need their own destination/identity contract.
const destinations = {
  bills: 'bill', budgets: 'budget', chartAccounts: 'account', creditNotes: 'creditNote', customers: 'customer',
  deals: 'deal', documents: 'document', estimates: 'estimate', fixedAssets: 'asset', inventory: 'item', invoices: 'invoice',
  journalEntries: 'journalEntry', leads: 'lead', loans: 'loan', payments: 'payment', periods: 'period', projects: 'project',
  purchaseOrders: 'purchaseOrder', reconciliations: 'reconciliation', recurring: 'recurring', stockMoves: 'stockMove',
  taxRates: 'taxRate', transactions: 'transaction', vendorCredits: 'vendorCredit', vendors: 'vendor',
} as const;
const deferred = ['dimensionNodes', 'employees', 'numberingSeries', 'paymentAllocations'] as const;

test('every assistant read collection has a deliberate FLO-11 destination or documented deferral', () => {
  assert.deepEqual([...READ_COLLECTIONS].sort(), [...Object.keys(destinations), ...deferred].sort());
  for (const [collection, type] of Object.entries(destinations)) {
    const links = recordLinksFromTool('get_record', { collection, record: { id: 'id1', name: 'Example' } });
    assert.equal(links.length, 1, collection);
    assert.equal(links[0].type, type, collection);
    assert.ok(Object.hasOwn(RECORD_TABS, type), collection);
  }
  for (const collection of deferred) {
    assert.deepEqual(recordLinksFromTool('get_record', { collection, record: { id: 'id1', name: 'Example' } }), []);
  }
});
