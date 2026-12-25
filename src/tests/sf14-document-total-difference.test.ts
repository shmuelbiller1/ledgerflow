/**
 * SF-14 (#1620, from #1725): a bill or invoice whose header total differs from its lines is saved as
 * sent, and the ledger posting spreads the header total over the lines. The create answer now tells
 * a connected app both numbers as sent and as stored: no totalDifference when they agree, and the
 * difference (100.00 header, 90.00 lines -> 10.00) when they do not.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Firestore } from '../server/db/pgFirestore';
import { getDb } from '../server/db/firestore';
import { billCreateCommand, invoiceCreateCommand } from '../server/commands/documents';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { syntheticReq } from '../server/services/agentRunWorkerSupport';

const url = process.env.LF_TEST_DATABASE_URL;

describe('SF-14: document header total and line sum in the create answer', { skip: !url }, () => {
  async function isolated(run: (db: Firestore, ws: string, owner: string) => Promise<void>) {
    process.env.DATABASE_URL = url;
    const db = new Firestore({ connectionString: url });
    const ws = `sf14_${crypto.randomUUID()}`;
    const owner = `${ws}_owner`;
    try {
      await db.collection('workspaces').doc(ws).set({ uid: owner, name: 'SF14', members: [owner], roles: { [owner]: 'owner' }, currency: 'USD' });
      for (const [id, name, type, category] of [
        ['ar', 'Accounts Receivable', 'asset', 'Receivables'],
        ['ap', 'Accounts Payable', 'liability', 'Payables'],
        ['sales', 'Sales', 'income', 'Revenue'],
        ['paper', 'Paper', 'expense', 'Expenses'],
        ['bank', 'Bank', 'asset', 'Cash & Cash Equivalents'],
      ]) {
        await db.collection('chartAccounts').doc(`${ws}_${id}`).set({ id: `${ws}_${id}`, workspaceId: ws, name, type, category });
      }
      await run(db, ws, owner);
    } finally {
      for (const table of await db.tables()) await db.pool.query(`delete from public."${table.replaceAll('"', '""')}" where data->>'workspaceId' = $1`, [ws]);
      await db.collection('workspaces').doc(ws).delete();
      await db.terminate();
      await getDb().terminate();
    }
  }

  const call = (db: Firestore, ws: string, owner: string, definition: unknown, input: Record<string, unknown>) => runRegisteredCommand(
    syntheticReq(owner, crypto.randomUUID(), input),
    { definition: definition as never, workspaceId: ws, input },
    { getDb: () => db, outboxWriter: false },
  );

  const billInput = (ws: string, amountCents: number, lineCents: number) => ({
    bill: {
      vendorId: 'vendor', vendorName: 'Paper Co', number: 'B-14', date: '2026-12-01', dueDate: '2026-12-31',
      status: 'pending', currency: 'USD', amountCents,
      splits: [{ description: 'Paper', amountCents: lineCents, accountId: `${ws}_paper` }],
    },
  });

  const invoiceInput = (ws: string, amountCents: number, lineCents: number) => ({
    invoice: {
      customerId: 'customer', customerName: 'Cedar Studio', number: 'I-14', date: '2026-12-01', dueDate: '2026-12-31',
      status: 'sent', currency: 'USD', amountCents,
      items: [{ description: 'Work', quantity: 1, rateCents: lineCents, amountCents: lineCents, accountId: `${ws}_sales` }],
    },
  });

  test('header and lines agree: no totalDifference is added and existing fields are unchanged', () => isolated(async (db, ws, owner) => {
    const bill = await call(db, ws, owner, billCreateCommand, billInput(ws, 9000, 9000));
    assert.ok(bill.ok, !bill.ok ? bill.message : '');
    const billData = bill.data as Record<string, unknown>;
    assert.equal(billData.collection, 'bills');
    assert.equal(billData.action, 'create');
    assert.equal(billData.documentNumber, 'B-14');
    assert.equal(typeof billData.documentId, 'string');
    assert.deepEqual(billData.body, { status: 'ok', count: 1 });
    assert.equal((billData.transactions as unknown[]).length, 1);
    assert.equal('totalDifference' in billData, false);

    const invoice = await call(db, ws, owner, invoiceCreateCommand, invoiceInput(ws, 9000, 9000));
    assert.ok(invoice.ok, !invoice.ok ? invoice.message : '');
    const invoiceData = invoice.data as Record<string, unknown>;
    assert.equal(invoiceData.collection, 'invoices');
    assert.equal(invoiceData.action, 'create');
    assert.equal(invoiceData.documentNumber, 'I-14');
    assert.equal(typeof invoiceData.documentId, 'string');
    assert.deepEqual(invoiceData.body, { status: 'ok', count: 1 });
    assert.equal((invoiceData.transactions as unknown[]).length, 1);
    assert.equal('totalDifference' in invoiceData, false);
  }));

  test('header 100.00 and lines 90.00: the answer reports both numbers as sent and as stored', () => isolated(async (db, ws, owner) => {
    const bill = await call(db, ws, owner, billCreateCommand, billInput(ws, 10000, 9000));
    assert.ok(bill.ok, !bill.ok ? bill.message : '');
    const billData = bill.data as Record<string, unknown>;
    assert.equal(billData.collection, 'bills');
    assert.equal(billData.action, 'create');
    assert.equal(billData.documentNumber, 'B-14');
    assert.equal(typeof billData.documentId, 'string');
    assert.deepEqual(billData.body, { status: 'ok', count: 1 });
    assert.equal((billData.transactions as unknown[]).length, 1);
    assert.deepEqual(billData.totalDifference, {
      sent: { amountCents: 10000, lineSumCents: 9000 },
      stored: { amountCents: 10000, lineSumCents: 9000 },
      differenceCents: 1000,
    });
    const storedBill = (await db.collection('bills').doc(String(billData.documentId)).get()).data() as Record<string, unknown>;
    assert.equal(storedBill.amountCents, 10000);
    assert.deepEqual((storedBill.splits as Array<{ amountCents: number }>).map(split => split.amountCents), [9000]);
    const postedBill = (billData.transactions as Array<{ lines?: Array<{ accountId: string; amountCents: number }> }>)[0]
      .lines?.find(line => line.accountId === `${ws}_paper`);
    assert.equal(postedBill?.amountCents, 10000, 'the ledger still posts the header total');

    const invoice = await call(db, ws, owner, invoiceCreateCommand, invoiceInput(ws, 10000, 9000));
    assert.ok(invoice.ok, !invoice.ok ? invoice.message : '');
    const invoiceData = invoice.data as Record<string, unknown>;
    assert.equal(invoiceData.collection, 'invoices');
    assert.equal(invoiceData.action, 'create');
    assert.equal(invoiceData.documentNumber, 'I-14');
    assert.equal(typeof invoiceData.documentId, 'string');
    assert.deepEqual(invoiceData.body, { status: 'ok', count: 1 });
    assert.equal((invoiceData.transactions as unknown[]).length, 1);
    assert.deepEqual(invoiceData.totalDifference, {
      sent: { amountCents: 10000, lineSumCents: 9000 },
      stored: { amountCents: 10000, lineSumCents: 9000 },
      differenceCents: 1000,
    });
    const storedInvoice = (await db.collection('invoices').doc(String(invoiceData.documentId)).get()).data() as Record<string, unknown>;
    assert.equal(storedInvoice.amountCents, 10000);
    assert.deepEqual((storedInvoice.items as Array<{ amountCents: number }>).map(item => item.amountCents), [9000]);
    const postedInvoice = (invoiceData.transactions as Array<{ lines?: Array<{ accountId: string; amountCents: number }> }>)[0]
      .lines?.find(line => line.accountId === `${ws}_sales`);
    assert.equal(postedInvoice?.amountCents, -10000, 'the ledger still posts the header total');
  }));
});
