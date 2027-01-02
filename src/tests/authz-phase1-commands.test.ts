import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { allDeclaredActions, getDeclaredAction } from '../areas/platform/server/authz/declarations';
import { authzCommandShadowDisagreements, checkCommandAuthz, commandSensitiveFields } from '../areas/platform/server/authz/commandAuthz';
import { authzMode } from '../areas/platform/server/authz/modes';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { previewCommand, runRegisteredCommand } from '../server/utils/commandExecutor';
import { workspaceMemberAddCommand } from '../server/commands/workspaceApi';
import { apiKeyProvisionCommand } from '../server/commands/apiKeys';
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

async function inCommandMode<T>(mode: 'shadow' | 'enforce', run: () => Promise<T>): Promise<T> {
  const previous = process.env.AUTHZ_MODE_COMMANDS;
  if (mode === 'shadow') delete process.env.AUTHZ_MODE_COMMANDS;
  else process.env.AUTHZ_MODE_COMMANDS = mode;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.AUTHZ_MODE_COMMANDS;
    else process.env.AUTHZ_MODE_COMMANDS = previous;
  }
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
    await inCommandMode('shadow', async () => {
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
    });
  });

  test('legacyRoute keeps the old two-step skip in shadow and refuses without two-step in enforce (AI #1 review)', async () => {
    const stale: RequestUser = { uid: owner.uid, email: owner.email, aal: 'aal1', auth_time: Math.floor(Date.now() / 1000) };
    await inCommandMode('shadow', async () => {
      const db = books();
      const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
      const highRisk = recordingCommand(counters, 'demo.secure', 'high');
      const outcome = await runRegisteredCommand(
        fakeRequest(stale, { workspaceId, input: { workspaceId, value: 'legacy' } }),
        { definition: highRisk, workspaceId, input: { workspaceId, value: 'legacy' }, legacyRoute: true },
        runnerDependencies(db),
      );
      assert.equal(outcome.ok, true, `shadow keeps old legacy-route behaviour: ${JSON.stringify(outcome)}`);
      assert.equal(counters.runs, 1);
    });
    await inCommandMode('enforce', async () => {
      const db = books();
      const definition = commandRegistry.get('security.twostep')!;
      const input = { required: true };
      const outcome = await runRegisteredCommand(
        fakeRequest(stale, { workspaceId, input }),
        { definition, workspaceId, input, legacyRoute: true },
        runnerDependencies(db),
      );
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.code, 'TWO_STEP_REQUIRED');
      const preview = await previewCommand(
        fakeRequest(stale, { workspaceId, input }),
        { definition, workspaceId, input, legacyRoute: true },
        runnerDependencies(db),
      );
      assert.equal(preview.ok, false);
      if (!preview.ok) assert.equal(preview.code, 'TWO_STEP_REQUIRED');
    });
  });

  test('enforce mode allows a declared owner command and refuses bank fields for a bookkeeper (Q7)', async () => {
    await inCommandMode('enforce', async () => {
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
    });
  });

  test('shadow writes each disagreement after the command commits with both old and new answer (AI #1 review)', async () => {
    await inCommandMode('shadow', async () => {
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
      assert.ok(db.read('commandRecords/last'), 'the command write committed before the shadow row was stored');
    });
  });

  test('shadow authz write failure after commit leaves the command successful (AI #1 review)', async () => {
    await inCommandMode('shadow', async () => {
      class AuthzWriteFailsDb extends MemoryDb {
        transactions = 0;
        override runTransaction<T>(handler: Parameters<MemoryDb['runTransaction']>[0]): Promise<T> {
          this.transactions += 1;
          return super.runTransaction(handler) as Promise<T>;
        }
        override collection(name: string) {
          const base = super.collection(name);
          if (name !== 'authzDecisions') return base;
          return {
            ...base,
            doc: () => ({ set: async () => { throw new Error('authzDecisions table is missing'); } }),
          } as unknown as typeof base;
        }
      }
      const db = new AuthzWriteFailsDb();
      seedWorkspace(db, workspaceId, { plan: 'growth', currency: 'USD', members: [owner.uid] });
      const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
      const outcome = await runRegisteredCommand(
        fakeRequest(owner, { workspaceId, input: { workspaceId, value: 'x' } }),
        { definition: recordingCommand(counters), workspaceId, input: { workspaceId, value: 'x' } },
        runnerDependencies(db),
      );
      assert.equal(outcome.ok, true, JSON.stringify(outcome));
      assert.equal(counters.runs, 1, 'the command handler still ran');
      assert.equal(db.transactions, 1, 'the shadow write opens no extra transaction');
      assert.ok(db.read('commandRecords/last'), 'the command committed before the shadow write failed');
      assert.equal(db.entries('authzDecisions').length, 0, 'the failed shadow write wrote no rows');
    });
  });

  test('shadow catches a decide() that throws: the command still succeeds and the fault is recorded (AI #1 review)', async () => {
    await inCommandMode('shadow', async () => {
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
    });
  });

  test('a refused call writes no shadow row, opens no transaction, and the new decision also refuses when the old guard does', async () => {
    await inCommandMode('shadow', async () => {
      class CountingDb extends MemoryDb { transactions = 0; override runTransaction<T>(handler: Parameters<MemoryDb['runTransaction']>[0]): Promise<T> { this.transactions += 1; return super.runTransaction(handler) as Promise<T>; } }
      const db = new CountingDb();
      seedWorkspace(db, workspaceId, { plan: 'growth', currency: 'USD', members: [owner.uid] });
      const workspace = db.read(`workspaces/${workspaceId}`)!;
      db.seed(`workspaces/${workspaceId}`, { ...workspace, status: 'pending_deletion' });
      db.seed('vendors/v-1', { id: 'v-1', workspaceId, name: 'Old Vendor' });
      const input = { id: 'v-1', data: { name: 'New Vendor' } };
      let observedDecision: string | undefined;
      const observingCheck: typeof checkCommandAuthz = async (command, user, opts) => {
        const result = await checkCommandAuthz(command, user, opts);
        const decision = result.decisions[0];
        observedDecision = decision ? (decision.allow ? 'allow' : decision.code) : undefined;
        return result;
      };
      const outcome = await runRegisteredCommand(
        fakeRequest(owner, input),
        { definition: vendorUpdateCommand, workspaceId, input },
        { ...runnerDependencies(db), authzCheck: observingCheck },
      );
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.code, 'WORKSPACE_PENDING_DELETION');
      assert.equal(observedDecision, 'WORKSPACE_FROZEN', 'the new decision also refuses a pending-deletion workspace');
      assert.equal(db.transactions, 0, 'a refused call opens zero transactions');
      assert.equal(db.entries('authzDecisions').length, 0, 'a refused call writes no shadow row');
    });
  });

  test('the refusal path carries the real workspace role for an API key, not the initial owner ceiling (AI #1 review)', async () => {
    await inCommandMode('shadow', async () => {
      class CountingDb extends MemoryDb { transactions = 0; override runTransaction<T>(handler: Parameters<MemoryDb['runTransaction']>[0]): Promise<T> { this.transactions += 1; return super.runTransaction(handler) as Promise<T>; } }
      const db = new CountingDb();
      seedWorkspace(db, workspaceId, { plan: 'growth', currency: 'USD', members: [owner.uid, 'bk-1'], roles: { 'bk-1': 'bookkeeper' } });
      const keyId = 'lf_id_ws_command_test_abcd1234';
      db.seed(`apiKeys/${keyId}`, { id: keyId, workspaceId, uid: 'bk-1', scopes: ['write:ledger'], revoked: false });
      const apiKeyUser: RequestUser = {
        uid: 'bk-1', email: 'bookkeeper@example.test', aal: 'aal2', auth_time: Math.floor(Date.now() / 1000),
        usedApiKeyId: keyId, developerWorkspaceId: workspaceId,
      };
      const command = commandRegistry.get('chartaccount.create')!;
      let seenRole: unknown;
      let seenDecision: string | undefined;
      const observingCheck: typeof checkCommandAuthz = async (definition, user, opts) => {
        const result = await checkCommandAuthz(definition, user, opts);
        seenRole = opts.role;
        const decision = result.decisions[0];
        seenDecision = decision ? (decision.allow ? 'allow' : decision.code) : undefined;
        return result;
      };
      const outcome = await runRegisteredCommand(
        fakeRequest(apiKeyUser, {}),
        { definition: command, workspaceId, input: {} },
        { ...runnerDependencies(db), authzCheck: observingCheck },
      );
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.code, 'ROLE_REQUIRED');
      assert.equal(seenRole, 'bookkeeper', 'the decision sees the API key issuer\'s real workspace role');
      assert.equal(seenDecision, 'ROLE_REQUIRED', 'the new decision refuses for the same reason as the old guard');
      assert.equal(db.transactions, 0, 'the refusal opens no transaction');
      assert.equal(db.entries('authzDecisions').length, 0, 'the refusal writes no shadow row');
    });
  });

  test('refusal observation write failure keeps the old-guard refusal unchanged', async () => {
    await inCommandMode('shadow', async () => {
      class AuthzWriteFailsDb extends MemoryDb {
        override async runTransaction<T>(_handler: Parameters<MemoryDb['runTransaction']>[0]): Promise<T> {
          throw new Error('authzDecisions table is missing');
        }
      }
      const db = new AuthzWriteFailsDb();
      seedWorkspace(db, workspaceId, { plan: 'growth', currency: 'USD', members: [owner.uid], status: 'pending_deletion' });
      db.seed('vendors/v-1', { id: 'v-1', workspaceId, name: 'Old Vendor' });
      const input = { id: 'v-1', data: { name: 'New Vendor' } };
      const outcome = await runRegisteredCommand(
        fakeRequest(owner, input),
        { definition: vendorUpdateCommand, workspaceId, input },
        runnerDependencies(db),
      );
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.code, 'WORKSPACE_PENDING_DELETION');
      assert.equal(db.entries('authzDecisions').length, 0);
    });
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

  test('commandSensitiveFields uses the current employee field paths (AI #1 review)', () => {
    const fields = commandSensitiveFields('employee.update', {
      bankRouting: '021000021',
      bankAccount: '000123456789',
      bankAccountType: 'checking',
      hourlyRateCents: 2500,
      salaryCents: 100,
      timeRates: { hourly: 2500 },
    });
    for (const expected of [
      'employees.bankRouting', 'employees.bankAccount', 'employees.bankAccountType',
      'employees.hourlyRateCents', 'employees.salaryCents', 'employees.timeRates.*',
    ]) {
      assert.ok(fields.includes(expected), `expected ${expected} in ${fields.join(', ')}`);
    }
    assert.equal(fields.includes('employees.routingNumber'), false);
    assert.equal(fields.includes('employees.hourlyRate'), false);

    const restored = commandSensitiveFields('workspace.restorebackup', null);
    for (const expected of ['employees.bankRouting', 'employees.bankAccountType', 'employees.hourlyRateCents']) {
      assert.ok(restored.includes(expected), `restore backup should name ${expected}`);
    }
    assert.equal(restored.includes('employees.routingNumber'), false);
    assert.equal(restored.includes('employees.hourlyRate'), false);
  });

  test('shadow keeps never-expiring keys and enforce applies the 365-day maximum (Q4, AI #1 review)', async () => {
    const provisionExpiry = async (): Promise<string> => {
      const db = books();
      const input = { workspaceId, name: 'Reporting', scopes: ['read:transactions'] };
      const outcome = await runRegisteredCommand(
        fakeRequest(owner, input),
        { definition: apiKeyProvisionCommand, workspaceId, input },
        runnerDependencies(db),
      );
      assert.equal(outcome.ok, true, JSON.stringify(outcome));
      return (outcome.data as { key: { expiresAt: string } }).key.expiresAt;
    };
    await inCommandMode('shadow', async () => {
      assert.equal(await provisionExpiry(), 'never');
    });
    await inCommandMode('enforce', async () => {
      const before = Date.now();
      const expiresAt = await provisionExpiry();
      assert.notEqual(expiresAt, 'never');
      const expiry = Date.parse(expiresAt);
      assert.ok(Number.isFinite(expiry), `expected an ISO expiry, got ${expiresAt}`);
      assert.ok(expiry >= before + 364 * 86_400_000, `expected about 365 days, got ${expiresAt}`);
      assert.ok(expiry <= before + 366 * 86_400_000, `expected at most 365 days, got ${expiresAt}`);
    });
  });

  test('every high-risk registered command refuses a legacyRoute call without two-step sign-in in enforce (AI #1 review)', async () => {
    await inCommandMode('enforce', async () => {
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
        if (!outcome.ok) {
          const declaration = getDeclaredAction(command.name);
          const expected = declaration && !declaration.fields && !declaration.target
            ? ['TWO_STEP_REQUIRED']
            : ['TWO_STEP_REQUIRED', 'FIELD_NOT_ALLOWED', 'TARGET_NOT_FOUND'];
          assert.ok(
            expected.includes(outcome.code ?? ''),
            `${command.name} must be refused by the two-step, field, or target gate, got ${outcome.code}`,
          );
        }
        checked += 1;
      }
      assert.ok(checked > 0, 'there is at least one high-risk workspace command');
    });
  });

  test('payment-once migration is after 20270101040000 and adds a unique workspace/operation index with a read-only duplicate check', async () => {
    const fs = await import('node:fs');
    const file = 'supabase/migrations/20270101050000_payment_once_unique.sql';
    assert.ok(fs.existsSync(file));
    assert.ok('20270101050000_payment_once_unique.sql' > '20270101040000');
    const sql = fs.readFileSync(file, 'utf8');
    assert.match(sql, /create unique index if not exists/i);
    assert.match(sql, /on public\.payments/i);
    assert.match(sql, /payoutTransfer/i);
    const checkFile = 'scripts/check-payment-once-duplicates.sql';
    assert.ok(fs.existsSync(checkFile), 'read-only duplicate check script exists');
    const checkSql = fs.readFileSync(checkFile, 'utf8');
    assert.match(checkSql, /psql "\$DATABASE_URL"/);
    assert.match(checkSql, /\(0 rows\)/);
    assert.match(checkSql, /with duplicate_keys as/i);
    assert.match(checkSql, /group by workspace_id/i);
    assert.match(checkSql, /having count\(\*\) > 1/i);
    const queryOnly = checkSql.split('\n').filter(line => !line.trim().startsWith('--')).join('\n');
    assert.doesNotMatch(queryOnly, /\b(insert|update|delete|create|drop|alter|truncate)\b/i, 'duplicate check is read-only');
    const manifest = JSON.parse(fs.readFileSync('supabase/migration-checksums.json', 'utf8')) as { migrations: Record<string, string>; order: string[] };
    assert.ok(manifest.migrations['20270101050000_payment_once_unique.sql']);
    assert.ok(manifest.order.includes('20270101050000_payment_once_unique.sql'));
    assert.deepEqual(manifest.order, [...manifest.order].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });
});
