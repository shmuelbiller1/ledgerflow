/**
 * QT1 (#1337 / FINDINGS PR-017) on real PostgreSQL: the monthly entry quota holds where it must — inside the
 * save's own serializable transaction, against a real serializable database.
 *
 * The in-memory suite (`qt1-monthly-api-quota.test.ts`) pins the counter's arithmetic and its serialization
 * contract against a store that serializes transactions by construction. That is not evidence about the
 * database: this suite runs the real command-level paths (`journal.create`, `journal.bulk`), the legacy
 * `POST /transactions` route and the admission middleware against the CI PostgreSQL fixture, and asserts
 *  - two creates contending for the last slot: exactly one commits, the other is refused, and the ledger holds
 *    exactly one entry — never two, never a partial batch;
 *  - a batch larger than the remaining quota is refused whole, writing none of its rows;
 *  - the counter is not refunded by an edit, and the usage screen reads the same counter the refusal did.
 *
 * The batch cases at the end run against the real HTTP routes (`POST /transactions`, `/batch-create`), whose
 * handler goes through the legacy executor: that path takes the slot in the same transaction too, and the test
 * is written so a regression there fails rather than 500s.
 *
 * Skips without `LF_TEST_DATABASE_URL` (the CI fixture provides it); never point it at a production database.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import type { Request as ExpressRequest } from 'express';
import { bootSec13LiveContext } from './helpers/sec13RouteMatrix';
import { fakeRequest } from './helpers/commandTestUtils';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { journalCreateCommand } from '../server/commands/ledger';
import { journalEditCommand } from '../server/commands/journalEdit';
import { requirePlanCapacity } from '../server/middleware/planCapacity';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { monthlyEntriesUsed, quotaMeterId } from '../server/quotaMeter';

const tag = crypto.randomBytes(4).toString('hex');

/** The counter's row id for the current UTC month. */
const currentMeterId = (ws: string) => quotaMeterId(ws, new Date().toISOString().slice(0, 7));

/** A two-line journal the create command accepts. */
const journal = (id: string, ws: string, date = '2026-12-02') => ({
  transaction: {
    id, workspaceId: ws, date, description: 'Quota test', currency: 'USD', exchangeRate: 1, status: 'completed', type: 'actual',
    lines: [{ accountId: `${ws}_cash`, amountCents: 100 }, { accountId: `${ws}_expense`, amountCents: -100 }],
  },
});

