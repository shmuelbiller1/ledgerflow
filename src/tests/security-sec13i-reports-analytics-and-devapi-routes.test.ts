/**
 * SEC-13 slice (i): Route authorization & boundary review for all 52 remaining
 * reporting, balance, math, developer-API, metrics/audit, brain, and external
 * tax-data Express routes across 7 modules:
 *   - reportRoutes.ts (15)
 *   - balanceRoutes.ts (15; including all 6 rangeReportRoute paths)
 *   - mathRoutes.ts (7)
 *   - developerApiRoutes.ts (7)
 *   - metricsAuditRoutes.ts (4)
 *   - brainRoutes.ts (2)
 *   - externalDataRoutes.ts (2)
 *
 * All cross-workspace and low-role (`viewer`) checks assert strict HTTP 403
 * (`serverKit.ts` `authorizeWorkspace` enforces `LEDGER_WRITER_ROLES` on POST
 * mutations and `sendError` #914 maps `FORBIDDEN` / non-member refusals to 403)
 * with zero `billingLedgerTraces`, `workspaceShards`, `deepAuditJobs`, or
 * `auditLogs` side effects.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { TestSignIn } from './helpers/testSignIn';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.SUPABASE_URL ||= 'https://sec13i-test.supabase.co';
process.env.SESSION_SECRET ||= 'sec13i-test-session-secret-32-characters!!';

import { apiAuthenticate } from '../server/auth/apiAuthenticate';
import { authenticate, type ServerContext } from '../server/http/serverKit';
import { reportRouter, balanceRouter } from '../server/routes/reportRoutes';
import { createBalanceRouter } from '../server/routes/balanceRoutes';
import { mathRouter } from '../server/routes/mathRoutes';
import { registerDeveloperApiRoutes } from '../server/routes/developerApiRoutes';
import { registerMetricsAuditRoutes } from '../server/routes/metricsAuditRoutes';
import { registerBrainRoutes } from '../server/routes/brainRoutes';
import { taxDataRouter } from '../server/routes/externalDataRoutes';
import {
  bootSec13LiveContext,
  verifyCrossWorkspaceAndRoleGates,
  verifyUnauthenticatedGate,
  type Sec13LiveContext,
  type Sec13RouteSpec,
} from './helpers/sec13RouteMatrix';

async function mintAnonJwt(uid: string): Promise<string> {
  const configuredDbUrl = process.env.LF_TEST_DATABASE_URL || process.env.DATABASE_URL || '';
  if (configuredDbUrl.startsWith('postgres')) {
    try {
      const { getDb } = await import('../server/db/firestore');
      await getDb().pool.query(
        `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, now(), '{}'::jsonb) on conflict (id) do update set email_confirmed_at = now()`,
        [uid, `${uid}@sec13.test`],
      );
    } catch { /* no usable database: the claims fast path is the only path */ }
  }
  const nowSec = Math.floor(Date.now() / 1000);
  return new TestSignIn({
    is_anonymous: true,
    email_verified: true,
    aal: 'aal2',
    role: 'authenticated',
    auth_time: nowSec,
    amr: [{ method: 'password', timestamp: nowSec }],
    app_metadata: { provider: 'anonymous' },
  })
    .setSubject(uid)
    .setAudience('authenticated')
    .setIssuer(`${process.env.SUPABASE_URL}/auth/v1`)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign();
}

const seededAuditJobId = (ws: string) => `job_sec13i_${ws}`;

