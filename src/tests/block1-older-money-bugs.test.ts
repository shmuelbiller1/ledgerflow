/**
 * Block 1 of #1671: the older money bugs fixed together.
 * Each test fails on the main commit before the fix (882d41fc59) unless it is proof only.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryDb, owner, seedWorkspace } from './helpers/commandTestUtils';
import { createPaymentAtomic, paymentRequestHash } from '../server/services/paymentService';
import { voidPayment } from '../server/services/paymentVoidService';
import { handlePayoutRun } from '../server/routes/paymentRoutes';
import { deriveScopedOperationKey } from '../server/utils/idempotency';
import { groupSummary, groupExplanation } from '../server/reports/groupReport';
import { groupCloseStatus } from '../server/services/groupBulkService';
import { signOff } from '../server/services/periodCloseService';
import { cashBasisBalanceSheet } from '../server/reports/cashBasis';
import { prepareCogs, cogsInTransaction } from '../areas/stock/server/cogsRecognitionService';
import { planCurrencyCorrection } from '../lib/homeCurrencyCorrection';
import { matchBankLines } from '../areas/banking/domain/bankLineMatches';
import { convertMinorUnits } from '../lib/currencyMinorUnits';

const OWNER = owner.uid;

function seedPaymentBooks(db: MemoryDb, currency = 'USD') {
  const ws = 'ws-block1-pay';
  seedWorkspace(db, ws, { currency, roles: { [OWNER]: 'owner' }, name: 'Payment Books' });
  db.seed(`chartAccounts/${ws}_cash`, { id: `${ws}_cash`, workspaceId: ws, name: 'Cash', type: 'asset', category: 'Cash', code: '1000' });
  db.seed(`chartAccounts/${ws}_ap`, { id: `${ws}_ap`, workspaceId: ws, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' });
  db.seed(`vendors/${ws}_v1`, { id: `${ws}_v1`, workspaceId: ws, name: 'Bright Supply', currency });
  db.seed(`bills/${ws}_bill`, {
    id: `${ws}_bill`, workspaceId: ws, vendorId: `${ws}_v1`, number: 'B-100', date: '2026-12-01', dueDate: '2026-12-31',
    status: 'pending', currency, amountCents: 10000, amountPaidCents: 0, apAccountId: `${ws}_ap`,
  });
  return { ws, cash: `${ws}_cash`, ap: `${ws}_ap`, vendor: `${ws}_v1`, bill: `${ws}_bill` };
}

describe('Block 1 older money bugs', () => {
  describe('BUG-02 payment amounts not checked', () => {
    test('a payment or allocation that is not a whole positive number of cents is refused before any write', async () => {
      const db = new MemoryDb();
      const b = seedPaymentBooks(db);
      const base = {
        workspaceId: b.ws, uid: OWNER, paymentDate: '2026-12-15', cashAccountId: b.cash, vendorId: b.vendor,
        allocations: [{ documentId: b.bill, documentType: 'bill' as const, amountCents: 10000 }],
      };
      for (const bad of [0, -100, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
        await assert.rejects(createPaymentAtomic(db, { ...base, amountCents: bad }), /whole number of cents/i);
      }
      for (const bad of [0, -100, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
        await assert.rejects(createPaymentAtomic(db, {
          ...base, amountCents: 10000, allocations: [{ documentId: b.bill, documentType: 'bill', amountCents: bad }],
        }), /whole number of cents/i);
      }
      assert.equal(db.entries('payments').length, 0);
      assert.equal(db.read(`bills/${b.bill}`)?.amountPaidCents, 0);
      assert.equal(db.read(`bills/${b.bill}`)?.status, 'pending');
    });
  });

  describe('BUG-03 voiding a payment turns a pending bill into approved', () => {
    test('paying then voiding a pending bill restores pending and clears the saved status', async () => {
      const db = new MemoryDb();
      const b = seedPaymentBooks(db);
      const created = await createPaymentAtomic(db, {
        workspaceId: b.ws, uid: OWNER, paymentDate: '2026-12-15', amountCents: 10000, cashAccountId: b.cash,
        vendorId: b.vendor, allocations: [{ documentId: b.bill, documentType: 'bill', amountCents: 10000 }],
      }) as { paymentId: string };
      const paidBill = db.read(`bills/${b.bill}`)!;
      assert.equal(paidBill.status, 'paid');
      assert.equal(paidBill.prePaymentStatus, 'pending', 'the status before the payment is kept');
      const voided = await voidPayment(db as never, { workspaceId: b.ws, uid: OWNER, paymentId: created.paymentId, date: '2026-12-16' });
      assert.deepEqual(voided.documents.map(d => [d.documentId, d.status, d.amountPaidCents]), [[b.bill, 'pending', 0]]);
      const bill = db.read(`bills/${b.bill}`)!;
      assert.equal(bill.status, 'pending');
      assert.equal(bill.prePaymentStatus, undefined, 'the saved previous status is removed after the restore');
    });

    test('a foreign-currency bill with no rate saved still returns to pending when its payment is voided', async () => {
      const db = new MemoryDb();
      const b = seedPaymentBooks(db, 'USD');
      db.seed(`bills/${b.bill}`, { ...db.read(`bills/${b.bill}`)!, currency: 'EUR' });
      const created = await createPaymentAtomic(db, {
        workspaceId: b.ws, uid: OWNER, paymentDate: '2026-12-15', amountCents: 10000, cashAccountId: b.cash,
        vendorId: b.vendor, allocations: [{ documentId: b.bill, documentType: 'bill', amountCents: 10000 }],
      }) as { paymentId: string };
      assert.equal(db.read(`bills/${b.bill}`)?.status, 'paid');
      await voidPayment(db as never, { workspaceId: b.ws, uid: OWNER, paymentId: created.paymentId, date: '2026-12-16' });
      assert.equal(db.read(`bills/${b.bill}`)?.status, 'pending');
      assert.equal(db.read(`bills/${b.bill}`)?.prePaymentStatus, undefined);
    });
  });

  describe('BUG-04 payout run mixes currencies in one total', () => {
    const ws = 'ws-block1-payout';
    const cash = `${ws}_cash`;
    const vendorId = `${ws}_vendor`;
    const operationId = 'op_fx_old';
    const amountCents = 10000;
    const paymentDate = '2026-12-15';
    const allocations = [{ documentId: 'bill_fx', documentType: 'bill' as const, amountCents }];
    const body = (op = operationId) => ({
      workspaceId: ws, cashAccountId: cash, paymentDate,
      payouts: [{ vendorId, vendorName: 'Euro Vendor', amountCents, operationId: op, allocations }],
    });
    const seed = (db: MemoryDb, payment: Record<string, unknown>) => {
      seedWorkspace(db, ws, { currency: 'USD', roles: { [OWNER]: 'owner' } });
      db.seed(`vendors/${vendorId}`, { id: vendorId, workspaceId: ws, name: 'Euro Vendor' });
      db.seed(`payments/${payment.id}`, { workspaceId: ws, uid: OWNER, status: 'completed', amountCents, ...payment });
      const fp = { workspaceId: ws, uid: OWNER, vendorId, amountCents, paymentDate, cashAccountId: cash, allocations };
      const key = deriveScopedOperationKey(ws, 'PAYMENT_CREATE', String(payment.operationId));
      db.seed(`idempotencyKeys/${key}`, {
        actor: OWNER, payloadHash: paymentRequestHash(fp), status: 'success',
        result: { paymentId: payment.id, payment: { currency: payment.currency, amountCents, ...(payment.paymentExchangeRate ? { paymentExchangeRate: payment.paymentExchangeRate } : {}) }, referenceNumber: payment.referenceNumber },
      });
    };
    const run = async (db: MemoryDb, reqBody: unknown) => {
      let status = 200;
      let body: Record<string, unknown> = {};
      const response = {
        status(code: number) { status = code; return this; },
        json(value: Record<string, unknown>) { body = value; return this; },
      } as never;
      await handlePayoutRun(
        { user: owner, body: reqBody, headers: {} } as never,
        response,
        { db: db as never, stripe: { transfers: { create: async () => { throw new Error('no processor call expected'); } } } as never },
      );
      return { status, body };
    };

    test('an older saved foreign-currency payout with no ledger entry is counted in the books currency at its rate', async () => {
      const db = new MemoryDb();
      seed(db, { id: 'pay_old', operationId, currency: 'EUR', paymentExchangeRate: 1.1, referenceNumber: 'tr_old' });
      const out = await run(db, body());
      assert.equal(out.status, 200, JSON.stringify(out.body));
      assert.equal((out.body.failed as unknown[]).length, 0, JSON.stringify(out.body));
      assert.equal(out.body.totalDisbursedCents, 11000, 'EUR 100.00 at 1.1 is USD 110.00 in the USD books');
      assert.equal((out.body.completed as Array<{ amountCents: number }>)[0].amountCents, 10000, 'the payment line keeps its own currency amount');
    });

    test('an older saved foreign-currency payout with no rate saved is refused, not counted as 1:1', async () => {
      const db = new MemoryDb();
      seed(db, { id: 'pay_norate', operationId: 'op_fx_norate', currency: 'GBP', referenceNumber: 'tr_norate' });
      const out = await run(db, body('op_fx_norate'));
      assert.equal(out.status, 200, JSON.stringify(out.body));
      assert.equal(out.body.totalDisbursedCents, 0);
      assert.equal((out.body.completed as unknown[]).length, 0);
      assert.equal((out.body.failed as unknown[]).length, 1);
      assert.match(String((out.body.failed as Array<{ message: string }>)[0].message), /could not be sent|exchange rate/i);
    });
  });

  describe('BUG-15 group net income misses an elimination', () => {
    test('a fee between two companies is taken out of group net income as well as income and expense', async () => {
      const db = new MemoryDb();
      const groupId = 'group-b1';
      const fee = (id: string, ws: string, debit: string, credit: string, amount: number, meta: Record<string, unknown>) => ({
        id, workspaceId: ws, date: '2026-04-01', description: 'Management fee', status: 'completed', type: 'actual', currency: 'USD',
        totalAmountCents: amount, metadata: { isIntercompany: true, ...meta },
        lines: [{ accountId: `${ws}_${debit}`, amountCents: amount }, { accountId: `${ws}_${credit}`, amountCents: -amount }],
      });
      seedWorkspace(db, 'ws_parent', { uid: OWNER, members: [OWNER], name: 'Parent', roles: { [OWNER]: 'owner' } });
      seedWorkspace(db, 'ws_child', { uid: OWNER, members: [OWNER], name: 'Child', roles: { [OWNER]: 'owner' } });
      db.seed(`workspaceGroups/${groupId}`, { ownerUid: OWNER, name: 'Group', workspaceIds: ['ws_parent', 'ws_child'] });
      for (const ws of ['ws_parent', 'ws_child']) {
        db.seed(`chartAccounts/${ws}_cash`, { workspaceId: ws, name: 'Cash', type: 'asset', category: 'Cash', code: '1000' });
        db.seed(`chartAccounts/${ws}_income`, { workspaceId: ws, name: 'Fee income', type: 'income', category: 'Revenue', code: '4000' });
        db.seed(`chartAccounts/${ws}_expense`, { workspaceId: ws, name: 'Fee expense', type: 'expense', category: 'Expense', code: '5000' });
      }
      db.seed('transactions/p_fee', fee('p_fee', 'ws_parent', 'cash', 'income', 10000, { targetWorkspaceId: 'ws_child', targetTxId: 'c_fee' }));
      db.seed('transactions/c_fee', fee('c_fee', 'ws_child', 'expense', 'cash', 8000, { sourceWorkspaceId: 'ws_parent', sourceTxId: 'p_fee' }));
      const out = await groupSummary(db as never, { uid: OWNER, groupId, startDate: '2026-01-01', endDate: '2026-12-31' });
      const total = out.total!;
      assert.equal(total.eliminated.profitDifference, 2000);
      assert.equal(total.income - total.cogs - total.expense, total.netIncome, 'the total column still adds down after the elimination');
      assert.equal(total.netIncome, 0, 'fee income and fee expense cancel in the group');
      const explained = await groupExplanation(db as never, { uid: OWNER, groupId, startDate: '2026-01-01', endDate: '2026-12-31' });
      assert.equal(explained.reconciliation.reconciled, true, JSON.stringify(explained.reconciliation.checks));
      assert.equal(explained.conclusionWithheld, false);
    });
  });

  describe('BUG-22 and BUG-23 period locks per company/world ignored', () => {
    test('a hard-closed world is shown closed in the group close status and its sign-offs are final', async () => {
      const db = new MemoryDb();
      const ws = 'ws_world_books';
      const groupId = 'group-world';
      seedWorkspace(db, ws, {
        uid: OWNER, members: [OWNER], name: 'World Books', roles: { [OWNER]: 'owner' },
        worldPeriodLocks: { east: { lockDate: '2026-10-31' } },
      });
      db.seed(`workspaceGroups/${groupId}`, { ownerUid: OWNER, name: 'World Group', workspaceIds: [ws] });
      const status = await groupCloseStatus(db as never, { uid: OWNER, groupId, month: '2026-10' });
      const row = status.rows[0];
      assert.equal(row.state, 'hard');
      assert.equal(row.closedThrough, '2026-10-31');
      assert.equal(row.canClose, false);
      await assert.rejects(
        signOff(db as never, { workspaceId: ws, uid: OWNER, month: '2026-10', itemId: 'reconcile', world: 'east' }),
        (err: unknown) => (err as { status?: number }).status === 409 && /hard-closed/i.test(String((err as Error).message)),
      );
      // another world is still open and can be signed off
      const signed = await signOff(db as never, { workspaceId: ws, uid: OWNER, month: '2026-10', itemId: 'reconcile', world: 'west' });
      assert.ok(signed);
    });
  });

  describe('BUG-24 cash-basis balance sheet ignores the end date', () => {
    test('the end date is returned as the as-of date when one is given', () => {
      const accounts = [
        { id: 'bank', workspaceId: 'ws', name: 'Bank', type: 'asset', category: 'Cash' },
        { id: 'capital', workspaceId: 'ws', name: 'Capital', type: 'equity', category: 'Equity' },
      ] as never;
      const sheet = cashBasisBalanceSheet(accounts, [], [], '2026-04-30', 'USD') as unknown as { asOf?: string };
      assert.equal(sheet.asOf, '2026-04-30');
      const all = cashBasisBalanceSheet(accounts, [], [], undefined, 'USD') as unknown as { asOf?: string };
      assert.equal(all.asOf, undefined);
    });
  });

  describe('BUG-07 stock cost', () => {
    const WS = 'ws-block1-stock';
    const seedStock = (db: MemoryDb, wsOver: Record<string, unknown> = {}, itemOver: Record<string, unknown> = {}) => {
      seedWorkspace(db, WS, { uid: OWNER, members: [OWNER], roles: { [OWNER]: 'owner' }, ...wsOver });
      db.seed(`chartAccounts/${WS}_inv`, { id: `${WS}_inv`, workspaceId: WS, name: 'Inventory', type: 'asset', category: 'Inventory', code: '1300' });
      db.seed(`chartAccounts/${WS}_cogs`, { id: `${WS}_cogs`, workspaceId: WS, name: 'Cost of Goods Sold', type: 'expense', category: 'COGS', code: '5000' });
      db.seed('inventory/item', {
        id: 'item', workspaceId: WS, name: 'Chair', sku: 'CH', itemType: 'stock', quantityAtHand: 10,
        unitCostCents: 1000, standardCostCents: 1200, unitPriceCents: 3000, reorderPoint: 0, ...itemOver,
      });
    };
    const input = (over: Record<string, unknown> = {}) => ({
      workspaceId: WS, uid: OWNER, wsData: {}, itemId: 'item', quantitySold: 8, date: '2026-07-10',
      inventoryAccountId: `${WS}_inv`, cogsAccountId: `${WS}_cogs`, ...over,
    });

    test('zero, negative and fractional quantities are refused before any write', async () => {
      const db = new MemoryDb();
      seedStock(db);
      for (const quantitySold of [0, -1, 1.5]) {
        await assert.rejects(prepareCogs(db as never, input({ quantitySold })), /whole number above zero/i);
      }
      assert.equal(db.entries('transactions').length, 0);
      assert.equal(db.read('inventory/item')?.quantityAtHand, 10);
    });

    test('a closed period is refused before the item is changed', async () => {
      const db = new MemoryDb();
      seedStock(db, { lockDate: '2026-07-31' });
      await assert.rejects(prepareCogs(db as never, input()), /Period Locked|closed|locked/i);
      assert.equal(db.entries('transactions').length, 0);
    });

    test('the normal manual COGS flow posts the entry as uncleared and lowers stock', async () => {
      const db = new MemoryDb();
      seedStock(db);
      const prepared = await prepareCogs(db as never, input());
      const result = await db.runTransaction((tx) => cogsInTransaction(db as never, tx as never, input(), prepared));
      assert.equal(result.totalCogsCents, 8000);
      const entry = db.entries('transactions')[0].data;
      assert.equal(entry.totalAmountCents, 8000);
      assert.equal(entry.isCleared, false);
      assert.equal(db.read('inventory/item')?.quantityAtHand, 2);
    });

    test('standard-cost posting switched on after the pre-check is refused inside the transaction', async () => {
      const db = new MemoryDb();
      seedStock(db);
      const prepared = await prepareCogs(db as never, input());
      db.seed(`workspaces/${WS}`, {
        uid: OWNER, members: [OWNER], roles: { [OWNER]: 'owner' }, currency: 'USD',
        standardCosting: { enabled: true, varianceAccountId: `${WS}_cogs` },
      });
      await assert.rejects(
        db.runTransaction((tx) => cogsInTransaction(db as never, tx as never, input(), prepared)),
        /standard cost/i,
      );
      assert.equal(db.entries('transactions').length, 0);
      assert.equal(db.read('inventory/item')?.quantityAtHand, 10);
    });

    test('an item moved to another workspace after the pre-check is refused inside the transaction', async () => {
      const db = new MemoryDb();
      seedStock(db);
      const prepared = await prepareCogs(db as never, input());
      db.seed('inventory/item', { ...db.read('inventory/item')!, workspaceId: 'other-ws' });
      await assert.rejects(
        db.runTransaction((tx) => cogsInTransaction(db as never, tx as never, input(), prepared)),
        (err: unknown) => (err as { status?: number }).status === 403,
      );
      assert.equal(db.entries('transactions').length, 0);
      assert.equal(db.read('inventory/item')?.quantityAtHand, 10);
    });
  });

  describe('BUG-12 currency correction', () => {
    const plan = (rows: Array<[string, Record<string, unknown>]>, workspace: Record<string, unknown> = {}) =>
      planCurrencyCorrection({ workspace, rows: rows.map(([collection, data], i) => ({ collection, id: `r${i}`, data })) }, 'USD', 'EUR');

    test('books that moved, have a connected bank or a live online payment service are refused', () => {
      assert.deepEqual(plan([], { movedTo: { currency: 'EUR', date: '2026-01-01' } }).blockers, ['moved']);
      assert.deepEqual(plan([['banks', { name: 'Checking' }]]).blockers, ['bank']);
      assert.deepEqual(plan([['integrationConnections', { provider: 'stripe', status: 'connected' }]]).blockers, ['online']);
      assert.deepEqual(plan([['integrationConnections', { provider: 'stripe', status: 'disconnected' }]]).blockers, []);
      assert.deepEqual(plan([['integrationConnections', { provider: 'mailchimp', status: 'connected' }]]).blockers, []);
    });
  });

  describe('BUG-21 bank matching', () => {
    test('a foreign-currency line with no rate is never called already recorded', () => {
      const found = matchBankLines({
        home: 'USD',
        lines: [{ id: 'l1', date: '2026-12-10', description: 'ACH BLUE HERON CATERING', amountCents: 45000, currency: 'EUR', accountId: 'bank' }],
        documents: [{ id: 'i1', kind: 'invoice', number: 'INV-1042', partyId: 'c1', partyName: 'Blue Heron Catering LLC', currency: 'EUR', dueCents: 45000, date: '2026-12-01' }],
        movements: [{ entryId: 'e1', date: '2026-12-08', accountId: 'bank', amountCents: 45000 }],
        parties: [{ id: 'c1', kind: 'customer', name: 'Blue Heron Catering LLC' }],
      });
      assert.equal(found.length, 1);
      assert.equal(found[0].homeCents, null);
      assert.ok(found[0].reasons.includes('noRate'));
      assert.ok(!found[0].reasons.includes('alreadyRecorded'), JSON.stringify(found[0].reasons));
    });
  });

  describe('BUG-29 rounding proof', () => {
    test('half-cent conversion rounds away from zero for same-decimal currencies (proof)', () => {
      assert.equal(convertMinorUnits(110750, 0.646, 'USD', 'USD'), 71545);
    });
  });
});
