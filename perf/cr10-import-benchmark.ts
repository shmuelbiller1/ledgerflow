/** CR10 local-only synthetic customer-record import through the real workspace route and command.
 * NODE_ENV=test LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/postgres \
 *   npx tsx perf/cr10-import-benchmark.ts [rowsPerBatch=20] [batchCount=8] [concurrency=4]
 * This is NOT a hosted benchmark. The HTTP user is injected, not authenticated over the network.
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
  const size = Number(process.argv[2] ?? 20), batches = Number(process.argv[3] ?? 8), concurrency = Number(process.argv[4] ?? 4);
  if (![size, batches, concurrency].every(Number.isSafeInteger) || size < 1 || size > 50 || batches < 1 || batches > 20 ||
      ![1, 4].includes(concurrency) || size * batches > 200 || batches % concurrency !== 0) {
    throw new Error('Safety limit: 1–50 rows/batch, 1–20 batches, at most 200 rows/level, concurrency 1 or 4 dividing batch count');
  }
  process.env.DATABASE_URL = url;
  const { getDb } = await import('../src/server/db/firestore');
  const { workspaceRouter } = await import('../src/server/routes/workspaceRoutes');
  const { flushScheduledOutboxDrains } = await import('../src/server/events/outboxDispatcher');
  const db = getDb();
  const workspaceId = `cr10_import_${randomUUID().replaceAll('-', '')}`, uid = `${workspaceId}_owner`;
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());
  app.use((req, _res, next) => { (req as express.Request & { user: unknown }).user = { uid, email: 'benchmark@example.test' }; next(); });
  app.use('/api/v1/workspaces', workspaceRouter);
  let server: ReturnType<typeof app.listen> | undefined;
  try {
    await db.doc(`workspaces/${workspaceId}`).set({ id: workspaceId, uid, members: [uid], currency: 'USD', timezone: 'UTC', plan: 'free' });
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server!.once('listening', resolve));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/${workspaceId}/import-records`;
    let totalExpected = 0;
    let firstRequest: { body: string; key: string } | undefined;
    await waitForCr10Barrier('import');
    for (const level of [...new Set([1, concurrency])]) {
      const timings: number[] = [], startCpu = process.cpuUsage(), rssBefore = process.memoryUsage().rss, wallStart = performance.now();
      for (let offset = 0; offset < batches; offset += level) {
        await Promise.all(Array.from({ length: level }, async (_, i) => {
          const label = `${level}_${offset + i}`, rows = Array.from({ length: size }, (_, index) => ({ name: `Synthetic ${label} customer ${index}` }));
          const key = `${workspaceId}_${label}`, bodyText = JSON.stringify({ kind: 'customers', rows });
          if (level === 1 && offset + i === 0) firstRequest = { body: bodyText, key };
          const start = performance.now();
          const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: bodyText });
          const body = await response.json() as { created?: number; skipped?: unknown[] };
          assert.equal(response.status, 200, JSON.stringify(body));
          assert.equal(body.created, size);
          assert.equal(body.skipped?.length, 0);
          timings.push(performance.now() - start);
        }));
      }
      const wallMs = performance.now() - wallStart, cpu = process.cpuUsage(startCpu);
      totalExpected += batches * size;
      const { rows } = await db.pool.query('select count(*)::int as n, count(distinct data->>\'name\')::int as names from public.customers where workspace_id = $1', [workspaceId]);
      assert.equal(rows[0].n, totalExpected);
      assert.equal(rows[0].names, totalExpected);
      console.log(JSON.stringify({ workload: 'workspace.importrecords/customers', rowsPerBatch: size, batches, concurrency: level, verifiedRows: batches * size,
        requestMs: timings.map(ms => Math.round(ms)), wallMs: Math.round(wallMs), rowsPerSecond: Math.round((size * batches) / (wallMs / 1000) * 10) / 10,
        nodeUserCpuMs: Math.round(cpu.user / 1000), nodeSystemCpuMs: Math.round(cpu.system / 1000), rssBeforeBytes: rssBefore, rssAfterBytes: process.memoryUsage().rss }));
    }
    assert.ok(firstRequest);
    const replay = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': firstRequest.key }, body: firstRequest.body });
    assert.equal(replay.status, 200);
    const replayCount = await db.pool.query('select count(*)::int as n from public.customers where workspace_id = $1', [workspaceId]);
    assert.equal(replayCount.rows[0].n, totalExpected, 'a retry must not duplicate imported rows');
    const invalid = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': `${workspaceId}_invalid` }, body: JSON.stringify({ kind: 'customers', rows: [{ name: 'Must not persist' }, { name: '' }] }) });
    assert.ok(invalid.status >= 400, 'one invalid row must refuse the batch');
    const check = await db.pool.query('select count(*)::int as n from public.customers where workspace_id = $1 and data->>\'name\' = $2', [workspaceId, 'Must not persist']);
    assert.equal(check.rows[0].n, 0, 'the valid row in a rejected batch must not persist');
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await flushScheduledOutboxDrains();
    for (const table of ['outboxEvents', 'customers', 'idempotencyKeys', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [workspaceId]);
    }
    await db.terminate();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
