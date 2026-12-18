/** CR10: reproducible local-only end-to-end report measurement on a synthetic rental book.
 * Run only against a disposable database previously prepared by npm run db:test-setup:
 * NODE_ENV=test LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/postgres npx tsx perf/cr10-report-benchmark.ts
 * Optional arguments: unit projects, journal entries and max concurrency, e.g. 10000 10000 4.
 * Set CR10_EXPLAIN=1 for a first-page plan, CR10_RUNS=1..25 for repeated report-cache-invalidated batches (database/OS caches may be warm),
 * CR10_AXIS=property|facility|department|custom to change the dimension key, and
 * CR10_REPORT=label for profit-by-label pivot, or CR10_REPORT=trial for trial balance.
 * CR10_LARGE_LOCAL=1 permits up to 100000 entries at concurrency 1 and at most 1000 values.
 * CR10_AXIS_COUNT=1|2|4 adds auxiliary dimensions. CR10_AXIS_PATTERN=independent varies
 * additional axes in mixed-radix blocks, generating only coordinates actually used by entries.
 * It creates and removes a random workspace; NEVER point it at a real database.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { waitForCr10Barrier } from './cr10-barrier';
import { validCr10FixtureSize } from './cr10-benchmark-limits';

async function main() {
  const url = process.env.LF_TEST_DATABASE_URL;
  if (process.env.NODE_ENV !== 'test' || !url || !['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname)) {
    throw new Error('Requires NODE_ENV=test and LF_TEST_DATABASE_URL pointing to a disposable loopback database');
  }
  const units = Number(process.argv[2] ?? 2000);
  const entries = Number(process.argv[3] ?? 24000);
  const maxConcurrency = Number(process.argv[4] ?? 8);
  const runs = Number(process.env.CR10_RUNS ?? 1);
  const axis = process.env.CR10_AXIS ?? 'property';
  const report = process.env.CR10_REPORT ?? 'pl';
  const axisCount = Number(process.env.CR10_AXIS_COUNT ?? 1);
  const axisPattern = process.env.CR10_AXIS_PATTERN ?? 'correlated';
  if (!['correlated', 'independent'].includes(axisPattern)) throw new Error('Invalid axis pattern');
  if (![1, 2, 4].includes(axisCount)) throw new Error('Axis count must be 1, 2 or 4');
  if (!['pl', 'label', 'trial'].includes(report) || (report === 'label' && (maxConcurrency > 4 || ((entries > 10000 || units > 1000) && maxConcurrency > 1) || (entries > 10000 && units > 1000)))) {
    throw new Error('Pivot safety limit: at most 1000 values for over 10000 entries; more than 10000 entries or 1000 values requires concurrency 1');
  }
  if (!Number.isSafeInteger(runs) || runs < 1 || runs > 25 || !['property', 'facility', 'department', 'custom'].includes(axis)) {
    throw new Error('Safety limit: 1–25 runs and a supported synthetic axis');
  }
  const largeLocal = process.env.CR10_LARGE_LOCAL === '1';
  if (!validCr10FixtureSize(units, entries, maxConcurrency, largeLocal)) {
    throw new Error('Safety limit: 1–10000 units and 1–50000 entries; explicit CR10_LARGE_LOCAL=1 permits up to 100000 entries with at most 1000 values and concurrency 1');
  }
  process.env.DATABASE_URL = url;
  const { getDb } = await import('../src/server/db/firestore');
  const { createReportRouter, invalidateWorkspaceReportCache } = await import('../src/server/routes/reportRoutes');
  const db = getDb();
  const workspaceId = `cr10_benchmark_${randomUUID().replaceAll('-', '')}`;
  const owner = `${workspaceId}_owner`;
  const cash = `${workspaceId}_cash`;
  const income = `${workspaceId}_income`;
  const app = express();
  app.disable('x-powered-by');
  app.use((req, _res, next) => { (req as express.Request & { user: unknown }).user = { uid: owner, email: 'benchmark@example.test' }; next(); });
  app.use('/api/v1/reports', createReportRouter(db));
  let server: ReturnType<typeof app.listen> | undefined;
  try {
    await db.collection('workspaces').doc(workspaceId).set({ id: workspaceId, uid: owner, members: [owner], currency: 'USD', timezone: 'UTC' });
    await db.collection('chartAccounts').doc(cash).set({ id: cash, workspaceId, name: 'Cash', type: 'asset', category: 'Cash' });
    await db.collection('chartAccounts').doc(income).set({ id: income, workspaceId, name: 'Rental income', type: 'income', category: 'Revenue' });
    await db.pool.query(`insert into public.projects(id, data)
      select $1 || '_unit_' || i, jsonb_build_object('id', $1 || '_unit_' || i, 'workspaceId', $1, 'name', 'Unit ' || i, 'unitType', 'rental_unit')
      from generate_series(1,$2::int) i`, [workspaceId, units]);
    // Each entry is balanced and contributes $100 in revenue.
    await db.pool.query(`insert into public.transactions(id, data)
      select $1 || '_tx_' || i, jsonb_build_object('id', $1 || '_tx_' || i, 'workspaceId', $1,
        'date', '2026-' || lpad(((i-1)%12+1)::text, 2, '0') || '-01', 'status', 'completed', 'currency', 'USD',
        'lines', jsonb_build_array(
          jsonb_build_object('accountId', $2::text, 'amountCents', 10000, 'dimensions', (jsonb_build_object($6::text, $1 || '_unit_' || ((i-1)%$4::int+1)) ||
            case when $7::int >= 2 then jsonb_build_object('aux1', 'group_' || (case when $8::text = 'independent' then ((i-1)/$4::int)%10 else (i-1)%10 end)) else '{}'::jsonb end ||
            case when $7::int >= 4 then jsonb_build_object('aux2', 'segment_' || (case when $8::text = 'independent' then ((i-1)/($4::int*10))%20 else (i-1)%20 end), 'aux3', 'site_' || (case when $8::text = 'independent' then ((i-1)/($4::int*200))%40 else (i-1)%40 end)) else '{}'::jsonb end)),
          jsonb_build_object('accountId', $3::text, 'amountCents', -10000, 'dimensions', (jsonb_build_object($6::text, $1 || '_unit_' || ((i-1)%$4::int+1)) ||
            case when $7::int >= 2 then jsonb_build_object('aux1', 'group_' || (case when $8::text = 'independent' then ((i-1)/$4::int)%10 else (i-1)%10 end)) else '{}'::jsonb end ||
            case when $7::int >= 4 then jsonb_build_object('aux2', 'segment_' || (case when $8::text = 'independent' then ((i-1)/($4::int*10))%20 else (i-1)%20 end), 'aux3', 'site_' || (case when $8::text = 'independent' then ((i-1)/($4::int*200))%40 else (i-1)%40 end)) else '{}'::jsonb end))))
      from generate_series(1,$5::int) i`, [workspaceId, cash, income, units, entries, axis, axisCount, axisPattern]);
    const sample = await db.pool.query(`select data->'lines'->0->'dimensions' as debit, data->'lines'->1->'dimensions' as credit
      from public.transactions where id = $1 and workspace_id = $2`, [`${workspaceId}_tx_1`, workspaceId]);
    const expectedDimensions = { [axis]: `${workspaceId}_unit_1`, ...(axisCount >= 2 ? { aux1: 'group_0' } : {}),
      ...(axisCount >= 4 ? { aux2: 'segment_0', aux3: 'site_0' } : {}) };
    assert.deepEqual(sample.rows[0]?.debit, expectedDimensions);
    assert.deepEqual(sample.rows[0]?.credit, expectedDimensions);
    const combinations = await db.pool.query(`select count(distinct (data->'lines'->0->'dimensions'))::int as n
      from public.transactions where workspace_id = $1`, [workspaceId]);
    const maxCombinations = units * (axisCount >= 2 ? 10 : 1) * (axisCount >= 4 ? 20 * 40 : 1);
    if (axisPattern === 'independent') assert.equal(combinations.rows[0].n, Math.min(entries, maxCombinations));
    if (process.env.CR10_EXPLAIN === '1') {
      // Representative first page of the date-bounded transaction scan; not the whole report plan.
      const plan = await db.pool.query(`explain (analyze, buffers, format json)
        select id, data::text as data, created_at, updated_at from public.transactions
        where workspace_id = $1 and jsonb_typeof(data->'date') = 'string' and data->>'date' >= $2
          and jsonb_typeof(data->'date') = 'string' and data->>'date' < $3 order by id asc limit 1000`,
      [workspaceId, '2026-01-01', '2027-01-01']);
      console.log(JSON.stringify({ firstPagePlan: plan.rows[0]['QUERY PLAN'] }));
    }
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server!.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;
    const path = report === 'label' ? `by-label?dimensionId=${axis}&` : report === 'trial' ? 'trial-balance?' : 'profit-and-loss?';
    const dates = report === 'trial' ? 'asOfDate=2026-12-31' : 'startDate=2026-01-01&endDate=2026-12-31';
    const reportUrl = `http://127.0.0.1:${port}/api/v1/reports/${path}workspaceId=${workspaceId}&${dates}`;
    const run = async () => {
      const start = performance.now();
      const response = await fetch(reportUrl);
      const body = await response.json() as { income?: { total?: number }; netIncome?: number; dimensionId?: string; total?: { income: number; netIncome: number }; columns?: Array<{ value: string; income: number; netIncome: number }>; totalDebit?: number; totalCredit?: number; isBalanced?: boolean; orphanedLines?: unknown[]; accounts?: Array<{ id: string; debit: number; credit: number }> };
      assert.equal(response.status, 200, JSON.stringify(body));
      if (report === 'label') {
        assert.equal(body.dimensionId, axis);
        assert.equal(body.total?.income, entries * 10_000);
        assert.equal(body.total?.netIncome, entries * 10_000);
        assert.equal(body.columns?.length, Math.min(units, entries));
        assert.equal(new Set(body.columns?.map(column => column.value)).size, Math.min(units, entries));
        for (const column of body.columns ?? []) {
          const prefix = `${workspaceId}_unit_`;
          assert.ok(column.value.startsWith(prefix));
          const index = Number(column.value.slice(prefix.length));
          assert.ok(Number.isSafeInteger(index) && index >= 1 && index <= Math.min(units, entries));
          const expected = (Math.floor((entries - index) / units) + 1) * 10_000;
          assert.equal(column.income, expected);
          assert.equal(column.netIncome, expected);
        }
        assert.equal(body.columns?.reduce((sum, column) => sum + column.income, 0), entries * 10_000);
        assert.equal(body.columns?.reduce((sum, column) => sum + column.netIncome, 0), entries * 10_000);
      } else if (report === 'trial') {
        assert.equal(body.totalDebit, entries * 10_000);
        assert.equal(body.totalCredit, entries * 10_000);
        assert.equal(body.isBalanced, true);
        assert.deepEqual(body.orphanedLines, []);
        assert.equal(body.accounts?.length, 2);
        const cashRow = body.accounts?.find(account => account.id === cash);
        const incomeRow = body.accounts?.find(account => account.id === income);
        assert.deepEqual([cashRow?.debit, cashRow?.credit, incomeRow?.debit, incomeRow?.credit], [entries * 10_000, 0, 0, entries * 10_000]);
      } else {
        assert.equal(body.income?.total, entries * 10_000);
        assert.equal(body.netIncome, entries * 10_000);
      }
      return performance.now() - start;
    };
    if (report === 'label' && axisCount > 1) {
      const auxiliaryAxes: Array<[string, string, number]> = [['aux1', 'group_', 10], ...(axisCount === 4 ? [['aux2', 'segment_', 20], ['aux3', 'site_', 40]] as Array<[string, string, number]> : [])];
      for (const [key, prefix, values] of auxiliaryAxes) {
        const block = axisPattern === 'independent' ? units * (key === 'aux1' ? 1 : key === 'aux2' ? 10 : 200) : 1;
        const populatedValues = Math.min(values, Math.ceil(entries / block));
        const response = await fetch(reportUrl.replace(`dimensionId=${axis}`, `dimensionId=${key}`));
        const body = await response.json() as { dimensionId?: string; total?: { income: number; netIncome: number }; columns?: Array<{ value: string; income: number; netIncome: number }> };
        assert.equal(response.status, 200, JSON.stringify(body));
        assert.equal(body.dimensionId, key);
        assert.equal(body.total?.income, entries * 10_000);
        assert.equal(body.total?.netIncome, entries * 10_000);
        assert.equal(body.columns?.length, populatedValues);
        assert.equal(new Set(body.columns?.map(column => column.value)).size, populatedValues);
        for (const column of body.columns ?? []) {
          assert.ok(column.value.startsWith(prefix));
          const index = Number(column.value.slice(prefix.length));
          assert.ok(Number.isSafeInteger(index) && index >= 0 && index < populatedValues);
          const cycles = Math.floor(entries / (values * block));
          const partial = Math.min(block, Math.max(0, (entries % (values * block)) - index * block));
          const expected = (cycles * block + partial) * 10_000;
          assert.equal(column.income, expected);
          assert.equal(column.netIncome, expected);
        }
      }
    }
    await waitForCr10Barrier('report');
    for (const concurrency of [1, 4, 8, 10].filter(n => n <= maxConcurrency)) {
      const timings: number[] = [];
      const wallMs: number[] = [];
      const processResources: Array<{ userCpuMs: number; systemCpuMs: number; rssBeforeBytes: number; rssAfterBytes: number }> = [];
      for (let i = 0; i < runs; i++) {
        invalidateWorkspaceReportCache(workspaceId);
        const started = performance.now();
        const cpuStart = process.cpuUsage();
        const rssBeforeBytes = process.memoryUsage().rss;
        timings.push(...await Promise.all(Array.from({ length: concurrency }, run)));
        wallMs.push(Math.round(performance.now() - started));
        const cpu = process.cpuUsage(cpuStart);
        processResources.push({ userCpuMs: Math.round(cpu.user / 1000), systemCpuMs: Math.round(cpu.system / 1000), rssBeforeBytes, rssAfterBytes: process.memoryUsage().rss });
      }
      const sorted = [...timings].sort((a, b) => a - b);
      const percentile = (p: number) => Math.round(sorted[Math.ceil(p * sorted.length) - 1]);
      console.log(JSON.stringify({ report, axis, axisCount, axisPattern, populatedCombinations: combinations.rows[0].n, workspaceUnits: units, entries, concurrency, runs, wallMs, processResources,
        requestMs: timings.map(x => Math.round(x)),
        // Small samples cannot support useful tail percentiles; always retain the observations.
        ...(sorted.length >= 20 ? { p50Ms: percentile(0.5), p95Ms: percentile(0.95), p99Ms: percentile(0.99) } : {}) }));
    }
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    for (const table of ['transactions', 'projects', 'chartAccounts', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [workspaceId]);
    }
    await db.terminate();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
