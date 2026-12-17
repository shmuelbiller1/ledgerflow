/** SEC-2i: bank-line authority must survive preflight -> real SQL commit/retry. */
import assert from 'node:assert/strict';
import { afterEach, before, it } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { describePostgresEs256, type Es256ApiResult } from './helpers/es256LiveHarness';
import { makeApiKey } from './helpers/secHarness';
import { flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';
import { TEST_CURRENCY } from './helpers/testCurrency';

const observed = ['bankLines', 'transactions', 'chartAccounts', 'auditLogs', 'outboxEvents', 'notifications', 'numberingSeries', 'idempotencyKeys', 'payments', 'paymentAllocations', 'reconciliations', 'quotaMeters'];
describePostgresEs256('SEC-2i: live bank-line authority at commit', 'sec2ipg', [
  ['bank', '1000', 'Bank', 'Asset', 'Cash'],
  ['sales', '4000', 'Sales', 'Revenue', 'Revenue'],
], [...observed, 'apiKeys'], getCtx => {
  const key = (name: string) => `${getCtx().wsA}_${name}`;
  let writeKey = '';
  let readKey = '';
  before(async () => {
    const ctx = getCtx();
    for (const ws of [ctx.wsA, ctx.wsB]) await ctx.db.collection('workspaces').doc(ws).update({ alerts: { closeReminderDay: null, budgetAlerts: false } });
    writeKey = await makeApiKey(ctx.db, `lf_id_${ctx.wsA}_write`, ctx.wsA, ctx.uids.ownerA, ['write:transactions']);
    readKey = await makeApiKey(ctx.db, `lf_id_${ctx.wsA}_read`, ctx.wsA, ctx.uids.ownerA, ['read:transactions']);
  });
  afterEach(flushScheduledOutboxDrains);
  const snapshot = async (reader: Pick<PoolClient, 'query'> = getCtx().db.pool) => {
    const ctx = getCtx();
    const result: Record<string, unknown> = {
      workspaces: (await reader.query('SELECT * FROM public.workspaces WHERE id=ANY($1::text[]) ORDER BY id', [[ctx.wsA, ctx.wsB]])).rows,
    };
    for (const table of observed) result[table] = (await reader.query(`SELECT * FROM public."${table}" WHERE workspace_id=ANY($1::text[]) ORDER BY id`, [[ctx.wsA, ctx.wsB]])).rows;
    return result;
  };
  const seed = async (name: string) => {
    const ctx = getCtx();
    await ctx.db.collection('bankLines').doc(key(name)).set({ workspaceId: ctx.wsA, uid: ctx.uids.ownerA, date: '2026-11-10', amountCents: 3000,
      currency: TEST_CURRENCY, accountId: key('bank'), status: 'pending', notes: 'original' });
  };
  const change = (door: string, id: string, token = getCtx().tokens.ownerA, workspaceId = getCtx().wsA, notes = 'changed') => {
    const ctx = getCtx();
    return door === 'command'
      ? ctx.call('POST', '/api/v1/commands/reconciliations.bankline', token, { workspaceId, input: { id, data: { notes } } })
      : ctx.call('PATCH', `/api/v1/transactions/bank-lines/${id}`, token, { workspaceId, notes });
  };

  /** Lock only the target row: preflight and transaction reads see its old committed value.
   * Wait for the actual HTTP write to block, mutate from the locking connection, then
   * release. SERIALIZABLE must retry; the production handler must reread authority.
   * The independent expected snapshot includes the fixture mutation, not the attack.
   */
  async function race(id: string, call: () => Promise<Es256ApiResult>, mutate: (client: PoolClient) => Promise<unknown>) {
    const ctx = getCtx();
    const lock = await ctx.db.pool.connect();
    let pending: Promise<Es256ApiResult> | undefined;
    let open = false;
    try {
      await lock.query('BEGIN'); open = true;
      const pid = (await lock.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      await lock.query('SELECT id FROM public."bankLines" WHERE id=$1 FOR UPDATE', [id]);
      pending = call();
      void pending.catch(() => undefined);
      const until = Date.now() + 10000;
      let blocked = 0;
      do {
        blocked = (await ctx.db.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))', [pid])).rows[0].n;
        if (blocked > 0) break;
        await pause(20);
      } while (Date.now() < until);
      assert.ok(blocked > 0, 'real HTTP write reached the locked bank-line row');
      await mutate(lock);
      const expected = await snapshot(lock);
      await lock.query('COMMIT'); open = false;
      const response = await pending;
      return { response, expected };
    } finally {
      try { if (open) await lock.query('ROLLBACK'); } finally { lock.release(); }
      if (pending) await Promise.allSettled([pending]);
    }
  }

  for (const door of ['command', 'legacy']) for (const principal of ['person', 'key']) {
    it(`${door}/${principal}: a bank line moved to B after preflight is refused with both books unchanged`, async () => {
      const ctx = getCtx();
      const name = `move_${door}_${principal}`;
      await seed(name);
      const token = principal === 'person' ? ctx.tokens.ownerA : writeKey;
      const { response, expected } = await race(key(name), () => change(door, key(name), token), client =>
        client.query(`UPDATE public."bankLines" SET data=jsonb_set(data,'{workspaceId}',to_jsonb($2::text)) WHERE id=$1`, [key(name), ctx.wsB]));
      assert.equal(response.status, 404, response.text);
      assert.deepEqual(await snapshot(), expected, 'refusal must change no row/audit/outbox in either book');
      await ctx.db.collection('bankLines').doc(key(name)).update({ workspaceId: ctx.wsA });
      assert.equal((await change(door, key(name), token)).status, 200, 'same caller and same local row are permitted');
      assert.equal((await ctx.db.collection('bankLines').doc(key(name)).get()).data()?.notes, 'changed');
    });
  }
  it('clear and complete: a period closed after preflight cannot commit marks or statements', async () => {
    const ctx = getCtx();
    const clearEntry = key('clear-entry');
    const completeEntry = key('complete-entry');
    for (const [id, date] of [[clearEntry, '2026-11-10'], [completeEntry, '2026-11-10']] as const) {
      await ctx.db.collection('transactions').doc(id).set({
        id, workspaceId: ctx.wsA, uid: ctx.uids.ownerA, status: 'completed', date, type: 'actual', currency: TEST_CURRENCY,
        totalAmountCents: 3000, lines: [{ accountId: key('bank'), amountCents: 3000 }, { accountId: key('sales'), amountCents: -3000 }],
      });
    }

    async function raceEntry(id: string, call: () => Promise<Es256ApiResult>) {
      const lock = await ctx.db.pool.connect();
      let pending: Promise<Es256ApiResult> | undefined;
      let open = false;
      try {
        await lock.query('BEGIN'); open = true;
        const pid = Number((await lock.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid);
        await lock.query('SELECT id FROM public."transactions" WHERE id=$1 FOR UPDATE', [id]);
        pending = call(); void pending.catch(() => undefined);
        const until = Date.now() + 10000;
        let blocked = 0;
        while (Date.now() < until) {
          blocked = (await ctx.db.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))', [pid])).rows[0].n;
          if (blocked >= 1) break;
          await pause(20);
        }
        assert.equal(blocked, 1, `the ${id} commit reached the transaction row lock`);
        await lock.query(`UPDATE public.workspaces SET data=jsonb_set(data,'{lockDate}','"2026-11-30"'::jsonb) WHERE id=$1`, [ctx.wsA]);
        // Version the locked row too, forcing a serialization retry after the fixture
        // closes the period, rather than continuing on the pre-lock read snapshot.
        await lock.query(`UPDATE public."transactions" SET data=jsonb_set(data,'{description}','"reconciled refresh"'::jsonb) WHERE id=$1`, [id]);
        const expected = await snapshot(lock);
        await lock.query('COMMIT'); open = false;
        return { response: await pending, expected };
      } finally {
        try { if (open) await lock.query('ROLLBACK'); } finally { lock.release(); }
        if (pending) await Promise.allSettled([pending]);
      }
    }

    try {
      const clearRace = await raceEntry(clearEntry, () => ctx.call('POST', '/api/v1/commands/reconciliations.clear', ctx.tokens.ownerA, { workspaceId: ctx.wsA, input: { transactionIds: [clearEntry] } }));
      assert.equal(clearRace.response.status, 400, clearRace.response.text);
      assert.match(clearRace.response.text, /period|locked/i);
      assert.deepEqual(await snapshot(), clearRace.expected, 'clear refusal must change no row/audit/outbox');
    } finally { await ctx.db.collection('workspaces').doc(ctx.wsA).update({ lockDate: '' }); }
    const clear = await ctx.call('POST', '/api/v1/commands/reconciliations.clear', ctx.tokens.ownerA, { workspaceId: ctx.wsA, input: { transactionIds: [clearEntry] } });
    assert.equal(clear.status, 200, clear.text);
    assert.equal((await ctx.db.collection('transactions').doc(clearEntry).get()).data()?.isCleared, true);
    // A successful control commits an outbox event before its asynchronous subscribers finish.
    // Settle that event before the next refusal's exact database snapshot; otherwise delivery
    // of the earlier success can look like a write by the rejected complete command.
    await flushScheduledOutboxDrains();

    try {
      const completeRace = await raceEntry(completeEntry, () => ctx.call('POST', '/api/v1/commands/reconciliations.complete', ctx.tokens.ownerA, { workspaceId: ctx.wsA, input: { accountId: key('bank'), statementDate: '2026-11-30', statementBalanceCents: 3000, reconciledTransactionIds: [completeEntry] } }));
      assert.equal(completeRace.response.status, 409, completeRace.response.text);
      assert.match(completeRace.response.text, /period|locked/i);
      assert.deepEqual(await snapshot(), completeRace.expected, 'complete refusal must change no row/audit/outbox');
    } finally { await ctx.db.collection('workspaces').doc(ctx.wsA).update({ lockDate: '' }); }
    const complete = await ctx.call('POST', '/api/v1/commands/reconciliations.complete', ctx.tokens.bookkeeperA, { workspaceId: ctx.wsA, input: { accountId: key('bank'), statementDate: '2026-11-30', statementBalanceCents: 3000, reconciledTransactionIds: [completeEntry] } });
    assert.equal(complete.status, 200, complete.text);
    const completeData = (complete.json as { data: { reconciliationId: string } }).data;
    const completed = await ctx.db.collection('reconciliations').doc(completeData.reconciliationId).get();
    assert.equal(completed.exists, true);
    assert.deepEqual([completed.data()?.statementBalanceCents, completed.data()?.reconciledTransactionIds, completed.data()?.status], [3000, [completeEntry], 'completed']);
    assert.equal((await ctx.db.collection('transactions').doc(completeEntry).get()).data()?.isReconciled, true);
  });
  for (const door of ['command', 'legacy']) {
    it(`${door}: a period closed after preflight prevents the bank-line write`, async () => {
      const ctx = getCtx();
      const name = `period_${door}`;
      await seed(name);
      try {
        const { response, expected } = await race(key(name), () => change(door, key(name)), async client => {
          await client.query(`UPDATE public.workspaces SET data=jsonb_set(data,'{lockDate}','"2026-11-30"'::jsonb) WHERE id=$1`, [ctx.wsA]);
          // Version the locked row too, forcing the actual write to retry after
          // the fixture closes the period, rather than admitting serialization before it.
          await client.query(`UPDATE public."bankLines" SET data=jsonb_set(data,'{description}','"bank refresh"'::jsonb) WHERE id=$1`, [key(name)]);
        });
        assert.equal(response.status, 409, response.text);
        assert.match(response.text, /period|locked/i);
        assert.deepEqual(await snapshot(), expected);
      } finally { await ctx.db.collection('workspaces').doc(ctx.wsA).update({ lockDate: '' }); }
      assert.equal((await change(door, key(name), ctx.tokens.accountantA)).status, 200);
    });
    it(`${door}: viewer, foreign envelope, unsigned and read-only key are refused; writer control succeeds`, async () => {
      const ctx = getCtx();
      const name = `actors_${door}`;
      await seed(name);
      for (const [token, workspaceId, status] of [
        [ctx.tokens.viewerA, ctx.wsA, 403], [ctx.tokens.ownerA, ctx.wsB, 403], ['', ctx.wsA, 401], [readKey, ctx.wsA, 403],
      ] as const) {
        const before = await snapshot();
        const result = await change(door, key(name), token, workspaceId);
        assert.equal(result.status, status, result.text);
        assert.deepEqual(await snapshot(), before);
      }
      assert.equal((await change(door, key(name), ctx.tokens.bookkeeperA)).status, 200);
      const line = (await ctx.db.collection('bankLines').doc(key(name)).get()).data()!;
      assert.deepEqual([line.amountCents, line.currency, line.status, line.notes], [3000, TEST_CURRENCY, 'pending', 'changed']);
    });
  }
});
