/** CR10 local-only small journal.bulk benchmark. NEVER point at a real database.
 * NODE_ENV=test LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/postgres \
 *   npx tsx perf/cr10-posting-benchmark.ts [entriesPerBatch=10] [batchesPerLevel=4] [maxConcurrency=4]
 * Uses the real transaction route, command, validation, database and outbox. The HTTP user is a
 * synthetic injected fixture, not a measurement of authentication or hosted deployment overhead.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { waitForCr10Barrier } from './cr10-barrier';

async function main() {
  const url = process.env.LF_TEST_DATABASE_URL;
  if (process.env.NODE_ENV !== 'test' || !url || !['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname)) {
    throw new Error('Requires NODE_ENV=test and a disposable loopback LF_TEST_DATABASE_URL');
  }
  const batchSize = Number(process.argv[2] ?? 10), batches = Number(process.argv[3] ?? 4), concurrency = Number(process.argv[4] ?? 4);
  if (![batchSize, batches, concurrency].every(Number.isSafeInteger) || batchSize < 1 || batchSize > 50 || batches < 1 || batches > 20 ||
      ![1, 4].includes(concurrency) || batchSize * batches > 200 || batches % concurrency !== 0) {
    throw new Error('Safety limit: 1–50 entries/batch, 1–20 batches, at most 200 entries/level, concurrency 1 or 4 dividing batch count');
  }
  process.env.DATABASE_URL = url;
  const { getDb } = await import('../src/server/db/firestore');
  const { transactionRouter } = await import('../src/server/routes/transactionRoutes');
  const { flushScheduledOutboxDrains } = await import('../src/server/events/outboxDispatcher');
  const db = getDb();
  const workspaceId = `cr10_posts_${randomUUID().replaceAll('-', '')}`;
  const uid = `${workspaceId}_owner`, cash = `${workspaceId}_cash`, income = `${workspaceId}_income`;
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());
  app.use((req, _res, next) => { (req as express.Request & { user: unknown }).user = { uid, email: 'benchmark@example.test' }; next(); });
  app.use('/api/v1/transactions', transactionRouter);
  let server: ReturnType<typeof app.listen> | undefined;
  try {
    await db.doc(`workspaces/${workspaceId}`).set({ id: workspaceId, uid, members: [uid], currency: 'USD', timezone: 'UTC', plan: 'free' });
    for (const [id, name, type, category, code] of [[cash, 'Cash', 'asset', 'Cash', '1000'], [income, 'Income', 'income', 'Revenue', '4000']]) {
      await db.doc(`chartAccounts/${id}`).set({ id, workspaceId, name, type, category, code, currency: 'USD' });
    }
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server!.once('listening', resolve));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/transactions/bulk`;
    let firstRequest: { body: string; key: string } | undefined;
    await waitForCr10Barrier('posting');
    for (const level of [...new Set([1, concurrency])]) {
      const startCpu = process.cpuUsage(), rssBefore = process.memoryUsage().rss, wallStart = performance.now();
      const timings: number[] = [];
      for (let offset = 0; offset < batches; offset += level) {
        await Promise.all(Array.from({ length: level }, async (_, i) => {
          const batchId = `${level}_${offset + i}`;
          const transactions = Array.from({ length: batchSize }, (_, index) => ({
            id: `${workspaceId}_${batchId}_${index}`, uid, workspaceId, date: '2026-06-01', description: 'Synthetic benchmark posting',
            totalAmountCents: 10_000, currency: 'USD', status: 'completed', type: 'journal',
            lines: [{ accountId: cash, amountCents: 10_000 }, { accountId: income, amountCents: -10_000 }],
          }));
          const key = `${workspaceId}_${batchId}`, bodyText = JSON.stringify({ workspaceId, transactions });
          if (level === 1 && offset + i === 0) firstRequest = { body: bodyText, key };
          const start = performance.now();
          const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: bodyText });
          const body = await response.json();
          assert.equal(response.status, 200, JSON.stringify(body));
          timings.push(performance.now() - start);
        }));
      }
      const wallMs = performance.now() - wallStart, cpu = process.cpuUsage(startCpu);
      const expected = batchSize * batches;
      const { rows } = await db.pool.query(`select count(*)::int as entries,
        sum((line->>'amountCents')::bigint)::text as net,
        sum(greatest((line->>'amountCents')::bigint, 0))::text as debit,
        sum(greatest(-(line->>'amountCents')::bigint, 0))::text as credit
        from public.transactions t cross join lateral jsonb_array_elements(t.data->'lines') line
        where t.workspace_id = $1 and t.id like $2`, [workspaceId, `${workspaceId}_${level}_%`]);
      assert.equal(rows[0].entries, expected * 2, 'two persisted lines per posted entry');
      assert.equal(rows[0].net, '0');
      assert.equal(rows[0].debit, String(expected * 10_000));
      assert.equal(rows[0].credit, String(expected * 10_000));
      console.log(JSON.stringify({ workload: 'journal.bulk', batchSize, batches, concurrency: level, verifiedEntries: expected,
        requestMs: timings.map(ms => Math.round(ms)), wallMs: Math.round(wallMs), entriesPerSecond: Math.round(expected / (wallMs / 1000) * 10) / 10,
        nodeUserCpuMs: Math.round(cpu.user / 1000), nodeSystemCpuMs: Math.round(cpu.system / 1000), rssBeforeBytes: rssBefore, rssAfterBytes: process.memoryUsage().rss }));
    }
    assert.ok(firstRequest);
    const replay = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': firstRequest.key }, body: firstRequest.body });
    assert.equal(replay.status, 200, 'a retry must not duplicate postings');
    const firstCount = await db.pool.query('select count(*)::int as n from public.transactions where workspace_id = $1 and id like $2', [workspaceId, `${workspaceId}_1_0_%`]);
    assert.equal(firstCount.rows[0].n, batchSize);
    const badEntries = [0, 1].map(i => ({ id: `${workspaceId}_bad_${i}`, uid, workspaceId, date: '2026-06-01', description: 'Rejected synthetic batch', totalAmountCents: 10_000,
      currency: 'USD', status: 'completed', type: 'journal', lines: [{ accountId: cash, amountCents: 10_000 }, { accountId: income, amountCents: i ? -9_999 : -10_000 }] }));
    const bad = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': `${workspaceId}_bad` }, body: JSON.stringify({ workspaceId, transactions: badEntries }) });
    assert.ok(bad.status >= 400, 'an unbalanced batch must be refused');
    const badCount = await db.pool.query('select count(*)::int as n from public.transactions where workspace_id = $1 and id = any($2)', [workspaceId, badEntries.map(entry => entry.id)]);
    assert.equal(badCount.rows[0].n, 0, 'a rejected batch must not partially post');
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await flushScheduledOutboxDrains();
    for (const table of ['outboxEvents', 'transactions', 'idempotencyKeys', 'auditLogs', 'quotaMeters', 'chartAccounts', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [workspaceId]);
    }
    await db.terminate();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
