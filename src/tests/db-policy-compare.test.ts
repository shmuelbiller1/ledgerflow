import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  buildDbPolicySnapshot, canonicalJson, compareDbPolicySnapshots, isDbPolicySnapshot,
  type DbPolicyDump,
} from '../areas/platform/domain/admin/dbPolicySnapshot';
import {
  DB_POLICY_QUERIES, dumpDbPolicy, readDbPolicySnapshot, reportDbPolicyComparison,
  type DbPolicyQueryable,
} from '../areas/platform/server/admin/dbPolicyCompare';
import { FakeAuthzDb } from './fakes/authzDb';

const NOW = 1_800_000_000_000;

function baseDump(): DbPolicyDump {
  return {
    policies: [{ schemaname: 'public', tablename: 'invoices', policyname: 'invoices_select', cmd: 'SELECT' }],
    grants: [{ table_schema: 'public', table_name: 'invoices', grantee: 'authenticated', privilege_type: 'SELECT' }],
    rls: [{ table_name: 'invoices', rls_enabled: true, rls_forced: false }],
    securityDefiner: [{ schema_name: 'public', function_name: 'lf_invoice_customer_in_workspace', definition: 'create function ...' }],
  };
}

function fakeQueryable(dump: DbPolicyDump): DbPolicyQueryable {
  return {
    async query(sql: string) {
      if (sql.includes('pg_policies')) return { rows: dump.policies as Array<Record<string, unknown>> };
      if (sql.includes('information_schema.table_privileges')) return { rows: dump.grants as Array<Record<string, unknown>> };
      if (sql.includes('pg_class')) return { rows: dump.rls as Array<Record<string, unknown>> };
      if (sql.includes('pg_proc')) return { rows: dump.securityDefiner as Array<Record<string, unknown>> };
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}

function seedDb(): FakeAuthzDb {
  const db = new FakeAuthzDb();
  db.seed('workspaces', 'ws_a', {
    uid: 'u_owner_a', name: 'Alder Studio', status: 'active',
    members: ['u_owner_a', 'u_accountant_a'], roles: { u_owner_a: 'owner', u_accountant_a: 'accountant' },
  });
  db.seed('workspaces', 'ws_b', {
    uid: 'u_owner_b', name: 'Birch Studio', status: 'active',
    members: ['u_owner_b'], roles: { u_owner_b: 'owner' },
  });
  db.seed('users', 'u_owner_a', { accountStatus: 'active', email: 'owner-a@example.test' });
  db.seed('users', 'u_accountant_a', { accountStatus: 'active', email: 'accountant-a@example.test' });
  db.seed('users', 'u_owner_b', { accountStatus: 'active', email: 'owner-b@example.test' });
  return db;
}

describe('phase 5 live-drift snapshot: pure hash and compare', () => {
  test('canonical JSON is key-order independent and sections hash separately', () => {
    assert.equal(canonicalJson({ b: 1, a: [{ y: 2, x: 1 }] }), canonicalJson({ a: [{ x: 1, y: 2 }], b: 1 }));
    const one = buildDbPolicySnapshot(baseDump());
    const two = buildDbPolicySnapshot({
      ...baseDump(),
      policies: [{ cmd: 'SELECT', policyname: 'invoices_select', tablename: 'invoices', schemaname: 'public' }],
    });
    assert.equal(one.hash, two.hash);
    assert.ok(isDbPolicySnapshot(one));
    assert.equal(compareDbPolicySnapshots(one, two).equal, true);
  });

  test('a seeded difference names the section and a missing snapshot is a difference', () => {
    const expected = buildDbPolicySnapshot(baseDump());
    const changed = baseDump();
    changed.rls = [{ table_name: 'invoices', rls_enabled: false, rls_forced: false }];
    const actual = buildDbPolicySnapshot(changed);
    const diff = compareDbPolicySnapshots(expected, actual);
    assert.equal(diff.equal, false);
    assert.equal(diff.missingSnapshot, false);
    assert.deepEqual(diff.differences.map(entry => entry.section), ['rls']);
    assert.equal(diff.differences[0].actualCount, 1);
    const missing = compareDbPolicySnapshots(null, actual);
    assert.equal(missing.equal, false);
    assert.equal(missing.missingSnapshot, true);
  });
});

describe('phase 5 live-drift job: read-only compare and owner alert', () => {
  test('dumpDbPolicy reads the four catalog sections without any write SQL', async () => {
    const queries: string[] = [];
    const dump = await dumpDbPolicy({
      async query(sql: string) {
        queries.push(sql);
        return { rows: [{ sql }] };
      },
    });
    assert.equal(queries.length, 4);
    assert.equal(queries.some(sql => /\b(insert|update|delete|alter|drop|create|grant|revoke)\b/i.test(sql)), false);
    for (const query of Object.values(DB_POLICY_QUERIES)) {
      assert.equal(/\b(insert|update|delete|alter|drop|create|grant|revoke)\b/i.test(query), false);
    }
    assert.equal(dump.policies.length, 1);
    assert.equal(dump.securityDefiner.length, 1);
  });

  test('equal policies write an audit row and open no alert', async () => {
    const db = seedDb();
    const dump = baseDump();
    const expected = buildDbPolicySnapshot(dump);
    const result = await reportDbPolicyComparison({
      db: db.asFirestore(),
      queryable: fakeQueryable(dump),
      workspaceId: 'ws_a',
      expected,
      now: NOW,
    });
    assert.equal(result.equal, true);
    assert.equal(result.expectedHash, expected.hash);
    assert.equal(result.actualHash, expected.hash);
    assert.deepEqual(result.alertedOwners, []);
    assert.equal(db.added.filter(entry => entry.collection === 'notifications').length, 0);
    const audits = db.added.filter(entry => entry.collection === 'auditLogs');
    assert.equal(audits.length, 1);
    assert.equal(audits[0].data.action, 'DB_POLICY_COMPARED');
    assert.equal(audits[0].data.workspaceId, 'ws_a');
    assert.equal((audits[0].data.details as Record<string, unknown>).equal, true);
  });

  test('a difference alerts only the owners of the workspace it reports to, never another workspace', async () => {
    const db = seedDb();
    const dump = baseDump();
    const expected = buildDbPolicySnapshot(dump);
    const changed = baseDump();
    changed.policies = [{ schemaname: 'public', tablename: 'invoices', policyname: 'invoices_all', cmd: 'ALL' }];
    changed.grants = [...changed.grants, { table_schema: 'public', table_name: 'bills', grantee: 'anon', privilege_type: 'SELECT' }];
    const result = await reportDbPolicyComparison({
      db: db.asFirestore(),
      queryable: fakeQueryable(changed),
      workspaceId: 'ws_a',
      expected,
      now: NOW,
    });
    assert.equal(result.equal, false);
    assert.equal(result.missingSnapshot, false);
    assert.deepEqual(result.alertedOwners, ['u_owner_a']);
    assert.deepEqual(result.differences.map(entry => entry.section).sort(), ['grants', 'policies']);
    const alerts = db.added.filter(entry => entry.collection === 'notifications').map(entry => entry.data);
    assert.equal(alerts.length, 1, 'only the owner of ws_a is alerted; no cross-workspace alert');
    assert.equal(alerts[0].workspaceId, 'ws_a');
    assert.equal(alerts[0].uid, 'u_owner_a');
    assert.equal(alerts[0].kind, 'security.db_policy_drift');
    assert.equal(alerts[0].action, 'platform.db_policy.compare');
    assert.equal(alerts[0].read, false);

    const again = await reportDbPolicyComparison({
      db: db.asFirestore(),
      queryable: fakeQueryable(changed),
      workspaceId: 'ws_a',
      expected: null,
      now: NOW + 1,
    });
    assert.equal(again.missingSnapshot, true);
    assert.deepEqual(again.alertedOwners, ['u_owner_a']);
    const allAlerts = db.added.filter(entry => entry.collection === 'notifications').map(entry => entry.data);
    assert.equal(allAlerts.every(alert => alert.workspaceId === 'ws_a' && alert.uid === 'u_owner_a'), true);
  });

  test('the report workspace must exist and a missing snapshot file reads as null', async () => {
    const db = seedDb();
    await assert.rejects(
      reportDbPolicyComparison({
        db: db.asFirestore(), queryable: fakeQueryable(baseDump()), workspaceId: 'ws_missing',
        expected: buildDbPolicySnapshot(baseDump()), now: NOW,
      }),
      (error: unknown) => (error as { code?: string }).code === 'WORKSPACE_NOT_FOUND',
    );
    assert.equal(readDbPolicySnapshot('/tmp/lf-db-policy-does-not-exist.json'), null);
  });
});