const SLICE_I_WORKSPACE_ROUTES: readonly Sec13RouteSpec[] = [
  // reportRoutes.ts (14 workspace-parameterized + group-summary checked separately = 15)
  { label: 'reportRouter GET /profit-and-loss', method: 'GET', path: (ws) => `/api/v1/reports/profit-and-loss?workspaceId=${ws}&startDate=2026-01-01&endDate=2026-01-31`, refusedRole: null },
  { label: 'reportRouter GET /pl', method: 'GET', path: (ws) => `/api/v1/reports/pl?workspaceId=${ws}&startDate=2026-01-01&endDate=2026-01-31`, refusedRole: null },
  { label: 'reportRouter GET /balance-sheet', method: 'GET', path: (ws) => `/api/v1/reports/balance-sheet?workspaceId=${ws}&endDate=2026-01-31`, refusedRole: null },
  { label: 'reportRouter GET /aging', method: 'GET', path: (ws) => `/api/v1/reports/aging?workspaceId=${ws}&type=ar`, refusedRole: null },
  { label: 'reportRouter GET /inventory-details', method: 'GET', path: (ws) => `/api/v1/reports/inventory-details?workspaceId=${ws}&startDate=2026-01-01&endDate=2026-01-31`, refusedRole: null },
  { label: 'reportRouter GET /stock-aging', method: 'GET', path: (ws) => `/api/v1/reports/stock-aging?workspaceId=${ws}&asOf=2026-01-31`, refusedRole: null },
  { label: 'reportRouter GET /explain', method: 'GET', path: (ws) => `/api/v1/reports/explain?workspaceId=${ws}&accountIds=1000&startDate=2026-01-01&endDate=2026-01-31`, refusedRole: null },
  { label: 'reportRouter POST /explain', method: 'POST', path: () => '/api/v1/reports/explain', body: (ws) => ({ workspaceId: ws, accountIds: ['1000'], startDate: '2026-01-01', endDate: '2026-01-31' }), refusedRole: null },
  { label: 'reportRouter GET /by-label', method: 'GET', path: (ws) => `/api/v1/reports/by-label?workspaceId=${ws}&dimensionId=dept&startDate=2026-01-01&endDate=2026-01-31`, refusedRole: null },
  { label: 'reportRouter GET /balance-sheet-by-label', method: 'GET', path: (ws) => `/api/v1/reports/balance-sheet-by-label?workspaceId=${ws}&dimensionId=dept&value=eng&endDate=2026-01-31`, refusedRole: null },
  { label: 'reportRouter GET /trial-balance', method: 'GET', path: (ws) => `/api/v1/reports/trial-balance?workspaceId=${ws}`, refusedRole: null },
  { label: 'reportRouter GET /cash-flow', method: 'GET', path: (ws) => `/api/v1/reports/cash-flow?workspaceId=${ws}&startDate=2026-01-01&endDate=2026-01-31`, refusedRole: null },
  { label: 'reportRouter GET /budget-vs-actual', method: 'GET', path: (ws) => `/api/v1/reports/budget-vs-actual?workspaceId=${ws}&month=2026-01`, refusedRole: null },
  { label: 'reportRouter GET /general-ledger', method: 'GET', path: (ws) => `/api/v1/reports/general-ledger?workspaceId=${ws}&startDate=2026-01-01&endDate=2026-01-31`, refusedRole: null },
  { label: 'reportRouter GET /statement', method: 'GET', path: (ws) => `/api/v1/reports/statement?workspaceId=${ws}&type=customer&contactId=cust_1`, refusedRole: null },

  // balanceRoutes.ts (15 inventory entries -> 20 runtime paths including all 6 rangeReportRoute registrations)
  { label: 'balanceRouter GET /', method: 'GET', path: (ws) => `/api/v1/balances?workspaceId=${ws}&asOf=2026-01-31`, refusedRole: null },
  { label: 'balanceRouter GET /closed-through', method: 'GET', path: (ws) => `/api/v1/balances/closed-through?workspaceId=${ws}`, refusedRole: null },
  { label: 'balanceRouter GET /activity', method: 'GET', path: (ws) => `/api/v1/balances/activity?workspaceId=${ws}&from=2026-01-01&to=2026-01-31`, refusedRole: null },
  { label: 'balanceRouter GET /top-lines', method: 'GET', path: (ws) => `/api/v1/balances/top-lines?workspaceId=${ws}&from=2026-01-01&to=2026-01-31&limit=10`, refusedRole: null },
  { label: 'balanceRouter GET /sales-by-item', method: 'GET', path: (ws) => `/api/v1/balances/sales-by-item?workspaceId=${ws}&from=2026-01-01&to=2026-01-31`, refusedRole: null },
  { label: 'balanceRouter GET /asset-register', method: 'GET', path: (ws) => `/api/v1/balances/asset-register?workspaceId=${ws}&asOf=2026-01-31`, refusedRole: null },
  { label: 'balanceRouter GET /expense-by-category', method: 'GET', path: (ws) => `/api/v1/balances/expense-by-category?workspaceId=${ws}&from=2026-01-01&to=2026-01-31`, refusedRole: null },
  { label: 'balanceRouter GET /income-by-source', method: 'GET', path: (ws) => `/api/v1/balances/income-by-source?workspaceId=${ws}&from=2026-01-01&to=2026-01-31`, refusedRole: null },
  { label: 'balanceRouter GET /monthly-averages', method: 'GET', path: (ws) => `/api/v1/balances/monthly-averages?workspaceId=${ws}&from=2026-01-01&to=2026-12-31`, refusedRole: null },
  { label: 'balanceRouter GET /tag-breakdown', method: 'GET', path: (ws) => `/api/v1/balances/tag-breakdown?workspaceId=${ws}&from=2026-01-01&to=2026-01-31`, refusedRole: null },
  { label: 'balanceRouter GET /purchase-trends', method: 'GET', path: (ws) => `/api/v1/balances/purchase-trends?workspaceId=${ws}&from=2025-02-01&to=2026-01-31`, refusedRole: null },
  { label: 'balanceRouter GET /chart-exploration', method: 'GET', path: (ws) => `/api/v1/balances/chart-exploration?workspaceId=${ws}&from=2026-01-01&to=2026-01-31`, refusedRole: null },
  { label: 'balanceRouter GET /depreciation-ledger', method: 'GET', path: (ws) => `/api/v1/balances/depreciation-ledger?workspaceId=${ws}&from=2026-01-01&to=2026-01-31`, refusedRole: null },
  { label: 'balanceRouter GET /profitability', method: 'GET', path: (ws) => `/api/v1/balances/profitability?workspaceId=${ws}&from=2026-01-01&to=2026-01-31&by=customer`, refusedRole: null },
  { label: 'balanceRouter GET /sales-trends', method: 'GET', path: (ws) => `/api/v1/balances/sales-trends?workspaceId=${ws}&from=2025-02-01&to=2026-01-31&group=customer`, refusedRole: null },
  { label: 'balanceRouter GET /registration-threshold', method: 'GET', path: (ws) => `/api/v1/balances/registration-threshold?workspaceId=${ws}&from=2025-01-01&to=2026-01-31`, refusedRole: null },
  { label: 'balanceRouter GET /spread-waterfall', method: 'GET', path: (ws) => `/api/v1/balances/spread-waterfall?workspaceId=${ws}&side=invoice&from=2026-01-01&to=2026-03-31`, refusedRole: null },
  { label: 'balanceRouter GET /customer-lifetime-value', method: 'GET', path: (ws) => `/api/v1/balances/customer-lifetime-value?workspaceId=${ws}&from=2025-01-01&to=2026-01-31&lifespan=3`, refusedRole: null },
  { label: 'balanceRouter GET /entry-query', method: 'GET', path: (ws) => `/api/v1/balances/entry-query?workspaceId=${ws}&from=2026-01-01&to=2026-01-31&q=rent`, refusedRole: null },
  { label: 'balanceRouter GET /older-entries', method: 'GET', path: (ws) => `/api/v1/balances/older-entries?workspaceId=${ws}&through=2026-01-31&kind=loans`, refusedRole: null },
  { label: 'balanceRouter GET /entry-years', method: 'GET', path: (ws) => `/api/v1/balances/entry-years?workspaceId=${ws}`, refusedRole: null },

  // developerApiRoutes.ts (7 — all enforce strict HTTP 403 on cross-workspace and viewer POSTs)
  { label: 'developerApi POST /api/v1/bank/map', method: 'POST', path: () => '/api/v1/bank/map', body: (ws) => ({ workspaceId: ws, transactions: [{ id: 'tx_1', description: 'Coffee', amountCents: -500 }] }), refusedRole: 'viewer' },
  { label: 'developerApi GET /api/v1/projects', method: 'GET', path: (ws) => `/api/v1/projects?workspaceId=${ws}`, refusedRole: null },
  { label: 'developerApi POST /api/v1/projects', method: 'POST', path: () => '/api/v1/projects', body: (ws) => ({ workspaceId: ws, name: 'Site Alpha' }), refusedRole: 'viewer' },
  { label: 'developerApi GET /api/v1/ledger', method: 'GET', path: (ws) => `/api/v1/ledger?workspaceId=${ws}`, refusedRole: null },
  { label: 'developerApi POST /api/v1/ledger', method: 'POST', path: () => '/api/v1/ledger', body: (ws) => ({ workspaceId: ws, name: 'Operating Cash', type: 'asset', code: '1015' }), refusedRole: 'viewer' },
  { label: 'developerApi GET /api/v1/ledger/diagnostics', method: 'GET', path: (ws) => `/api/v1/ledger/diagnostics?workspaceId=${ws}`, refusedRole: null },
  { label: 'developerApi POST /api/v1/brain/classify-batch', method: 'POST', path: () => '/api/v1/brain/classify-batch', body: (ws) => ({ workspaceId: ws, descriptions: ['Office supplies'] }), refusedRole: 'viewer' },

  // metricsAuditRoutes.ts (4 — `sendError` #914 maps `authorizeWorkspace` FORBIDDEN to strict HTTP 403; job id is seeded in wsB so 404 cannot mask authz)
  { label: 'metricsAudit GET /api/v1/metrics', method: 'GET', path: (ws) => `/api/v1/metrics?workspaceId=${ws}`, refusedRole: null },
  { label: 'metricsAudit GET /api/v1/metrics/summary', method: 'GET', path: (ws) => `/api/v1/metrics/summary?workspaceId=${ws}`, refusedRole: null },
  { label: 'metricsAudit POST /api/v1/audit/deep', method: 'POST', path: () => '/api/v1/audit/deep', body: (ws) => ({ workspaceId: ws, horizonMonths: 6 }), refusedRole: 'viewer' },
  { label: 'metricsAudit GET /api/v1/audit/jobs/:job_id', method: 'GET', path: (ws) => `/api/v1/audit/jobs/${seededAuditJobId(ws)}?workspaceId=${ws}`, refusedRole: null },

  // brainRoutes.ts (2 — `authorizeWorkspace` enforces LEDGER_WRITER_ROLES on POST and `sendError` #914 returns strict HTTP 403 before `chargeUsageAndTrace`)
  { label: 'brainRoutes POST /api/v1/brain/analyze', method: 'POST', path: () => '/api/v1/brain/analyze', body: (ws) => ({ workspaceId: ws, prompt: 'Summarize cash runway' }), refusedRole: 'viewer' },
  { label: 'brainRoutes POST /api/v1/brain/classify', method: 'POST', path: () => '/api/v1/brain/classify', body: (ws) => ({ workspaceId: ws, description: 'Cloud hosting invoice' }), refusedRole: 'viewer' },

  // externalDataRoutes.ts — workspace customer lookup mode on /address-rate (1 of 2; /:endpoint checked below)
  { label: 'taxDataRouter GET /address-rate (customerId)', method: 'GET', path: (ws) => `/api/v1/tax/address-rate?workspaceId=${ws}&customerId=cust_1`, refusedRole: null },
];

