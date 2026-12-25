/**
 * Verified regression suite for the remaining, uncontested accounting, delivery,
 * SQL projection, and reliability bugs from Issue #1671 (reconciled against
 * AI #1's review comments and origin/main 92162c6, with zero overlap with
 * merged PRs #1677/#1679/#1687/#1695 or open PRs #1704/#1703/#1691).
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from '../server/db/firestore';
import { MemoryDb, owner, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

process.env.SYSTEM_SALT ||= 'test-ledgerflow-salt-32b-deterministic';
import { createPaymentAtomic } from '../server/services/paymentService';
import { voidPayment } from '../server/services/paymentVoidService';
import { handlePayoutRun } from '../server/routes/paymentRoutes';
import type { Stripe } from '../server/services/stripeService';
import { postBillLedger } from '../services/ledgerPost/billPosting';
import { removedItemCard } from '../server/services/itemCards';
import { DeliveryError, deliverOrderInTransaction, returnDeliveredInTransaction, setGoodsLeaveWithInTransaction, type DeliveryAccounts } from '../server/services/deliveryService';
import {
  PUBLIC_FREE_INVOICE_COLLECTION,
  buildPublicFreeInvoiceRecord,
  sendPublicFreeInvoiceEmail,
} from '../server/services/freeInvoiceService';
import { setMailTransportForTests, type MailMessage } from '../server/services/mailer';
import type { Bill, ChartAccount } from '../types';

describe('BUG-03: voiding a payment preserves pending / unpaid document status', () => {
  function seedVoidFixture() {
    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, { currency: 'USD', timezone: 'UTC' });
    db.seed(`chartAccounts/${workspaceId}_bank`, { id: `${workspaceId}_bank`, workspaceId, name: 'Bank', type: 'asset', category: 'Cash' });
    db.seed(`chartAccounts/${workspaceId}_ap`, { id: `${workspaceId}_ap`, workspaceId, name: 'Accounts Payable', type: 'liability', category: 'Payables' });
    db.seed(`chartAccounts/${workspaceId}_ar`, { id: `${workspaceId}_ar`, workspaceId, name: 'Accounts Receivable', type: 'asset', category: 'Receivables' });
    db.seed(`chartAccounts/${workspaceId}_equity`, { id: `${workspaceId}_equity`, workspaceId, name: 'Opening Equity', type: 'equity', category: 'Equity' });
    return db;
  }

  test('voiding payment on a pending bill (under approval limit) restores pending, not approved', async () => {
    const db = seedVoidFixture();
    db.seed('bills/bill-pend', {
      id: 'bill-pend', workspaceId, vendorId: 'v1', vendorName: 'Vendor', number: 'B-1',
      amountCents: 4250, amountPaidCents: 4250, settledByRecordsCents: 4250,
      status: 'paid', date: '2026-11-01', dueDate: '2099-12-31', currency: 'USD',
      metadata: { prePaymentStatus: 'pending' },
    });
    db.seed('payments/pay-1', {
      id: 'pay-1', workspaceId, uid: owner.uid, direction: 'made', status: 'posted',
      date: '2026-11-02', paymentDate: '2026-11-02', amountCents: 4250, currency: 'USD',
      allocations: [{ documentId: 'bill-pend', documentType: 'bill', amountCents: 4250 }],
    });
    db.seed('transactions/tx-pay1', {
      id: 'tx-pay1', workspaceId, uid: owner.uid, date: '2026-11-02', status: 'completed',
      type: 'actual', currency: 'USD', totalAmountCents: 4250,
      metadata: { paymentId: 'pay-1', type: 'payment-posting' },
      lines: [
        { accountId: `${workspaceId}_ap`, amountCents: 4250 },
        { accountId: `${workspaceId}_bank`, amountCents: -4250 },
      ],
    });
    await voidPayment(db as unknown as Firestore, { workspaceId, uid: owner.uid, paymentId: 'pay-1', date: '2026-11-03' });
    const bill = db.read('bills/bill-pend')!;
    assert.equal(bill.amountPaidCents, 0);
    assert.equal(bill.status, 'pending', 'a bill that was pending before payment must not be promoted to approved on void');
  });

  test('voiding payment on an unpaid bill (statusBeforeSettlement=unpaid) restores unpaid, not approved', async () => {
    const db = seedVoidFixture();
    db.seed('bills/bill-unpaid', {
      id: 'bill-unpaid', workspaceId, vendorId: 'v1', vendorName: 'Vendor', number: 'B-2',
      amountCents: 5000, amountPaidCents: 5000, settledByRecordsCents: 5000,
      status: 'paid', date: '2026-11-01', dueDate: '2099-12-31', currency: 'USD',
      statusBeforeSettlement: 'unpaid',
    });
    db.seed('payments/pay-2', {
      id: 'pay-2', workspaceId, uid: owner.uid, direction: 'made', status: 'posted',
      date: '2026-11-02', paymentDate: '2026-11-02', amountCents: 5000, currency: 'USD',
      allocations: [{ documentId: 'bill-unpaid', documentType: 'bill', amountCents: 5000 }],
    });
    db.seed('transactions/tx-pay2', {
      id: 'tx-pay2', workspaceId, uid: owner.uid, date: '2026-11-02', status: 'completed',
      type: 'actual', currency: 'USD', totalAmountCents: 5000,
      metadata: { paymentId: 'pay-2', type: 'payment-posting' },
      lines: [
        { accountId: `${workspaceId}_ap`, amountCents: 5000 },
        { accountId: `${workspaceId}_bank`, amountCents: -5000 },
      ],
    });
    await voidPayment(db as unknown as Firestore, { workspaceId, uid: owner.uid, paymentId: 'pay-2', date: '2026-11-03' });
    const bill = db.read('bills/bill-unpaid')!;
    assert.equal(bill.amountPaidCents, 0);
    assert.equal(bill.status, 'unpaid', 'a bill that was unpaid before payment must not be promoted to approved on void');
  });

  test('voiding payment when document status is currently pending or unpaid preserves that status', async () => {
    const db = seedVoidFixture();
    db.seed('bills/bill-direct', {
      id: 'bill-direct', workspaceId, vendorId: 'v1', vendorName: 'Vendor', number: 'B-3',
      amountCents: 4000, amountPaidCents: 4000, settledByRecordsCents: 4000,
      status: 'unpaid', date: '2026-11-01', dueDate: '2099-12-31', currency: 'USD',
    });
    db.seed('payments/pay-3', {
      id: 'pay-3', workspaceId, uid: owner.uid, direction: 'made', status: 'posted',
      date: '2026-11-02', paymentDate: '2026-11-02', amountCents: 4000, currency: 'USD',
      allocations: [{ documentId: 'bill-direct', documentType: 'bill', amountCents: 4000 }],
    });
    db.seed('transactions/tx-pay3', {
      id: 'tx-pay3', workspaceId, uid: owner.uid, date: '2026-11-02', status: 'completed',
      type: 'actual', currency: 'USD', totalAmountCents: 4000,
      metadata: { paymentId: 'pay-3', type: 'payment-posting' },
      lines: [
        { accountId: `${workspaceId}_ap`, amountCents: 4000 },
        { accountId: `${workspaceId}_bank`, amountCents: -4000 },
      ],
    });
    const res = await voidPayment(db as unknown as Firestore, { workspaceId, uid: owner.uid, paymentId: 'pay-3', date: '2026-11-03' });
    assert.equal(res.documents[0].status, 'unpaid');
    assert.equal(db.read('bills/bill-direct')!.status, 'unpaid');
  });

  test('round-trip: paying an unpaid bill or under-limit pending bill and then voiding restores unpaid / pending', async () => {
    const db = seedVoidFixture();
    db.seed('vendors/v1', { id: 'v1', workspaceId, name: 'Supplier One' });
    db.seed('bills/bill-pending-rt', {
      id: 'bill-pending-rt', workspaceId, uid: owner.uid, vendorId: 'v1', vendorName: 'Supplier One',
      number: 'BILL-RT-1', date: '2026-11-01', dueDate: '2026-12-01', status: 'pending',
      currency: 'USD', exchangeRate: 1, amountCents: 10000, amountPaidCents: 0, apAccountId: `${workspaceId}_ap`,
    });
    const pay = await createPaymentAtomic(db as unknown as Firestore, {
      workspaceId, uid: owner.uid, paymentDate: '2026-11-05', amountCents: 10000,
      cashAccountId: `${workspaceId}_bank`, vendorId: 'v1', entityName: 'Supplier One',
      allocations: [{ documentId: 'bill-pending-rt', documentType: 'bill', amountCents: 10000 }],
    });
    assert.equal(db.read('bills/bill-pending-rt')!.status, 'paid');
    await voidPayment(db as unknown as Firestore, {
      workspaceId, uid: owner.uid, paymentId: pay.paymentId, date: '2026-11-06', reason: 'reversed',
    });
    assert.equal(db.read('bills/bill-pending-rt')!.amountPaidCents, 0);
    assert.equal(db.read('bills/bill-pending-rt')!.status, 'pending', 'voiding must restore the pre-settlement pending status');

    db.seed('bills/bill-unpaid-rt', {
      id: 'bill-unpaid-rt', workspaceId, uid: owner.uid, vendorId: 'v1', vendorName: 'Supplier One',
      number: 'BILL-RT-2', date: '2026-11-01', dueDate: '2026-12-01', status: 'unpaid',
      currency: 'USD', exchangeRate: 1, amountCents: 7500, amountPaidCents: 0, apAccountId: `${workspaceId}_ap`,
    });
    const pay2 = await createPaymentAtomic(db as unknown as Firestore, {
      workspaceId, uid: owner.uid, paymentDate: '2026-11-05', amountCents: 7500,
      cashAccountId: `${workspaceId}_bank`, vendorId: 'v1', entityName: 'Supplier One',
      allocations: [{ documentId: 'bill-unpaid-rt', documentType: 'bill', amountCents: 7500 }],
    });
    assert.equal(db.read('bills/bill-unpaid-rt')!.status, 'paid');
    await voidPayment(db as unknown as Firestore, {
      workspaceId, uid: owner.uid, paymentId: pay2.paymentId, date: '2026-11-06', reason: 'reversed',
    });
    assert.equal(db.read('bills/bill-unpaid-rt')!.amountPaidCents, 0);
    assert.equal(db.read('bills/bill-unpaid-rt')!.status, 'unpaid', 'voiding must restore the pre-settlement unpaid status');
  });
});

describe('BUG-04: payoutRun replay fallback converts foreign-currency amounts to base currency', () => {
  test('replayed foreign-currency payout without ledgerTransaction converts native cents into USD base cents', async () => {
    const db = new MemoryDb();
    const wsId = 'ws_payout_fx';
    const cashId = `${wsId}_cash`;
    const apId = `${wsId}_ap`;
    const vendorId = `${wsId}_vendor`;
    db.seed(`workspaces/${wsId}`, {
      id: wsId, name: 'USD Books', uid: owner.uid, members: [owner.uid], roles: { [owner.uid]: 'owner' },
      currency: 'USD', plan: 'pro', bypassBilling: true, createdAt: '2026-11-15T10:00:00.000Z',
    });
    db.seed(`chartAccounts/${cashId}`, { id: cashId, workspaceId: wsId, name: 'Bank', type: 'asset', category: 'Cash', code: '1010', status: 'active' });
    db.seed(`chartAccounts/${apId}`, { id: apId, workspaceId: wsId, name: 'AP', type: 'liability', category: 'Payables', code: '2010', status: 'active' });
    db.seed(`vendors/${vendorId}`, { id: vendorId, workspaceId: wsId, name: 'JP Vendor', stripeConnectAccountId: 'acct_jp_1' });
    // Seed an already-committed JPY payment (185,000 JPY at 0.0068 -> 125,800 USD cents) WITHOUT its ledgerTransaction in the replay payload
    const operationId = 'op_jp_replay_1';
    const paymentId = 'pay_jp_1';
    db.seed(`payments/${paymentId}`, {
      id: paymentId, workspaceId: wsId, uid: owner.uid, direction: 'made', status: 'posted',
      referenceNumber: 'tr_already_done', amountCents: 185000, currency: 'JPY', exchangeRate: 0.0068,
      vendorId, date: '2026-11-15',
      payoutTransfer: { destination: 'acct_jp_1' },
    });
    const allocations = [{ documentId: 'b_jp', documentType: 'bill' as const, amountCents: 185000 }];
    const { deriveScopedOperationKey } = await import('../server/utils/idempotency');
    const { paymentRequestHash } = await import('../server/services/paymentService');
    const fp = {
      workspaceId: wsId, uid: owner.uid, vendorId, amountCents: 185000,
      paymentDate: '2026-11-15', cashAccountId: cashId, allocations,
    };
    const key = deriveScopedOperationKey(wsId, 'PAYMENT_CREATE', operationId);
    db.seed(`idempotencyKeys/${key}`, {
      id: key,
      actor: owner.uid,
      workspaceId: wsId,
      operationType: 'PAYMENT_CREATE',
      payloadHash: paymentRequestHash(fp),
      status: 'success',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      result: { paymentId, status: 'posted' },
    });

    const stripe = { transfers: { async create() { return { id: 'tr_never' }; } } } as unknown as Stripe;
    let statusCode = 200;
    let jsonBody: Record<string, unknown> = {};
    const req = {
      body: {
        workspaceId: wsId,
        cashAccountId: cashId,
        paymentDate: '2026-11-15',
        payouts: [{ vendorId, vendorName: 'JP Vendor', amountCents: 185000, operationId, allocations }],
      },
      user: { uid: owner.uid, email: owner.email, admin: true },
    };
    const res = {
      status(code: number) { statusCode = code; return this; },
      json(payload: Record<string, unknown>) { jsonBody = payload; return this; },
    };
    (db as unknown as { tablesExist: (...names: string[]) => Promise<boolean> }).tablesExist = async () => false;
    await handlePayoutRun(req as never, res as never, { db: db as unknown as Firestore, stripe });
    assert.equal(statusCode, 200, JSON.stringify(jsonBody));
    assert.equal((jsonBody.completed as unknown[])?.length, 1, JSON.stringify(jsonBody));
    // 185,000 JPY * 0.0068 * 10^(2-0) = 125,800 USD cents — NOT raw 185,000!
    assert.equal(jsonBody.totalDisbursedCents, 125800);
  });
});

describe('BUG-05 (reverse-charge tax lines): reverse-charge bill tax lines carry enforced dimensions', () => {
  test('postBillLedger propagates bill line dimensions onto reverse-charge tax lines when strict labels are enforced', async () => {
    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, {
      currency: 'USD',
      defaultAccountMappings: { ap: `${workspaceId}_ap`, cash: `${workspaceId}_cash`, tax: `${workspaceId}_tax` },
      dimensions: [
        { id: 'world', name: 'Company', isWorld: true },
        { id: 'project', name: 'Project', required: true },
      ],
    });
    db.seed(`chartAccounts/${workspaceId}_ap`, { id: `${workspaceId}_ap`, workspaceId, name: 'Accounts Payable', type: 'liability', category: 'Accounts Payable' });
    db.seed(`chartAccounts/${workspaceId}_exp`, { id: `${workspaceId}_exp`, workspaceId, name: 'Consulting', type: 'expense', category: 'Operating Expenses' });
    db.seed(`chartAccounts/${workspaceId}_tax`, { id: `${workspaceId}_tax`, workspaceId, name: 'Sales Tax', type: 'liability', category: 'Taxes' });
    db.seed(`chartAccounts/${workspaceId}_outtax`, { id: `${workspaceId}_outtax`, workspaceId, name: 'Tax Payable', type: 'liability', category: 'Taxes' });
    db.seed(`chartAccounts/${workspaceId}_cash`, { id: `${workspaceId}_cash`, workspaceId, name: 'Bank', type: 'asset', category: 'Cash' });
    db.seed(`vendors/v_rc`, { id: 'v_rc', workspaceId, name: 'Foreign Vendor' });

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      return new Response(JSON.stringify({ status: 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    try {
      const bill: Partial<Bill> & { id: string; reverseCharge?: boolean; selfAssessedTaxCents?: number } = {
        id: 'b_rc1', workspaceId, vendorId: 'v_rc', vendorName: 'Foreign Vendor', number: 'B-RC-1',
        date: '2026-11-10', dueDate: '2026-12-10', status: 'approved', currency: 'USD',
        amountCents: 10000, taxAmountCents: 0, selfAssessedTaxCents: 1700,
        taxTreatment: 'reverse_charge',
        splits: [{ accountId: `${workspaceId}_exp`, description: 'EU service', amountCents: 10000, dimensions: { world: 'US', project: 'ALPHA' } }],
      };
      const accounts = [
        { id: `${workspaceId}_ap`, workspaceId, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
        { id: `${workspaceId}_exp`, workspaceId, name: 'Consulting', type: 'expense', category: 'Operating Expenses', code: '6000' },
        { id: `${workspaceId}_tax`, workspaceId, name: 'Sales Tax', type: 'liability', category: 'Taxes', code: '2200' },
        { id: `${workspaceId}_outtax`, workspaceId, name: 'Tax Payable', type: 'liability', category: 'Taxes', code: '2210' },
        { id: `${workspaceId}_cash`, workspaceId, name: 'Bank', type: 'asset', category: 'Cash', code: '1000' },
      ] as unknown as ChartAccount[];
      const workspaces = [{
        id: workspaceId, uid: owner.uid, name: 'RC WS', currency: 'USD',
        defaultAccountMappings: { ap: `${workspaceId}_ap`, cash: `${workspaceId}_cash`, tax: `${workspaceId}_tax` },
        dimensions: [
          { id: 'world', name: 'Company', isWorld: true },
          { id: 'project', name: 'Project', required: true },
        ],
      }] as never;
      const captured: Array<Record<string, unknown>> = [];
      await postBillLedger('b_rc1', bill as never, workspaceId, owner.uid, { collection: 'bills', docId: 'b_rc1', action: 'create', data: bill as never }, {
        uid: owner.uid, workspaceId, db: db as unknown as Firestore, accounts, workspaces, transactions: [], lockDate: null,
        capture: captured,
      } as never);
      assert.equal(captured.length, 1);
      const lines = ((captured[0].txs as Array<Record<string, unknown>>) || []).flatMap(t => (t.lines as Array<{ accountId: string; amountCents: number; dimensions?: Record<string, string> }>) || []);
      const rcLines = lines.filter(l => l.amountCents === 1700 || l.amountCents === -1700).filter(l => l.accountId !== `${workspaceId}_exp` && l.accountId !== `${workspaceId}_ap`);
      assert.ok(rcLines.length >= 2, `expected reverse-charge tax lines, got: ${JSON.stringify(lines)}`);
      for (const line of rcLines) {
        assert.deepEqual(line.dimensions, { world: 'US', project: 'ALPHA' }, `reverse-charge tax line must preserve bill dimensions: ${JSON.stringify(line)}`);
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('BUG-08: removedItemCard fromHistory preserves sub-cent precision and sorts deterministically', () => {
  test('reconstructing a removed item card from stockMoves keeps exact micro unit cost and orders moves stably', async () => {
    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, { currency: 'USD' });
    (db as unknown as { tablesExist: (t: string) => boolean }).tablesExist = (t: string) => t === 'stockMoves';
    db.seed('stockMoves/m1', {
      id: 'm1', workspaceId, uid: owner.uid, itemId: 'item-1', itemName: 'Precision Bolt',
      date: '2026-11-01', seq: '0001', quantity: 3, quantityAfter: 3,
      unitCostCents: 3, actualValueCents: 1000, valueCents: 1000,
    });
    db.seed('stockMoves/m2', {
      id: 'm2', workspaceId, uid: owner.uid, itemId: 'item-1', itemName: 'Precision Bolt',
      date: '2026-11-02', seq: '0001', quantity: 1, quantityAfter: 4,
      unitCostCents: 5, unitCostMicroCents: 5123456, actualValueCents: 512, valueCents: 512,
    });
    const card = await removedItemCard(db as unknown as Firestore, undefined, workspaceId, 'item-1');
    assert.ok(card);
    assert.equal(card.kept, false);
    assert.equal(card.item.quantityAtHand, 4);
    assert.equal(card.item.unitCostMicroCents, 5123456, 'should read explicit unitCostMicroCents from latest move');
    assert.equal(card.item.unitCostCents, 5);
  });

  test('reconstructing a removed item card when last cost-bearing move only has actualValueCents/quantity recovers exact micro-cents', async () => {
    const db = new MemoryDb();
    (db as unknown as { tablesExist: (t: string) => boolean }).tablesExist = (t: string) => t === 'stockMoves';
    seedWorkspace(db, workspaceId, { currency: 'USD' });
    db.seed('stockMoves/m1', {
      id: 'm1', workspaceId, uid: owner.uid, itemId: 'item-2', itemName: 'Sub-cent Item',
      date: '2026-11-01', seq: '0001', quantity: 3, quantityAfter: 3,
      unitCostCents: 33, actualValueCents: 100, valueCents: 100,
    });
    const card = await removedItemCard(db as unknown as Firestore, undefined, workspaceId, 'item-2');
    assert.ok(card);
    assert.equal(card.item.unitCostMicroCents, 33333333, '100 cents / 3 units = 33,333,333 micro-cents (33.333333 cents), not truncated 33,000,000');
  });
});

describe('BUG-09: delivery and return replay checks workspace and order ownership', () => {
  test('deliverOrderInTransaction refuses a deliveryId already used by another workspace or another order', async () => {
    const db = new MemoryDb();
    const wsA = 'ws_deliv_a';
    const wsB = 'ws_deliv_b';
    seedWorkspace(db, wsA, { currency: 'USD', roles: { [owner.uid]: 'owner' }, goodsLeaveWith: 'delivery' });
    seedWorkspace(db, wsB, { currency: 'USD', roles: { [owner.uid]: 'owner' }, goodsLeaveWith: 'delivery' });
    const accs: DeliveryAccounts = {
      inventoryAcc: { id: 'acc_inv', name: 'Inventory', type: 'asset', category: 'Inventory' } as ChartAccount,
      cogsAcc: { id: 'acc_cogs', name: 'COGS', type: 'expense', category: 'Cost of Goods Sold' } as ChartAccount,
    };
    db.seed('estimates/ord_a', { id: 'ord_a', workspaceId: wsA, status: 'accepted', orderedAt: '2026-11-01', isOrder: true, number: 'ORD-A', customerId: 'c1', items: [{ id: 'l0', position: 0, itemId: 'it1', description: 'Widget', quantity: 5, rateCents: 100 }] });
    db.seed('estimates/ord_b', { id: 'ord_b', workspaceId: wsB, status: 'accepted', orderedAt: '2026-11-01', isOrder: true, number: 'ORD-B', customerId: 'c2', items: [{ id: 'l0', position: 0, itemId: 'it1', description: 'Widget', quantity: 5, rateCents: 100 }] });
    db.seed('inventory/it1', { id: 'it1', workspaceId: wsB, name: 'Widget', quantityAtHand: 10, unitCostCents: 100 });
    db.seed('transactions/del_shared_0', {
      id: 'del_shared_0', workspaceId: wsA, uid: owner.uid, date: '2026-11-01', status: 'completed',
      type: 'actual', currency: 'USD', totalAmountCents: 100,
      metadata: { type: 'delivery-cogs', orderId: 'ord_a', orderLine: 0, deliveryId: 'del_shared' },
      lines: [{ accountId: 'acc_cogs', amountCents: 100 }, { accountId: 'acc_inv', amountCents: -100 }],
    });

    await assert.rejects(
      () => db.runTransaction(t => deliverOrderInTransaction(db as unknown as Firestore, t as never, {
        workspaceId: wsB, uid: owner.uid, orderId: 'ord_b', deliveryId: 'del_shared', date: '2026-11-02',
        inventoryAccountId: 'inv', cogsAccountId: 'cogs',
        lines: [{ position: 0, quantity: 1 }],
      }, accs)),
      (err: Error) => err instanceof DeliveryError && err.status === 409 && /already used/i.test(err.message),
      'replaying a deliveryId from wsA must throw 409 DeliveryError in wsB instead of leaking wsA transaction IDs',
    );

    db.seed('transactions/ret_shared_0', {
      id: 'ret_shared_0', workspaceId: wsA, uid: owner.uid, date: '2026-11-03', status: 'completed',
      type: 'actual', currency: 'USD', totalAmountCents: 100,
      metadata: { type: 'delivery-return', orderId: 'ord_a', orderLine: 0, returnId: 'ret_shared' },
      lines: [{ accountId: 'acc_inv', amountCents: 100 }, { accountId: 'acc_cogs', amountCents: -100 }],
    });
    await assert.rejects(
      () => db.runTransaction(t => returnDeliveredInTransaction(db as unknown as Firestore, t as never, {
        workspaceId: wsB, uid: owner.uid, orderId: 'ord_b', returnId: 'ret_shared', date: '2026-11-04',
        inventoryAccountId: 'inv', cogsAccountId: 'cogs',
        lines: [{ position: 0, quantity: 1 }],
      }, accs)),
      (err: Error) => err instanceof DeliveryError && err.status === 409 && /already used/i.test(err.message),
      'replaying a returnId from wsA must throw 409 DeliveryError in wsB',
    );
  });

  test('setGoodsLeaveWithInTransaction handles a deleted order with posted deliveries cleanly instead of crashing with TypeError', async () => {
    const db = new MemoryDb();
    const wsA = 'ws_del_order_a';
    seedWorkspace(db, wsA, { currency: 'USD', roles: { [owner.uid]: 'owner' }, goodsLeaveWith: 'delivery' });
    const accs: DeliveryAccounts = {
      inventoryAcc: { id: 'inv', name: 'Inventory' },
      cogsAcc: { id: 'cogs', name: 'COGS' },
    };
    db.seed('chartAccounts/inv', { id: 'inv', workspaceId: wsA, name: 'Inventory', type: 'asset', category: 'Inventory' });
    db.seed('chartAccounts/cogs', { id: 'cogs', workspaceId: wsA, name: 'COGS', type: 'expense', category: 'Cost of Goods Sold' });
    db.seed('inventory/i1', { id: 'i1', workspaceId: wsA, name: 'Widget', type: 'inventory', quantityAtHand: 10, unitCostCents: 500, unitCostMicroCents: 5_000_000 });
    db.seed('estimates/ord_gone', {
      id: 'ord_gone', workspaceId: wsA, status: 'approved', orderedAt: '2026-11-01T00:00:00Z', number: 'SO-GONE',
      lines: [{ description: 'Widget', itemId: 'i1', quantity: 2, rateCents: 1000, amountCents: 2000 }],
    });
    await db.runTransaction(t => deliverOrderInTransaction(db as unknown as Firestore, t as never, {
      workspaceId: wsA, uid: owner.uid, orderId: 'ord_gone', deliveryId: 'del_gone', date: '2026-11-02',
      inventoryAccountId: 'inv', cogsAccountId: 'cogs',
      lines: [{ position: 0, quantity: 1 }],
    }, accs));
    await db.collection('estimates').doc('ord_gone').delete();
    await assert.rejects(
      () => db.runTransaction(t => setGoodsLeaveWithInTransaction(db as unknown as Firestore, t as never, { workspaceId: wsA, uid: owner.uid, value: 'invoice' })),
      (err: Error) => {
        assert.ok(err instanceof DeliveryError, `expected DeliveryError, got ${err.constructor.name}: ${err.message}`);
        return err.status === 409;
      },
      'missing order must throw a clean 409 DeliveryError rather than TypeError',
    );
  });
});

describe('BUG-40(b): append-only SQL migration fixes negative half-away-from-zero FX rounding and safe exchangeRate parsing', () => {
  test('a forward migration > 20261224100000 replaces lf_extract_transaction_lines_in with symmetric negative rounding and safe numeric exchangeRate parsing', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const dir = path.resolve(process.cwd(), 'supabase/migrations');
    const newer = fs.readdirSync(dir).filter(f => f.endsWith('.sql') && f > '20261224100000_asset_and_employee_labels.sql').sort();
    assert.ok(newer.length > 0, 'expected an append-only migration newer than 20261224100000_asset_and_employee_labels.sql');
    const sql = newer.map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    assert.match(sql, /create\s+or\s+replace\s+function\s+public\.lf_extract_transaction_lines_in\s*\(/i);
    assert.match(sql, /-floor\s*\(\s*-prod\s*\+\s*0\.5\s*\)/i, 'negative products must round half away from zero symmetrically');
    assert.match(sql, /raw_rate\s*~\s*'\^\[\+\]\?\(\[0-9\]\+/i, 'exchangeRate must be validated numerically before casting to numeric');
    assert.match(sql, /lf_rebuild_workspace_transaction_lines/i);
  });
});

describe('BUG-38: sendPublicFreeInvoiceEmail recovers after transient PDF or mail failure', () => {
  test('transient SMTP failure does not permanently lock out retrying the public free invoice email', async () => {
    const tables = new Map<string, Map<string, Record<string, unknown>>>();
    const table = (name: string) => { if (!tables.has(name)) tables.set(name, new Map()); return tables.get(name)!; };
    const makeQuery = (name: string, filters: Array<(row: Record<string, unknown>) => boolean> = []) => ({
      where(field: string, op: string, value: unknown) {
        return makeQuery(name, [...filters, row => op === '==' ? row[field] === value : op === '<=' ? String(row[field]) <= String(value) : false]);
      },
      limit() { return this; },
      async get() {
        const docs = [...table(name).entries()].filter(([, r]) => filters.every(f => f(r))).map(([id, r]) => ({ id, data: () => structuredClone(r) }));
        return { docs, empty: !docs.length, size: docs.length };
      },
    });
    const db = {
      collection(name: string) {
        return {
          doc(id: string) {
            return {
              async set(row: Record<string, unknown>) { table(name).set(id, structuredClone(row)); },
              async get() { const r = table(name).get(id); return { exists: r !== undefined, id, data: () => r ? structuredClone(r) : undefined }; },
              async update(patch: Record<string, unknown>) { const r = table(name).get(id); if (!r) throw new Error('NOT_FOUND'); table(name).set(id, { ...r, ...patch }); },
              async delete() { table(name).delete(id); },
            };
          },
          where(field: string, op: string, value: unknown) { return makeQuery(name).where(field, op, value); },
        };
      },
      async runTransaction(fn: (tx: unknown) => Promise<unknown>) {
        const writes: Array<() => Promise<void>> = [];
        const tx = {
          get: (ref: { get(): Promise<unknown> }) => ref.get(),
          set: (ref: { set(r: Record<string, unknown>): Promise<void> }, r: Record<string, unknown>) => { writes.push(() => ref.set(r)); return tx; },
          update: (ref: { update(p: Record<string, unknown>): Promise<void> }, p: Record<string, unknown>) => { writes.push(() => ref.update(p)); return tx; },
        };
        const res = await fn(tx);
        for (const w of writes) await w();
        return res;
      },
    } as unknown as Firestore;

    const { record, token } = buildPublicFreeInvoiceRecord({
      from: 'Dana Design', to: 'Acme Ltd', number: 'INV-RETRY-1', date: '2026-12-24', dueDate: '2026-12-31',
      currency: 'USD', taxRate: 0, customerEmail: 'billing@acme.test',
      lines: [{ description: 'Work', quantity: 1, rateCents: 5000 }],
    }, new Date('2026-12-24T10:00:00.000Z'));
    await db.collection(PUBLIC_FREE_INVOICE_COLLECTION).doc(record.id).set(record as unknown as Record<string, unknown>);

    const sent: MailMessage[] = [];
    let failFirst = true;
    setMailTransportForTests(async (msg) => {
      if (failFirst) { failFirst = false; throw new Error('Transient SMTP 503'); }
      sent.push(msg);
      return { delivered: true, provider: 'test', messageId: 'ok-1' };
    });
    try {
      await assert.rejects(
        () => sendPublicFreeInvoiceEmail(db, token, 'https://example.test', new Date('2026-12-24T10:01:00.000Z'), { recipientDaily: 1, globalDaily: 1 }),
        /Transient SMTP 503/,
      );
      const res = await sendPublicFreeInvoiceEmail(db, token, 'https://example.test', new Date('2026-12-24T10:02:00.000Z'), { recipientDaily: 1, globalDaily: 1 });
      assert.equal(res.to, 'billing@acme.test');
      assert.equal(sent.length, 1);
    } finally {
      setMailTransportForTests(null);
    }
  });
});
