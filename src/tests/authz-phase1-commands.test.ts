import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { allDeclaredActions, getDeclaredAction } from '../areas/platform/server/authz/declarations';
import { authzCommandShadowDisagreements, checkCommandAuthz, flushShadowDecisionRows } from '../areas/platform/server/authz/commandAuthz';
import { authzMode } from '../areas/platform/server/authz/modes';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { workspaceRestoreBackupCommand } from '../server/commands/workspaceApi';
import { workspaceMemberAddCommand } from '../server/commands/workspaceApi';
import { vendorUpdateCommand } from '../server/commands/vendors';
import {
  fakeRequest, MemoryDb, owner, recordingCommand, runnerDependencies, seedWorkspace, workspaceId,
  type TestCounters,
} from './helpers/commandTestUtils';
import type { RequestUser } from '../server/auth/requestUser';

function books(): MemoryDb {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { plan: 'growth', currency: 'USD', members: [owner.uid, 'bk-1'], roles: { 'bk-1': 'bookkeeper' } });
  return db;
}

describe('phase 1 command declarations and runner', () => {
  test('every registered command has a declared action with required effects, and money actions declare effects', () => {
    const actions = new Map(allDeclaredActions().map(action => [action.id, action]));
    for (const command of commandRegistry.list()) {
      const declaration = actions.get(command.name);
      assert.ok(declaration, `${command.name} has no declared action`);
      assert.ok(declaration.effects, `${command.name} must declare effects`);
      assert.ok(Array.isArray(declaration.effects.reads) && Array.isArray(declaration.effects.writes));
    }
    for (const action of allDeclaredActions()) {
      if (action.effect === 'money_out') assert.ok(action.effects, `money action ${action.id} must declare effects`);
    }
    assert.equal(commandRegistry.names().length, 290);
    assert.ok(getDeclaredAction('vendor.update')?.effects);
  });

  test('shadow is the default for commands; shadow records disagreements without refusing', async () => {
    const previous = process.env.AUTHZ_MODE_COMMANDS;
    delete process.env.AUTHZ_MODE_COMMANDS;
    try {
      assert.equal(authzMode('commands', {}), 'shadow');
      const db = books();
      const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
      authzCommandShadowDisagreements.length = 0;
      const outcome = await runRegisteredCommand(
        fakeRequest(owner, { workspaceId, input: { workspaceId, value: 'x' } }),
        { definition: recordingCommand(counters), workspaceId, input: { workspaceId, value: 'x' } },
        runnerDependencies(db),
      );
      assert.equal(outcome.ok, true, 'shadow mode lets the old guard decide');
      assert.ok(authzCommandShadowDisagreements.some(item => item.command === 'demo.record' && item.code === 'ACTION_UNDECLARED'));
    } finally {
      if (previous === undefined) delete process.env.AUTHZ_MODE_COMMANDS;
      else process.env.AUTHZ_MODE_COMMANDS = previous;
    }
  });

  test('legacyRoute no longer skips the high-risk two-step gate', async () => {
    const db = books();
    const stale: RequestUser = { uid: owner.uid, email: owner.email, aal: 'aal1', auth_time: Math.floor(Date.now() / 1000) };
    const input = { workspaceId, backup: { schemaVersion: 1, workspaceId, collections: {} } };
    const outcome = await runRegisteredCommand(
      fakeRequest(stale, input),
      { definition: workspaceRestoreBackupCommand, workspaceId, input, legacyRoute: true },
      runnerDependencies(db),
    );
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.equal(outcome.code, 'TWO_STEP_REQUIRED');
  });

  test('enforce mode allows a declared owner command and refuses bank fields for a bookkeeper (Q7)', async () => {
    const previous = process.env.AUTHZ_MODE_COMMANDS;
    process.env.AUTHZ_MODE_COMMANDS = 'enforce';
    try {
      const db = books();
      const added = await runRegisteredCommand(
        fakeRequest(owner, { memberUid: 'new-user' }),
        { definition: workspaceMemberAddCommand, workspaceId, input: { memberUid: 'new-user' } },
        runnerDependencies(db),
      );
      assert.equal(added.ok, true, JSON.stringify(added));

      db.seed(`vendors/${'v-1'}`, { id: 'v-1', workspaceId, name: 'Old Vendor', bankDetails: { accountNumber: '123', routingNumber: '456' } });
      const bookkeeper: RequestUser = { uid: 'bk-1', email: 'bk@example.test', aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) };
      const ordinary = await runRegisteredCommand(
        fakeRequest(bookkeeper, { id: 'v-1', data: { name: 'New Vendor' } }),
        { definition: vendorUpdateCommand, workspaceId, input: { id: 'v-1', data: { name: 'New Vendor' } } },
        runnerDependencies(db),
      );
      assert.equal(ordinary.ok, true, `bookkeeper may edit ordinary vendor fields: ${JSON.stringify(ordinary)}`);

      const bank = await runRegisteredCommand(
        fakeRequest(bookkeeper, { id: 'v-1', data: { bankDetails: { accountNumber: '999', routingNumber: '888' } } }),
        { definition: vendorUpdateCommand, workspaceId, input: { id: 'v-1', data: { bankDetails: { accountNumber: '999', routingNumber: '888' } } } },
        runnerDependencies(db),
      );
      assert.equal(bank.ok, false, 'bookkeeper may not change vendor bank details');
    } finally {
      if (previous === undefined) delete process.env.AUTHZ_MODE_COMMANDS;
      else process.env.AUTHZ_MODE_COMMANDS = previous;
    }
  });

  test('shadow writes each disagreement to authzDecisions with both the old and the new answer (AI #1 review)', async () => {
    const previous = process.env.AUTHZ_MODE_COMMANDS;
    delete process.env.AUTHZ_MODE_COMMANDS;
    try {
      const db = books();
      const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
      authzCommandShadowDisagreements.length = 0;
      const outcome = await runRegisteredCommand(
        fakeRequest(owner, { workspaceId, input: { workspaceId, value: 'x' } }),
        { definition: recordingCommand(counters), workspaceId, input: { workspaceId, value: 'x' } },
        runnerDependencies(db),
      );
      assert.equal(outcome.ok, true);
      const rows = db.entries('authzDecisions').map(entry => entry.data);
      const row = rows.find(entry => entry.action === 'demo.record' && entry.shadow === true);
      assert.ok(row, 'shadow disagreement row is stored');
      assert.equal(row.oldAnswer, 'allow');
      assert.equal(row.newAnswer, 'refuse');
      assert.equal(row.code, 'ACTION_UNDECLARED');
    } finally {
      if (previous === undefined) delete process.env.AUTHZ_MODE_COMMANDS;
      else process.env.AUTHZ_MODE_COMMANDS = previous;
    }
  });

  test('shadow catches a decide() that throws: the command still succeeds and the fault is recorded (AI #1 review)', async () => {
    const previous = process.env.AUTHZ_MODE_COMMANDS;
    delete process.env.AUTHZ_MODE_COMMANDS;
    try {
      const db = books();
      const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
      authzCommandShadowDisagreements.length = 0;
      const throwingCheck: typeof checkCommandAuthz = (command, user, opts) => checkCommandAuthz(command, user, {
        ...opts,
        decideFn: () => { throw new Error('decide exploded'); },
      });
      const outcome = await runRegisteredCommand(
        fakeRequest(owner, { workspaceId, input: { workspaceId, value: 'x' } }),
        { definition: recordingCommand(counters), workspaceId, input: { workspaceId, value: 'x' } },
        { ...runnerDependencies(db), authzCheck: throwingCheck },
      );
      assert.equal(outcome.ok, true, JSON.stringify(outcome));
      assert.equal(counters.runs, 1, 'the command handler still ran');
      const rows = db.entries('authzDecisions').map(entry => entry.data);
      assert.ok(rows.some(row => row.code === 'AUTHZ_UNAVAILABLE' && row.shadow === true && row.oldAnswer === 'allow'), 'the thrown decision is recorded');
    } finally {
      if (previous === undefined) delete process.env.AUTHZ_MODE_COMMANDS;
      else process.env.AUTHZ_MODE_COMMANDS = previous;
    }
  });

  test('shadow queues the old-refuses, new-allows disagreement and the deferred flush stores it', async () => {
    const previous = process.env.AUTHZ_MODE_COMMANDS;
    delete process.env.AUTHZ_MODE_COMMANDS;
    try {
      const db = books();
      const workspace = db.read(`workspaces/${workspaceId}`)!;
      db.seed(`workspaces/${workspaceId}`, { ...workspace, status: 'pending_deletion' });
      db.seed('vendors/v-1', { id: 'v-1', workspaceId, name: 'Old Vendor' });
      const input = { id: 'v-1', data: { name: 'New Vendor' } };
      const outcome = await runRegisteredCommand(
        fakeRequest(owner, input),
        { definition: vendorUpdateCommand, workspaceId, input },
        runnerDependencies(db),
      );
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.code, 'WORKSPACE_PENDING_DELETION');
      const decisions = () => db.entries('authzDecisions').map(entry => entry.data);
      assert.equal(decisions().some(entry => entry.action === 'vendor.update' && entry.shadow === true), false,
        'the refused request writes no shadow row');
      await flushShadowDecisionRows(db as unknown as import('../server/db/firestore').Firestore);
      const row = decisions().find(entry => entry.action === 'vendor.update' && entry.shadow === true);
      assert.ok(row, 'the deferred flush stores the old-refuse, new-allow disagreement');
      assert.equal(row.oldAnswer, 'refuse');
      assert.equal(row.oldCode, 'WORKSPACE_PENDING_DELETION');
      assert.equal(row.newAnswer, 'allow');
      assert.equal(row.allowed, true);
    } finally {
      if (previous === undefined) delete process.env.AUTHZ_MODE_COMMANDS;
      else process.env.AUTHZ_MODE_COMMANDS = previous;
    }
  });

  test('shadow never hands its transaction to the decision read (AI #1 review)', async () => {
    const db = books();
    const opts = {
      db: db as unknown as import('../server/db/firestore').Firestore,
      workspaceId,
      role: 'owner' as const,
      now: Date.now(),
      tx: {} as never,
      decideFn: async () => {
        throw new Error('reading through the write transaction would abort Postgres');
      },
    };
    const result = await checkCommandAuthz(
      { name: 'demo.record', roles: ['owner'] } as never,
      { uid: owner.uid, email: owner.email, aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) },
      opts,
    );
    assert.equal(result.mode, 'shadow');
    assert.deepEqual(result.decisions, []);
    assert.ok(authzCommandShadowDisagreements.some(item => item.code === 'AUTHZ_UNAVAILABLE'));
  });

  test('every high-risk registered command refuses a legacyRoute call without two-step sign-in (AI #1 review)', async () => {
    const db = books();
    const stale: RequestUser = { uid: owner.uid, email: owner.email, aal: 'aal1', auth_time: Math.floor(Date.now() / 1000) };
    let checked = 0;
    for (const command of commandRegistry.list()) {
      if (command.risk !== 'high' || command.scope === 'person') continue;
      const outcome = await runRegisteredCommand(
        fakeRequest(stale, {}),
        { definition: command, workspaceId, input: {}, legacyRoute: true },
        runnerDependencies(db),
      );
      assert.equal(outcome.ok, false, `${command.name} must not run without two-step`);
      if (!outcome.ok) assert.equal(outcome.code, 'TWO_STEP_REQUIRED', command.name);
      checked += 1;
    }
    assert.ok(checked > 0, 'there is at least one high-risk workspace command');
  });

  test('payment-once migration is after 20270101040000 and adds a unique workspace/operation index', async () => {
    const fs = await import('node:fs');
    const file = 'supabase/migrations/20270101050000_payment_once_unique.sql';
    assert.ok(fs.existsSync(file));
    assert.ok('20270101050000_payment_once_unique.sql' > '20270101040000');
    const sql = fs.readFileSync(file, 'utf8');
    assert.match(sql, /create unique index if not exists/i);
    assert.match(sql, /on public\.payments/i);
    assert.match(sql, /payoutTransfer/i);
    const manifest = JSON.parse(fs.readFileSync('supabase/migration-checksums.json', 'utf8')) as { migrations: Record<string, string>; order: string[] };
    assert.ok(manifest.migrations['20270101050000_payment_once_unique.sql']);
    assert.ok(manifest.order.includes('20270101050000_payment_once_unique.sql'));
    assert.deepEqual(manifest.order, [...manifest.order].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });
});