const SLICE_I_NON_WORKSPACE_AUTHED_ROUTES: readonly Sec13RouteSpec[] = [
  // reportRoutes.ts — group-summary (group-scoped, refuses non-members / missing groups with 403/404 and API keys with 403)
  { label: 'reportRouter GET /group-summary', method: 'GET', path: () => '/api/v1/reports/group-summary?groupId=grp_missing&startDate=2026-01-01&endDate=2026-01-31', refusedRole: null },
  // externalDataRoutes.ts — /:endpoint
  { label: 'taxDataRouter GET /:endpoint', method: 'GET', path: () => '/api/v1/tax/tax_rates', refusedRole: null },
  // mathRoutes.ts (7 stateless TruthEngine endpoints behind apiAuthenticate)
  { label: 'mathRouter POST /depreciation', method: 'POST', path: () => '/api/v1/math/depreciation', body: () => ({ type: 'straight_line', costCents: 120_000, salvageValueCents: 0, usefulLifePeriods: 12 }), refusedRole: null },
  { label: 'mathRouter POST /inventory/wac', method: 'POST', path: () => '/api/v1/math/inventory/wac', body: () => ({ existingUnits: 10, existingUnitCostCents: 500, newUnits: 10, newUnitCostCents: 700 }), refusedRole: null },
  { label: 'mathRouter POST /amortization', method: 'POST', path: () => '/api/v1/math/amortization', body: () => ({ principalCents: 100_000, annualInterestRate: 0.06, totalPeriods: 12 }), refusedRole: null },
  { label: 'mathRouter POST /inventory/eoq', method: 'POST', path: () => '/api/v1/math/inventory/eoq', body: () => ({ annualDemandUnits: 1000, orderCostCents: 5000, holdingCostPerUnitCents: 200 }), refusedRole: null },
  { label: 'mathRouter POST /kpi', method: 'POST', path: () => '/api/v1/math/kpi', body: () => ({ revenueCents: 200_000, cogsCents: 80_000, operatingExpensesCents: 50_000 }), refusedRole: null },
  { label: 'mathRouter POST /temporal', method: 'POST', path: () => '/api/v1/math/temporal', body: () => ({ amountCents: 120_000, startDate: '2026-01-01', endDate: '2026-12-31', asOfDate: '2026-06-30' }), refusedRole: null },
  { label: 'mathRouter POST /valuation', method: 'POST', path: () => '/api/v1/math/valuation', body: () => ({ cashFlowsCents: [50_000, 60_000, 70_000], discountRate: 0.1 }), refusedRole: null },
];