test('QT1 on PostgreSQL: the monthly entry quota holds under concurrent creates, whole batches, and edits', { skip: !process.env.LF_TEST_DATABASE_URL }, async () => {
  const ctx = await bootSec13LiveContext(`qt1pg${tag}`);
  try {
    const { db } = ctx;
    const user = { uid: ctx.uids.ownerA, email: 'qt1@ledgerflow.test', aal: 'aal2' as const, auth_time: Math.floor(Date.now() / 1000) };
    const deps = { getDb: () => db, auditWriter: async () => 'test-audit', outboxWriter: false as const, checkCapacity: async () => {} };
    for (const [suffix, type] of [['cash', 'asset'], ['expense', 'expense']] as const) {
      await ctx.seedAccount(ctx.wsA, `${ctx.wsA}_${suffix}`, suffix === 'cash' ? '1000' : '5000', suffix, type);
    }
    // the harness workspace is seeded with free access (bypassBilling), which lifts this gate as it lifts the
    // others; this tenant pays. One entry costs 100 cents of the field, so a cap of N entries is N * 100.
    await db.collection('workspaces').doc(ctx.wsA).update({ bypassBilling: false, apiQuotaMonthlyLimitCents: 100 });
    assert.equal((await db.collection('workspaces').doc(ctx.wsA).get()).data()?.bypassBilling, false, 'the quota gate is live for this workspace');
    const meterId = currentMeterId(ctx.wsA);
    const cap = async (entries: number) => db.collection('workspaces').doc(ctx.wsA).update({ apiQuotaMonthlyLimitCents: entries * 100 });
    const used = () => monthlyEntriesUsed(db, ctx.wsA);
    const ledgerCount = async () => (await db.pool.query<{ c: number }>(
      'SELECT count(*)::int AS c FROM public."transactions" WHERE workspace_id = $1', [ctx.wsA])).rows[0].c;
    const run = (definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown, idempotencyKey: string) =>
      runRegisteredCommand(fakeRequest(user, input, idempotencyKey), { definition, workspaceId: ctx.wsA, input }, deps);

    // ---- two creates contending for the LAST slot of a one-entry month ---------------------------------
    assert.equal((await run(journalCreateCommand, journal(`qt1_${tag}_a`, ctx.wsA), `idem_qt1_${tag}_a`)).ok, true);
    assert.equal(await used(), 1, 'the save took exactly one slot');
    const contenders = await Promise.all([
      run(journalCreateCommand, journal(`qt1_${tag}_b`, ctx.wsA), `idem_qt1_${tag}_b`),
      run(journalCreateCommand, journal(`qt1_${tag}_c`, ctx.wsA), `idem_qt1_${tag}_c`),
    ]);
    assert.equal(contenders.filter(r => r.ok).length, 0, `both contenders must be refused: ${JSON.stringify(contenders)}`);
    for (const r of contenders) {
      assert.equal(r.status, 402);
      assert.equal((r as { code?: string }).code, 'PLAN_CAPACITY_EXCEEDED');
    }
    assert.equal(await ledgerCount(), 1, 'a refused save writes nothing to the ledger');
    assert.equal(await used(), 1, 'a refusal takes no slot');
    assert.equal(Number((await db.collection('quotaMeters').doc(meterId).get()).data()?.count), 1, 'the counter is unchanged');

    // ---- one free slot, two contenders: exactly one commits, and the counter lands at the cap ---------
    await cap(2); // one slot left
    const race = await Promise.all([
      run(journalCreateCommand, journal(`qt1_${tag}_d`, ctx.wsA, '2026-12-03'), `idem_qt1_${tag}_d`),
      run(journalCreateCommand, journal(`qt1_${tag}_e`, ctx.wsA, '2026-12-04'), `idem_qt1_${tag}_e`),
    ]);
    assert.equal(race.filter(r => r.ok).length, 1, `exactly one contender takes the last slot: ${JSON.stringify(race)}`);
    assert.equal(race.filter(r => !r.ok && r.status === 402).length, 1);
    assert.equal(await used(), 2, 'the counter is at the cap, never past it');
    assert.equal(await ledgerCount(), 2, 'the loser wrote no entry');

    // ---- the usage screen reads the counter the refusal read ------------------------------------------
    const res = {
      statusCode: 0 as number,
      jsonBody: undefined as unknown,
      status(code: number) { this.statusCode = code; return this; },
      json(body: unknown) { this.jsonBody = body; return this; },
    };
    let nexted = false;
    await requirePlanCapacity('transactions', db)(
      { body: { workspaceId: ctx.wsA } } as unknown as ExpressRequest, res as never, () => { nexted = true; });
    assert.equal(nexted, false);
    assert.equal(res.statusCode, 402);
    assert.deepEqual(res.jsonBody, {
      status: 'error',
      message: 'Payment Required: Custom API transaction quota reached (2/2).',
      code: 'PLAN_CAPACITY_EXCEEDED',
      cap: 2,
      current: 2,
    });

    // ---- an edit does not refund the month ------------------------------------------------------------
    const edited = await runRegisteredCommand(
      fakeRequest(user, { id: `qt1_${tag}_a`, partialUpdate: { description: 'edited' } }, `idem_qt1_${tag}_edit`),
      { definition: journalEditCommand, workspaceId: ctx.wsA, input: { id: `qt1_${tag}_a`, partialUpdate: { description: 'edited' } } },
      deps);
    assert.equal(edited.ok, true, !edited.ok ? edited.message : '');
    assert.equal(await used(), 2, 'editing an entry does not give quota back');
    const afterEdit = await run(journalCreateCommand, journal(`qt1_${tag}_f`, ctx.wsA, '2026-12-05'), `idem_qt1_${tag}_f`);
    assert.equal(afterEdit.ok, false);
    assert.equal((afterEdit as { status?: number }).status, 402);

    // ---- the legacy HTTP routes take the same slot in the same transaction ---------------------------
    // `POST /transactions` and `POST /transactions/batch-create` run through the legacy executor; this is the
    // path a tenant's integrations use, and it must be refused the same way when the month is spent.
    await cap(4);
    assert.equal(await used(), 2, 'two slots are used, so two of the four are free');
    const express = (await import('express')).default;
    const { transactionRouter } = await import('../server/routes/transactionRoutes');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: unknown }).user = user; next(); });
    app.use('/api/v1/transactions', transactionRouter);
    const server: Server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = async (path: string, body: unknown) => {
      const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() as { message?: string; data?: { created?: number } } };
    };
    try {
      const rows = (prefix: string) => ['1', '2', '3'].map(n => journal(`${prefix}_${n}`, ctx.wsA, `2026-12-1${n}`).transaction);
      // 2 used of 4: a three-row batch cannot fit, and takes nothing
      const tooBig = await post('/api/v1/transactions/batch-create', { workspaceId: ctx.wsA, transactions: rows(`qt1_${tag}_b1`) });
      assert.equal(tooBig.status, 402, `2 used + 3 requested is over 4: ${JSON.stringify(tooBig.body)}`);
      assert.equal(await used(), 2, 'the refused batch took nothing');
      assert.equal(await ledgerCount(), 2, 'the refused batch wrote none of its rows');
      // 2 used of 5: the same batch fits exactly, and takes its whole length in one step
      await cap(5);
      const fits = await post('/api/v1/transactions/batch-create', { workspaceId: ctx.wsA, transactions: rows(`qt1_${tag}_b2`) });
      assert.equal(fits.status, 200, JSON.stringify(fits.body));
      assert.equal(await used(), 5, 'the accepted batch took its whole length in one step');
      assert.equal(await ledgerCount(), 5, 'all three rows of the accepted batch are in the ledger');
      const over = await post('/api/v1/transactions', { transaction: journal(`qt1_${tag}_g`, ctx.wsA, '2026-12-06').transaction });
      assert.equal(over.status, 402, 'the month is spent for the single-entry route too');
      assert.equal(await ledgerCount(), 5, 'and it wrote nothing');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  } finally {
    await ctx.close(['quotaMeters', 'idempotencyKeys']);
  }
});
