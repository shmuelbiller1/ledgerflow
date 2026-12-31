/**
 * The screens agree with each other on books made by the app's own code against a real database: invoices and bills
 * with tax, part payments, a purchase order received and billed in part, credits applied and left over, and a payment
 * voided. Ageing against the control accounts, cash against the live payments, the dashboard against the reports, and
 * the data checks finding nothing wrong. Runs when LF_TEST_DATABASE_URL is set.
 */
import './helpers/dom';
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { postInvoiceLedger } from '../services/ledgerPost/invoicePosting';
import { postBillLedger } from '../services/ledgerPost/billPosting';
import { postCreditNoteLedger, postVendorCreditLedger } from '../services/ledgerPost/creditPosting';
import type { LedgerPostContext } from '../services/ledgerPost/postingKit';
import { dashboardFigures } from '../lib/dashboardOverview';
import { runDataChecks, type CheckContext } from '../lib/dataChecks';
import { resolveAccountRole } from '../lib/accountUtils';
import type { ChartAccount, Workspace } from '../types';
import '../services/ledgerPost/postingKit';

const url = process.env.LF_TEST_DATABASE_URL;
// whole units of a two-decimal currency, in minor units
const units = (n: number) => Math.round(n * 100);

describe('Books made through the server agree on every screen', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_agree_${crypto.randomBytes(4).toString('hex')}`;
  const OWNER = 'owner-1';
  const END = '2026-05-31';
  const id = (name: string) => `${ws}_${name}`;
  let server: Server;
  let base = '';
  let db: import('../server/db/pgFirestore').Firestore;
  const realFetch = globalThis.fetch;
  const acct: Record<string, ChartAccount> = {};
  let customerId = '';
  let vendorId = '';

  const send = async (method: string, path: string, body?: unknown) => {
    const res = await realFetch(`${base}${path}`, {
      method, headers: { 'content-type': 'application/json', 'x-test-uid': OWNER }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const ok = async (path: string, body: unknown) => {
    const answer = await send('POST', path, body);
    assert.equal(answer.status, 200, `${path}: ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  const rows = async (table: string) => (await db.collection(table).where('workspaceId', '==', ws).get()).docs.map(d => ({ ...d.data(), id: d.id }));
  const context = async (): Promise<LedgerPostContext> => ({
    accounts: Object.values(acct), lockDate: null, transactions: (await rows('transactions')) as never, inventory: [], uid: OWNER,
    workspaces: [{ id: ws, uid: OWNER, name: 'Agreement Co', currency: 'USD' } as Workspace],
  });
  const stamp = { workspaceId: ws, uid: OWNER, currency: 'USD' };

  const invoice = async (name: string, date: string, netCents: number, taxCents: number) => {
    const data = {
      ...stamp, id: id(name), number: name.toUpperCase(), customerId, customerName: 'Acme', date, dueDate: '2026-06-30', status: 'sent' as const,
      amountCents: netCents + taxCents, taxAmountCents: taxCents, amountPaidCents: 0,
      items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: netCents, amountCents: netCents, accountId: acct['4000'].id }],
    };
    await postInvoiceLedger(data.id, data, ws, OWNER, { collection: 'invoices', docId: data.id, action: 'create', data }, await context());
  };
  const bill = async (name: string, date: string, netCents: number, taxCents: number, more: Record<string, unknown> = {}) => {
    const data = {
      ...stamp, id: id(name), number: name.toUpperCase(), vendorId, vendorName: 'Supply Co', date, dueDate: '2026-06-30', status: 'approved' as const,
      amountCents: netCents + taxCents, taxAmountCents: taxCents, splits: [{ accountId: acct['6000'].id, amountCents: netCents, description: 'Goods' }], ...more,
    };
    await postBillLedger(data.id, data as never, ws, OWNER, { collection: 'bills', docId: data.id, action: 'create', data }, await context());
  };
  const pay = async (side: 'invoice' | 'bill', documentId: string, amountCents: number, paymentDate: string) => (await ok('/api/v1/payments', {
    workspaceId: ws, amountCents, paymentDate, cashAccountId: acct['1000'].id, paymentMethod: 'transfer',
    ...(side === 'invoice' ? { customerId, entityName: 'Acme' } : { vendorId, entityName: 'Supply Co' }),
    allocations: [{ documentId, documentType: side, amountCents }],
  })).data as { transactionId: string; paymentId?: string };

  before(async () => {
    process.env.DATABASE_URL = url;
    const express = (await import('express')).default;
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: OWNER, name: 'Agreement Co', currency: 'USD', timezone: 'UTC', members: [OWNER] });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string; email: string } }).user = { uid: String(req.header('x-test-uid')), email: 'owner@agree.test' }; next(); });
    app.use('/api/v1/workspaces', (await import('../server/routes/workspaceRoutes')).workspaceRouter);
    app.use('/api/v1/transactions', (await import('../server/routes/transactionRoutes')).transactionRouter);
    app.use('/api/v1/documents', (await import('../server/routes/documentPostRoutes')).documentPostRouter);
    app.use('/api/v1/reports', (await import('../server/routes/reportRoutes')).reportRouter);
    app.use('/api/v1/payments', (await import('../server/routes/paymentRoutes')).paymentRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input);
      if (!target.startsWith('/')) return realFetch(input, init);
      return realFetch(`${base}${target}`, { ...init, headers: { ...(init?.headers as Record<string, string> || {}), 'x-test-uid': OWNER } });
    }) as typeof fetch;

    await ok(`/api/v1/workspaces/${ws}/import-records`, { kind: 'accounts', rows: [
      { name: 'Checking', code: '1000', type: 'Bank' },
      { name: 'Accounts Receivable', code: '1100', type: 'Accounts receivable' },
      { name: 'Accounts Payable', code: '2000', type: 'Accounts payable' },
      { name: 'Sales Tax Payable', code: '2100', type: 'Other current liability' },
      { name: 'Sales', code: '4000', type: 'Income' },
      { name: 'Office expenses', code: '6000', type: 'Expense' },
    ] });
    for (const d of await rows('chartAccounts')) acct[(d as unknown as ChartAccount).code!] = d as unknown as ChartAccount;
    await ok(`/api/v1/workspaces/${ws}/import-records`, { kind: 'customers', rows: [{ name: 'Acme' }] });
    await ok(`/api/v1/workspaces/${ws}/import-records`, { kind: 'vendors', rows: [{ name: 'Supply Co' }] });
    customerId = (await rows('customers'))[0].id;
    vendorId = (await rows('vendors'))[0].id;
  });

  after(async () => {
    globalThis.fetch = realFetch;
    server?.close();
    for (const table of ['transactions', 'invoices', 'bills', 'payments', 'creditNotes', 'vendorCredits', 'purchaseOrders', 'customers', 'vendors', 'chartAccounts', 'auditLogs', 'idempotencyKeys', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    }
    const { getSupabase } = await import('../lib/db/client');
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
    await db.terminate();
  });

  test('a month of business: taxed documents, part payments, a part-received order, credits and a voided payment', async () => {
    await invoice('inv1', '2026-05-03', units(1000), units(170));
    await invoice('inv2', '2026-05-08', units(500), units(85));
    // an order for 10, 6 of them received and billed: the order itself is no debt, only the bill is
    await db.collection('purchaseOrders').doc(id('po1')).set({
      ...stamp, poNumber: 'PO-1', vendorId, vendorName: 'Supply Co', date: '2026-05-02', status: 'partially_received', totalAmountCents: units(1000),
      items: [{ id: 'p1', description: 'Widgets', quantity: 10, unitPriceCents: units(100), totalCents: units(1000), receivedQuantity: 6 }],
    });
    await bill('bill1', '2026-05-10', units(600), units(102), { metadata: { poId: id('po1'), poNumber: 'PO-1' } });
    await bill('bill2', '2026-05-12', units(250), 0);

    await pay('invoice', id('inv1'), units(700), '2026-05-15');
    await pay('bill', id('bill1'), units(302), '2026-05-16');
    const mistake = await pay('invoice', id('inv2'), units(100), '2026-05-17');
    const { paymentId } = mistake;
    assert.ok(paymentId);
    await ok(`/api/v1/payments/${paymentId}/void`, { workspaceId: ws });

    // one of the 6 goes back: a vendor credit, part of it used on the bill and part left over
    const vendorCredit = {
      ...stamp, id: id('vc1'), number: 'VC-1', vendorId, vendorName: 'Supply Co', date: '2026-05-18', status: 'open' as const,
      amountCents: units(117), taxAmountCents: units(17), splits: [{ accountId: acct['6000'].id, amountCents: units(100), description: 'Return' }],
    };
    await postVendorCreditLedger(vendorCredit.id, vendorCredit as never, ws, OWNER, { collection: 'vendorCredits', docId: vendorCredit.id, action: 'create', data: vendorCredit }, await context());
    await ok('/api/v1/payments/credits/apply', { workspaceId: ws, kind: 'vendor', creditId: vendorCredit.id, documentId: id('bill1'), amountCents: units(50), date: '2026-05-19' });
    const creditNote = {
      ...stamp, id: id('cn1'), number: 'CN-1', customerId, customerName: 'Acme', date: '2026-05-20', status: 'open' as const,
      amountCents: units(117), taxAmountCents: units(17), items: [{ id: 'c1', description: 'Allowance', quantity: 1, rateCents: units(100), amountCents: units(100), accountId: acct['4000'].id }],
    };
    await postCreditNoteLedger(creditNote.id, creditNote as never, ws, OWNER, { collection: 'creditNotes', docId: creditNote.id, action: 'create', data: creditNote }, await context());
    await ok('/api/v1/payments/credits/apply', { workspaceId: ws, kind: 'customer', creditId: creditNote.id, documentId: id('inv1'), amountCents: units(40), date: '2026-05-21' });

    const report = async (path: string) => (await send('GET', `/api/v1/reports${path}${path.includes('?') ? '&' : '?'}workspaceId=${ws}`)).body;
    const accounts = Object.values(acct);
    const transactions = await rows('transactions') as never as CheckContext['transactions'];
    const figures = dashboardFigures(accounts, transactions, { startDate: '2026-05-01', endDate: END }, 'USD');
    const balanceOf = (code: string) => transactions.flatMap(t => (t as never as { status?: string; lines: Array<{ accountId: string; amountCents: number }> }).status === 'void' ? [] : (t as never as { lines: Array<{ accountId: string; amountCents: number }> }).lines)
      .filter(l => l.accountId === acct[code].id).reduce((sum, l) => sum + l.amountCents, 0);

    // the control accounts: what is still open on documents, less the credit not yet used on any
    // inv1 1170 - 700 - 40 = 430; inv2 585 (its payment was voided); credit note 117 - 40 = 77 unused
    assert.equal(Math.abs(balanceOf('1100')), units(430 + 585 - 77), 'receivables account');
    // bill1 702 - 302 - 50 = 350; bill2 250; vendor credit 117 - 50 = 67 unused
    assert.equal(Math.abs(balanceOf('2000')), units(350 + 250 - 67), 'payables account');
    const invoices = await rows('invoices') as never as CheckContext['invoices'];
    const bills = await rows('bills') as never as CheckContext['bills'];
    const stillDue = (docs: Array<{ amountCents: number; amountPaidCents?: number }>) => docs.reduce((sum, d) => sum + d.amountCents - (d.amountPaidCents || 0), 0);
    assert.deepEqual([stillDue(invoices as never), stillDue(bills as never)], [units(430 + 585), units(350 + 250)], 'the documents say the same is due');

    // cash is the live payments only: 700 in, 302 out; the voided 100 is not there
    assert.equal(balanceOf('1000'), units(700 - 302));
    assert.equal(figures.cash, units(700 - 302), 'dashboard cash');
    const sheet = await report(`/balance-sheet?endDate=${END}`);
    const profit = await report(`/profit-and-loss?startDate=2026-05-01&endDate=${END}`);
    assert.equal(sheet.isBalanced, true);
    assert.equal(figures.balanced, true);
    // sales 1500 less the credit's 100; expenses 850 less the return's 100
    assert.equal(profit.netIncome, units(1400 - 750));
    assert.equal(figures.profit, profit.netIncome, 'dashboard profit');
    assert.equal(figures.revenue, profit.income.total, 'dashboard income');
    assert.equal(sheet.netIncome, profit.netIncome, 'balance sheet profit');
    assert.equal(figures.networth, sheet.totalAssets - sheet.totalLiabilities);
    assert.equal(accounts.filter(a => resolveAccountRole(a) === 'cash').length, 1);

    const books = {
      transactions, accounts, invoices, bills, recurring: [], today: END, baseCurrency: 'USD',
      creditNotes: await rows('creditNotes'), vendorCredits: await rows('vendorCredits'), payments: await rows('payments'),
      paymentAllocations: await rows('paymentAllocations'),
    } as never as CheckContext;
    const wrong = (ctx: CheckContext) => runDataChecks(ctx).filter(f => f.severity !== 'low').map(f => f.checkId);
    assert.deepEqual(wrong(books), [], 'the data checks find nothing wrong');
    // and they do look: take one bill's entry away and the payables account no longer matches its documents
    const without = transactions.filter(t => (t as never as { metadata?: { billId?: string; paymentId?: string } }).metadata?.billId !== id('bill2'));
    assert.equal(without.length, transactions.length - 1);
    assert.ok(wrong({ ...books, transactions: without }).includes('control-balance'), 'a missing bill entry is reported');
  });
});