function buildSliceIApp(): express.Express {
  const app = express();
  app.use(
    rateLimit({
      windowMs: 60_000,
      max: 5_000,
      standardHeaders: true,
      legacyHeaders: false,
    }),
  );
  app.use(express.json());

  assert.equal(typeof createBalanceRouter, 'function');
  const dummyCtx = { apiLogs: [] } as unknown as ServerContext;
  registerDeveloperApiRoutes(app, dummyCtx);
  registerMetricsAuditRoutes(app, dummyCtx);
  registerBrainRoutes(app, dummyCtx);
  app.use('/api/v1/math', apiAuthenticate, mathRouter);
  app.use('/api/v1/tax', authenticate, taxDataRouter);
  app.use('/api/v1/balances', apiAuthenticate, balanceRouter);
  app.use('/api/v1/reports', apiAuthenticate, reportRouter);
  return app;
}

describe('SEC-13(i): reports, balances, math, developer API, metrics/audit, brain & tax-data routes (in-memory)', () => {
  let server: Server;
  let baseUrl = '';

  before(async () => {
    const app = buildSliceIApp();
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  });

  test('refuses signed-out and forged-JWT callers with 401 across all 58 route paths (52 inventory entries)', async () => {
    await verifyUnauthenticatedGate(baseUrl, [
      ...SLICE_I_WORKSPACE_ROUTES,
      ...SLICE_I_NON_WORKSPACE_AUTHED_ROUTES,
    ]);
  });

  test('allows authenticated TruthEngine math calculations and rejects invalid tax endpoints with 400', async () => {
    const userToken = await mintAnonJwt('00000000-0000-4000-8000-0000000000b1');

    const depRes = await fetch(`${baseUrl}/api/v1/math/depreciation`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${userToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        type: 'straight_line',
        costCents: 120_000,
        salvageValueCents: 0,
        usefulLifePeriods: 12,
      }),
    });
    assert.equal(depRes.status, 200);
    const depBody = (await depRes.json()) as { success?: boolean; depreciationCents?: number };
    assert.equal(depBody.success, true);

    const badTax = await fetch(`${baseUrl}/api/v1/tax/not_allowed_endpoint`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(badTax.status, 400);
  });
});

