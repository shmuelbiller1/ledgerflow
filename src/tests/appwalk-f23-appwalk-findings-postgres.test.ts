/**
 * AI #3 / Jakub's Appwalk findings, planted fictional books ("Willow Stationery", customer
 * "Juniper Bookshop"): invoice numbers are taken in the save transaction, a preview reserves
 * nothing, and the stored customer balance agrees with the invoice, A/R, statement, dashboard
 * and trial balance after a part payment and after the final payment.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { ChartAccount, Customer, Invoice, Transaction } from '../types';
import { calculateAmountDue } from '../lib/documentMath';
import { partyStats } from '../lib/aging';
import { loadStatement } from '../server/services/statementService';

const url = process.env.LF_TEST_DATABASE_URL;

describe('Appwalk AI #3: invoice numbers and customer balances', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const ws = `ws_appwalk_${suffix}`;
  const wsNumbers = `ws_appwalk_numbers_${suffix}`;
  const OWNER = 'owner-appwalk';
  const CUSTOMER = `${ws}_juniper`;
  let db: import('../server/db/pgFirestore').Firestore;
  let server: Server;
  let base = '';
  const accounts: Record<string, ChartAccount> = {};
  const workspaceIds = [ws, wsNumbers];

  const send = async (method: string, path: string, body?: unknown, workspaceId?: string) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-test-uid': OWNER, ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const command = async (workspaceId: string, name: string, input: Record<string, unknown>) => {
    const res = await fetch(`${base}/api/v1/commands/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-uid': OWNER, 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ workspaceId, input }),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const rows = async (workspaceId: string, table: string): Promise<Array<Record<string, any>>> => // eslint-disable-line @typescript-eslint/no-explicit-any
    (await db.collection(table).where('workspaceId', '==', workspaceId).get()).docs.map(d => ({ ...(d.data() as Record<string, unknown>), id: d.id }));

  async function makeBooks(workspaceId: string) {
    await db.collection('workspaces').doc(workspaceId).set({
      uid: OWNER, name: 'Willow Stationery', currency: 'USD', timezone: 'UTC', members: [OWNER], roles: { [OWNER]: 'owner' },
      defaultAccountMappings: { ar: `${workspaceId}_ar`, revenue: `${workspaceId}_sales` },
    });
    const defs = [
      { key: 'ar', name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
      { key: 'bank', name: 'Bank', type: 'asset', category: 'Cash', code: '1000' },
      { key: 'sales', name: 'Sales', type: 'income', category: 'Income', code: '4000' },
      { key: 'bad', name: 'Bad Debt Expense', type: 'expense', category: 'Expense', code: '6100' },
    ];
    for (const d of defs) {
      await db.collection('chartAccounts').doc(`${workspaceId}_${d.key}`).set({ ...d, id: `${workspaceId}_${d.key}`, workspaceId: `${workspaceId}`, isArchived: false });
    }
    await db.collection('customers').doc(`${workspaceId}_juniper`).set({
      workspaceId, uid: OWNER, name: 'Juniper Bookshop', status: 'active', balanceCents: 0,
    });
  }

  before(async () => {
    process.env.DATABASE_URL = url;
    db = (await import('../server/db/firestore')).getDb();
    await makeBooks(ws);
    await makeBooks(wsNumbers);
    for (const key of ['ar', 'bank', 'sales', 'bad']) accounts[key] = (await db.collection('chartAccounts').doc(`${ws}_${key}`).get()).data() as ChartAccount;
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string; email: string } }).user = { uid: String(req.header('x-test-uid')), email: 'owner@willow.test' }; next(); });
    app.use('/api/v1/workspaces', (await import('../server/routes/workspaceRoutes')).workspaceRouter);
    app.use('/api/v1/commands', (await import('../server/routes/commandRoutes')).commandRouter);
    app.use('/api/v1/payments', (await import('../server/routes/paymentRoutes')).paymentRouter);
    app.use('/api/v1/reports', (await import('../server/routes/reportRoutes')).reportRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    for (const table of ['transactions', 'invoices', 'payments', 'paymentAllocations', 'customers', 'chartAccounts', 'numberingSeries', 'auditLogs', 'idempotencyKeys', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1) or id in (select id from public."${table}" where workspace_id is null and id like any($2))`, [workspaceIds, workspaceIds.map(w => `${w}%`)]).catch(() => {});
    }
    await db.terminate();
  });

  const invoiceInput = (id: string, customerId: string, salesId: string, number?: string) => ({
    invoice: {
      id, customerId, customerName: 'Juniper Bookshop', ...(number ? { number } : {}),
      date: '2026-10-05', dueDate: '2026-11-04', status: 'sent', currency: 'USD',
      amountCents: 120_000, taxAmountCents: 0,
      items: [{ id: `${id}_line`, description: 'Printed journals', quantity: 1, rateCents: 120_000, amountCents: 120_000, accountId: salesId }],
    },
  });

  test('a preview reserves nothing, and two simultaneous saves get different numbers that reuse no issued number', async () => {
    const salesId = `${wsNumbers}_sales`;
    const customerId = `${wsNumbers}_juniper`;
    const preview = () => send('POST', `/api/v1/workspaces/${wsNumbers}/next-number`, { type: 'invoice', preview: true });
    const first = await preview();
    const second = await preview();
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.number, first.body.number, 'preview does not advance the series');
    assert.equal((await db.collection('numberingSeries').where('workspaceId', '==', wsNumbers).get()).docs.length, 0, 'preview wrote no counter');
    assert.equal((await rows(wsNumbers, 'invoices')).length, 0, 'preview wrote no invoice');
    assert.equal((await rows(wsNumbers, 'auditLogs')).filter(a => a.action === 'DOCUMENT_NUMBER_ALLOCATED').length, 0, 'preview reserved nothing');

    // an issued document already owns that number: the allocator must step over it
    const used = await command(wsNumbers, 'invoice.create', invoiceInput(`${wsNumbers}_used`, customerId, salesId, first.body.number));
    assert.equal(used.status, 200, JSON.stringify(used.body));
    assert.equal(used.body.data.documentNumber, first.body.number);

    const idA = `${wsNumbers}_sim_a`;
    const idB = `${wsNumbers}_sim_b`;
    const [a, b] = await Promise.all([
      command(wsNumbers, 'invoice.create', invoiceInput(idA, customerId, salesId)),
      command(wsNumbers, 'invoice.create', invoiceInput(idB, customerId, salesId)),
    ]);
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(b.status, 200, JSON.stringify(b.body));
    const numbers = [used.body.data.documentNumber, a.body.data.documentNumber, b.body.data.documentNumber];
    assert.equal(new Set(numbers).size, 3, 'three different numbers, none reused');
    assert.ok(!numbers.slice(1).includes(first.body.number), 'used issued number is never handed out again');
    const saved = await rows(wsNumbers, 'invoices');
    assert.deepEqual(saved.map(d => d.number).sort(), numbers.sort());
    const c = await command(wsNumbers, 'invoice.create', invoiceInput(`${wsNumbers}_sim_c`, customerId, salesId));
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.ok(!numbers.includes(c.body.data.documentNumber), 'the next save gets a fresh number too');
    // opening and closing the form (a preview) after the saves still reserves nothing
    const afterPreviews = await preview();
    assert.equal((await db.collection('numberingSeries').where('workspaceId', '==', wsNumbers).get()).docs.length, 1, 'only saves advance the counter');
    assert.ok(afterPreviews.body.number !== c.body.data.documentNumber);
  });

  test('six figures agree after a part payment and again after the final payment', async () => {
    const created = await command(ws, 'invoice.create', invoiceInput(`${ws}_inv1`, CUSTOMER, `${ws}_sales`));
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const invoiceId = created.body.data.documentId as string;
    assert.equal((await customerBalance()), 120_000);

    const checkSix = async (expected: number, label: string) => {
      const customer = (await db.collection('customers').doc(CUSTOMER).get()).data() as Customer;
      const invoice = (await db.collection('invoices').doc(invoiceId).get()).data() as Invoice & { id: string };
      const transactions = await rows(ws, 'transactions') as unknown as Transaction[];
      const arLedger = transactions.flatMap(t => t.lines || []).filter(l => l.accountId === accounts.ar.id)
        .reduce((sum, l) => sum + Number(l.amountCents || 0), 0);
      const statement = await loadStatement(db, ws, CUSTOMER, { startDate: '2026-01-01', endDate: '2026-12-31' });
      const invoices = await rows(ws, 'invoices') as unknown as Invoice[];
      const dashboard = partyStats(invoices, [], 'customer', '2026-12-31', 'USD').outstandingCents;
      const tb = await send('GET', `/api/v1/reports/trial-balance?workspaceId=${ws}&asOfDate=2026-12-31`);
      assert.equal(tb.status, 200, JSON.stringify(tb.body));
      const arTrial = (tb.body.accounts as Array<{ id: string; netSigned: number }>).find(a => a.id === accounts.ar.id)?.netSigned;
      assert.equal(customer.balanceCents, expected, `stored customer balance (${label})`);
      assert.equal(calculateAmountDue(invoice), expected, `invoice amount outstanding (${label})`);
      assert.equal(arLedger, expected, `accounts receivable in the ledger (${label})`);
      assert.equal(statement?.endingBalanceCents, expected, `customer statement (${label})`);
      assert.equal(dashboard, expected, `dashboard figure (${label})`);
      assert.equal(arTrial, expected, `trial balance (${label})`);
    };

    const pay = async (amountCents: number, date: string) => {
      const res = await send('POST', '/api/v1/payments', {
        workspaceId: ws, amountCents, paymentDate: date, cashAccountId: `${ws}_bank`, paymentMethod: 'bank_transfer',
        customerId: CUSTOMER, entityName: 'Juniper Bookshop',
        allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents }],
      });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    };

    await pay(50_000, '2026-10-10');
    await checkSix(70_000, 'after part payment');
    await pay(70_000, '2026-10-20');
    await checkSix(0, 'after final payment');
  });

  async function customerBalance() {
    return Number(((await db.collection('customers').doc(CUSTOMER).get()).data() as Customer).balanceCents || 0);
  }
});
