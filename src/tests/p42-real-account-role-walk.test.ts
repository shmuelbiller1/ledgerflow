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
import express from 'express';
import rateLimit from 'express-rate-limit';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.SUPABASE_URL ||= 'https://p42-test.supabase.co';
process.env.SESSION_SECRET ||= 'p42-test-session-secret-32-characters!!';
process.env.CRON_SECRET ||= 'p42-cron-secret-32-characters-minimum!!';

import type { RequestUser } from '../server/auth/requestUser';
import { commandRegistry } from '../server/commands/defaultRegistry';
import type { CommandRole } from '../server/commands/types';
import { createCommandRouter } from '../server/routes/commandRoutes';
import { MODULES } from '../lib/modules';
import { MemoryDb, runnerDependencies } from './helpers/commandTestUtils';
import {
  REAL_ACCOUNT_CLOSED_MONTH_END,
  REAL_ACCOUNT_NAME,
  REAL_ACCOUNT_USERS,
  realTestAccountSeed,
  type RealAccountRole,
} from './helpers/realTestAccount';

const seed = realTestAccountSeed('ws_p42_real_account');
const WS = String(seed.workspace.id);
const WRITERS: CommandRole[] = ['owner', 'accountant', 'bookkeeper'];
const ALL_ROLES: CommandRole[] = ['owner', 'accountant', 'bookkeeper', 'viewer'];
type TestRole = CommandRole | 'none';
const TEST_ROLES: TestRole[] = ['owner', 'accountant', 'bookkeeper', 'viewer', 'none'];

function persona(role: TestRole): RequestUser {
  const uid = REAL_ACCOUNT_USERS[role as RealAccountRole];
  return { uid, email: `${role}@larkpine.example.test`, aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) };
}