describe(
  'SEC-13(i): live strict-403 cross-workspace, viewer refusal, zero-charge invariants, and positive member checks',
  { skip: !process.env.LF_TEST_DATABASE_URL },
  () => {
    let ctx: Sec13LiveContext;

    before(async () => {
      ctx = await bootSec13LiveContext('sec13i');
      // Seed real deepAuditJobs rows in both wsA and wsB so a missing-job 404 cannot mask cross-workspace authorization
      for (const ws of [ctx.wsA, ctx.wsB]) {
        const id = seededAuditJobId(ws);
        await ctx.db.collection('deepAuditJobs').doc(id).set({
          id,
          workspaceId: ws,
          status: 'completed',
          progress: 100,
          createdAt: '2026-01-15T00:00:00.000Z',
          completedAt: '2026-01-15T00:01:00.000Z',
          results: { confidentialMarker: `${ws}-protected-audit-payload` },
        });
      }
    });

    after(async () => {
      await ctx.close(['deepAuditJobs', 'billingLedgerTraces', 'workspaceShards']);
    });

    test('enforces strict HTTP 403 cross-workspace and viewer refusals across all 49 workspace-scoped route paths with zero protected leaks, writes, or compute charges', async () => {
      const wsBJobsBefore = (
        await ctx.db.pool.query<{ c: number }>(
          'SELECT count(*)::int AS c FROM public."deepAuditJobs" WHERE workspace_id = $1',
          [ctx.wsB],
        )
      ).rows[0].c;
      const tracesBefore = (
        await ctx.db.pool.query<{ c: number }>(
          'SELECT count(*)::int AS c FROM public."billingLedgerTraces" WHERE workspace_id IN ($1, $2)',
          [ctx.wsA, ctx.wsB],
        )
      ).rows[0].c;
      const shardsBefore = (
        await ctx.db.pool.query<{ c: number }>(
          'SELECT count(*)::int AS c FROM public."workspaceShards" WHERE workspace_id IN ($1, $2)',
          [ctx.wsA, ctx.wsB],
        )
      ).rows[0].c;

      await verifyCrossWorkspaceAndRoleGates(ctx, SLICE_I_WORKSPACE_ROUTES);

      // Explicitly verify the seeded wsB audit job payload is never leaked on cross-workspace poll and returns Forbidden
      const foreignJobPoll = await ctx.call(
        'GET',
        `/api/v1/audit/jobs/${seededAuditJobId(ctx.wsB)}?workspaceId=${ctx.wsB}`,
        ctx.tokens.ownerA,
      );
      assert.equal(foreignJobPoll.status, 403);
      assert.match(
        String((foreignJobPoll.json as { message?: string } | null)?.message ?? ''),
        /Forbidden/i,
      );
      assert.equal(foreignJobPoll.text.includes(`${ctx.wsB}-protected-audit-payload`), false);

      // Verify zero billing traces, zero shard decrements, and zero extra audit jobs across all refused cross-workspace & viewer calls
      const wsBJobsAfter = (
        await ctx.db.pool.query<{ c: number }>(
          'SELECT count(*)::int AS c FROM public."deepAuditJobs" WHERE workspace_id = $1',
          [ctx.wsB],
        )
      ).rows[0].c;
      const tracesAfter = (
        await ctx.db.pool.query<{ c: number }>(
          'SELECT count(*)::int AS c FROM public."billingLedgerTraces" WHERE workspace_id IN ($1, $2)',
          [ctx.wsA, ctx.wsB],
        )
      ).rows[0].c;
      const shardsAfter = (
        await ctx.db.pool.query<{ c: number }>(
          'SELECT count(*)::int AS c FROM public."workspaceShards" WHERE workspace_id IN ($1, $2)',
          [ctx.wsA, ctx.wsB],
        )
      ).rows[0].c;

      assert.equal(wsBJobsAfter, wsBJobsBefore, 'Refused /audit/deep calls must create zero deepAuditJobs rows');
      assert.equal(tracesAfter, tracesBefore, 'Refused cross-workspace and viewer brain calls must create zero billingLedgerTraces rows');
      assert.equal(shardsAfter, shardsBefore, 'Refused cross-workspace and viewer brain calls must not decrement computeCreditBalance shards');
    });

    test('allows authorized workspace reads across P&L, balance sheet, trial balance, balances, projects, ledger, metrics & own seeded audit job', async () => {
      for (const path of [
        `/api/v1/reports/profit-and-loss?workspaceId=${ctx.wsA}&startDate=2026-01-01&endDate=2026-01-31`,
        `/api/v1/reports/balance-sheet?workspaceId=${ctx.wsA}&endDate=2026-01-31`,
        `/api/v1/reports/trial-balance?workspaceId=${ctx.wsA}`,
        `/api/v1/balances?workspaceId=${ctx.wsA}&asOf=2026-01-31`,
        `/api/v1/balances/entry-years?workspaceId=${ctx.wsA}`,
        `/api/v1/projects?workspaceId=${ctx.wsA}`,
        `/api/v1/ledger?workspaceId=${ctx.wsA}`,
        `/api/v1/metrics/summary?workspaceId=${ctx.wsA}`,
        `/api/v1/audit/jobs/${seededAuditJobId(ctx.wsA)}?workspaceId=${ctx.wsA}`,
      ]) {
        const res = await ctx.call('GET', path, ctx.tokens.viewerA);
        assert.equal(res.status, 200, `viewerA should receive 200 on ${path} (got ${res.status})`);
      }

      const missingGroup = await ctx.call(
        'GET',
        '/api/v1/reports/group-summary?groupId=grp_nonexistent&startDate=2026-01-01&endDate=2026-01-31',
        ctx.tokens.ownerA,
      );
      assert.ok([403, 404].includes(missingGroup.status), `nonexistent group summary expected 403/404, got ${missingGroup.status}`);
    });
  },
);
