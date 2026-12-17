/** CR10: one synthetic period.close through the real command router and disposable PostgreSQL.
 * NODE_ENV=test LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/postgres \
 *   npx tsx perf/cr10-close-benchmark.ts [entries=10000]
 * This bypasses authentication with a synthetic user and is not a hosted capacity test.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { AddressInfo } from 'node:net';
import express from 'express';

async function main() {
  const url = process.env.LF_TEST_DATABASE_URL;
  if (process.env.NODE_ENV !== 'test' || !url || !['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname)) {
    throw new Error('Requires a disposable loopback test database');
  }
  const entries = Number(process.argv[2] ?? 10_000);
  if (!Number.isSafeInteger(entries) || entries < 1 || entries > 20_000) throw new Error('Safety limit: 1–20000 entries');
  process.env.DATABASE_URL = url;
  const { getDb } = await import('../src/server/db/firestore');
  const { createCommandRouter } = await import('../src/server/routes/commandRoutes');
  const { flushScheduledOutboxDrains } = await import('../src/server/events/outboxDispatcher');
  const db = getDb();
  const workspaceId = `cr10_close_${randomUUID().replaceAll('-', '')}`, uid = `${workspaceId}_owner`;
  const cash = `${workspaceId}_cash`, income = `${workspaceId}_income`;
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());
  app.use((req, _res, next) => { (req as express.Request & { user: unknown }).user = { uid, email: 'benchmark@example.test' }; next(); });
  app.use('/commands', createCommandRouter(undefined, { getDb: () => db }));
  let server: ReturnType<typeof app.listen> | undefined;
  try {
    await db.doc(`workspaces/${workspaceId}`).set({ id: workspaceId, uid, members: [uid], currency: 'USD', timezone: 'UTC', plan: 'free' });
    for (const [id, name, type] of [[cash, 'Cash', 'asset'], [income, 'Revenue', 'income']]) {
      await db.doc(`chartAccounts/${id}`).set({ id, workspaceId, name, type, currency: 'USD' });
    }
    await db.pool.query(`insert into public.transactions(id, data)
      select $1 || '_tx_' || i, jsonb_build_object('id', $1 || '_tx_' || i, 'workspaceId', $1, 'date', '2025-06-01',
        'status', 'completed', 'currency', 'USD', 'lines', jsonb_build_array(
          jsonb_build_object('accountId', $2::text, 'amountCents', 10000),
          jsonb_build_object('accountId', $3::text, 'amountCents', -10000)))
      from generate_series(1,$4::int) i`, [workspaceId, cash, income, entries]);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server!.once('listening', resolve));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/commands/period.close`;
    const body = JSON.stringify({ workspaceId, input: { month: '2025-06', mode: 'hard' } });
    const headers = { 'content-type': 'application/json', 'idempotency-key': `${workspaceId}_close` };
    const cpuStart = process.cpuUsage(), rssBeforeBytes = process.memoryUsage().rss, start = performance.now();
    const res = await fetch(endpoint, { method: 'POST', headers, body });
    const response = await res.json();
    const wallMs = Math.round(performance.now() - start), cpu = process.cpuUsage(cpuStart);
    assert.equal(res.status, 200, JSON.stringify(response));
    const workspace = (await db.doc(`workspaces/${workspaceId}`).get()).data();
    const period = (await db.doc(`periods/${workspaceId}_2025-06`).get()).data();
    assert.equal(workspace?.lockDate, '2025-06-30');
    assert.equal(period?.status, 'closed');
    assert.equal(period?.closingSnapshot?.entries, entries);
    assert.deepEqual(period?.closingSnapshot?.accounts, [{ accountId: cash, cents: entries * 10000 }, { accountId: income, cents: -entries * 10000 }]);
    const replay = await fetch(endpoint, { method: 'POST', headers, body });
    assert.equal(replay.status, 200, 'replayed close must not duplicate the operation');
    const counts = await db.pool.query('select count(*)::int as n from public.transactions where workspace_id = $1', [workspaceId]);
    assert.equal(counts.rows[0].n, entries, 'closing and replay never post or delete ledger entries');
    console.log(JSON.stringify({ workload: 'period.close', entries, lines: entries * 2, wallMs, nodeUserCpuMs: Math.round(cpu.user / 1000),
      nodeSystemCpuMs: Math.round(cpu.system / 1000), rssBeforeBytes, rssAfterBytes: process.memoryUsage().rss }));
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await flushScheduledOutboxDrains();
    for (const table of ['outboxEvents', 'periods', 'transactions', 'idempotencyKeys', 'auditLogs', 'chartAccounts', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [workspaceId]);
    }
    await db.terminate();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
