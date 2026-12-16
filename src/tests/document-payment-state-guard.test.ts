import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from '../server/db/firestore';
import { BulkRefusal } from '../server/services/ledgerBulkCommit';
import { prepareDocumentPost } from '../server/services/documentPostService';
import { MemoryDb, owner, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

const refused = (error: unknown) => error instanceof BulkRefusal && error.status === 409;

test('document posting cannot set a payment-derived status or manufacture payment on create/update', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { currency: 'USD' });
  const user = { uid: owner.uid, email: owner.email };
  const sentInvoice = {
    id: 'inv-sent', workspaceId, status: 'sent', amountCents: 25_000, amountPaidCents: 0,
    currency: 'USD', date: '2026-10-01', items: [],
  };
  db.seed('invoices/inv-sent', sentInvoice);
  const sentBill = {
    id: 'bill-sent', workspaceId, status: 'pending', amountCents: 18_000, amountPaidCents: 0,
    currency: 'USD', date: '2026-10-01', items: [],
  };
  db.seed('bills/bill-sent', sentBill);

  for (const [collection, docId, data] of [
    ['invoices', 'inv-new', { status: 'paid', amountCents: 12_000, amountPaidCents: 12_000 }],
    ['bills', 'bill-new', { status: 'partially_paid', amountCents: 8_000, amountPaidCents: 1_000 }],
    ['invoices', 'inv-sent', { status: 'paid', amountPaidCents: 25_000 }],
    ['bills', 'bill-sent', { status: 'partially_paid', amountPaidCents: 1_000 }],
  ] as const) {
    await assert.rejects(
      prepareDocumentPost(db as unknown as Firestore, user, { collection, docId, workspaceId, action: collection === 'invoices' && docId === 'inv-sent' || collection === 'bills' && docId === 'bill-sent' ? 'update' : 'create', data }),
      refused,
      `${collection}/${docId} must remain unchanged until a payment operation records the settlement`,
    );
  }
  assert.equal(db.read('invoices/inv-new'), undefined);
  assert.equal(db.read('bills/bill-new'), undefined);
  assert.equal(db.read('invoices/inv-sent')?.status, 'sent');
  assert.equal(db.read('invoices/inv-sent')?.amountPaidCents, 0);
  assert.equal(db.read('bills/bill-sent')?.status, 'pending');
  assert.equal(db.read('bills/bill-sent')?.amountPaidCents, 0);
  assert.equal(db.entries('transactions').length, 0, 'refused saves post no ledger entries');
});
