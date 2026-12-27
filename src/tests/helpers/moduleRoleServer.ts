import assert from 'node:assert/strict';
import express from 'express';
import rateLimit from 'express-rate-limit';
import type { AddressInfo } from 'node:net';
import type { RequestUser } from '../../server/auth/requestUser';
import { commandRegistry } from '../../server/commands/defaultRegistry';
import { createCommandRouter } from '../../server/routes/commandRoutes';
import { MODULES } from '../../lib/modules';
import { MemoryDb, runnerDependencies } from './commandTestUtils';
import type { TestRole, WalkModule } from './moduleRoleMatrix';

export interface RoleCommandServer {
  db: MemoryDb;
  counters: { runs: number; previews: number; afterCommit: number; audits: number };
  txStarts(): number;
  post(role: TestRole, command: string, suffix?: '' | '/preview', input?: unknown, workspaceId?: string): Promise<{
    response: globalThis.Response;
    body: { code?: string; status?: string };
  }>;
  close(): Promise<void>;
}

export function snapshotMemoryDb(db: MemoryDb) {
  const documents = Reflect.get(db, 'documents') as Map<string, Record<string, unknown>>;
  return [...documents.entries()]
    .map(([path, data]) => [path, JSON.parse(JSON.stringify(data)) as Record<string, unknown>] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The real command HTTP router over MemoryDb, with a test-only user header. Both module/role
 * server walks use this harness instead of copying the app setup and POST helper.
 */
export async function startRoleCommandServer(options: {
  workspaceId: string;
  seed(db: MemoryDb): void;
  userForRole(role: TestRole): RequestUser;
}): Promise<RoleCommandServer> {
  const db = new MemoryDb();
  let txStarts = 0;
  db.beforeTransaction = () => { txStarts += 1; };
  options.seed(db);
  const counters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };

  const app = express();
  app.disable('x-powered-by');
  app.use(rateLimit({ windowMs: 60_000, max: 20_000, standardHeaders: true, legacyHeaders: false }));
  app.use(express.json());
  app.use((req, _res, next) => {
    const raw = req.header('x-role-walk-user');
    if (raw) (req as unknown as { user: RequestUser }).user = JSON.parse(raw) as RequestUser;
    next();
  });
  app.use('/api/v1/commands', createCommandRouter(commandRegistry, runnerDependencies(db, counters)));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    db,
    counters,
    txStarts: () => txStarts,
    async post(role, command, suffix = '', input, workspaceId = options.workspaceId) {
      const commandDefinition = commandRegistry.get(command);
      assert.ok(commandDefinition, `Missing representative command ${command}`);
      const response = await fetch(`${baseUrl}/api/v1/commands/${command}${suffix}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-role-walk-user': JSON.stringify(options.userForRole(role)) },
        body: JSON.stringify({ workspaceId, input: input ?? commandDefinition.describe.example }),
      });
      const body = await response.json() as { code?: string; status?: string };
      return { response, body };
    },
    async close() {
      await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    },
  };
}

/** Every Settings -> Modules entry has one representative command row, with the declared role policy. */
export function assertModuleMatrixCoversRegistry(modules: WalkModule[]): void {
  assert.deepEqual(
    modules.map(entry => entry.id).sort((a, b) => a.localeCompare(b)),
    MODULES.map(module => module.id).sort((a, b) => a.localeCompare(b)),
    'Every module needs one representative screen or action, including the vertical-accounting extension',
  );
  for (const entry of modules) {
    if (!entry.command) continue;
    const command = commandRegistry.get(entry.command);
    assert.ok(command, `${entry.id}: representative command ${entry.command} is registered`);
    assert.deepEqual([...command.roles], entry.commandRoles, `${entry.id}: command role policy changed`);
  }
}

/** Sends preview/run requests for every module and role, checking refusals change nothing. */
export async function assertRoleCommandRefusals(
  server: RoleCommandServer,
  modules: WalkModule[],
  roles: TestRole[],
  booksLabel: string,
): Promise<void> {
  const before = snapshotMemoryDb(server.db);
  const txBefore = server.txStarts();
  const { runs: runsBefore, previews: previewsBefore } = server.counters;

  for (const entry of modules) {
    if (!entry.command) continue;
    const command = commandRegistry.get(entry.command)!;
    for (const role of roles) {
      const expectedAllowed = entry.allowed.includes(role);
      const preview = await server.post(role, entry.command, '/preview');
      if (expectedAllowed) {
        assert.notEqual(preview.response.status, 401, `${entry.id}: ${role} must be signed in`);
        assert.notEqual(preview.body.code, 'ROLE_REQUIRED', `${entry.id}: ${role} must pass the role gate`);
        assert.notEqual(preview.body.code, 'NOT_A_MEMBER', `${entry.id}: ${role} must be a member`);
      } else {
        assert.equal(
          preview.response.status, 403,
          `${entry.id}: ${role} must be refused on preview (got ${preview.response.status} ${preview.body.code || ''})`,
        );
        assert.equal(preview.body.code, 'ROLE_REQUIRED', `${entry.id}: ${role} preview refusal code`);
      }

      // A viewer/no-role member and every role outside the command's own declaration are refused
      // before a transaction opens. The budget default is narrower in the handler (tested below).
      if (!command.roles.includes(role === 'none' ? 'viewer' : role)) {
        const run = await server.post(role, entry.command, '');
        assert.equal(
          run.response.status, 403,
          `${entry.id}: ${role} must be refused on run (got ${run.response.status} ${run.body.code || ''})`,
        );
        assert.equal(run.body.code, 'ROLE_REQUIRED', `${entry.id}: ${role} run refusal code`);
      }
    }
  }

  assert.equal(server.txStarts(), txBefore, 'Role refusals must open zero database transactions');
  assert.equal(server.counters.runs, runsBefore, 'Refused roles must not execute a command');
  assert.equal(server.counters.previews, previewsBefore, 'Refused roles must not prepare a command');
  assert.deepEqual(snapshotMemoryDb(server.db), before, `Role refusals must leave the ${booksLabel} completely unchanged`);
}

/** The default workspace refuses budget writes from every role except the owner. */
export async function assertDefaultBudgetRefusals(server: RoleCommandServer, booksLabel: string) {
  const before = snapshotMemoryDb(server.db);
  const command = commandRegistry.get('budget.save')!;

  for (const role of ['accountant', 'bookkeeper'] as const) {
    const denied = await server.post(role, 'budget.save', '');
    assert.equal(denied.response.status, 403, `${role} budget write must be refused in the default workspace`);
    assert.equal(denied.body.code, 'ROLE_REQUIRED', `${role} budget refusal code`);
    assert.deepEqual(snapshotMemoryDb(server.db), before, `${role} refused budget write must change nothing`);
  }
  for (const role of ['viewer', 'none'] as const) {
    const denied = await server.post(role, 'budget.save', '');
    assert.equal(denied.response.status, 403, `${role} must never edit a budget`);
    assert.equal(denied.body.code, 'ROLE_REQUIRED', `${role} budget refusal code`);
  }
  assert.ok(command.roles.includes('accountant') && command.roles.includes('bookkeeper'));
  assert.deepEqual(snapshotMemoryDb(server.db), before, `Refused budget writes must leave the ${booksLabel} unchanged`);
  return before;
}

