import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { allDeclaredActions, getDeclaredAction } from '../areas/platform/server/authz/declarations';
import { authzCommandShadowDisagreements } from '../areas/platform/server/authz/commandAuthz';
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
