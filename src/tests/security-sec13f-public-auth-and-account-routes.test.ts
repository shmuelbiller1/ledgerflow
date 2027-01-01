/**
 * SEC-13 slice (f): Route authorization & boundary review for all 56 remaining
 * public, webhook, SPA, telemetry, cron, admin, auth, account, API-key, billing,
 * email, support, and AI Express routes across 17 modules:
 *   - serveApp.ts (1)
 *   - statusRoutes.ts (2)
 *   - cspReportRoutes.ts (3)
 *   - telemetryRoutes.ts (1)
 *   - cronRoutes.ts (1)
 *   - giveAccessRoutes.ts (1)
 *   - invitePublicRoutes.ts (2)
 *   - publicInvoiceRoutes.ts (1)
 *   - plaidWebhookRoutes.ts (1)
 *   - stripeWebhookRoutes.ts (1)
 *   - emailRoutes.ts (4: emailRouter 3 + emailWebhookRouter 1)
 *   - authRoutes.ts (7)
 *   - accountRoutes.ts (17)
 *   - apiKeysRoutes.ts (6)
 *   - billingRoutes.ts (5)
 *   - supportRoutes.ts (2)
 *   - aiRoutes.ts (1)
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import rateLimit from 'express-rate-limit';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.SUPABASE_URL ||= 'https://sec13f-test.supabase.co';
process.env.SESSION_SECRET ||= 'sec13f-test-session-secret-32-characters!!';
process.env.CRON_SECRET ||= 'sec13f-cron-secret-32-bytes-minimum!!';
process.env.EMAIL_WEBHOOK_SECRET ||= 'sec13f-email-webhook-secret-32-bytes!!';
process.env.STRIPE_WEBHOOK_SECRET ||= 'whsec_sec13f_test_secret_32_characters';
process.env.STRIPE_SECRET_KEY ||= 'sk_test_sec13f_placeholder_key_value';

import { apiAuthenticate } from '../server/auth/apiAuthenticate';
import { authenticate, type ServerContext } from '../server/http/serverKit';
import { mountSpaStaticRoutes } from '../server/http/serveApp';
import { statusRouter } from '../server/routes/statusRoutes';
import { registerCspReportRoutes } from '../server/routes/cspReportRoutes';
import { registerTelemetryRoutes } from '../server/routes/telemetryRoutes';
import { CRON_MOUNT, cronRouter } from '../server/routes/cronRoutes';
import { registerGiveAccessRoutes } from '../server/routes/giveAccessRoutes';
import { invitePublicRouter } from '../server/routes/invitePublicRoutes';
import { publicInvoiceRouter } from '../server/routes/publicInvoiceRoutes';
import { registerPlaidWebhookRoutes } from '../server/routes/plaidWebhookRoutes';
import { registerStripeWebhookRoutes } from '../server/routes/stripeWebhookRoutes';
import { emailRouter, emailWebhookRouter } from '../server/routes/emailRoutes';
import { registerAuthRoutes } from '../server/routes/authRoutes';
import { accountRouter } from '../server/routes/accountRoutes';
import { registerApiKeysRoutes } from '../server/routes/apiKeysRoutes';
import { billingRouter } from '../server/routes/billingRoutes';
import { supportRouter } from '../server/routes/supportRoutes';
import { aiRouter } from '../server/routes/aiRoutes';
import { requireWorkspaceRole } from '../server/routes/workspaceRoutes';
import { TestSignIn } from './helpers/testSignIn';
import {
  bootSec13LiveContext,
  verifyCrossWorkspaceAndRoleGates,
  verifyUnauthenticatedGate,
  type Sec13LiveContext,
  type Sec13RouteSpec,
} from './helpers/sec13RouteMatrix';

async function mintAnonJwt(uid: string, admin = false): Promise<string> {
  const configuredDbUrl = process.env.LF_TEST_DATABASE_URL || process.env.DATABASE_URL || '';
  if (configuredDbUrl.startsWith('postgres')) {
    try {
      const { getDb } = await import('../server/db/firestore');
      const now = new Date().toISOString();
      const db = getDb();
      await db.pool.query(
        `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, now(), '{}'::jsonb) on conflict (id) do update set email_confirmed_at = now()`,
        [uid, `${uid}@sec13.test`],
      );
      if (admin) {
        // #1335 C2: admin rights are verified against the directory — the fixture writes the rows a
        // real administrator has (fixed uid, so repeated runs merge instead of accumulating).
        await db.collection('users').doc(uid).set({ uid, email: `${uid}@sec13.test`, role: 'admin', updatedAt: now }, { merge: true });
        await db.collection('admins').doc(uid).set({ uid, email: `${uid}@sec13.test`, isAdmin: true, updatedAt: now }, { merge: true });
      }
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
    app_metadata: admin ? { admin: true, role: 'admin', provider: 'anonymous' } : { provider: 'anonymous' },
  })
    .setSubject(uid)
    .setAudience('authenticated')
    .setIssuer(`${process.env.SUPABASE_URL}/auth/v1`)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign();
}

const AUTH_PERSON_AND_WORKSPACE_ROUTES: readonly Sec13RouteSpec[] = [
  // cspReportRoutes.ts — admin-only summary endpoints (2)
  { label: 'cspReportRoutes GET /api/csp-report/summary', method: 'GET', path: () => '/api/csp-report/summary', refusedRole: null },
  { label: 'cspReportRoutes DELETE /api/csp-report/summary', method: 'DELETE', path: () => '/api/csp-report/summary', refusedRole: null },
  // giveAccessRoutes.ts (1)
  { label: 'giveAccessRoutes POST /api/v1/admin/give-access', method: 'POST', path: () => '/api/v1/admin/give-access', body: () => ({ email: 'target@ledgerflow.test', plan: 'pro' }), refusedRole: null },
  // invitePublicRoutes.ts — accept requires authentication (1)
  { label: 'invitePublicRouter POST /:token/accept', method: 'POST', path: () => '/api/v1/invites/inv_tok_validformat_123456/accept', body: () => ({}), refusedRole: null },
  // authRoutes.ts — authenticated person/workspace endpoints (6)
  { label: 'authRoutes POST /api/v1/auth/revoke-sessions', method: 'POST', path: () => '/api/v1/auth/revoke-sessions', body: () => ({}), refusedRole: null },
  { label: 'authRoutes GET /api/v1/auth/sessions', method: 'GET', path: () => '/api/v1/auth/sessions', refusedRole: null },
  { label: 'authRoutes DELETE /api/v1/auth/delete-account', method: 'DELETE', path: () => '/api/v1/auth/delete-account', body: () => ({ confirmEmail: 'nobody@ledgerflow.test' }), refusedRole: null },
  { label: 'authRoutes POST /api/v1/auth/audit', method: 'POST', path: () => '/api/v1/auth/audit', body: () => ({ event: 'login' }), refusedRole: null },
  { label: 'authRoutes GET /api/v1/auth/login-audits', method: 'GET', path: () => '/api/v1/auth/login-audits', refusedRole: null },
  { label: 'authRoutes GET /api/v1/auth/workspaces/:ws/member-security', method: 'GET', path: (ws) => `/api/v1/auth/workspaces/${ws}/member-security`, refusedRole: 'bookkeeper' },
  // accountRoutes.ts (17)
  { label: 'accountRouter GET /my-data', method: 'GET', path: () => '/api/v1/account/my-data', refusedRole: null },
  { label: 'accountRouter GET /archive', method: 'GET', path: () => '/api/v1/account/archive', refusedRole: null },
  { label: 'accountRouter GET /recovery-codes', method: 'GET', path: () => '/api/v1/account/recovery-codes', refusedRole: null },
  { label: 'accountRouter POST /recovery-codes', method: 'POST', path: () => '/api/v1/account/recovery-codes', body: () => ({}), refusedRole: null },
  { label: 'accountRouter POST /recovery-codes/use', method: 'POST', path: () => '/api/v1/account/recovery-codes/use', body: () => ({ code: 'ABCD-EFGH' }), refusedRole: null },
  { label: 'accountRouter GET /two-step', method: 'GET', path: () => '/api/v1/account/two-step', refusedRole: null },
  { label: 'accountRouter GET /notification-email', method: 'GET', path: () => '/api/v1/account/notification-email', refusedRole: null },
  { label: 'accountRouter PUT /notification-email', method: 'PUT', path: () => '/api/v1/account/notification-email', body: () => ({ mode: 'login' }), refusedRole: null },
  { label: 'accountRouter GET /groups', method: 'GET', path: () => '/api/v1/account/groups', refusedRole: null },
  { label: 'accountRouter POST /groups', method: 'POST', path: () => '/api/v1/account/groups', body: (ws) => ({ name: 'Holdings', currency: 'USD', workspaceIds: [ws] }), refusedRole: null },
  { label: 'accountRouter PUT /groups/:id', method: 'PUT', path: () => '/api/v1/account/groups/grp_missing', body: (ws) => ({ name: 'Updated', currency: 'USD', workspaceIds: [ws] }), refusedRole: null },
  { label: 'accountRouter PUT /groups/:id/lines', method: 'PUT', path: () => '/api/v1/account/groups/grp_missing/lines', body: () => ({ merges: [] }), refusedRole: null },
  { label: 'accountRouter PUT /groups/:id/rates', method: 'PUT', path: () => '/api/v1/account/groups/grp_missing/rates', body: () => ({ rates: [] }), refusedRole: null },
  { label: 'accountRouter GET /practice', method: 'GET', path: () => '/api/v1/account/practice', refusedRole: null },
  { label: 'accountRouter POST /groups/:id/share', method: 'POST', path: () => '/api/v1/account/groups/grp_missing/share', body: () => ({ email: 'colleague@ledgerflow.test' }), refusedRole: null },
  { label: 'accountRouter DELETE /groups/:id/share/:uid', method: 'DELETE', path: () => '/api/v1/account/groups/grp_missing/share/uid_other', refusedRole: null },
  { label: 'accountRouter DELETE /groups/:id', method: 'DELETE', path: () => '/api/v1/account/groups/grp_missing', refusedRole: null },
  // apiKeysRoutes.ts — authenticated routes (5)
  { label: 'apiKeysRoutes DELETE /api/v1/keys/revoke/:keyId', method: 'DELETE', path: () => '/api/v1/keys/revoke/key_missing', refusedRole: null },
  { label: 'apiKeysRoutes PATCH /api/v1/keys/:keyId', method: 'PATCH', path: () => '/api/v1/keys/key_missing', body: () => ({ name: 'Renamed' }), refusedRole: null },
  { label: 'apiKeysRoutes POST /api/v1/user/ai-key', method: 'POST', path: () => '/api/v1/user/ai-key', body: () => ({ apiKey: 'AIzaSyTestPlaceholderKey1234567890' }), refusedRole: null },
  { label: 'apiKeysRoutes DELETE /api/v1/user/ai-key', method: 'DELETE', path: () => '/api/v1/user/ai-key', refusedRole: null },
  { label: 'apiKeysRoutes GET /api/v1/user/ai-key-status', method: 'GET', path: () => '/api/v1/user/ai-key-status', refusedRole: null },
  // supportRoutes.ts (2)
  { label: 'supportRouter POST /tickets/:id/messages', method: 'POST', path: () => '/api/v1/support/tickets/tkt_missing/messages', body: () => ({ body: 'Follow-up note' }), refusedRole: null },
  { label: 'supportRouter PATCH /tickets/:id/status', method: 'PATCH', path: () => '/api/v1/support/tickets/tkt_missing/status', body: () => ({ status: 'resolved' }), refusedRole: null },
  // aiRoutes.ts (1)
  { label: 'aiRouter POST /api/ai/process', method: 'POST', path: () => '/api/ai/process', body: () => ({ task: 'parse-query', payload: { query: 'cash' } }), refusedRole: null },
];

const WORKSPACE_SCOPED_SLICE_F_ROUTES: readonly Sec13RouteSpec[] = [
  // emailRoutes.ts — emailRouter (3)
  { label: 'emailRouter GET /log/:documentId', method: 'GET', path: (ws) => `/api/v1/workspaces/${ws}/emails/log/inv_missing`, refusedRole: null },
  { label: 'emailRouter POST /invoices/:invoiceId', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/emails/invoices/inv_missing`, body: () => ({ template: 'invoice' }), refusedRole: 'viewer' },
  { label: 'emailRouter POST /statements', method: 'POST', path: (ws) => `/api/v1/workspaces/${ws}/emails/statements`, body: () => ({ customerIds: ['cust_1'] }), refusedRole: 'viewer' },
  // authRoutes.ts — workspace member-security (1)
  { label: 'authRoutes GET /workspaces/:ws/member-security', method: 'GET', path: (ws) => `/api/v1/auth/workspaces/${ws}/member-security`, refusedRole: 'bookkeeper' },
  // billingRoutes.ts (5)
  { label: 'billingRouter GET /status', method: 'GET', path: (ws) => `/api/v1/billing/status?workspaceId=${ws}`, refusedRole: null },
  { label: 'billingRouter POST /checkout', method: 'POST', path: () => '/api/v1/billing/checkout', body: (ws) => ({ workspaceId: ws, plan: 'pro' }), refusedRole: 'accountant' },
  { label: 'billingRouter POST /portal', method: 'POST', path: () => '/api/v1/billing/portal', body: (ws) => ({ workspaceId: ws }), refusedRole: 'accountant' },
  { label: 'billingRouter POST /verify-session', method: 'POST', path: () => '/api/v1/billing/verify-session', body: (ws) => ({ workspaceId: ws, session_id: 'cs_test_123' }), refusedRole: 'accountant' },
  { label: 'billingRouter POST /record-compute', method: 'POST', path: () => '/api/v1/billing/record-compute', body: (ws) => ({ workspaceId: ws, algorithmName: 'ALGO_TEST', weightScore: 1, executionTimeMs: 5 }), refusedRole: null },
];

function buildSliceFApp(distDir: string): express.Express {
  const app = express();
  const testLimiter = rateLimit({
    windowMs: 60_000,
    max: 5_000,
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.use(testLimiter);

  const dummyCtx = { apiLogs: [] } as unknown as ServerContext;

  // Raw-body webhook routes must register before express.json()
  registerPlaidWebhookRoutes(app);
  registerStripeWebhookRoutes(app, dummyCtx);
  registerCspReportRoutes(app);

  app.use(express.json());

  registerTelemetryRoutes(app, dummyCtx);
  app.use('/api', statusRouter);
  registerGiveAccessRoutes(app);
  registerAuthRoutes(app, dummyCtx);
  registerApiKeysRoutes(app, dummyCtx);
  app.use('/api/v1/billing', apiAuthenticate, billingRouter);
  app.use('/api/v1/account', apiAuthenticate, accountRouter);
  app.use('/api/v1/support', authenticate, supportRouter);
  app.use('/api/ai', aiRouter);
  app.use('/api/v1/invites', invitePublicRouter);
  app.use('/api/v1/invoices/public', publicInvoiceRouter);
  app.use('/api/v1/email-events', emailWebhookRouter);
  app.use(
    '/api/v1/workspaces/:workspaceId/emails',
    apiAuthenticate,
    requireWorkspaceRole(['owner', 'accountant', 'bookkeeper', 'viewer']),
    emailRouter,
  );
  app.use(CRON_MOUNT, cronRouter);
  app.use('/api', (_req, res) => res.status(404).json({ status: 'error', message: 'Not found' }));
  mountSpaStaticRoutes(app, distDir);
  return app;
}

describe('SEC-13(f): public, webhook, cron, admin, auth, account, API-key, billing, support, and AI routes (in-memory)', () => {
  let server: Server;
  let baseUrl = '';
  let distDir = '';

  before(async () => {
    distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-sec13f-dist-'));
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><title>LedgerFlow SPA</title>');
    const app = buildSliceFApp(distDir);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    fs.rmSync(distDir, { recursive: true, force: true });
  });

  test('refuses signed-out and forged-JWT callers across all 37 authenticated routes (and fails closed on DB-backed auth limiters)', async () => {
    const dbBackedAuthLimiterLabels = new Set([
      'authRoutes POST /api/v1/auth/revoke-sessions',
      'authRoutes DELETE /api/v1/auth/delete-account',
    ]);
    const inMemoryAuthed = [
      ...AUTH_PERSON_AND_WORKSPACE_ROUTES.filter(
        (r) => !r.label.startsWith('invitePublicRouter') && !dbBackedAuthLimiterLabels.has(r.label),
      ),
      ...WORKSPACE_SCOPED_SLICE_F_ROUTES.filter((r) => !r.label.startsWith('authRoutes GET /workspaces')),
    ];
    await verifyUnauthenticatedGate(baseUrl, inMemoryAuthed);

    // DB-backed SharedRateLimiter routes fail closed (503 when DB absent, 401 when DB present) — never allow unauthenticated execution
    for (const r of AUTH_PERSON_AND_WORKSPACE_ROUTES.filter((x) => dbBackedAuthLimiterLabels.has(x.label))) {
      const res = await fetch(`${baseUrl}${r.path('ws_unauth')}`, {
        method: r.method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(r.body?.('ws_unauth', 'ws_peer') ?? {}),
      });
      assert.ok([401, 503].includes(res.status), `${r.label} must fail closed (got ${res.status})`);
    }

    // invitePublicRouter POST /:token/accept refuses signed-out caller with 401
    const unauthAccept = await fetch(`${baseUrl}/api/v1/invites/inv_tok_validformat_123456/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(unauthAccept.status, 401);
  });

  test('enforces secret, signature, token, admin, and SPA static fallback contracts on public & privileged endpoints', async () => {
    // 1. serveApp.ts: SPA fallback serves index.html on deep routes, but /assets/missing.js returns 404 text/plain
    const spaRes = await fetch(`${baseUrl}/dashboard/reports`);
    assert.equal(spaRes.status, 200);
    assert.match(await spaRes.text(), /LedgerFlow SPA/);
    const missingChunk = await fetch(`${baseUrl}/assets/stale-chunk-abc123.js`);
    assert.equal(missingChunk.status, 404);

    // 2. statusRoutes.ts: /api/health returns 200; /api/v1/public/status responds without requiring auth
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const pubStatus = await fetch(`${baseUrl}/api/v1/public/status`);
    assert.notEqual(pubStatus.status, 401);
    assert.notEqual(pubStatus.status, 403);

    // 3. apiKeysRoutes.ts: GET /api/v1/openapi.json serves public OpenAPI 3.1 document
    const openApiRes = await fetch(`${baseUrl}/api/v1/openapi.json`);
    assert.equal(openApiRes.status, 200);
    const openApiBody = (await openApiRes.json()) as { openapi?: string };
    assert.match(String(openApiBody.openapi || ''), /^3\.1/);

    // 4. cspReportRoutes.ts: POST /api/csp-report accepts report (204); non-admin refused 403; admin succeeds 200 on GET
    const cspPost = await fetch(`${baseUrl}/api/csp-report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/csp-report' },
      body: JSON.stringify({ 'csp-report': { 'blocked-uri': 'https://evil.example/x.js', 'violated-directive': 'script-src' } }),
    });
    assert.equal(cspPost.status, 204);

    const ordinaryToken = await mintAnonJwt('00000000-0000-4000-8000-0000000000f1', false);
    const adminToken = await mintAnonJwt('00000000-0000-4000-8000-0000000000f2', true);

    const cspSummaryNonAdmin = await fetch(`${baseUrl}/api/csp-report/summary`, {
      headers: { Authorization: `Bearer ${ordinaryToken}` },
    });
    assert.equal(cspSummaryNonAdmin.status, 403);
    const cspSummaryAdmin = await fetch(`${baseUrl}/api/csp-report/summary`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    if ((process.env.DATABASE_URL || '').startsWith('postgres')) {
      assert.equal(cspSummaryAdmin.status, 200);
    } else {
      assert.equal(cspSummaryAdmin.status, 503, 'without a database the admin directory check refuses');
    }
    const cspDeleteNonAdmin = await fetch(`${baseUrl}/api/csp-report/summary`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${ordinaryToken}` },
    });
    assert.equal(cspDeleteNonAdmin.status, 403);

    // 5. giveAccessRoutes.ts: non-admin refused 403
    const giveAccessNonAdmin = await fetch(`${baseUrl}/api/v1/admin/give-access`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ordinaryToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'target@ledgerflow.test', plan: 'pro' }),
    });
    assert.equal(giveAccessNonAdmin.status, 403);

    // 6. cronRoutes.ts: missing and wrong CRON_SECRET refused 401 on /api/cron/daily
    const cronMissing = await fetch(`${baseUrl}/api/cron/daily`);
    assert.equal(cronMissing.status, 401);
    const cronWrong = await fetch(`${baseUrl}/api/cron/daily`, {
      headers: { Authorization: 'Bearer wrong-cron-secret' },
    });
    assert.equal(cronWrong.status, 401);

    // 7. emailWebhookRouter: missing and wrong X-Email-Webhook-Secret refused 401; valid secret with empty batch returns 200
    const emailHookMissing = await fetch(`${baseUrl}/api/v1/email-events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '[]',
    });
    assert.equal(emailHookMissing.status, 401);
    const emailHookWrong = await fetch(`${baseUrl}/api/v1/email-events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-email-webhook-secret': 'wrong-secret' },
      body: '[]',
    });
    assert.equal(emailHookWrong.status, 401);
    const emailHookValid = await fetch(`${baseUrl}/api/v1/email-events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-email-webhook-secret': process.env.EMAIL_WEBHOOK_SECRET!,
      },
      body: '[]',
    });
    assert.equal(emailHookValid.status, 200);

    // 8. plaidWebhookRoutes.ts: missing and malformed Plaid-Verification JWT refused 401
    const plaidMissing = await fetch(`${baseUrl}/api/webhook/plaid`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ webhook_type: 'TRANSACTIONS', webhook_code: 'SYNC_UPDATES_AVAILABLE', item_id: 'itm_1' }),
    });
    assert.equal(plaidMissing.status, 401);
    const plaidMalformed = await fetch(`${baseUrl}/api/webhook/plaid`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Plaid-Verification': 'not-a-jwt' },
      body: JSON.stringify({ webhook_type: 'TRANSACTIONS', webhook_code: 'SYNC_UPDATES_AVAILABLE', item_id: 'itm_1' }),
    });
    assert.equal(plaidMalformed.status, 401);

    // 9. stripeWebhookRoutes.ts: missing and invalid stripe-signature refused 400
    const stripeMissing = await fetch(`${baseUrl}/api/webhook/stripe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'evt_1', type: 'ping' }),
    });
    assert.equal(stripeMissing.status, 400);
    const stripeInvalid = await fetch(`${baseUrl}/api/webhook/stripe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 't=123,v1=deadbeef' },
      body: JSON.stringify({ id: 'evt_1', type: 'ping' }),
    });
    assert.equal(stripeInvalid.status, 400);

    // 10. invitePublicRoutes.ts GET /:token & publicInvoiceRoutes.ts POST /:token/pay reject malformed token formats with 400
    const badInvite = await fetch(`${baseUrl}/api/v1/invites/x`);
    assert.equal(badInvite.status, 400);
    const badPayToken = await fetch(`${baseUrl}/api/v1/invoices/public/not_a_pay_token/pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(badPayToken.status, 400);

    // 11. authRoutes.ts POST /api/v1/auth/password-sign-in fails closed (400 when DB available, 503 when SharedRateLimiter DB absent)
    const badSignIn = await fetch(`${baseUrl}/api/v1/auth/password-sign-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.ok([400, 503].includes(badSignIn.status));

    // 12. telemetryRoutes.ts POST /api/v1/telemetry/errors rejects invalid schema (400)
    const badTelemetry = await fetch(`${baseUrl}/api/v1/telemetry/errors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(badTelemetry.status, 400);

    // 13. supportRoutes.ts PATCH /tickets/:id/status refuses non-platform-support caller with 403
    const supportStatusNonStaff = await fetch(`${baseUrl}/api/v1/support/tickets/tkt_missing/status`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${ordinaryToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'resolved' }),
    });
    assert.equal(supportStatusNonStaff.status, 403);
  });
});

describe(
  'SEC-13(f): live cross-workspace, low-role, and person-isolation checks',
  { skip: !process.env.LF_TEST_DATABASE_URL },
  () => {
    let ctx: Sec13LiveContext;

    before(async () => {
      ctx = await bootSec13LiveContext('sec13f');
    });

    after(async () => {
      await ctx.close(['errorLogs', 'loginAudits', 'workspaceGroups']);
    });

    test('enforces cross-workspace and low-role refusals across email, auth member-security, and billing routes', async () => {
      await verifyCrossWorkspaceAndRoleGates(ctx, WORKSPACE_SCOPED_SLICE_F_ROUTES);

      // Clear loopback SharedRateLimiter buckets so co-sharded auth tests cannot cause 429 false negatives
      const clearLoopbackAuthBuckets = async () => {
        for (const ip of ['::ffff:127.0.0.1', '127.0.0.1', '::1', 'unknown']) {
          const hash = createHash('sha256').update(JSON.stringify(['auth', '', ip])).digest('hex');
          await ctx.db.collection('rateLimitEntries').doc(`rl_${hash}`).delete();
        }
      };

      await clearLoopbackAuthBuckets();
      try {
        // With live Postgres backing SharedRateLimiter, revoke-sessions & delete-account return 401 on signed-out calls
        const unauthRevoke = await ctx.call('POST', '/api/v1/auth/revoke-sessions', undefined, {});
        assert.equal(unauthRevoke.status, 401);
        const unauthDelete = await ctx.call('DELETE', '/api/v1/auth/delete-account', undefined, { confirmEmail: 'x@y.z' });
        assert.equal(unauthDelete.status, 401);
      } finally {
        await clearLoopbackAuthBuckets();
      }
      const badSignIn = await ctx.call('POST', '/api/v1/auth/password-sign-in', undefined, {});
      assert.equal(badSignIn.status, 400);
    });

    test('enforces person-scoped isolation across account, telemetry, support, and public-token routes', async () => {
      // Telemetry from ownerA naming wsB must downgrade workspaceId to "unauthenticated"
      const telRes = await ctx.call('POST', '/api/v1/telemetry/errors', ctx.tokens.ownerA, {
        message: 'Simulated client crash',
        workspaceId: ctx.wsB,
        url: 'https://app.ledgerflow.test/dashboard',
      });
      assert.equal(telRes.status, 200);
      const foreignTelemetry = await ctx.db.pool.query(
        'SELECT count(*)::int AS n FROM public."errorLogs" WHERE workspace_id = $1',
        [ctx.wsB],
      );
      assert.equal(foreignTelemetry.rows[0]?.n, 0, 'non-member telemetry must never be attributed to wsB');

      // Account group created by ownerA cannot be modified or deleted by ownerB
      const createGrp = await ctx.call('POST', '/api/v1/account/groups', ctx.tokens.ownerA, {
        name: 'Alpha Group',
        currency: 'USD',
        workspaceIds: [ctx.wsA],
      });
      assert.ok([200, 201].includes(createGrp.status), `expected group create 200/201, got ${createGrp.status}: ${createGrp.text}`);
      const grpId = String(((createGrp.json as { group?: { id?: string } })?.group?.id) || '');
      assert.ok(grpId, 'expected created group id');

      const foreignUpdate = await ctx.call('PUT', `/api/v1/account/groups/${grpId}`, ctx.tokens.ownerB, {
        name: 'Hijacked Group',
        currency: 'USD',
        workspaceIds: [ctx.wsB],
      });
      assert.ok([403, 404].includes(foreignUpdate.status));

      const foreignDelete = await ctx.call('DELETE', `/api/v1/account/groups/${grpId}`, ctx.tokens.ownerB);
      assert.ok([403, 404].includes(foreignDelete.status));

      // Authorized ownerA reads own account data & billing status cleanly
      const myData = await ctx.call('GET', '/api/v1/account/my-data', ctx.tokens.ownerA);
      assert.equal(myData.status, 200);
      const billingStatus = await ctx.call('GET', `/api/v1/billing/status?workspaceId=${ctx.wsA}`, ctx.tokens.viewerA);
      assert.equal(billingStatus.status, 200);
      const memSecOwner = await ctx.call('GET', `/api/v1/auth/workspaces/${ctx.wsA}/member-security`, ctx.tokens.ownerA);
      assert.equal(memSecOwner.status, 200);
    });
  },
);
