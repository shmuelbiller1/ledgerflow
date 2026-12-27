/**
 * #1333 P4.2 (OPEN-463): module-by-module role walk on the server against a fictional test
 * account with real data in it.
 *
 * The books come from src/tests/helpers/realTestAccount.ts: a company with invoices, bills,
 * estimates, payments, items, payroll and a closed month (January). The same seed feeds the
 * browser walk in e2e/p42-real-account-role-walk.spec.ts. Every write goes through the real
 * command HTTP router and the real command authorization. No live database, site, person or
 * business is used.
 *
 * Roles are the app's four real workspace roles (owner, accountant, bookkeeper, viewer) plus a
 * workspace member listed in `members` with no role entry, who must get the same read-only
 * treatment as a viewer. A direct request from a role without the permission is refused by the
 * server, not only hidden in the menu.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL ||= 'https://p42-test.supabase.co';
process.env.SESSION_SECRET ||= 'p42-test-session-secret-32-characters!!';
process.env.CRON_SECRET ||= 'p42-cron-secret-32-characters-minimum!!';

import {
  REAL_ACCOUNT_CLOSED_MONTH_END,
  REAL_ACCOUNT_NAME,
  REAL_ACCOUNT_USERS,
  realTestAccountSeed,
  type RealAccountRole,
} from './helpers/realTestAccount';
import { WALK_MODULES, WALK_ROLES } from './helpers/moduleRoleMatrix';
import {
  assertDefaultBudgetRefusals,
  assertModuleMatrixCoversRegistry,
  assertRoleCommandRefusals,
  snapshotMemoryDb,
  startRoleCommandServer,
  type RoleCommandServer,
} from './helpers/moduleRoleServer';

const seed = realTestAccountSeed('ws_p42_real_account');
const WS = String(seed.workspace.id);

describe('P4.2 module/role walk on the server with a real test account', () => {
  let harness: RoleCommandServer;

  before(async () => {
    harness = await startRoleCommandServer({
      workspaceId: WS,
      seed: db => {
        db.seed(`workspaces/${WS}`, seed.workspace);
        for (const [collection, rows] of Object.entries(seed.collections)) {
          for (const row of rows) db.seed(`${collection}/${row.id}`, row);
        }
      },
      userForRole: role => ({
        uid: REAL_ACCOUNT_USERS[role as RealAccountRole],
        email: `${role}@larkpine.example.test`,
        aal: 'aal2',
        auth_time: Math.floor(Date.now() / 1000),
      }),
    });
  });

  after(async () => {
    await harness.close();
  });

  test('the seeded test account has real data in every collection, including payroll and a closed month', () => {
    assert.equal(seed.workspace.name, REAL_ACCOUNT_NAME);
    assert.equal(seed.workspace.lockDate, REAL_ACCOUNT_CLOSED_MONTH_END);
    assert.ok(REAL_ACCOUNT_NAME.length > 0 && !/example\.com$/.test(String(seed.workspace.name)));
    for (const collection of ['invoices', 'bills', 'estimates', 'payments', 'inventory', 'employees', 'payRuns', 'assets', 'loans', 'projects', 'budgets', 'transactions', 'purchaseOrders']) {
      assert.ok((seed.collections[collection]?.length ?? 0) > 0, `${collection} must hold seeded test-account records`);
    }
    assert.ok(seed.collections.transactions.some(tx => tx.date === REAL_ACCOUNT_CLOSED_MONTH_END.slice(0, 8) + '12'), 'a January entry exists in the closed month');
    assert.ok(seed.collections.invoices.some(invoice => Number(invoice.amountPaidCents) > 0), 'an invoice carries a payment allocation');
    assert.ok(seed.collections.payRuns.some(run => run.status === 'processed'), 'a processed payroll run exists');
  });

  test('the representative matrix covers every Settings -> Modules entry once', () => {
    assertModuleMatrixCoversRegistry(WALK_MODULES);
  });

  test('direct requests from roles without permission are refused on the seeded books; no-role member is read-only', async () => {
    await assertRoleCommandRefusals(harness, WALK_MODULES, WALK_ROLES, 'seeded test account');
  });

  test('budgets stay owner-only by default; a refused budget write from another role changes nothing', async () => {
    await assertDefaultBudgetRefusals(harness, 'seeded test account');
  });

  test('the closed month refuses a journal entry for an allowed role and leaves the books unchanged', async () => {
    const before = snapshotMemoryDb(harness.db);
    const txBefore = harness.txStarts();
    const input = {
      transaction: {
        workspaceId: WS,
        date: '2026-01-15',
        description: 'Late January entry',
        lines: [
          { accountId: 'expense', amountCents: 2500 },
          { accountId: 'bank', amountCents: -2500 },
        ],
      },
    };

    const preview = await harness.post('owner', 'journal.create', '/preview', input);
    assert.equal(preview.response.status, 400, `closed-month preview must be refused (got ${preview.response.status} ${preview.body.code || ''})`);
    assert.equal(preview.body.code, 'PERIOD_LOCKED', 'closed-month preview refusal code');

    const run = await harness.post('owner', 'journal.create', '', input);
    assert.equal(run.response.status, 400, `closed-month run must be refused (got ${run.response.status} ${run.body.code || ''})`);
    assert.equal(run.body.code, 'PERIOD_LOCKED', 'closed-month run refusal code');

    assert.equal(harness.txStarts(), txBefore, 'A closed-month refusal must open zero database transactions');
    assert.deepEqual(snapshotMemoryDb(harness.db), before, 'A closed-month refusal must leave the seeded test account unchanged');
  });
});
