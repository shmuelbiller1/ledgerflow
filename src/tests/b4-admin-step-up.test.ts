/** B4 (#1335): admin fresh-auth / MFA step-up policy and route coverage. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ADMIN_STEP_UP_MAX_AGE_SEC, adminStepUpState } from '../server/services/adminStepUpService';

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
  ]) {
    assert.ok(admin.includes(route), `missing step-up guard: ${route}`);
  }
});
