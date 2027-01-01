/** B4 (#1335): admin fresh-auth / MFA step-up policy and route coverage. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ADMIN_STEP_UP_MAX_AGE_SEC, adminStepUpState, hasFreshPlatformAdminOverride } from '../server/services/adminStepUpService';
import { requireAdmin } from '../server/http/serverKit';

const now = Date.parse('2026-12-21T12:00:00.000Z');
const nowSec = Math.floor(now / 1000);
const user = (over: Record<string, unknown> = {}) => ({
  uid: 'admin-1', aal: 'aal2', auth_time: nowSec - 30, ...over,
});

test('B4: a fresh AAL2 person session is accepted; the boundary is exact', () => {
  assert.deepEqual(adminStepUpState(user(), now), { ok: true, aal: 'aal2', ageSec: 30, maxAgeSec: ADMIN_STEP_UP_MAX_AGE_SEC });
  assert.equal(adminStepUpState(user({ auth_time: nowSec - ADMIN_STEP_UP_MAX_AGE_SEC }), now).ok, true);
  assert.equal(adminStepUpState(user({ auth_time: nowSec - ADMIN_STEP_UP_MAX_AGE_SEC - 1 }), now).ok, false);
});

test('B4: password-only, stale, missing, future and API-key sessions are refused with a clear code', () => {
  const passwordOnly = adminStepUpState(user({ aal: 'aal1' }), now);
  assert.equal(passwordOnly.ok, false);
  if (!passwordOnly.ok) {
    assert.deepEqual([passwordOnly.status, passwordOnly.code, passwordOnly.reason], [403, 'ADMIN_STEP_UP_REQUIRED', 'mfa_required']);
  }
  for (const stale of [
    user({ auth_time: nowSec - 901 }),
    user({ auth_time: undefined }),
    user({ auth_time: 0 }),
    user({ auth_time: nowSec + 61 }),
  ]) {
    const result = adminStepUpState(stale, now);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, 'stale_auth');
  }
  const apiKey = adminStepUpState(user({ developerWorkspaceId: 'ws-key' }), now);
  assert.equal(apiKey.ok, false);
  if (!apiKey.ok) assert.equal(apiKey.reason, 'api_key');
  const noUid = adminStepUpState(user({ uid: '' }), now);
  assert.equal(noUid.ok, false);
});

test('B4: every sensitive admin write route is wired to requireAdminStepUp', () => {
  const dir = path.join(process.cwd(), 'src/server/routes');
  const directory = fs.readFileSync(path.join(dir, 'adminDirectoryRoutes.ts'), 'utf8');
  for (const route of [
    "app.post('/api/v1/admin/platform-grants', authenticate, requireAdmin, requireAdminStepUp",
    "app.post('/api/v1/admin/platform-grants/:grantId/revoke', authenticate, requireAdmin, requireAdminStepUp",
    "app.post('/api/v1/admin/platform-grants/:grantId/extend', authenticate, requireAdmin, requireAdminStepUp",
    "app.post('/api/v1/admin/plan-overrides', authenticate, requireAdmin, requireAdminStepUp",
    "app.post('/api/v1/admin/users/:userId/suspend', authenticate, requireAdmin, requireAdminStepUp",
    "app.post('/api/v1/admin/users/:userId/reactivate', authenticate, requireAdmin, requireAdminStepUp",
    "app.post('/api/v1/admin/users/:userId/revoke-sessions', authenticate, requireAdmin, requireAdminStepUp",
  ]) {
    assert.ok(directory.includes(route), `missing step-up guard: ${route}`);
  }
  const admin = fs.readFileSync(path.join(dir, 'adminRoutes.ts'), 'utf8');
  for (const route of [
    '["/api/v1/admin/users/:userId", "/api/v1/admin/users/:userId/role"], authenticate, requireAdmin, requireAdminStepUp',
    'app.put("/api/v1/admin/workspaces/:workspaceId", authenticate, requireAdmin, requireAdminStepUp',
    'app.put("/api/v1/admin/global-config", authenticate, requireAdmin, requireAdminStepUp',
    'app.put("/api/v1/admin/workspace-defaults", authenticate, requireAdmin, requireAdminStepUp',
    'app.post("/api/v1/admin/integrity/orphan-scan", authenticate, requireAdmin, requireAdminStepUp',
  ]) {
    assert.ok(admin.includes(route), `missing step-up guard: ${route}`);
  }
  for (const route of [
    'app.post("/api/v1/system/recurring/process", requireSystemJobOrAdmin',
    'app.post("/api/v1/system/telemetry/errors/digest", requireSystemJobOrAdmin',
  ]) {
    assert.ok(admin.includes(route), `missing guarded system write: ${route}`);
  }
  // The system-write guard applies the same directory admin check and fresh MFA step-up to a Bearer person session.
  const systemAuth = fs.readFileSync(path.join(process.cwd(), 'src/server/auth/systemJobAuth.ts'), 'utf8');
  assert.match(systemAuth, /requireAdmin\(req, res/);
  assert.match(systemAuth, /requireAdminStepUp\(req, res, next\)/);
});

test('B4: break-glass workspace writes require a fresh AAL2 person session; stale admins lose the override', () => {
  const admin = (over: Record<string, unknown> = {}) => ({
    uid: 'admin-1', admin: true, role: 'admin', platformAdminDirectoryChecked: true, aal: 'aal2',
    auth_time: Math.floor(Date.now() / 1000), ...over,
  });
  assert.equal(hasFreshPlatformAdminOverride(admin()), true);
  assert.equal(hasFreshPlatformAdminOverride(admin({ aal: 'aal1' })), false, 'password-only admin');
  assert.equal(hasFreshPlatformAdminOverride(admin({ auth_time: Math.floor(Date.now() / 1000) - ADMIN_STEP_UP_MAX_AGE_SEC - 5 })), false, 'stale admin');
  assert.equal(hasFreshPlatformAdminOverride(admin({ platformAdminDirectoryChecked: false })), false, 'revoked/unavailable directory');
  assert.equal(hasFreshPlatformAdminOverride(admin({ developerWorkspaceId: 'ws-key' })), false, 'API key');
});

test('requireAdmin refuses when no database is configured to verify the admin directory', async () => {
  const keys = ['DATABASE_URL', 'POSTGRES_URL', 'SUPABASE_DB_URL'] as const;
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  for (const key of keys) delete process.env[key];
  try {
    let status = 0;
    let body: Record<string, unknown> = {};
    let nextCalled = false;
    const req = { user: { uid: 'admin-1', admin: true, role: 'admin' } };
    const res = {
      status(code: number) { status = code; return this; },
      json(payload: Record<string, unknown>) { body = payload; return this; },
    };
    await requireAdmin(req as never, res as never, () => { nextCalled = true; });
    assert.equal(nextCalled, false, 'the request must not continue without an admin directory check');
    assert.equal(status, 503);
    assert.match(String(body.message), /Admin verification is unavailable/);
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

test('B4: Flo admin routes that open or read customer content require step-up (owner, 21 Dec)', () => {
  const source = fs.readFileSync(path.join(process.cwd(), 'src/server/routes/floQualityRoutes.ts'), 'utf8');
  for (const route of [
    "app.get('/api/v1/admin/flo/executions/:executionId/diagnostics', authenticate, requireAdmin, requireAdminStepUp",
    "app.get('/api/v1/admin/flo/feedback/:feedbackId/content', authenticate, requireAdmin, requireAdminStepUp",
    "app.post('/api/v1/admin/flo/emergency', authenticate, requireAdmin, requireAdminStepUp",
    "app.post('/api/v1/admin/flo/emergency/:grantId/approve', authenticate, requireAdmin, requireAdminStepUp",
    "app.post('/api/v1/admin/flo/emergency/:grantId/revoke', authenticate, requireAdmin, requireAdminStepUp",
    "app.post('/api/v1/admin/flo/opportunities/:id/decision', authenticate, requireAdmin, requireAdminStepUp",
    "app.post('/api/v1/admin/flo/opportunities/:id/regression', authenticate, requireAdmin, requireAdminStepUp",
  ]) assert.ok(source.includes(route), `missing step-up: ${route}`);
  const csp = fs.readFileSync(path.join(process.cwd(), 'src/server/routes/cspReportRoutes.ts'), 'utf8');
  assert.ok(csp.includes('app.delete(`${CSP_REPORT_PATH}/summary`, summaryLimiter, authenticate, requireAdmin, requireAdminStepUp'), 'missing step-up: CSP reset');
  const giveAccess = fs.readFileSync(path.join(process.cwd(), 'src/server/routes/giveAccessRoutes.ts'), 'utf8');
  assert.ok(giveAccess.includes('app.post("/api/v1/admin/give-access", authenticate, requireAdmin, requireAdminStepUp'), 'missing step-up: give-access');
  const directory = fs.readFileSync(path.join(process.cwd(), 'src/server/routes/adminDirectoryRoutes.ts'), 'utf8');
  assert.ok(directory.includes("app.post('/api/v1/admin/platform-grants/preview', authenticate, requireAdmin, requireAdminStepUp"), 'missing step-up: grant preview');
  const adminRoutes = fs.readFileSync(path.join(process.cwd(), 'src/server/routes/adminRoutes.ts'), 'utf8');
  assert.ok(adminRoutes.includes('app.post("/api/v1/admin/workspace-defaults/preview", authenticate, requireAdmin, requireAdminStepUp'), 'missing step-up: workspace defaults preview');
  const operations = fs.readFileSync(path.join(process.cwd(), 'src/server/routes/adminOperationsRoutes.ts'), 'utf8');
  assert.ok(operations.includes("router.post('/cohort/reset/preview', requireSupportCapability('cohort.reset'), requireAdminStepUp"), 'missing step-up: cohort reset preview');
});
