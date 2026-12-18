/** CR10 local-only hierarchy-filtered P&L benchmark. NEVER use a real database.
 * NODE_ENV=test LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/postgres \
 *   npx tsx perf/cr10-hierarchy-benchmark.ts [leaves=100] [entries=500] [depth=3] [runs=1]
 * Uses a real report route and local PostgreSQL with a synthetic injected identity. One root's
 * descendants match half the leaves; another root's leaves must stay out. Small caps are deliberate:
 * label resolution currently examines catalog nodes per line. This is not a hosted capacity test.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { AddressInfo } from 'node:net';
import express from 'express';

async function main() {
  const url = process.env.LF_TEST_DATABASE_URL;
  if (process.env.NODE_ENV !== 'test' || !url || !['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname)) throw new Error('Requires disposable loopback test PostgreSQL');
  const leaves = Number(process.argv[2] ?? 100), entries = Number(process.argv[3] ?? 500), depth = Number(process.argv[4] ?? 3), runs = Number(process.argv[5] ?? 1);
  if (![leaves, entries, depth, runs].every(Number.isSafeInteger) || leaves < 2 || leaves > 1000 || leaves % 2 || entries < 1 || entries > 5000 || depth < 1 || depth > 32 || runs < 1 || runs > 3 || leaves * entries > 1_000_000) {
    throw new Error('Safety limit: even leaves 2–1000, entries 1–5000, depth 1–32, runs 1–3; leaves × entries at most 1000000');
  }
  process.env.DATABASE_URL = url;
  const { getDb } = await import('../src/server/db/firestore');
  const { createReportRouter, invalidateWorkspaceReportCache } = await import('../src/server/routes/reportRoutes');
  const db = getDb();
  const workspaceId = `cr10_tree_${randomUUID().replaceAll('-', '')}`;
  const uid = `${workspaceId}_owner`, cash = `${workspaceId}_cash`, income = `${workspaceId}_income`;
  const app = express();
  app.disable('x-powered-by');
  app.use((req, _res, next) => { (req as express.Request & { user: unknown }).user = { uid: req.headers['x-benchmark-outsider'] ? 'outsider' : uid, email: 'benchmark@example.test' }; next(); });
  app.use('/api/v1/reports', createReportRouter(db));
  let server: ReturnType<typeof app.listen> | undefined;
  try {
    await db.collection('workspaces').doc(workspaceId).set({ id: workspaceId, uid, members: [uid], currency: 'USD', timezone: 'UTC', dimensions: [{ id: 'facility', name: 'Facility' }] });
    for (const [id, name, type, category] of [[cash, 'Cash', 'asset', 'Cash'], [income, 'Income', 'income', 'Revenue']]) {
      await db.collection('chartAccounts').doc(id).set({ id, workspaceId, name, type, category });
    }
    // Parent chain root → chain1 → ... → chainN and a second root. Even-numbered leaves
    // descend from the chain; odd-numbered leaves belong to the other root.
    const nodes = [{ id: 'root', description: 'Target root' }, { id: 'other', description: 'Other root' },
      ...Array.from({ length: depth }, (_, i) => ({ id: `chain${i + 1}`, description: `Chain ${i + 1}`, parentId: i ? `chain${i}` : 'root' })),
      ...Array.from({ length: leaves }, (_, i) => ({ id: `leaf${i}`, description: `Leaf ${i}`, parentId: i % 2 ? 'other' : `chain${depth}` }))];
    await db.pool.query(`insert into public."dimensionNodes" (id, data)
      select $1 || '_' || (node->>'id'), node || jsonb_build_object('workspaceId', $1::text, 'dimensionId', 'facility')
      from jsonb_array_elements($2::jsonb) node`, [workspaceId, JSON.stringify(nodes)]);
    await db.pool.query(`insert into public.transactions(id, data)
      select $1 || '_tx_' || i, jsonb_build_object('id', $1 || '_tx_' || i, 'workspaceId', $1::text,
        'date', '2026-06-01', 'status', 'completed', 'currency', 'USD', 'lines', jsonb_build_array(
          jsonb_build_object('accountId', $2::text, 'amountCents', 10000, 'dimensions', jsonb_build_object('facility', 'leaf' || ((i-1)%$4::int))),
          jsonb_build_object('accountId', $3::text, 'amountCents', -10000, 'dimensions', jsonb_build_object('facility', 'leaf' || ((i-1)%$4::int)))))
      from generate_series(1,$5::int) i`, [workspaceId, cash, income, leaves, entries]);
    const matched = Math.floor(entries / leaves) * (leaves / 2) + Math.ceil((entries % leaves) / 2);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server!.once('listening', resolve));
    const params = new URLSearchParams({ workspaceId, startDate: '2026-01-01', endDate: '2026-12-31', labels: 'facility=root*' });
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports/profit-and-loss?${params}`;
    const outsider = await fetch(endpoint, { headers: { 'x-benchmark-outsider': '1' }, signal: AbortSignal.timeout(120_000) });
    assert.equal(outsider.status, 403, 'a different user cannot read the fixture');
    const times: number[] = [];
    for (let i = 0; i < runs; i++) {
      invalidateWorkspaceReportCache(workspaceId);
      const cpuStart = process.cpuUsage(), rssBefore = process.memoryUsage().rss, started = performance.now();
      const response = await fetch(endpoint, { signal: AbortSignal.timeout(120_000) });
      const body = await response.json() as { income?: { total?: number }; netIncome?: number; labelScope?: { expression?: string } };
      assert.equal(response.status, 200, JSON.stringify(body));
      assert.equal(body.income?.total, matched * 10_000, 'only descendant entries are counted');
      assert.equal(body.netIncome, matched * 10_000);
      assert.equal(body.labelScope?.expression, 'facility=root*');
      const ms = performance.now() - started, cpu = process.cpuUsage(cpuStart);
      times.push(Math.round(ms));
      console.log(JSON.stringify({ workload: 'hierarchy-filtered-pl', leaves, entries, depth, matchedEntries: matched, run: i + 1,
        requestMs: Math.round(ms), nodeUserCpuMs: Math.round(cpu.user / 1000), nodeSystemCpuMs: Math.round(cpu.system / 1000), rssBeforeBytes: rssBefore, rssAfterBytes: process.memoryUsage().rss }));
    }
    assert.equal(times.length, runs);
    const outsiderAfterCache = await fetch(endpoint, { headers: { 'x-benchmark-outsider': '1' }, signal: AbortSignal.timeout(120_000) });
    assert.equal(outsiderAfterCache.status, 403, 'a cached result must not bypass membership');
    const wrong = new URL(endpoint); wrong.searchParams.set('labels', 'facility=missing*');
    const refused = await fetch(wrong, { signal: AbortSignal.timeout(120_000) });
    assert.equal(refused.status, 400, 'unknown value must be refused, never return a company-wide total');
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    for (const table of ['transactions', 'dimensionNodes', 'chartAccounts', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [workspaceId]);
      const remaining = await db.pool.query(`select count(*)::int as n from public."${table}" where workspace_id = $1 or id = $1`, [workspaceId]);
      assert.equal(remaining.rows[0].n, 0, `fixture cleanup failed for ${table}`);
    }
    await db.terminate();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
