/**
 * #1333 P4.4 (OPEN-463): representative module/role coverage on the server.
 *
 * Every module in Settings -> Modules has one representative write action, sent through the
 * real command HTTP router and the real command authorization. The books are a fictional sample
 * workspace held in MemoryDb; no live database or real customer record is used.
 *
 * Roles are the app's four real workspace roles: owner, accountant (the manager-level role),
 * bookkeeper and viewer. A member listed in `members` with no role entry must get the same
 * read-only treatment as a viewer, never a write.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL ||= 'https://p44-test.supabase.co';
process.env.SESSION_SECRET ||= 'p44-test-session-secret-32-characters!!';
process.env.CRON_SECRET ||= 'p44-cron-secret-32-characters-minimum!!';

import { WALK_MODULES, WALK_ROLES, type TestRole } from './helpers/moduleRoleMatrix';
import {
  assertDefaultBudgetRefusals,
  assertModuleMatrixCoversRegistry,
  assertRoleCommandRefusals,
  snapshotMemoryDb,
  startRoleCommandServer,
  type RoleCommandServer,
} from './helpers/moduleRoleServer';

const WS = 'ws_p44_sample';
const WS_BUDGET_OPEN = 'ws_p44_budget_open';

const ROLE_UID: Record<TestRole, string> = {
  owner: 'u_owner',
  accountant: 'u_accountant',
  bookkeeper: 'u_bookkeeper',
  viewer: 'u_viewer',
  none: 'u_norole',
};

const SAMPLE_MEMBERS = ['u_owner', 'u_accountant', 'u_bookkeeper', 'u_viewer', 'u_norole'];
const SAMPLE_ROLES = {
  u_owner: 'owner',
  u_accountant: 'accountant',
  u_bookkeeper: 'bookkeeper',
  u_viewer: 'viewer',
};

function sampleWorkspace(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: 'Rowan & Fern Sample Books',
    uid: 'u_owner',
    ownerId: 'u_owner',
    members: SAMPLE_MEMBERS,
    roles: SAMPLE_ROLES,
    status: 'active',
    currency: 'USD',
    ...extra,
  };
}

describe('P4.4 representative module/role coverage on the server', () => {
  let harness: RoleCommandServer;

  before(async () => {
    harness = await startRoleCommandServer({
      workspaceId: WS,
      seed: db => {
        db.seed(`workspaces/${WS}`, sampleWorkspace(WS));
        db.seed(`workspaces/${WS_BUDGET_OPEN}`, sampleWorkspace(WS_BUDGET_OPEN, { budgetEditors: 'bookkeepers' }));
      },
      userForRole: role => ({
        uid: ROLE_UID[role],
        email: `${role}@example.test`,
        aal: 'aal2',
        auth_time: Math.floor(Date.now() / 1000),
      }),
    });
  });

  after(async () => {
    await harness.close();
  });

  test('the representative matrix covers every Settings -> Modules entry once', () => {
    assertModuleMatrixCoversRegistry(WALK_MODULES);
  });

  test('each role gets the server allow/refusal answer for every module write; no-role member is read-only', async () => {
    await assertRoleCommandRefusals(harness, WALK_MODULES, WALK_ROLES, 'sample books');
  });

  test('budgets stay owner-only by default; an owner can allow accountants and bookkeepers, never viewers', async () => {
    const before = await assertDefaultBudgetRefusals(harness, 'sample books');

    for (const role of ['owner', 'accountant', 'bookkeeper'] as const) {
      const allowed = await harness.post(role, 'budget.save', '/preview', undefined, WS_BUDGET_OPEN);
      assert.equal(
        allowed.response.status, 200,
        `${role} must preview budget.save when the owner allows bookkeepers (got ${allowed.response.status} ${allowed.body.code || ''})`,
      );
    }
    for (const role of ['viewer', 'none'] as const) {
      const denied = await harness.post(role, 'budget.save', '/preview', undefined, WS_BUDGET_OPEN);
      assert.equal(denied.response.status, 403, `${role} must never edit a budget`);
      assert.equal(denied.body.code, 'ROLE_REQUIRED', `${role} budget preview refusal code`);
    }

    assert.deepEqual(snapshotMemoryDb(harness.db), before, 'Previewing budget.save must change nothing');
  });
});
