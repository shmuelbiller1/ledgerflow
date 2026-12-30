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

test('changing the total or deposit of a paid or partially paid invoice or bill is refused while non-total edits stay allowed (USD & JPY)', async () => {
  for (const [ws, currency, total, partial, higher] of [
    ['ws-usd', 'USD', 10_000, 6_000, 15_000],
    ['ws-jpy', 'JPY', 10_000, 6_000, 15_000],
  ] as const) {
    const db = new MemoryDb();
    seedWorkspace(db, ws, { currency });
    db.seed(`chartAccounts/${ws}_ar`, { id: `${ws}_ar`, workspaceId: ws, code: '1100', name: 'Accounts Receivable', type: 'asset', category: 'Receivables', isActive: true });
    db.seed(`chartAccounts/${ws}_ap`, { id: `${ws}_ap`, workspaceId: ws, code: '2000', name: 'Accounts Payable', type: 'liability', category: 'Payables', isActive: true });
    db.seed(`chartAccounts/${ws}_rev`, { id: `${ws}_rev`, workspaceId: ws, code: '4000', name: 'Sales Revenue', type: 'income', category: 'Revenue', isActive: true });
    db.seed(`chartAccounts/${ws}_exp`, { id: `${ws}_exp`, workspaceId: ws, code: '6000', name: 'Operating Expense', type: 'expense', category: 'Expense', isActive: true });
    db.seed(`chartAccounts/${ws}_cash`, { id: `${ws}_cash`, workspaceId: ws, code: '1000', name: 'Cash', type: 'asset', category: 'Cash', isActive: true });

    const user = { uid: owner.uid, email: owner.email };
    db.seed('invoices/inv-paid', {
      id: 'inv-paid', workspaceId: ws, number: 'INV-P1', customerId: 'c1', customerName: 'Acme',
      status: 'paid', amountCents: total, amountPaidCents: total, settledByRecordsCents: total,
      currency, date: '2026-10-01', items: [],
    });
    db.seed('invoices/inv-part', {
      id: 'inv-part', workspaceId: ws, number: 'INV-P2', customerId: 'c1', customerName: 'Acme',
      status: 'partially_paid', amountCents: total, amountPaidCents: partial, settledByRecordsCents: partial,
      currency, date: '2026-10-01', items: [],
    });
    db.seed('bills/bill-paid', {
      id: 'bill-paid', workspaceId: ws, number: 'B-P1', vendorId: 'v1', vendorName: 'Paper Co',
      status: 'paid', amountCents: total, amountPaidCents: total, settledByRecordsCents: total,
      currency, date: '2026-10-01', splits: [],
    });
    db.seed('bills/bill-part', {
      id: 'bill-part', workspaceId: ws, number: 'B-P2', vendorId: 'v1', vendorName: 'Paper Co',
      status: 'partially_paid', amountCents: total, amountPaidCents: partial, settledByRecordsCents: partial,
      currency, date: '2026-10-01', splits: [],
    });
    db.seed('invoices/inv-legacy-paid', {
      id: 'inv-legacy-paid', workspaceId: ws, number: 'INV-LP', customerId: 'c1', customerName: 'Acme',
      status: 'paid', amountCents: total, currency, date: '2026-10-01', items: [],
    });

    // Raising total on paid invoice/bill (would leave status='paid' despite unpaid balance)
    await assert.rejects(
      prepareDocumentPost(db as unknown as Firestore, user, { collection: 'invoices', docId: 'inv-paid', workspaceId: ws, action: 'update', data: { amountCents: higher } }),
      refused, `${currency} paid invoice total increase must be refused`,
    );
    await assert.rejects(
      prepareDocumentPost(db as unknown as Firestore, user, { collection: 'bills', docId: 'bill-paid', workspaceId: ws, action: 'update', data: { amountCents: higher } }),
      refused, `${currency} paid bill total increase must be refused`,
    );
    // Lowering total on partially paid invoice/bill down to settled amount (would leave status='partially_paid' despite 0 due)
    await assert.rejects(
      prepareDocumentPost(db as unknown as Firestore, user, { collection: 'invoices', docId: 'inv-part', workspaceId: ws, action: 'update', data: { amountCents: partial } }),
      refused, `${currency} partially paid invoice total decrease to settled must be refused`,
    );
    await assert.rejects(
      prepareDocumentPost(db as unknown as Firestore, user, { collection: 'bills', docId: 'bill-part', workspaceId: ws, action: 'update', data: { amountCents: partial } }),
      refused, `${currency} partially paid bill total decrease to settled must be refused`,
    );
    // Raising total on partially paid invoice/bill and changing deposit or legacy paid total
    await assert.rejects(
      prepareDocumentPost(db as unknown as Firestore, user, { collection: 'invoices', docId: 'inv-part', workspaceId: ws, action: 'update', data: { amountCents: higher } }),
      refused, `${currency} partially paid invoice total increase must be refused`,
    );
    await assert.rejects(
      prepareDocumentPost(db as unknown as Firestore, user, { collection: 'invoices', docId: 'inv-part', workspaceId: ws, action: 'update', data: { depositCents: 1_000 } }),
      refused, `${currency} partially paid invoice deposit change must be refused`,
    );
    await assert.rejects(
      prepareDocumentPost(db as unknown as Firestore, user, { collection: 'invoices', docId: 'inv-legacy-paid', workspaceId: ws, action: 'update', data: { amountCents: higher } }),
      refused, `${currency} legacy paid invoice total change must be refused`,
    );

    // Non-total edits (even when echoing the unchanged amountCents) remain allowed
    const noteEdit = await prepareDocumentPost(db as unknown as Firestore, user, {
      collection: 'invoices', docId: 'inv-paid', workspaceId: ws, action: 'update',
      data: { amountCents: total, notes: 'Archived receipt' },
    });
    assert.equal(noteEdit.document.status, 'paid');
    assert.equal(noteEdit.document.notes, 'Archived receipt');
  }
});

test('a written-off invoice total cannot be edited below what payments and the write-off already cleared', async () => {
  // 10,000 total: 3,000 paid by records and 7,000 written off. Editing the total to 5,000 would
  // repost a negative receivable, because 10,000 has already cleared it.
  for (const [label, stored] of [
    ['separate write-off', { amountPaidCents: 3_000, settledByRecordsCents: 3_000, settledByRecordsBaseCents: 3_000, writtenOffCents: 7_000, paidExcludesWriteOff: true }],
    ['legacy folded write-off', { amountPaidCents: 10_000, settledByRecordsCents: 10_000, settledByRecordsBaseCents: 10_000, writtenOffCents: 7_000 }],
  ] as const) {
    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, { currency: 'USD' });
    const user = { uid: owner.uid, email: owner.email };
    db.seed('invoices/inv-written-off', {
      id: 'inv-written-off', workspaceId, status: 'paid', amountCents: 10_000, currency: 'USD', date: '2026-10-01', items: [], ...stored,
    });
    await assert.rejects(
      prepareDocumentPost(db as unknown as Firestore, user, { collection: 'invoices', docId: 'inv-written-off', workspaceId, action: 'update', data: { amountCents: 5_000 } }),
      (error: unknown) => error instanceof BulkRefusal && error.status === 409 && /less than/.test(error.message),
      `${label}: total below paid + written off is refused`,
    );
    assert.equal(db.read('invoices/inv-written-off')?.amountCents, 10_000, `${label}: the stored total is unchanged`);
  }
});
