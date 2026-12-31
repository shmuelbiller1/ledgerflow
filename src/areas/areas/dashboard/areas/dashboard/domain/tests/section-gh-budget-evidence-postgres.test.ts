/**
 * #1470 G01/G02/G03/G06 on PostgreSQL and HTTP:
 * budget $600, actual $720, variance -$120; a $70 month-over-month increase is a different figure;
 * credits and split lines; FX; unassigned costs; missing budgets; paged evidence keeps exact totals;
 * revoked access is refused. Requires LF_TEST_DATABASE_URL (CI provides it).
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Firestore } from '../server/db/pgFirestore';

const url = process.env.LF_TEST_DATABASE_URL;

interface ExplainBody {
  period: { month: string; startDate: string; endDate: string };
  basis: string; currency: string;
  budget: number; actual: number; variance: number;
  totals: { budget: number; actual: number; variance: number; unbudgetedCosts: number; unbudgetedIncome: number };
  rows: Array<{ accountName: string; budget: number; actual: number; variance: number; lineCount: number;
    dimensions?: Array<{ value: string; actualCents: number; lineCount: number }>; unassignedCents?: number }>;
  lines: Array<{ key: string; transactionId: string; lineIndex: number; date: string; accountId: string; amountCents: number; dimensionValue?: string }>;
  sourceLinks: Array<{ lineKey: string; transactionId: string; lineIndex: number; openEntries: string; openSource?: string }>;
  page: { page: number; pageSize: number; totalLines: number; totalPages: number; hasMore: boolean };
  totalCents: number; entries: number;
  filter: { workspaceId: string; month: string; dimensionId?: string; value?: string; entityDimension?: boolean };
  dimensionScope?: { dimensionId: string; value: string; actualCents: number; note: string };
  missingBudgets: { accounts: Array<{ accountName: string; type: string; actualCents: number; note: string }>; costCents: number; incomeCents: number; note: string };
}

describe('#1470 G budget vs actual evidence', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const ws = `ws_budget_${suffix}`;
  const id = (name: string) => `${ws}_${name}`;
  const member = 'member-budget';
  let server: Server;
  let base = '';
  let db: Firestore;

  const get = async (path: string, uid = 'owner-budget') => {
    const res = await fetch(`${base}/api/v1/reports${path}`, { headers: { 'x-test-uid': uid } });
    return { status: res.status, body: await res.json() as ExplainBody & { message?: string } };
  };

  before(async () => {
    process.env.DATABASE_URL = url;
    const express = (await import('express')).default;
    const { reportRouter } = await import('../server/routes/reportRoutes');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({
      uid: 'owner-budget', name: 'Budget evidence', currency: 'USD', members: ['owner-budget', member],
      dimensions: [{ id: 'world', name: 'Company', isWorld: true }, { id: 'project', name: 'Project' }],
    });
    const set = (collection: string, name: string, fields: Record<string, unknown>) => db.collection(collection).doc(id(name)).set({ workspaceId: ws, ...fields });
    await set('chartAccounts', 'utilities', { name: 'Utilities', type: 'expense', code: '6100', category: 'Operating' });
    await set('chartAccounts', 'rent', { name: 'Rent', type: 'expense', code: '6200', category: 'Operating' });
    await set('chartAccounts', 'bank', { name: 'Bank', type: 'asset', code: '1000', category: 'Cash' });
    await set('budgets', 'utilities', { targetId: id('utilities'), targetType: 'account', period: 'monthly', amountCents: 60000 });
    // December USD: shared invoice 400 split two projects; unlabelled 390 less a credit of 70; rent has no budget.
    await set('transactions', 'shared', {
      date: '2026-12-04', status: 'posted', description: 'Shared utility invoice', currency: 'USD',
      lines: [{ accountId: id('utilities'), amountCents: 40000, description: 'Electric and water', dimensions: { world: 'North' },
        splitAllocations: [{ dimensions: { project: 'Project A' }, weight: 1 }, { dimensions: { project: 'Project B' }, weight: 1 }] },
      { accountId: id('bank'), amountCents: -40000 }],
    });
    await set('transactions', 'credit', {
      date: '2026-12-05', status: 'posted', description: 'Utility credit', currency: 'USD',
      lines: [{ accountId: id('utilities'), amountCents: -7000, description: 'Credit note' }, { accountId: id('bank'), amountCents: 7000 }],
    });
    await set('transactions', 'unlabelled', {
      date: '2026-12-06', status: 'posted', description: 'Unlabelled utility', currency: 'USD',
      lines: [{ accountId: id('utilities'), amountCents: 39000 }, { accountId: id('bank'), amountCents: -39000, dimensions: { world: 'North' } }],
    });
    await set('transactions', 'rent', {
      date: '2026-12-07', status: 'posted', description: 'Rent without a budget', currency: 'USD',
      lines: [{ accountId: id('rent'), amountCents: 5000 }, { accountId: id('bank'), amountCents: -5000 }],
    });
    // September has only this unbudgeted expense: evidence must still be pageable.
    await set('transactions', 'septemberRent', {
      date: '2026-09-08', status: 'posted', description: 'September rent without a budget', currency: 'USD',
      lines: [{ accountId: id('rent'), amountCents: 5000 }, { accountId: id('bank'), amountCents: -5000 }],
    });
    // November 650 -> December 720 is a $70 increase, not the $-120 variance.
    await set('transactions', 'november', {
      date: '2026-11-04', status: 'posted', description: 'November utility', currency: 'USD',
      lines: [{ accountId: id('utilities'), amountCents: 65000 }, { accountId: id('bank'), amountCents: -65000 }],
    });
    // FX: EUR 500.00 at 1.44 = USD 720.00 actual against the USD 600 budget.
    await set('transactions', 'fx', {
      date: '2027-01-09', status: 'posted', description: 'Euro utility bill', currency: 'EUR', exchangeRate: 1.44,
      lines: [{ accountId: id('utilities'), amountCents: 50000 }, { accountId: id('bank'), amountCents: -50000 }],
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid') || '') }; next(); });
    app.use('/api/v1/reports', reportRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    for (const table of ['budgets', 'transactions', 'chartAccounts', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    }
    await db.terminate();
  });

  test('G01-G03: period, basis, currency, $600/$720/-$120, dimension shares, unassigned and missing budget are exact and paged', async () => {
    const first = await get(`/budget-vs-actual/explain?workspaceId=${ws}&month=2026-12&dimensionId=project&page=1&pageSize=1&_read=g1`);
    assert.equal(first.status, 200, first.body.message);
    assert.deepEqual(first.body.period, { month: '2026-12', startDate: '2026-12-01', endDate: '2026-12-31' });
    assert.equal(first.body.basis, 'accrual');
    assert.equal(first.body.currency, 'USD');
    assert.equal(first.body.budget, 60000);
    assert.equal(first.body.actual, 72000);
    assert.equal(first.body.variance, -12000);
    assert.deepEqual(first.body.rows[0].dimensions?.map(share => [share.value, share.actualCents]), [['Project A', 20000], ['Project B', 20000], ['Unassigned', 32000]]);
    assert.equal(first.body.rows[0].unassignedCents, 32000, 'unassigned costs are reported, never spread over labels');
    assert.equal(first.body.missingBudgets.accounts.length, 1);
    assert.equal(first.body.missingBudgets.accounts[0].accountName, 'Rent');
    assert.equal(first.body.missingBudgets.accounts[0].actualCents, 5000);
    assert.match(first.body.missingBudgets.accounts[0].note, /No budget exists/);
    assert.equal(first.body.totals.unbudgetedCosts, 5000);
    assert.equal(first.body.page.totalLines, 5, 'paged evidence includes the unbudgeted rent line');
    assert.equal(first.body.page.totalPages, 5);
    assert.equal(first.body.page.hasMore, true);
    assert.equal(first.body.lines.length, 1);
    assert.equal(first.body.sourceLinks.length, 1);
    assert.match(first.body.sourceLinks[0].openEntries, /^#transactions\/transaction\//);
    assert.ok(first.body.sourceLinks[0].openSource?.startsWith('#'));
    assert.equal(first.body.lines.some(line => line.transactionId === id('credit')), false, 'one line a page: the credit is on the next');

    const second = await get(`/budget-vs-actual/explain?workspaceId=${ws}&month=2026-12&dimensionId=project&page=2&pageSize=1&_read=g2`);
    const third = await get(`/budget-vs-actual/explain?workspaceId=${ws}&month=2026-12&dimensionId=project&page=3&pageSize=1&_read=g3`);
    const fourth = await get(`/budget-vs-actual/explain?workspaceId=${ws}&month=2026-12&dimensionId=project&page=4&pageSize=1&_read=g4`);
    const fifth = await get(`/budget-vs-actual/explain?workspaceId=${ws}&month=2026-12&dimensionId=project&page=5&pageSize=1&_read=g5`);
    assert.equal(second.status, 200);
    assert.equal(third.status, 200);
    assert.equal(fourth.status, 200);
    assert.equal(fifth.status, 200);
    for (const page of [first, second, third, fourth, fifth]) {
      assert.deepEqual(page.body.totals, first.body.totals, 'exact totals are server-calculated and identical on every page');
      assert.equal(page.body.totalCents, 72000);
      assert.equal(page.body.entries, 3);
    }
    const keys = [...first.body.lines, ...second.body.lines, ...third.body.lines, ...fourth.body.lines, ...fifth.body.lines].map(line => line.key).sort();
    assert.equal(new Set(keys).size, 5, 'five pages hold every budgeted and unbudgeted source line exactly once');
    assert.equal(fifth.body.lines[0].transactionId, id('rent'), 'the unbudgeted rent line has traceable evidence');
    assert.equal(fifth.body.sourceLinks[0].transactionId, id('rent'));
    assert.equal(fifth.body.page.hasMore, false);

    const entity = await get(`/budget-vs-actual/explain?workspaceId=${ws}&month=2026-12&dimensionId=entity&value=North&_read=ge`);
    assert.equal(entity.status, 200);
    assert.equal(entity.body.filter.entityDimension, true);
    assert.equal(entity.body.filter.dimensionId, 'world');
    assert.equal(entity.body.dimensionScope?.actualCents, 40000, 'entity attribution uses the workspace entity axis');
    assert.match(entity.body.dimensionScope?.note || '', /budget is for the account, not for this dimension value/i);

    const invalid = await get(`/budget-vs-actual/explain?workspaceId=${ws}&month=2026-12&value=North&_read=gi`);
    assert.equal(invalid.status, 400, 'a value without a dimension is refused');
  });

  test('G03: a month with only an unbudgeted expense returns its source line and link on the evidence page', async () => {
    const only = await get(`/budget-vs-actual/explain?workspaceId=${ws}&month=2026-09&_read=gonly`);
    assert.equal(only.status, 200, only.body.message);
    assert.equal(only.body.actual, 0);
    assert.equal(only.body.totals.unbudgetedCosts, 5000);
    assert.equal(only.body.totals.unbudgetedIncome, 0);
    assert.equal(only.body.missingBudgets.accounts.length, 1);
    assert.equal(only.body.page.totalLines, 1);
    assert.equal(only.body.page.totalPages, 1);
    assert.equal(only.body.page.hasMore, false);
    assert.equal(only.body.lines.length, 1);
    assert.equal(only.body.lines[0].transactionId, id('septemberRent'));
    assert.equal(only.body.lines[0].amountCents, 5000);
    assert.equal(only.body.sourceLinks.length, 1);
    assert.equal(only.body.sourceLinks[0].lineKey, only.body.lines[0].key);
    assert.equal(only.body.sourceLinks[0].transactionId, id('septemberRent'));
    assert.match(only.body.sourceLinks[0].openEntries, /^#transactions\/transaction\//);
  });

  test('G06: FX credits and split lines work, and the $70 month-over-month increase is not the $-120 variance', async () => {
    const december = await get(`/budget-vs-actual/explain?workspaceId=${ws}&month=2026-12&_read=gdec`);
    const november = await get(`/budget-vs-actual/explain?workspaceId=${ws}&month=2026-11&_read=gnov`);
    const january = await get(`/budget-vs-actual/explain?workspaceId=${ws}&month=2027-01&_read=gfx`);
    assert.equal(december.status, 200);
    assert.equal(november.status, 200);
    assert.equal(january.status, 200);
    assert.equal(november.body.actual, 65000);
    assert.equal(december.body.actual, 72000);
    assert.equal(december.body.actual - november.body.actual, 7000, '$70 month-over-month increase');
    assert.equal(december.body.variance, -12000, 'variance is budget less actual, not the month-over-month change');
    assert.notEqual(december.body.variance, december.body.actual - november.body.actual);
    assert.equal(january.body.budget, 60000);
    assert.equal(january.body.actual, 72000, 'the EUR 500 line converts at 1.44 into USD 720');
    assert.equal(january.body.variance, -12000);
    assert.equal(january.body.currency, 'USD');
  });

  test('G06: revoked workspace access is refused before any budget evidence is returned', async () => {
    const allowed = await get(`/budget-vs-actual/explain?workspaceId=${ws}&month=2026-12&_read=ga`, member);
    assert.equal(allowed.status, 200);
    await db.collection('workspaces').doc(ws).update({ members: ['owner-budget'] });
    try {
      const refused = await get(`/budget-vs-actual/explain?workspaceId=${ws}&month=2026-12&_read=gr`, member);
      assert.equal(refused.status, 403);
      assert.equal(JSON.stringify(refused.body).includes('72000'), false, 'no figures leak after membership is revoked');
    } finally {
      await db.collection('workspaces').doc(ws).update({ members: ['owner-budget', member] });
    }
  });
});
