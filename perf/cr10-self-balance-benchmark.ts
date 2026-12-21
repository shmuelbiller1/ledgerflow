/** CR10 local-only generated-clearing-lines report benchmark; never use a real database.
 * NODE_ENV=test LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/postgres \
 *   npx tsx perf/cr10-self-balance-benchmark.ts [entries=1000] [valuePairs=100]
 * Generates clearing lines using the existing pure helper, directly seeds them into a disposable
 * database, then exercises real report routes. This does NOT benchmark or prove a posting workflow.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { balanceDimensionLines } from '../src/lib/selfBalancingDimensions';
import type { DimensionDefinition } from '../src/types';

async function main() {
  const url = process.env.LF_TEST_DATABASE_URL;
  if (process.env.NODE_ENV !== 'test' || !url || !['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname)) throw new Error('Requires disposable loopback test PostgreSQL');
  const entries = Number(process.argv[2] ?? 1000), pairs = Number(process.argv[3] ?? 100);
  if (![entries, pairs].every(Number.isSafeInteger) || entries < 1 || entries > 5000 || pairs < 1 || pairs > 1000) throw new Error('Safety limit: 1–5000 entries and 1–1000 value pairs');
  process.env.DATABASE_URL = url;
  const { getDb } = await import('../src/server/db/firestore');
  const { createReportRouter, invalidateWorkspaceReportCache } = await import('../src/server/routes/reportRoutes');
  const db = getDb();
  const workspaceId = `cr10_clear_${randomUUID().replaceAll('-', '')}`;
  const uid = `${workspaceId}_owner`, cash = `${workspaceId}_cash`, income = `${workspaceId}_income`;
  const dueFrom = `${workspaceId}_due_from`, dueTo = `${workspaceId}_due_to`;
  const dimension: DimensionDefinition = { id: 'fund', name: 'Fund', role: 'self-balancing' };
  const app = express();
  app.disable('x-powered-by');
  app.use((req, _res, next) => { (req as express.Request & { user: unknown }).user = { uid, email: 'benchmark@example.test' }; next(); });
  app.use('/api/v1/reports', createReportRouter(db));
  let server: ReturnType<typeof app.listen> | undefined;
  try {
    await db.collection('workspaces').doc(workspaceId).set({ id: workspaceId, uid, members: [uid], currency: 'USD', timezone: 'UTC', dimensions: [dimension] });
    for (const [id, name, type, category] of [[cash, 'Cash', 'asset', 'Cash'], [income, 'Income', 'income', 'Revenue'], [dueFrom, 'Due from', 'asset', 'Receivables'], [dueTo, 'Due to', 'liability', 'Payables']]) {
      await db.collection('chartAccounts').doc(id).set({ id, workspaceId, name, type, category });
    }
    let generationMs = 0;
    for (let start = 0; start < entries; start += 250) {
      const clock = performance.now();
      const rows = Array.from({ length: Math.min(250, entries - start) }, (_, offset) => {
        const i = start + offset, value = i % pairs;
        const input = { lines: [
          { accountId: cash, amountCents: 10_000, dimensions: { fund: `A${value}` } },
          { accountId: income, amountCents: -10_000, dimensions: { fund: `B${value}` } },
        ] };
        const result = balanceDimensionLines(input, [dimension], { dueFromAccountId: dueFrom, dueToAccountId: dueTo });
        assert.equal(result.addedLines.length, 2);
        assert.deepEqual(result.balancedDimensions, ['fund']);
        assert.deepEqual(result.skippedUnlabelledDimensions, []);
        return { id: `${workspaceId}_tx_${i}`, workspaceId, date: '2026-06-01', status: 'completed', currency: 'USD', lines: result.lines };
      });
      generationMs += performance.now() - clock;
      await db.pool.query(`insert into public.transactions(id, data)
        select item->>'id', item from jsonb_array_elements($1::jsonb) item`, [JSON.stringify(rows)]);
    }
    const check = await db.pool.query(`with lines as (
      select t.id, l->'dimensions'->>'fund' as fund, (l->>'amountCents')::bigint as cents
      from public.transactions t cross join lateral jsonb_array_elements(t.data->'lines') l where t.workspace_id = $1
    ), grouped as (select id, fund, sum(cents) as net from lines group by id, fund)
    select (select count(*)::int from lines) as lines,
      (select coalesce(sum(cents),0)::text from lines) as net,
      (select coalesce(sum(greatest(cents,0)),0)::text from lines) as debit,
      (select count(*)::int from grouped where net <> 0 or fund is null) as unbalanced_groups`, [workspaceId]);
    assert.equal(check.rows[0].lines, entries * 4);
    assert.equal(check.rows[0].net, '0');
    assert.equal(check.rows[0].debit, String(entries * 20_000));
    assert.equal(check.rows[0].unbalanced_groups, 0);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server!.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports`;
    const timed = async (path: string) => {
      invalidateWorkspaceReportCache(workspaceId);
      const cpuStart = process.cpuUsage(), rssBefore = process.memoryUsage().rss, start = performance.now();
      const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(120_000) });
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      const cpu = process.cpuUsage(cpuStart);
      return { body, ms: Math.round(performance.now() - start), userCpuMs: Math.round(cpu.user / 1000), systemCpuMs: Math.round(cpu.system / 1000), rssBeforeBytes: rssBefore, rssAfterBytes: process.memoryUsage().rss };
    };
    const trial = await timed(`/trial-balance?workspaceId=${workspaceId}&asOfDate=2026-12-31`);
    assert.equal(trial.body.totalDebit, entries * 20_000);
    assert.equal(trial.body.totalCredit, entries * 20_000);
    assert.equal(trial.body.isBalanced, true);
    assert.deepEqual(trial.body.orphanedLines, []);
    const expected = new Map([[cash, [entries * 10_000, 0]], [income, [0, entries * 10_000]], [dueFrom, [entries * 10_000, 0]], [dueTo, [0, entries * 10_000]]]);
    assert.equal(trial.body.accounts.length, expected.size);
    for (const row of trial.body.accounts) assert.deepEqual([row.debit, row.credit], expected.get(row.id));
    const pivot = await timed(`/by-label?workspaceId=${workspaceId}&dimensionId=fund&startDate=2026-01-01&endDate=2026-12-31`);
    assert.equal(pivot.body.total.income, entries * 10_000);
    assert.equal(pivot.body.total.netIncome, entries * 10_000);
    assert.equal(pivot.body.columns.length, Math.min(entries, pairs));
    for (const row of pivot.body.columns) {
      const i = Number(String(row.value).slice(1));
      assert.match(row.value, /^B\d+$/);
      assert.ok(Number.isSafeInteger(i) && i >= 0 && i < Math.min(entries, pairs));
      const cents = (Math.floor((entries - 1 - i) / pairs) + 1) * 10_000;
      assert.equal(row.income, cents);
      assert.equal(row.netIncome, cents);
    }
    assert.equal(new Set(pivot.body.columns.map((row: { value: string }) => row.value)).size, Math.min(entries, pairs));
    const { body: _trialBody, ...trialMeasurements } = trial, { body: _pivotBody, ...pivotMeasurements } = pivot;
    console.log(JSON.stringify({ workload: 'generated-self-balancing-lines', entries, valuePairs: pairs, generatedLines: entries * 2,
      generationMs: Math.round(generationMs), trial: trialMeasurements, pivot: pivotMeasurements }));
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    for (const table of ['transactions', 'chartAccounts', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [workspaceId]);
      const remaining = await db.pool.query(`select count(*)::int as n from public."${table}" where workspace_id = $1 or id = $1`, [workspaceId]);
      assert.equal(remaining.rows[0].n, 0, `fixture cleanup failed for ${table}`);
    }
    await db.terminate();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
