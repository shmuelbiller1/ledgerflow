/**
 * Applying a chart-of-accounts template on the server (src/server/services/templateService.ts via
 * POST /api/v1/workspaces/:id/apply-template). The database part runs with LF_TEST_DATABASE_URL.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { sanitizeTemplateAccount } from '../server/services/templateService';
import { BUSINESS_TEMPLATES } from '../lib/businessTemplates';
import type { Firestore } from '../server/db/pgFirestore';

describe('Template accounts', () => {
  test('only known account fields are kept; name and a real type are required', () => {
    assert.deepEqual(
      sanitizeTemplateAccount({ name: ' Rent ', type: 'Expense', code: '6000', hack: 'x', balanceCents: 999, workspaceId: 'other' }),
      { name: 'Rent', type: 'expense', code: '6000' },
    );
    assert.equal(sanitizeTemplateAccount({ name: 'X', type: 'magic' }), null);
    assert.equal(sanitizeTemplateAccount({ type: 'asset' }), null);
  });
});

describe('Ready-made charts', () => {
  test('each one can take an invoice, a bill and a document with tax, with every number used once', () => {
    for (const [id, template] of Object.entries(BUSINESS_TEMPLATES)) {
      const has = (type: string, name: RegExp, code?: string) => template.accounts.filter(a => a.type === type && (name.test(a.name!) || (code !== undefined && a.code === code)));
      // the accounts posting looks for (services/ledgerPost: invoicePosting, billPosting)
      assert.ok(has('asset', /receivable/i, '1100').length > 0, `${id}: customers who owe us`);
      assert.ok(has('liability', /payable|credit card/i, '2000').some(a => !/tax/i.test(a.name!)), `${id}: suppliers we owe`);
      assert.equal(has('liability', /tax/i).length, 1, `${id}: tax collected`);
      const codes = template.accounts.map(a => a.code);
      assert.equal(new Set(codes).size, codes.length, `${id}: a number used twice`);
    }
  });

  test('a list keeps its own accounts and numbers; only what is missing is added', () => {
    const restaurant = BUSINESS_TEMPLATES.hospitality.accounts;
    assert.match(restaurant.find(a => a.code === '1200')!.name!, /inventory/i);
    assert.deepEqual(restaurant.filter(a => ['Accounts Receivable', 'Accounts Payable', 'Sales Tax Payable'].includes(a.name!)).map(a => [a.code, a.name]),
      [['1100', 'Accounts Receivable'], ['2000', 'Accounts Payable'], ['2100', 'Sales Tax Payable']]);
    assert.equal(BUSINESS_TEMPLATES.construction.accounts.some(a => a.name === 'Accounts Receivable'), false, 'its progress billings account is already the one');
  });
});

const url = process.env.LF_TEST_DATABASE_URL;

describe('Applying a template', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_tpl_${crypto.randomBytes(4).toString('hex')}`;
  let server: Server;
  let base = '';
  let db: Firestore;
  const apply = async (uid: string, body: Record<string, unknown>) => {
    const res = await fetch(`${base}/api/v1/workspaces/${ws}/apply-template`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': uid }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };
  const accounts = async () => (await db.collection('chartAccounts').where('workspaceId', '==', ws).get()).docs.map(d => d.data());

  before(async () => {
    process.env.DATABASE_URL = url;
    const express = (await import('express')).default;
    const { workspaceRouter } = await import('../server/routes/workspaceRoutes');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ currency: 'USD', uid: 'owner-1', name: 'Tpl', members: ['owner-1', 'book-1'], roles: { 'book-1': 'bookkeeper' } });
    await db.collection('chartAccounts').doc(`${ws}_old`).set({ workspaceId: ws, name: 'Old account', type: 'asset' });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid')) }; next(); });
    app.use('/api/v1/workspaces', workspaceRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    for (const table of ['chartAccounts', 'transactions', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    }
    await db.terminate();
  });

  test('a bookkeeper cannot change the chart of accounts; unknown templates are refused', async () => {
    assert.equal((await apply('book-1', { templateId: 'retail' })).status, 403);
    assert.equal((await apply('owner-1', { templateId: 'nope' })).status, 404);
    assert.equal((await apply('owner-1', { templateId: 'retail', accounts: [] })).status, 400);
  });

  test('a new workspace gets the template accounts (incl. the FX rounding role) and its dashboard', async () => {
    const res = await apply('owner-1', { templateId: 'retail' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const list = await accounts();
    assert.equal(list.length, BUSINESS_TEMPLATES.retail.accounts.length);
    assert.ok(!list.some(a => a.name === 'Old account'));
    assert.ok(list.some(a => a.role === 'fx_rounding'));
    const workspace = (await db.collection('workspaces').doc(ws).get()).data();
    assert.equal(workspace?.businessType, 'retail');
    assert.deepEqual(workspace?.analyticalTopology, BUSINESS_TEMPLATES.retail.topology);
  });

  test('several templates become one chart in one write; none of their accounts is lost to a number another one uses', async () => {
    assert.equal((await apply('owner-1', { templateIds: ['hospitality', 'nope'] })).status, 404);
    assert.equal((await apply('owner-1', { templateIds: [] })).status, 400);
    assert.equal((await apply('owner-1', { templateIds: ['retail'], templateId: 'retail' })).status, 400);
    const res = await apply('owner-1', { templateIds: ['hospitality', 'logistics'] });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const names = (await accounts()).map(a => a.name);
    for (const name of ['Food Sales', 'Freight Logistics Revenue', 'Food Cost', 'Diesel & Fuel Costs']) assert.ok(names.includes(name), name);
    const codes = (await accounts()).map(a => a.code);
    assert.equal(new Set(codes).size, codes.length);
    const workspace = (await db.collection('workspaces').doc(ws).get()).data();
    assert.equal(workspace?.businessType, 'hospitality');
    assert.equal((await apply('owner-1', { templateId: 'retail' })).status, 200, 'before the first entry another list still replaces it');
  });

  test('with transactions, only missing accounts are added; AI charts never set the dashboard', async () => {
    await db.collection('transactions').doc(`${ws}_t`).set({ workspaceId: ws, date: '2026-01-01', status: 'draft', lines: [] });
    const before = (await accounts()).length;
    const res = await apply('owner-1', { accounts: [{ name: 'Rent', type: 'expense', code: '6001' }, { name: 'Sales Revenue', type: 'revenue' }, { name: 'Bad', type: 'magic' }] });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((await accounts()).length, before + (BUSINESS_TEMPLATES.retail.accounts.some(a => a.name === 'Sales Revenue') ? 1 : 2));
    const workspace = (await db.collection('workspaces').doc(ws).get()).data();
    assert.equal(workspace?.businessType, 'ai_custom');
    assert.deepEqual(workspace?.analyticalTopology, BUSINESS_TEMPLATES.retail.topology);
  });
});
