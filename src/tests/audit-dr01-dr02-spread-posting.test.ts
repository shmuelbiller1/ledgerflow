/**
 * Audit DR-01 / DR-02 (deferrals review, 22 Nov 2026, PR #1002), as acceptance tests. The real
 * document, spread and report routers run against synthetic isolated Postgres.
 *
 * DR-01: a $100 + $10 tax invoice may defer only the $100 its journal put on Sales. Deferring the
 * $110 gross used to book Sales −$10 (February income −$10) and $110 of Deferred Revenue.
 * DR-02: a $1,200 invoice spread over March–May must not be edited down to $300 while the spread is
 * active (it used to leave February income −$900 and March +$400). Undoing the spread frees it.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { auditDbValid, cleanupAuditWorkspace, startAuditApp, type AuditApp, type ChartAcc } from './helpers/auditTestApp';

const accounts: ChartAcc[] = [
  { key: 'ar', name: 'Accounts Receivable', type: 'asset', category: 'Receivables' },
  { key: 'cash', name: 'Cash', type: 'asset', category: 'Cash' },
  { key: 'sales', name: 'Sales', type: 'revenue', category: 'Revenue' },
  { key: 'tax', name: 'Sales Tax Payable', type: 'liability', category: 'Taxes' },
  { key: 'deferred', name: 'Deferred Revenue', type: 'liability', category: 'Current Liabilities' },
  { key: 'ap', name: 'Accounts Payable', type: 'liability', category: 'Payables' },
  { key: 'ins', name: 'Insurance', type: 'expense', category: 'Operating Expenses' },
  { key: 'pre', name: 'Prepaid Expenses', type: 'asset', category: 'Current Assets' },
];

async function routes(): Promise<Array<[string, unknown]>> {
  const { documentPostRouter } = await import('../server/routes/documentPostRoutes');
  const { prepaidRouter, revenueSpreadRouter } = await import('../server/routes/prepaidRoutes');
  const { reportRouter } = await import('../server/routes/reportRoutes');
  return [
    ['/api/v1/documents', documentPostRouter],
    ['/api/v1/workspaces/:workspaceId/invoices', revenueSpreadRouter],
    ['/api/v1/workspaces/:workspaceId/bills', prepaidRouter],
    ['/api/v1/reports', reportRouter],
  ];
}

async function raw(app: AuditApp, path: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${app.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json() as Record<string, unknown> };
}

async function finish(app: AuditApp): Promise<void> {
  await app.close();
  await app.db.pool.query('delete from public."invoices" where workspace_id=$1', [app.ws]);
  await app.db.pool.query('delete from public."bills" where workspace_id=$1', [app.ws]);
  await cleanupAuditWorkspace(app.db, app.ws);
}

const income = async (app: AuditApp, start: string, end: string, nonce: string) =>
  ((await app.call(`/api/v1/reports/profit-and-loss?workspaceId=${app.ws}&startDate=${start}&endDate=${end}&_read=${nonce}`)) as { income: { total: number } }).income.total;

describe('audit DR-01 / DR-02: a spread follows the document posting', { skip: !auditDbValid && 'dedicated local audit database required' }, () => {
  test('DR-01: the tax on an invoice cannot be spread as revenue; the net $100 can', async () => {
    const app = await startAuditApp('dr01', accounts, await routes());
    const { ws, id, call } = app;
    try {
      await call(`/api/v1/documents/invoices/${id('invoice')}/post`, { workspaceId: ws, action: 'create', data: {
        id: id('invoice'), workspaceId: ws, customerId: 'c', customerName: 'Customer', number: 'I-1', date: '2026-02-01', dueDate: '2026-03-01',
        status: 'sent', currency: 'USD', amountCents: 11000, taxAmountCents: 1000, taxVersion: 2, taxInclusive: true,
        items: [{ id: 'l1', description: 'Service', quantity: 1, rateCents: 10000, amountCents: 10000, accountId: id('sales') }],
      } });
      const spreadPath = `/api/v1/workspaces/${ws}/invoices/${id('invoice')}/spread`;
      const gross = await raw(app, spreadPath, { revenueAccountId: id('sales'), deferredAccountId: id('deferred'), amountCents: 11000, months: 2, startMonth: '2026-03' });
      assert.equal(gross.status, 400, JSON.stringify(gross.data));
      assert.match(String(gross.data.message), /\$100\.00/, 'the refusal names the $100 that can be spread');
      const wrongAccount = await raw(app, spreadPath, { revenueAccountId: id('cash'), deferredAccountId: id('deferred'), amountCents: 5000, months: 2, startMonth: '2026-03' });
      assert.equal(wrongAccount.status, 400, 'an account that is not income is refused');

      await call(spreadPath, { revenueAccountId: id('sales'), deferredAccountId: id('deferred'), amountCents: 10000, months: 2, startMonth: '2026-03' });
      assert.equal(await income(app, '2026-02-01', '2026-02-28', 'feb'), 0, 'February income is $0, not −$10');
      assert.equal(await income(app, '2026-03-01', '2026-03-31', 'mar'), 5000, 'March recognises $50');
      assert.equal(await income(app, '2026-04-01', '2026-04-30', 'apr'), 5000, 'April recognises $50');
      const txs = (await app.db.collection('transactions').where('workspaceId', '==', ws).get()).docs.map(d => d.data())
        .filter(t => String(t.date) <= '2026-02-28' && t.status !== 'void');
      const balance = (key: string) => txs.flatMap(t => t.lines as Array<{ accountId: string; amountCents: number }>)
        .filter(l => l.accountId === id(key)).reduce((s, l) => s + l.amountCents, 0);
      assert.deepEqual([balance('ar'), balance('sales'), balance('tax'), balance('deferred')], [11000, 0, -1000, -10000]);
    } finally {
      await finish(app);
    }
  });

  test('DR-02: a spread invoice refuses an amount edit until the spread is undone', async () => {
    const app = await startAuditApp('dr02', accounts, await routes());
    const { ws, id, call } = app;
    const invoice = (amountCents: number, description: string) => ({
      id: id('inv'), workspaceId: ws, customerId: 'cust', customerName: 'Acme Corp', number: 'INV-1', date: '2026-02-01', dueDate: '2026-03-01',
      status: 'sent', currency: 'USD', amountCents, taxAmountCents: 0,
      items: [{ id: 'l1', description, quantity: 1, rateCents: amountCents, amountCents, accountId: id('sales') }],
    });
    const postPath = `/api/v1/documents/invoices/${id('inv')}/post`;
    try {
      await call(postPath, { workspaceId: ws, action: 'create', data: invoice(120_000, 'Annual plan') });
      await call(`/api/v1/workspaces/${ws}/invoices/${id('inv')}/spread`, { revenueAccountId: id('sales'), deferredAccountId: id('deferred'), amountCents: 120_000, months: 3, startMonth: '2026-03' });

      const edit = await raw(app, postPath, { workspaceId: ws, action: 'update', data: invoice(30_000, 'Reduced plan') });
      assert.equal(edit.status, 409, JSON.stringify(edit.data));
      assert.match(String(edit.data.error), /spread over months/i);
      const voiding = await raw(app, postPath, { workspaceId: ws, action: 'update', data: { ...invoice(120_000, 'Annual plan'), status: 'void' } });
      assert.equal(voiding.status, 409, 'voiding under an active spread is refused too');

      // a field the posting does not use still saves
      await call(postPath, { workspaceId: ws, action: 'update', data: { ...invoice(120_000, 'Annual plan'), dueDate: '2026-03-15' } });

      assert.equal(await income(app, '2026-02-01', '2026-02-28', 'feb1'), 0, 'February income stays $0, never −$900');
      assert.equal(await income(app, '2026-03-01', '2026-03-31', 'mar1'), 40_000);

      // undo the spread, then the edit is allowed and the books follow the $300 invoice
      await call(`/api/v1/workspaces/${ws}/invoices/${id('inv')}/spread/undo`, {});
      await call(postPath, { workspaceId: ws, action: 'update', data: invoice(30_000, 'Reduced plan') });
      assert.equal(await income(app, '2026-02-01', '2026-02-28', 'feb2'), 30_000);
      assert.equal(await income(app, '2026-03-01', '2026-03-31', 'mar2'), 0);
    } finally {
      await finish(app);
    }
  });

  test('review #1062: retainage on an invoice and self-assessed tax on a bill are journal inputs too', async () => {
    const app = await startAuditApp('dr02b', accounts, await routes());
    const { ws, id, call } = app;
    const invoice = { id: id('inv'), workspaceId: ws, customerId: 'cust', customerName: 'Acme Corp', number: 'INV-2', date: '2026-02-01', dueDate: '2026-03-01',
      status: 'sent', currency: 'USD', amountCents: 120_000, taxAmountCents: 0,
      items: [{ id: 'l1', description: 'Annual plan', quantity: 1, rateCents: 120_000, amountCents: 120_000, accountId: id('sales') }] };
    const bill = { id: id('bill'), workspaceId: ws, vendorId: 'v', vendorName: 'Shield Insurance', number: 'B-2', date: '2026-02-01', dueDate: '2026-03-01',
      status: 'approved', currency: 'USD', amountCents: 60_000, taxAmountCents: 0,
      splits: [{ id: 's1', description: 'Policy', amountCents: 60_000, accountId: id('ins') }] };
    try {
      await call(`/api/v1/documents/invoices/${id('inv')}/post`, { workspaceId: ws, action: 'create', data: invoice });
      await call(`/api/v1/workspaces/${ws}/invoices/${id('inv')}/spread`, { revenueAccountId: id('sales'), deferredAccountId: id('deferred'), amountCents: 120_000, months: 3, startMonth: '2026-03' });
      const retainage = await raw(app, `/api/v1/documents/invoices/${id('inv')}/post`, { workspaceId: ws, action: 'update', data: { ...invoice, retainageCents: 12_000 } });
      assert.equal(retainage.status, 409, JSON.stringify(retainage.data));
      assert.match(String(retainage.data.error), /retainageCents/);

      await call(`/api/v1/documents/bills/${id('bill')}/post`, { workspaceId: ws, action: 'create', data: bill });
      await call(`/api/v1/workspaces/${ws}/bills/${id('bill')}/spread`, { expenseAccountId: id('ins'), prepaidAccountId: id('pre'), amountCents: 60_000, months: 6, startMonth: '2026-02' });
      const selfAssessed = await raw(app, `/api/v1/documents/bills/${id('bill')}/post`, { workspaceId: ws, action: 'update', data: { ...bill, selfAssessedTaxCents: 4_200 } });
      assert.equal(selfAssessed.status, 409, JSON.stringify(selfAssessed.data));
      assert.match(String(selfAssessed.data.error), /selfAssessedTaxCents/);
      // the same edits are accepted with the spreads undone
      await call(`/api/v1/workspaces/${ws}/bills/${id('bill')}/spread/undo`, {});
      await call(`/api/v1/documents/bills/${id('bill')}/post`, { workspaceId: ws, action: 'update', data: { ...bill, selfAssessedTaxCents: 4_200 } });
    } finally {
      await finish(app);
    }
  });

  test('review #1062: a document with no journal of its own cannot be spread until it is reposted', async () => {
    const app = await startAuditApp('dr01b', accounts, await routes());
    const { ws, id, call } = app;
    const bill = { workspaceId: ws, vendorId: 'v', vendorName: 'Shield Insurance', number: 'B-3', date: '2026-02-01', dueDate: '2026-03-01',
      status: 'approved', currency: 'USD', amountCents: 60_000, taxAmountCents: 0,
      splits: [{ id: 's1', description: 'Policy', amountCents: 60_000, accountId: id('ins') }] };
    const spreadPath = `/api/v1/workspaces/${ws}/bills/${id('bill')}/spread`;
    const spread = { expenseAccountId: id('ins'), prepaidAccountId: id('pre'), amountCents: 60_000, months: 6, startMonth: '2026-02' };
    try {
      // saved without its posting (an import, or a journal voided by hand)
      await app.db.collection('bills').doc(id('bill')).set(bill);
      const unchecked = await raw(app, spreadPath, spread);
      assert.equal(unchecked.status, 409, JSON.stringify(unchecked.data));
      assert.match(String(unchecked.data.message), /no posted journal.*Repost/);
      const entries = (await app.db.collection('transactions').where('workspaceId', '==', ws).get()).docs;
      assert.equal(entries.length, 0, 'nothing was booked');

      // reposting builds its journal from the bill; then the spread is checked against it and accepted
      await call(`/api/v1/documents/bills/${id('bill')}/post`, { workspaceId: ws, action: 'update', data: { id: id('bill'), ...bill } });
      assert.equal((await raw(app, spreadPath, { ...spread, amountCents: 60_001 })).status, 400, 'still no more than the journal put on Insurance');
      await call(spreadPath, spread);
    } finally {
      await finish(app);
    }
  });
  test('hard budget: concurrent bill spreads cannot jointly overspend a future month', async () => {
    const app = await startAuditApp('spreadbudget', accounts, await routes());
    const { ws, id, call, db } = app;
    try {
      for (const name of ['a', 'b']) {
        const billId = id(name);
        await call(`/api/v1/documents/bills/${billId}/post`, { workspaceId: ws, action: 'create', data: {
          id: billId, workspaceId: ws, vendorId: 'v', vendorName: 'Insurance', number: name, date: '2026-02-01',
          dueDate: '2026-02-28', status: 'approved', currency: 'USD', amountCents: 12000, taxAmountCents: 0,
          splits: [{ id: 's1', description: 'Policy', amountCents: 12000, accountId: id('ins') }],
        } });
      }
      await db.collection('budgets').doc(id('cap')).set({
        workspaceId: ws, targetType: 'account', targetId: id('ins'), period: '2026-03', amountCents: 10000, createdAt: '2026-03-01',
      });
      await db.collection('workspaces').doc(ws).update({ budgetControl: 'block' });
      const results = await Promise.all(['a', 'b'].map(name => raw(app, `/api/v1/workspaces/${ws}/bills/${id(name)}/spread`, {
        expenseAccountId: id('ins'), prepaidAccountId: id('pre'), amountCents: 12000, months: 2, startMonth: '2026-03',
      })));
      assert.deepEqual(results.map(r => r.status).sort((x, y) => x - y), [200, 409], JSON.stringify(results));
      const rows = (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.map(d => d.data());
      const recognition = rows.filter(e => e.metadata?.type === 'prepaid-recognition');
      assert.equal(recognition.length, 2, 'only one schedule was posted');
      const march = recognition.filter(e => String(e.date).startsWith('2026-03'));
      assert.equal(march.flatMap(e => e.lines as Array<{ accountId: string; amountCents: number }>).filter(l => l.accountId === id('ins')).reduce((s, l) => s + l.amountCents, 0), 6000);
      const bills = await Promise.all(['a', 'b'].map(name => db.collection('bills').doc(id(name)).get()));
      assert.equal(bills.filter(b => b.data()?.prepaidSchedule).length, 1);
    } finally {
      await db.collection('budgets').doc(id('cap')).delete();
      await finish(app);
    }
  });

});
