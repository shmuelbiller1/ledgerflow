/**
 * SEC-13 slice (g): Route authorization & boundary review for all 57 remaining
 * workspace, sandbox, command-dispatch, Plaid, numbering, contact-merge,
 * schedule, and FX Express routes across 9 modules:
 *   - workspaceRoutes.ts (19)
 *   - workspaceApiRoutes.ts (9)
 *   - sandboxRoutes.ts (13)
 *   - commandRoutes.ts (4)
 *   - plaidRoutes.ts (5)
 *   - numberingRoutes.ts (2)
 *   - contactMergeRoutes.ts (2)
 *   - scheduleRoutes.ts (1)
 *   - fxRoutes.ts (2)
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { TestSignIn } from './helpers/testSignIn';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.SUPABASE_URL ||= 'https://sec13g-test.supabase.co';
process.env.SESSION_SECRET ||= 'sec13g-test-session-secret-32-characters!!';

import { apiAuthenticate } from '../server/auth/apiAuthenticate';
import { authenticate, type ServerContext } from '../server/http/serverKit';
import { workspaceRouter } from '../server/routes/workspaceRoutes';
import { registerWorkspaceApiRoutes } from '../server/routes/workspaceApiRoutes';
import { registerSandboxRoutes } from '../server/routes/sandboxRoutes';
import { commandRouter } from '../server/routes/commandRoutes';
import { plaidRouter } from '../server/routes/plaidRoutes';
import { numberingRouter } from '../server/routes/numberingRoutes';
import { contactMergeRouter } from '../server/routes/contactMergeRoutes';
import { scheduleRouter } from '../server/routes/scheduleRoutes';
import { fxRouter } from '../server/routes/fxRoutes';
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

const SLICE_G_WORKSPACE_ROUTES: readonly Sec13RouteSpec[] = [
  // workspaceRoutes.ts (18 standard workspace-scoped + 1 method-not-allowed checked below = 19)
  { label: 'workspaceRouter POST /:ws/apply-template', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/apply-template`, body: () => ({ templateId: 'us_retail' }), refusedRole: 'bookkeeper' },
  { label: 'workspaceRouter POST /:ws/import-maps', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/import-maps`, body: () => ({ kind: 'bank_csv', name: 'Chase', mapping: {} }), refusedRole: 'viewer' },
  { label: 'workspaceRouter PUT /:ws/alerts', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/alerts`, body: () => ({ alerts: {} }), refusedRole: 'bookkeeper' },
  { label: 'workspaceRouter GET /:ws/usage/assistant-turns', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/usage/assistant-turns`, refusedRole: 'bookkeeper' },
  { label: 'workspaceRouter PUT /:ws/modules', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/modules`, body: () => ({ modules: { inventory: true } }), refusedRole: 'bookkeeper' },
  { label: 'workspaceRouter POST /:ws/import-records', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/import-records`, body: () => ({ kind: 'customers', rows: [] }), refusedRole: 'viewer' },
  { label: 'workspaceRouter POST /:ws/import-records/:batchId/undo', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/import-records/batch_missing/undo`, body: () => ({}), refusedRole: 'viewer' },
  { label: 'workspaceRouter POST /:ws/next-number', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/next-number`, body: () => ({ type: 'invoice' }), refusedRole: 'viewer' },
  { label: 'workspaceRouter POST /:ws/roles', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/roles`, body: () => ({ email: 'new@ledgerflow.test', role: 'viewer' }), refusedRole: 'accountant' },
  { label: 'workspaceRouter PATCH /:ws/roles/:uid', method: 'PATCH', path: (ws) => `/api/v1/workspaces/${ws}/roles/00000000-0000-4000-8000-000000000099`, body: () => ({ role: 'viewer' }), refusedRole: 'accountant' },
  { label: 'workspaceRouter POST /:ws/invites', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/invites`, body: () => ({ email: 'invitee@ledgerflow.test', role: 'viewer' }), refusedRole: 'accountant' },
  { label: 'workspaceRouter DELETE /:ws/invites/:inviteId', method: 'DELETE', path: (ws) => `/api/v1/workspaces/${ws}/invites/inv_missing`, refusedRole: 'accountant' },
  { label: 'workspaceRouter POST /:ws/opening-balances', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/opening-balances`, body: () => ({ asOfDate: '2026-01-01', lines: [] }), refusedRole: 'bookkeeper' },
  { label: 'workspaceRouter POST /:ws/setup-complete', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/setup-complete`, body: () => ({}), refusedRole: 'bookkeeper' },
  { label: 'workspaceRouter PUT /:ws/retention', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/retention`, body: () => ({ auditLogYears: 7 }), refusedRole: 'accountant' },
  { label: 'workspaceRouter DELETE /:ws', method: 'DELETE', path: (ws) => `/api/v1/workspaces/${ws}`, body: () => ({ confirmName: 'WRONG_CONFIRMATION_NAME' }), refusedRole: 'accountant' },
  { label: 'workspaceRouter POST /:ws/cancel-deletion', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/cancel-deletion`, body: () => ({}), refusedRole: 'accountant' },
  { label: 'workspaceRouter POST /:ws/payment-ledger/backfill', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/payment-ledger/backfill`, body: () => ({ dryRun: true }), refusedRole: 'accountant' },

  // workspaceApiRoutes.ts — workspace-parameterized routes (7 of 9; collection GET/POST checked separately)
  { label: 'workspaceApiRoutes GET /api/v1/workspaces/:ws/members', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/members`, refusedRole: null },
  { label: 'workspaceApiRoutes GET /api/v1/workspaces/:ws/export', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/export`, refusedRole: null },
  { label: 'workspaceApiRoutes GET /api/workspaces/:ws/export', method: 'GET', path: (ws) => `/api/workspaces/${ws}/export`, refusedRole: null },
  { label: 'workspaceApiRoutes POST /api/v1/workspaces/:ws/restore', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/restore`, body: () => ({ snapshot: {} }), refusedRole: 'accountant' },
  { label: 'workspaceApiRoutes POST /api/v1/workspaces/:ws/members', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/members`, body: () => ({ email: 'm@ledgerflow.test', role: 'viewer' }), refusedRole: 'accountant' },
  { label: 'workspaceApiRoutes DELETE /api/v1/workspaces/:ws/members/:uid', method: 'DELETE', path: (ws) => `/api/v1/workspaces/${ws}/members/00000000-0000-4000-8000-000000000099`, refusedRole: 'accountant' },
  { label: 'workspaceApiRoutes GET /api/v1/workspaces/:ws/audit-chain/verify', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/audit-chain/verify`, refusedRole: 'bookkeeper' },

  // sandboxRoutes.ts — person-router workspace endpoints (11 of 13; 2 assistant-only /sandboxes/:id/* checked separately)
  { label: 'sandboxRoutes GET /:ws/sandboxes', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/sandboxes`, refusedRole: null },
  { label: 'sandboxRoutes GET /:ws/sandboxes/remembered', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/sandboxes/remembered`, refusedRole: null },
  { label: 'sandboxRoutes GET /:ws/sandboxes/memory', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/sandboxes/memory`, refusedRole: null },
  { label: 'sandboxRoutes POST /:ws/sandboxes/assistant/turn', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/sandboxes/assistant/turn`, body: () => ({ question: 'What is my cash balance?' }), refusedRole: null, crossWsStatuses: [403, 404] },
  { label: 'sandboxRoutes GET /:ws/sandboxes/assistant/turn/:turnId', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/sandboxes/assistant/turn/00000000-0000-4000-8000-000000000052`, refusedRole: null, crossWsStatuses: [403, 404] },
  { label: 'sandboxRoutes GET /:ws/sandboxes/:id/assistant/turn/:turnId', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/sandboxes/00000000-0000-4000-8000-000000000051/assistant/turn/00000000-0000-4000-8000-000000000052`, refusedRole: null, crossWsStatuses: [403, 404] },
  { label: 'sandboxRoutes POST /:ws/sandboxes/:id/assistant/turn', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/sandboxes/00000000-0000-4000-8000-000000000051/assistant/turn`, body: () => ({ question: 'What is my cash balance?' }), refusedRole: null, crossWsStatuses: [403, 404] },
  { label: 'sandboxRoutes GET /:ws/sandboxes/:id/commands', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/sandboxes/00000000-0000-4000-8000-000000000051/commands`, refusedRole: null, crossWsStatuses: [403, 404] },
  { label: 'sandboxRoutes PUT /:ws/sandboxes/:id/steps/order', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/sandboxes/00000000-0000-4000-8000-000000000051/steps/order`, body: () => ({ stepIds: ['00000000-0000-4000-8000-000000000053'], revision: '1' }), refusedRole: null, crossWsStatuses: [403, 404] },
  { label: 'sandboxRoutes PUT /:ws/sandboxes/:id/steps/:stepId', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/sandboxes/00000000-0000-4000-8000-000000000051/steps/00000000-0000-4000-8000-000000000053`, body: () => ({ input: {}, revision: '1' }), refusedRole: null, crossWsStatuses: [403, 404] },
  { label: 'sandboxRoutes DELETE /:ws/sandboxes/:id/steps/:stepId', method: 'DELETE', path: (ws) => `/api/v1/workspaces/${ws}/sandboxes/00000000-0000-4000-8000-000000000051/steps/00000000-0000-4000-8000-000000000053`, body: () => ({ revision: '1' }), refusedRole: null, crossWsStatuses: [403, 404] },

  // commandRoutes.ts — POST /:name & POST /:name/preview (2 of 4; GET / & GET /:name checked below)
  { label: 'commandRouter POST /:name/preview', method: 'POST', path: () => '/api/v1/commands/project.create/preview', body: (ws) => ({ workspaceId: ws, input: { name: 'Alpha' } }), refusedRole: 'viewer' },
  { label: 'commandRouter POST /:name', method: 'POST', path: () => '/api/v1/commands/project.create', body: (ws) => ({ workspaceId: ws, input: { name: 'Alpha' } }), refusedRole: 'viewer' },

  // plaidRoutes.ts (5)
  { label: 'plaidRouter GET /banks', method: 'GET', path: (ws) => `/api/v1/plaid/banks?workspaceId=${ws}`, refusedRole: null },
  { label: 'plaidRouter POST /create_link_token', method: 'POST', path: () => '/api/v1/plaid/create_link_token', body: (ws) => ({ workspaceId: ws }), refusedRole: 'viewer' },
  { label: 'plaidRouter POST /reconnected', method: 'POST', path: () => '/api/v1/plaid/reconnected', body: (ws) => ({ workspaceId: ws, bankId: 'bnk_1' }), refusedRole: 'viewer' },
  { label: 'plaidRouter POST /disconnect', method: 'POST', path: () => '/api/v1/plaid/disconnect', body: (ws) => ({ workspaceId: ws, bankId: 'bnk_1' }), refusedRole: 'bookkeeper' },
  { label: 'plaidRouter POST /sync', method: 'POST', path: () => '/api/v1/plaid/sync', body: (ws) => ({ workspaceId: ws, bankId: 'bnk_1' }), refusedRole: 'viewer' },

  // numberingRoutes.ts (2)
  { label: 'numberingRouter GET /', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/numbering`, refusedRole: 'bookkeeper' },
  { label: 'numberingRouter PUT /:type', method: 'PUT', path: (ws) => `/api/v1/workspaces/${ws}/numbering/invoice`, body: () => ({ prefix: 'INV-', nextNumber: 1001, padding: 4 }), refusedRole: 'bookkeeper' },

  // contactMergeRoutes.ts (2)
  { label: 'contactMergeRouter POST /merge', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/contacts/merge`, body: () => ({ side: 'customer', keepId: 'c1', mergeId: 'c2' }), refusedRole: 'bookkeeper' },
  { label: 'contactMergeRouter DELETE /:side/:id', method: 'DELETE', path: (ws) => `/api/v1/workspaces/${ws}/contacts/customer/cust_missing?check=1`, refusedRole: 'viewer' },

  // SEC-13(n): savedListRoutes.ts — entityProfileRouter mounted at /:workspaceId/entity-profiles (1)
  {
    label: 'entityProfileRouter PUT /',
    method: 'PUT',
    path: (ws) => `/api/v1/workspaces/${ws}/entity-profiles`,
    body: () => ({ profiles: { books: { legalName: 'Main Co LLC' } } }),
    refusedRole: 'bookkeeper',
  },
];

const SLICE_G_NON_WORKSPACE_AUTHED_ROUTES: readonly Sec13RouteSpec[] = [
  // workspaceRoutes.ts — .all('/:workspaceId/next-number')
  { label: 'workspaceRouter ALL (GET) /:ws/next-number', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/next-number`, refusedRole: null },
  // workspaceApiRoutes.ts — collection routes (2)
  { label: 'workspaceApiRoutes GET /api/v1/workspaces', method: 'GET', path: () => '/api/v1/workspaces', refusedRole: null },
  { label: 'workspaceApiRoutes POST /api/v1/workspaces', method: 'POST', path: () => '/api/v1/workspaces', body: () => ({ name: 'Books' }), refusedRole: null },
  // sandboxRoutes.ts — assistant-token-only routes (2)
  { label: 'sandboxRoutes GET /api/v1/sandboxes/:id/records/:collection', method: 'GET', path: () => '/api/v1/sandboxes/sbx_1/records/invoices', refusedRole: null },
  { label: 'sandboxRoutes GET /api/v1/sandboxes/:id/tools', method: 'GET', path: () => '/api/v1/sandboxes/sbx_1/tools', refusedRole: null },
  // commandRoutes.ts — catalog routes (2)
  { label: 'commandRouter GET /', method: 'GET', path: () => '/api/v1/commands', refusedRole: null },
  { label: 'commandRouter GET /:name', method: 'GET', path: () => '/api/v1/commands/project.create', refusedRole: null },
  // scheduleRoutes.ts (1)
  { label: 'scheduleRouter GET /', method: 'GET', path: () => '/api/v1/schedule', refusedRole: null },
  // fxRoutes.ts (2)
  { label: 'fxRouter GET /rate', method: 'GET', path: () => '/api/v1/fx/rate?from=USD&to=EUR', refusedRole: null },
  { label: 'fxRouter GET /rates/:base', method: 'GET', path: () => '/api/v1/fx/rates/USD', refusedRole: null },
];

function buildSliceGApp(): express.Express {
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

  const dummyCtx = { apiLogs: [] } as unknown as ServerContext;
  registerWorkspaceApiRoutes(app, dummyCtx);
  app.use('/api/v1/plaid', authenticate, plaidRouter);
  registerSandboxRoutes(app, apiAuthenticate);
  assert.equal(typeof numberingRouter, 'function');
  assert.equal(typeof contactMergeRouter, 'function');
  app.use('/api/v1/workspaces', apiAuthenticate, workspaceRouter);
  app.use('/api/v1/commands', apiAuthenticate, commandRouter);
  app.use('/api/v1/schedule', apiAuthenticate, scheduleRouter);
  app.use('/api/v1/fx', apiAuthenticate, fxRouter);
  return app;
}

describe('SEC-13(g): workspace, sandbox, command, Plaid, numbering, contact-merge, schedule & FX routes (in-memory)', () => {
  let server: Server;
  let baseUrl = '';

  before(async () => {
    const app = buildSliceGApp();
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  });

  test('refuses signed-out and forged-JWT callers with 401 across all 58 routes', async () => {
    await verifyUnauthenticatedGate(baseUrl, [
      ...SLICE_G_WORKSPACE_ROUTES,
      ...SLICE_G_NON_WORKSPACE_AUTHED_ROUTES,
    ]);
  });

  test('enforces method-not-allowed on GET next-number, assistant-token separation on /sandboxes, and authenticated command catalog', async () => {
    const userToken = await mintAnonJwt('00000000-0000-4000-8000-0000000000a1');

    // GET /:workspaceId/next-number must return 405 Method Not Allowed with Allow: POST
    const wrongMethod = await fetch(`${baseUrl}/api/v1/workspaces/ws_any/next-number`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get('allow'), 'POST');

    // Ordinary user session token must NOT be accepted on assistant-only /api/v1/sandboxes/:id/* endpoints
    for (const suffix of ['records/invoices', 'tools']) {
      const res = await fetch(`${baseUrl}/api/v1/sandboxes/sbx_1/${suffix}`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      assert.equal(res.status, 401, `/api/v1/sandboxes/:id/${suffix} must reject ordinary session token`);
    }

    // Authenticated command catalog endpoints return 200 for registered commands and 404 for unknown commands
    const listRes = await fetch(`${baseUrl}/api/v1/commands`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(listRes.status, 200);
    const knownCmd = await fetch(`${baseUrl}/api/v1/commands/project.create`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(knownCmd.status, 200);
    const unknownCmd = await fetch(`${baseUrl}/api/v1/commands/nonexistent.command`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(unknownCmd.status, 404);

    // SEC-13(n) / #375: naming two different workspaces (URL param vs JSON body) is refused with 400
    const spoofedWsPut = await fetch(`${baseUrl}/api/v1/workspaces/ws_a/entity-profiles`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${userToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws_b', profiles: { books: { legalName: 'Spoofed' } } }),
    });
    assert.equal(spoofedWsPut.status, 400);
  });
});

describe(
  'SEC-13(g): live cross-workspace, low-role, and positive member checks',
  { skip: !process.env.LF_TEST_DATABASE_URL },
  () => {
    let ctx: Sec13LiveContext;

    before(async () => {
      ctx = await bootSec13LiveContext('sec13g');
    });

    after(async () => {
      await ctx.close();
    });

    test('enforces cross-workspace and low-role refusals across all 48 workspace-scoped routes', async () => {
      await verifyCrossWorkspaceAndRoleGates(ctx, SLICE_G_WORKSPACE_ROUTES);
    });

    test('returns only owned workspaces on GET /api/v1/workspaces and allows authorized workspace reads', async () => {
      const ownerList = await ctx.call('GET', '/api/v1/workspaces', ctx.tokens.ownerA);
      assert.equal(ownerList.status, 200);
      const ownerIds = (((ownerList.json as { workspaces?: Array<{ id?: string }> })?.workspaces) || []).map((w) => w.id);
      assert.ok(ownerIds.includes(ctx.wsA), 'ownerA must see wsA');
      assert.ok(!ownerIds.includes(ctx.wsB), 'ownerA must never see wsB');

      const viewerList = await ctx.call('GET', '/api/v1/workspaces', ctx.tokens.viewerA);
      assert.equal(viewerList.status, 200);
      const viewerIds = (((viewerList.json as { workspaces?: Array<{ id?: string }> })?.workspaces) || []).map((w) => w.id);
      assert.ok(!viewerIds.includes(ctx.wsB), 'viewerA must never see wsB');

      const membersA = await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/members`, ctx.tokens.viewerA);
      assert.equal(membersA.status, 200);
      const sandboxesA = await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/sandboxes`, ctx.tokens.ownerA);
      assert.equal(sandboxesA.status, 200);
      const numberingA = await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/numbering`, ctx.tokens.accountantA);
      assert.equal(numberingA.status, 200);
      const scheduleRes = await ctx.call('GET', '/api/v1/schedule', ctx.tokens.viewerA);
      assert.equal(scheduleRes.status, 200);

      // SEC-13(n): mismatched body workspaceId refusal (400), positive accountant/owner saves, and 409 stale revision conflict
      const spoofedSave = await ctx.call('PUT', `/api/v1/workspaces/${ctx.wsA}/entity-profiles`, ctx.tokens.accountantA, {
        workspaceId: ctx.wsB,
        profiles: { books: { legalName: 'Spoofed Foreign Entity Ltd' } },
      });
      assert.equal(spoofedSave.status, 400);

      const save1 = await ctx.call('PUT', `/api/v1/workspaces/${ctx.wsA}/entity-profiles`, ctx.tokens.accountantA, {
        profiles: { books: { legalName: 'Alpha Legal Entity Ltd' } },
      });
      assert.equal(save1.status, 200);
      const rev1 = (save1.json as { revision?: string })?.revision;
      assert.equal(typeof rev1, 'string');

      const save2 = await ctx.call('PUT', `/api/v1/workspaces/${ctx.wsA}/entity-profiles`, ctx.tokens.ownerA, {
        profiles: { books: { legalName: 'Alpha Renamed Holdings Ltd' } },
        revision: rev1,
      });
      assert.equal(save2.status, 200);

      const staleSave = await ctx.call('PUT', `/api/v1/workspaces/${ctx.wsA}/entity-profiles`, ctx.tokens.accountantA, {
        profiles: { books: { legalName: 'Stale Overwrite Attempt' } },
        revision: rev1,
      });
      assert.equal(staleSave.status, 409);

      const wsBSnap = await ctx.db.collection('workspaces').doc(ctx.wsB).get();
      assert.equal(wsBSnap.data()?.entityProfiles, undefined, 'Foreign workspace wsB must remain untouched by spoofed body workspaceId');
    });
  },
);
