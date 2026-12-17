/** CR10 local synthetic tax-return preview (read only, no return filed).
 * NODE_ENV=test LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/postgres \
 *   npx tsx perf/cr10-tax-benchmark.ts [invoices=10000] [runs=3]
 * Directly seeded fixture documents are not posted invoices. User identity is injected.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { AddressInfo } from 'node:net';
import express from 'express';

async function main() {
  const url = process.env.LF_TEST_DATABASE_URL;
  if (process.env.NODE_ENV !== 'test' || !url || !['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname)) throw new Error('Requires disposable loopback database');
  const invoices = Number(process.argv[2] ?? 10000), runs = Number(process.argv[3] ?? 3);
  if (!Number.isSafeInteger(invoices) || invoices < 1 || invoices > 20000 || !Number.isSafeInteger(runs) || runs < 1 || runs > 10) throw new Error('Safety limit: 1–20000 invoices, 1–10 runs');
  process.env.DATABASE_URL = url;
  const { getDb } = await import('../src/server/db/firestore');
  const { workspaceRouter } = await import('../src/server/routes/workspaceRoutes');
  const db = getDb();
  const workspaceId = `cr10_tax_${randomUUID().replaceAll('-', '')}`, uid = `${workspaceId}_owner`;
  const app = express();
  app.disable('x-powered-by');
  app.use((req, _res, next) => { (req as express.Request & { user: unknown }).user = { uid }; next(); });
  app.use('/workspaces', workspaceRouter);
  let server: ReturnType<typeof app.listen> | undefined;
  try {
    await db.doc(`workspaces/${workspaceId}`).set({ id: workspaceId, uid, members: [uid], currency: 'USD', timezone: 'UTC', plan: 'free' });
    await db.pool.query(`insert into public.invoices(id, data)
      select $1 || '_invoice_' || i, jsonb_build_object('id', $1 || '_invoice_' || i, 'workspaceId', $1, 'date', '2025-06-01',
        'status', 'sent', 'currency', 'USD', 'amountCents', 12000, 'taxAmountCents', 2000,
        'taxInclusive', true, 'taxVersion', 2, 'taxTreatment', 'standard') from generate_series(1,$2::int) i`, [workspaceId, invoices]);
    for (const [id, date, status] of [['draft', '2025-06-01', 'draft'], ['outside', '2025-07-01', 'sent']]) {
      await db.doc(`invoices/${workspaceId}_${id}`).set({ workspaceId, date, status, currency: 'USD', amountCents: 12000, taxAmountCents: 2000, taxInclusive: true, taxVersion: 2, taxTreatment: 'standard' });
    }
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server!.once('listening', resolve));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/workspaces/${workspaceId}/tax-returns/preview?startDate=2025-06-01&endDate=2025-06-30`;
    const timings: number[] = [], cpuStart = process.cpuUsage(), rssBeforeBytes = process.memoryUsage().rss;
    for (let i = 0; i < runs; i++) {
      const start = performance.now();
      const response = await fetch(endpoint);
      const body = await response.json() as { return?: { documentCount: number; boxes: Array<{ key: string; cents: number }> } };
      timings.push(Math.round(performance.now() - start));
      assert.equal(response.status, 200, JSON.stringify(body));
      assert.equal(body.return?.documentCount, invoices);
      const boxes = new Map(body.return?.boxes.map(box => [box.key, box.cents]));
      assert.equal(boxes.get('1'), invoices * 2000);
      assert.equal(boxes.get('5'), invoices * 2000);
      assert.equal(boxes.get('6'), invoices * 10000);
    }
    const cpu = process.cpuUsage(cpuStart);
    assert.equal((await db.collection('taxReturns').where('workspaceId', '==', workspaceId).get()).docs.length, 0, 'preview does not file');
    console.log(JSON.stringify({ workload: 'tax-return-preview', invoices, runs, requestMs: timings,
      nodeUserCpuMs: Math.round(cpu.user / 1000), nodeSystemCpuMs: Math.round(cpu.system / 1000), rssBeforeBytes, rssAfterBytes: process.memoryUsage().rss }));
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    for (const table of ['invoices', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [workspaceId]);
    await db.terminate();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
