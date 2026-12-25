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
import express from 'express';
import rateLimit from 'express-rate-limit';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.SUPABASE_URL ||= 'https://p44-test.supabase.co';
process.env.SESSION_SECRET ||= 'p44-test-session-secret-32-characters!!';
process.env.CRON_SECRET ||= 'p44-cron-secret-32-characters-minimum!!';

import type { RequestUser } from '../server/auth/requestUser';
import { commandRegistry } from '../server/commands/defaultRegistry';
import type { CommandRole } from '../server/commands/types';
import { createCommandRouter } from '../server/routes/commandRoutes';
import { MODULES } from '../lib/modules';
import { MemoryDb, runnerDependencies } from './helpers/commandTestUtils';

const WS = 'ws_p44_sample';
const WS_BUDGET_OPEN = 'ws_p44_budget_open';
const WRITERS: CommandRole[] = ['owner', 'accountant', 'bookkeeper'];
const ALL_ROLES: CommandRole[] = ['owner', 'accountant', 'bookkeeper', 'viewer'];
type TestRole = CommandRole | 'none';
const TEST_ROLES: TestRole[] = ['owner', 'accountant', 'bookkeeper', 'viewer', 'none'];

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

interface ModuleCase {
  module: string;
  /** The representative write action for the module. Null means the module is read-only. */
  command: string | null;
  /** Roles the command's own declaration accepts (before a handler's narrower owner setting). */
  commandRoles: CommandRole[];
  /** Roles that may pass effective authorization with the default sample workspace settings. */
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

function persona(role: TestRole): RequestUser {
  const uid = ROLE_UID[role];
  return { uid, email: `${role}@example.test`, aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) };
}

function snapshot(db: MemoryDb) {
  const documents = Reflect.get(db, 'documents') as Map<string, Record<string, unknown>>;
  return [...documents.entries()]
    .map(([path, data]) => [path, JSON.parse(JSON.stringify(data)) as Record<string, unknown>] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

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
  let db: MemoryDb;
  let server: Server;
  let baseUrl = '';
  let txStarts = 0;
  const counters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };

  before(async () => {
    db = new MemoryDb();
    db.beforeTransaction = () => { txStarts += 1; };
    db.seed(`workspaces/${WS}`, sampleWorkspace(WS));
    db.seed(`workspaces/${WS_BUDGET_OPEN}`, sampleWorkspace(WS_BUDGET_OPEN, { budgetEditors: 'bookkeepers' }));

    const app = express();
    app.use(rateLimit({ windowMs: 60_000, max: 20_000, standardHeaders: true, legacyHeaders: false }));
    app.use(express.json());
    app.use((req, _res, next) => {
      const raw = req.header('x-p44-user');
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

  async function post(role: TestRole, command: string, suffix: '' | '/preview', workspaceId = WS) {
    const commandDefinition = commandRegistry.get(command);
    assert.ok(commandDefinition, `Missing representative command ${command}`);
    const response = await fetch(`${baseUrl}/api/v1/commands/${command}${suffix}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-p44-user': JSON.stringify(persona(role)) },
      body: JSON.stringify({ workspaceId, input: commandDefinition.describe.example }),
    });
    const body = await response.json() as { code?: string; status?: string };
    return { response, body };
  }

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

  test('each role gets the server allow/refusal answer for every module write; no-role member is read-only', async () => {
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
    assert.deepEqual(snapshot(db), before, 'Refused roles must leave the sample books completely unchanged');
  });

  test('budgets stay owner-only by default; an owner can allow accountants and bookkeepers, never viewers', async () => {
    const before = snapshot(db);
    const command = commandRegistry.get('budget.save')!;

    for (const role of ['accountant', 'bookkeeper'] as const) {
      const denied = await post(role, 'budget.save', '');
      assert.equal(denied.response.status, 403, `${role} budget write must be refused in the default workspace`);
      assert.equal(denied.body.code, 'ROLE_REQUIRED', `${role} budget refusal code`);
      assert.deepEqual(snapshot(db), before, `${role} refused budget write must change nothing`);
    }

    for (const role of ['owner', 'accountant', 'bookkeeper'] as const) {
      const allowed = await post(role, 'budget.save', '/preview', WS_BUDGET_OPEN);
      assert.equal(
        allowed.response.status, 200,
        `${role} must preview budget.save when the owner allows bookkeepers (got ${allowed.response.status} ${allowed.body.code || ''})`,
      );
    }
    for (const role of ['viewer', 'none'] as const) {
      const denied = await post(role, 'budget.save', '/preview', WS_BUDGET_OPEN);
      assert.equal(denied.response.status, 403, `${role} must never edit a budget`);
      assert.equal(denied.body.code, 'ROLE_REQUIRED', `${role} budget preview refusal code`);
    }

    assert.ok(command.roles.includes('accountant') && command.roles.includes('bookkeeper'));
    assert.deepEqual(snapshot(db), before, 'Previewing budget.save must change nothing');
  });
});
