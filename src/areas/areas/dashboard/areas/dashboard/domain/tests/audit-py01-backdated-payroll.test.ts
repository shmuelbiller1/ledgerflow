/**
 * Review #1062 on PY-01: the year to date the capped taxes run on is cumulative, so run order matters.
 *  - A run dated before a processed run of the same year for the same people is refused (a December run at
 *    FUTA $42, then a January run posted after it at $30, used to book $72 against the $42 cap).
 *  - Undo is refused while a later run stands on the run's wages; in reverse date order it works.
 *  - A waiting run is not approved under a later run posted while it waited.
 *  - A year with provider-imported payroll is refused (imports hold totals, not each person's wages).
 * Runs against the real routes when LF_TEST_DATABASE_URL is set.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Firestore } from '../server/db/pgFirestore';
import { computePeriodPayroll } from '../areas/payroll/domain/payroll-engine';
import type { Employee } from '../types';

const url = process.env.LF_TEST_DATABASE_URL;
const pat: Employee = {
  id: 'pat', uid: 'owner-1', workspaceId: 'w', name: 'Pat', role: 'Staff', salaryCents: 9_600_000, payFrequency: 'Monthly',
  status: 'Active', createdAt: '2026-01-01', state: 'TX', filingStatus: 'Single',
};

describe('Backdated pay runs (database)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_backpay_${crypto.randomBytes(4).toString('hex')}`;
  const id = (n: string) => `${ws}_${n}`;
  let db: Firestore;
  let server: Server;
  let base = '';
  const body = (date: string) => ({ date, bankAccountId: id('bank'), wagesAccountId: id('wages'), taxExpenseAccountId: id('ptax'), liabilitiesAccountId: id('liab') });
  const call = async (uid: string, method: string, path = '', data?: unknown) => {
    const res = await fetch(`${base}/api/v1/workspaces/${ws}/pay-runs${path}`, { method, headers: { 'content-type': 'application/json', 'x-test-uid': uid }, ...(data ? { body: JSON.stringify(data) } : {}) });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };
  const message = (r: { body: Record<string, unknown> }) => String(r.body.message ?? r.body.error ?? JSON.stringify(r.body));
  const run = async (runId: string) => (await db.collection('payRuns').doc(runId).get()).data()!;
  const entries = async () => (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.filter(d => d.data().status !== 'void').length;

  before(async () => {
    process.env.DATABASE_URL = url;
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: 'owner-1', name: 'Backdated Co', currency: 'USD', payrollPosting: true, members: ['owner-1', 'acct-1'], roles: { 'acct-1': 'accountant' } });
    const acc = (n: string, fields: Record<string, unknown>) => db.collection('chartAccounts').doc(id(n)).set({ workspaceId: ws, uid: 'owner-1', balanceCents: 0, isActive: true, ...fields });
    await acc('bank', { code: '1000', name: 'Checking', type: 'asset', category: 'Cash' });
    await acc('wages', { code: '6000', name: 'Wages', type: 'expense' });
    await acc('ptax', { code: '6010', name: 'Payroll tax', type: 'expense' });
    await acc('liab', { code: '2100', name: 'Payroll liabilities', type: 'liability' });
    await db.collection('employees').doc(id('pat')).set({ ...pat, id: undefined, workspaceId: ws });
    const express = (await import('express')).default;
    const { workspaceRouter } = await import('../server/routes/workspaceRoutes');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid')) }; next(); });
    app.use('/api/v1/workspaces', workspaceRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    for (const table of ['transactions', 'payRuns', 'employees', 'chartAccounts', 'auditLogs', 'notifications', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    await db.terminate();
  });

  // $8,000 a month: the first run of the year meets the whole $7,000 FUTA base ($42) and $8,000 of TX's $9,000 SUTA base
  const january = computePeriodPayroll(pat, '2026-01-15', 0);
  const december = computePeriodPayroll(pat, '2026-12-15', 800_000);

  test('reverse order: the January run is refused under December; undo runs in reverse date order', async () => {
    assert.equal(january.employerFutaCents, 4_200);
    assert.equal(december.employerFutaCents, 0, 'after January the FUTA base is used up');
    const dec = await call('owner-1', 'POST', '', body('2026-12-15'));
    assert.equal(dec.status, 200, message(dec));
    const decLine = (await run(String(dec.body.payRunId))).employees[0];
    assert.equal(decLine.employerTaxCents, january.totalEmployerTaxCents, 'posted first, December carried the whole $42 FUTA');

    const before = await entries();
    const jan = await call('owner-1', 'POST', '', body('2026-01-15'));
    assert.equal(jan.status, 409, message(jan));
    assert.match(message(jan), /2026-12-15.*Undo the later run first/);
    assert.equal(await entries(), before, 'nothing posted: no second $30 FUTA');

    // undo December, then post in date order: the year's FUTA is $42, once
    assert.equal((await call('owner-1', 'DELETE', `/${String(dec.body.payRunId)}`)).status, 200);
    const jan2 = await call('owner-1', 'POST', '', body('2026-01-15'));
    assert.equal(jan2.status, 200, message(jan2));
    const dec2 = await call('owner-1', 'POST', '', body('2026-12-15'));
    assert.equal(dec2.status, 200, message(dec2));
    assert.equal((await run(String(jan2.body.payRunId))).employees[0].employerTaxCents, january.totalEmployerTaxCents);
    assert.equal((await run(String(dec2.body.payRunId))).employees[0].employerTaxCents, december.totalEmployerTaxCents, 'December on January\'s year to date');

    // undoing January under December would leave December's taxes worked on wages that are gone
    const under = await call('owner-1', 'DELETE', `/${String(jan2.body.payRunId)}`);
    assert.equal(under.status, 409, message(under));
    assert.match(message(under), /2026-12-15.*undo it first/);
    assert.equal((await call('owner-1', 'DELETE', `/${String(dec2.body.payRunId)}`)).status, 200);
    assert.equal((await call('owner-1', 'DELETE', `/${String(jan2.body.payRunId)}`)).status, 200);
  });

  test('two runs on one date: the later-posted one is undone first', async () => {
    const first = await call('owner-1', 'POST', '', body('2026-03-31'));
    const bonus = await call('owner-1', 'POST', '', { ...body('2026-03-31'), again: true });
    assert.deepEqual([first.status, bonus.status], [200, 200]);
    assert.equal((await call('owner-1', 'DELETE', `/${String(first.body.payRunId)}`)).status, 409, 'the bonus run was worked out on it');
    assert.equal((await call('owner-1', 'DELETE', `/${String(bonus.body.payRunId)}`)).status, 200);
    assert.equal((await call('owner-1', 'DELETE', `/${String(first.body.payRunId)}`)).status, 200);
  });

  test('re-approval: a waiting run is not approved under a later run posted while it waited', async () => {
    assert.equal((await call('owner-1', 'PUT', '/approval', { required: true })).status, 200);
    try {
      const waiting = await call('acct-1', 'POST', '', body('2026-05-15'));
      assert.equal(waiting.status, 200, message(waiting));
      const later = await call('owner-1', 'POST', '', body('2026-06-15'));
      assert.equal(later.status, 200, message(later));
      const approve = await call('owner-1', 'POST', `/${String(waiting.body.payRunId)}/approve`, {});
      assert.equal(approve.status, 409, message(approve));
      assert.match(message(approve), /2026-06-15/);
      assert.equal((await run(String(waiting.body.payRunId))).status, 'awaiting_approval', 'nothing was posted');
      // undo the later run: then it is approved, and the June run is prepared again on top of it
      assert.equal((await call('owner-1', 'DELETE', `/${String(later.body.payRunId)}`)).status, 200);
      assert.equal((await call('owner-1', 'POST', `/${String(waiting.body.payRunId)}/approve`, {})).status, 200);
      assert.equal((await call('owner-1', 'POST', '', body('2026-06-15'))).status, 200);
    } finally {
      await call('owner-1', 'PUT', '/approval', { required: false });
    }
  });

  test('payroll is US dollars: books in another currency are refused, nothing posted', async () => {
    await db.collection('workspaces').doc(ws).update({ currency: 'JPY' });
    try {
      const before = await entries();
      const yen = await call('owner-1', 'POST', '', body('2026-07-15'));
      assert.equal(yen.status, 409, message(yen));
      assert.match(message(yen), /US federal tables in dollars; these books are kept in JPY/);
      assert.equal(await entries(), before);
    } finally {
      await db.collection('workspaces').doc(ws).update({ currency: 'USD' });
    }
  });

  test('imported payroll in the year: the automatic run is refused, never estimated from the import totals', async () => {
    const imported = { workspaceId: ws, date: '2026-08-31', status: 'approved', type: 'journal', currency: 'USD', description: 'Payroll 2026-08-31 (Gusto)',
      metadata: { type: 'payroll-import', provider: 'gusto', payDate: '2026-08-31', grossCents: 800_000, people: 1 },
      lines: [{ accountId: id('wages'), amountCents: 800_000 }, { accountId: id('bank'), amountCents: -800_000 }] };
    await db.collection('transactions').doc(id('import')).set(imported);
    await db.collection('transactions').doc(id('import2025')).set({ ...imported, date: '2025-08-31', metadata: { ...imported.metadata, payDate: '2025-08-31' } });
    const refused = await call('owner-1', 'POST', '', body('2026-09-15'));
    assert.equal(refused.status, 409, message(refused));
    assert.match(message(refused), /imported from your payroll provider \(2026-08-31\)/);
    assert.doesNotMatch(message(refused), /2025/, 'another year\'s import is not this year\'s basis');
    // once the import is reversed it is no longer part of the year
    await db.collection('transactions').doc(id('import')).update({ reversalEventId: 'rev-1' });
    const allowed = await call('owner-1', 'POST', '', body('2026-09-15'));
    assert.equal(allowed.status, 200, message(allowed));
  });
});