function snapshot(db: MemoryDb) {
  const documents = Reflect.get(db, 'documents') as Map<string, Record<string, unknown>>;
  return [...documents.entries()]
    .map(([path, data]) => [path, JSON.parse(JSON.stringify(data)) as Record<string, unknown>] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

interface ModuleCase {
  module: string;
  /** The representative write action for the module. Null means the module is read-only. */
  command: string | null;
  /** Roles the command's own declaration accepts (before a handler's narrower owner setting). */
  commandRoles: CommandRole[];
  /** Roles that may pass effective authorization with this test account's settings. */
  allowed: TestRole[];
}

const MODULE_CASES: ModuleCase[] = [
  { module: 'estimates', command: 'estimate.save', commandRoles: WRITERS, allowed: WRITERS },
  { module: 'purchase-orders', command: 'record.save', commandRoles: WRITERS, allowed: WRITERS },
  // Payroll runs are posted by owners and accountants; a bookkeeper can keep the roster, not post a run.
  { module: 'payroll', command: 'payroll.run', commandRoles: ['owner', 'accountant'], allowed: ['owner', 'accountant'] },
  { module: 'fixed-assets', command: 'asset.dispose', commandRoles: WRITERS, allowed: WRITERS },
  { module: 'loans', command: 'loan.payment', commandRoles: WRITERS, allowed: WRITERS },
  // Petty cash posts through the shared ledger writer gate (src/server/middleware/requireLedgerWriter.ts).
  { module: 'petty-cash', command: 'journal.create', commandRoles: WRITERS, allowed: WRITERS },
  { module: 'intercompany', command: 'journal.intercompany', commandRoles: WRITERS, allowed: WRITERS },
  // Forecasting and the query builder are read-only screens: every workspace role may open them.
  { module: 'forecasting', command: null, commandRoles: [], allowed: ALL_ROLES },
  { module: 'query-builder', command: null, commandRoles: [], allowed: ALL_ROLES },
  { module: 'inventory', command: 'inventory.adjust', commandRoles: WRITERS, allowed: WRITERS },
  { module: 'projects', command: 'project.create', commandRoles: WRITERS, allowed: WRITERS },
  // The command declares writers, but by default only an owner may change a budget.
  { module: 'budgets', command: 'budget.save', commandRoles: WRITERS, allowed: ['owner'] },
  { module: 'vertical-accounting', command: 'revenue.recognize', commandRoles: WRITERS, allowed: WRITERS },
];

describe('P4.2 module/role walk on the server with a real test account', () => {
  let db: MemoryDb;
  let server: Server;
  let baseUrl = '';
  let txStarts = 0;
  const counters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };

  before(async () => {
    db = new MemoryDb();
    db.beforeTransaction = () => { txStarts += 1; };
    db.seed(`workspaces/${WS}`, seed.workspace);
    for (const [collection, rows] of Object.entries(seed.collections)) {
      for (const row of rows) db.seed(`${collection}/${row.id}`, row);
    }

    const app = express();
    app.use(rateLimit({ windowMs: 60_000, max: 20_000, standardHeaders: true, legacyHeaders: false }));
    app.use(express.json());
    app.use((req, _res, next) => {
      const raw = req.header('x-p42-user');
      if (raw) (req as unknown as { user: RequestUser }).user = JSON.parse(raw) as RequestUser;
      next();
    });
    app.use('/api/v1/commands', createCommandRouter(commandRegistry, runnerDependencies(db, counters)));
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
  });

  async function post(role: TestRole, command: string, suffix: '' | '/preview', input?: unknown, workspaceId = WS) {
    const commandDefinition = commandRegistry.get(command);
    assert.ok(commandDefinition, `Missing representative command ${command}`);
    const response = await fetch(`${baseUrl}/api/v1/commands/${command}${suffix}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-p42-user': JSON.stringify(persona(role)) },
      body: JSON.stringify({ workspaceId, input: input ?? commandDefinition.describe.example }),
    });
    const body = await response.json() as { code?: string; status?: string };
    return { response, body };
  }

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
    assert.deepEqual(
      MODULE_CASES.map(entry => entry.module).sort(),
      MODULES.map(module => module.id).sort(),
      'Every module needs one representative screen or action, including the vertical-accounting extension',
    );
    for (const entry of MODULE_CASES) {
      if (!entry.command) continue;
      const command = commandRegistry.get(entry.command);
      assert.ok(command, `${entry.module}: representative command ${entry.command} is registered`);
      assert.deepEqual([...command.roles], entry.commandRoles, `${entry.module}: command role policy changed`);
    }
  });

  test('direct requests from roles without permission are refused on the seeded books; no-role member is read-only', async () => {
    const before = snapshot(db);
    const txBefore = txStarts;
    const { runs: runsBefore, previews: previewsBefore } = counters;

    for (const entry of MODULE_CASES) {
      if (!entry.command) continue;
      const command = commandRegistry.get(entry.command)!;
      for (const role of TEST_ROLES) {
        const expectedAllowed = entry.allowed.includes(role);
        const preview = await post(role, entry.command, '/preview');
        if (expectedAllowed) {
          assert.notEqual(preview.response.status, 401, `${entry.module}: ${role} must be signed in`);
          assert.notEqual(preview.body.code, 'ROLE_REQUIRED', `${entry.module}: ${role} must pass the role gate`);
          assert.notEqual(preview.body.code, 'NOT_A_MEMBER', `${entry.module}: ${role} must be a member`);
        } else {
          assert.equal(
            preview.response.status, 403,
            `${entry.module}: ${role} must be refused on preview (got ${preview.response.status} ${preview.body.code || ''})`,
          );
          assert.equal(preview.body.code, 'ROLE_REQUIRED', `${entry.module}: ${role} preview refusal code`);
        }

        // A viewer/no-role member and every role outside the command's own declaration are refused
        // before a transaction opens. The budget default is narrower in the handler (tested below).
        if (!command.roles.includes(role === 'none' ? 'viewer' : role)) {
          const run = await post(role, entry.command, '');
          assert.equal(
            run.response.status, 403,
            `${entry.module}: ${role} must be refused on run (got ${run.response.status} ${run.body.code || ''})`,
          );
          assert.equal(run.body.code, 'ROLE_REQUIRED', `${entry.module}: ${role} run refusal code`);
        }
      }
    }

    assert.equal(txStarts, txBefore, 'Role refusals must open zero database transactions');
    assert.equal(counters.runs, runsBefore, 'Refused roles must not execute a command');
    assert.equal(counters.previews, previewsBefore, 'Refused roles must not prepare a command');
    assert.deepEqual(snapshot(db), before, 'Role refusals must leave the seeded test account completely unchanged');
  });

  test('budgets stay owner-only by default; a refused budget write from another role changes nothing', async () => {
    const before = snapshot(db);
    const command = commandRegistry.get('budget.save')!;

    for (const role of ['accountant', 'bookkeeper'] as const) {
      const denied = await post(role, 'budget.save', '');
      assert.equal(denied.response.status, 403, `${role} budget write must be refused in the default workspace`);
      assert.equal(denied.body.code, 'ROLE_REQUIRED', `${role} budget refusal code`);
      assert.deepEqual(snapshot(db), before, `${role} refused budget write must change nothing`);
    }
    for (const role of ['viewer', 'none'] as const) {
      const denied = await post(role, 'budget.save', '');
      assert.equal(denied.response.status, 403, `${role} must never edit a budget`);
      assert.equal(denied.body.code, 'ROLE_REQUIRED', `${role} budget run refusal code`);
    }

    assert.ok(command.roles.includes('accountant') && command.roles.includes('bookkeeper'));
    assert.deepEqual(snapshot(db), before, 'Refused budget writes must change nothing');
  });

  test('the closed month refuses a journal entry for an allowed role and leaves the books unchanged', async () => {
    const before = snapshot(db);
    const txBefore = txStarts;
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

    const preview = await post('owner', 'journal.create', '/preview', input);
    assert.equal(preview.response.status, 400, `closed-month preview must be refused (got ${preview.response.status} ${preview.body.code || ''})`);
    assert.equal(preview.body.code, 'PERIOD_LOCKED', 'closed-month preview refusal code');

    const run = await post('owner', 'journal.create', '', input);
    assert.equal(run.response.status, 400, `closed-month run must be refused (got ${run.response.status} ${run.body.code || ''})`);
    assert.equal(run.body.code, 'PERIOD_LOCKED', 'closed-month run refusal code');

    assert.equal(txStarts, txBefore, 'A closed-month refusal must open zero database transactions');
    assert.deepEqual(snapshot(db), before, 'A closed-month refusal must leave the seeded test account unchanged');
  });
});
