/**
 * Workspace restore (src/server/services/workspaceRestoreService.ts) against a real database.
 * Runs when LF_TEST_DATABASE_URL is set; skipped otherwise.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { Firestore } from '../server/db/pgFirestore';
import { PROTECTED_WORKSPACE_FIELDS, RestoreError, restoreWorkspaceBackup } from '../server/services/workspaceRestoreService';

test('CR6 cap overrides are protected workspace fields, so a restore can never raise a plan gate', () => {
  for (const field of ['maxStorageMb', 'maxFirmClients', 'extraFirmClients', 'extraEntities', 'maxMonthlyPaymentVolumeCents']) {
    assert.ok(PROTECTED_WORKSPACE_FIELDS.has(field), `${field} must not be restorable from a backup`);
  }
});

const url = process.env.LF_TEST_DATABASE_URL;
const suffix = crypto.randomBytes(4).toString('hex');
const ws = `ws_restore_${suffix}`;
const other = `ws_other_${suffix}`;

describe('Workspace restore', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;

  before(async () => {
    db = new Firestore({ connectionString: url, max: 4 });
    await db.collection('workspaces').doc(ws).set({ currency: 'USD', uid: 'owner-1', name: 'Mine', plan: 'starter', roles: { 'v-1': 'viewer' } });
    await db.collection('workspaces').doc(other).set({ currency: 'USD', uid: 'owner-2', name: 'Theirs' });
    await db.collection('customers').doc(`${ws}_old`).set({ workspaceId: ws, name: 'Old customer' });
    await db.collection('customers').doc(`${other}_c1`).set({ workspaceId: other, name: 'Their customer' });
  });

  after(async () => {
    for (const table of ['customers', 'invoices', 'transactions', 'chartAccounts', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id in ($1, $2) or id in ($1, $2)`, [ws, other]);
    }
    await db.terminate();
  });

  test('replaces the workspace records and keeps them in this workspace', async () => {
    const result = await restoreWorkspaceBackup(db, ws, {
      schemaVersion: 1,
      workspace: { id: ws, name: 'Restored name' },
      customers: [{ id: `${ws}_c1`, name: 'Acme', workspaceId: 'someone-else' }],
      accounts: [{ id: `${ws}_cash`, name: 'Cash', type: 'asset' }],
      transactions: [],
    });
    assert.deepEqual(result.counts, { customers: 1, chartAccounts: 1 });
    assert.equal((await db.collection('customers').doc(`${ws}_old`).get()).exists, false);
    const restored = (await db.collection('customers').doc(`${ws}_c1`).get()).data();
    assert.equal(restored?.workspaceId, ws);
    assert.equal((await db.collection('workspaces').doc(ws).get()).data()?.name, 'Restored name');
  });

  test('CR6: an unsigned backup cannot raise the cap override fields', async () => {
    await db.collection('workspaces').doc(ws).update({
      plan: 'free', maxStorageMb: 1, maxFirmClients: 2, extraFirmClients: 0, extraEntities: 0, maxMonthlyPaymentVolumeCents: 500_000,
    });
    try {
      await restoreWorkspaceBackup(db, ws, {
        workspace: {
          id: ws, name: 'Restored name',
          maxStorageMb: 999_999, maxFirmClients: 9_999, extraFirmClients: 9_999,
          extraEntities: 9_999, maxMonthlyPaymentVolumeCents: 999_999_999,
        },
        customers: [{ id: `${ws}_c1`, name: 'Acme' }],
      });
      const data = (await db.collection('workspaces').doc(ws).get()).data()!;
      assert.equal(data.maxStorageMb, 1);
      assert.equal(data.maxFirmClients, 2);
      assert.equal(data.extraFirmClients, 0);
      assert.equal(data.extraEntities, 0);
      assert.equal(data.maxMonthlyPaymentVolumeCents, 500_000);
    } finally {
      await db.collection('workspaces').doc(ws).update({
        maxStorageMb: 0, maxFirmClients: 0, extraFirmClients: 0, extraEntities: 0, maxMonthlyPaymentVolumeCents: 0,
      });
    }
  });

  test('A8N-05 (#778): an accepted restore writes one WORKSPACE_RESTORED audit line with who, counts, checksum and signature', async () => {
    const before = await db.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id = $1`, [ws]);
    await restoreWorkspaceBackup(db, ws, {
      workspace: { id: ws, name: 'Restored name' },
      customers: [{ id: `${ws}_c1`, name: 'Acme' }],
    }, { uid: 'owner-1', email: 'owner@example.test' });
    const { rows } = await db.pool.query(
      `select data from public."auditLogs" where workspace_id = $1 and data->>'action' = 'WORKSPACE_RESTORED' order by created_at desc limit 1`, [ws]);
    assert.equal(rows.length, 1);
    const entry = rows[0].data;
    assert.equal(entry.uid, 'owner-1');
    assert.deepEqual(entry.details.counts, { customers: 1 });
    assert.equal(entry.details.signed, false);
    assert.equal(entry.details.checksum, '');
    const after = await db.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id = $1`, [ws]);
    assert.equal(after.rows[0].n, before.rows[0].n + 1, 'exactly one line per restore');
  });

  test('A8N-03 (#776): a file the browser built when the server export failed is refused, and deletes nothing', async () => {
    await assert.rejects(restoreWorkspaceBackup(db, ws, {
      workspace: { id: ws, name: 'Partial' },
      customers: [],
      metadata: { serverAuthoritative: false },
    }), (err: unknown) => err instanceof RestoreError && err.status === 400 && /saved by the browser/.test(err.message));
    assert.equal((await db.collection('customers').doc(`${ws}_c1`).get()).exists, true, 'nothing was deleted');
    assert.equal((await db.collection('workspaces').doc(ws).get()).data()?.name, 'Restored name');
  });

  test('A8N-02 (#777): with a month closed, an unsigned backup is refused even when it adds an entry to the closed month', async () => {
    await db.collection('workspaces').doc(ws).update({ lockDate: '2026-05-31' });
    try {
      await assert.rejects(restoreWorkspaceBackup(db, ws, {
        workspace: { id: ws, name: 'Forged', lockDate: '2026-05-31' },
        transactions: [{ id: `${ws}_may`, date: '2026-05-28', status: 'completed', description: 'new expense in a closed month',
          lines: [{ accountId: 'exp', amountCents: 500000 }, { accountId: 'cash', amountCents: -500000 }] }],
      }), (err: unknown) => err instanceof RestoreError && err.status === 409 && /only a backup exported by LedgerFlow/.test(err.message));
      assert.equal((await db.collection('transactions').doc(`${ws}_may`).get()).exists, false);
    } finally {
      await db.collection('workspaces').doc(ws).update({ lockDate: '' });
    }
  });

  test('OPEN-442: a balanced legacy backup marker is restored as an ordinary visible ledger row', async () => {
    await restoreWorkspaceBackup(db, ws, {
      customers: [{ id: `${ws}_c1`, name: 'Acme' }],
      transactions: [{
        id: `${ws}_balanced_legacy_ghost`, date: '2026-03-01', status: 'completed', totalAmountCents: 1000,
        metadata: { isGhost: 'true', note: 'legacy marker' },
        lines: [{ accountId: 'a', amountCents: 1000 }, { accountId: 'b', amountCents: -1000 }],
      }],
    });
    const restored = (await db.collection('transactions').doc(`${ws}_balanced_legacy_ghost`).get()).data()!;
    assert.equal((restored.metadata as Record<string, unknown>).isGhost, undefined, 'malformed marker is not coerced to true');
    assert.equal((restored.metadata as Record<string, unknown>).note, 'legacy marker');
  });

  test('OPEN-442: refuses malformed unbalanced ghost markers before deleting or writing records', async () => {
    await assert.rejects(restoreWorkspaceBackup(db, ws, {
      workspace: { id: ws, name: 'Must not replace' },
      customers: [{ id: `${ws}_ghost_customer`, name: 'Must not be written' }],
      transactions: [{
        id: `${ws}_malformed_ghost`, date: '2026-03-01', status: 'completed', totalAmountCents: 10000,
        metadata: { isGhost: 'true' },
        lines: [{ accountId: 'a', amountCents: 10000 }, { accountId: 'b', amountCents: -9000 }],
      }],
    }), (err: unknown) => err instanceof RestoreError && err.status === 400 && /not a valid ledger entry/.test(err.message));
    assert.equal((await db.collection('customers').doc(`${ws}_ghost_customer`).get()).exists, false);
    assert.equal((await db.collection('transactions').doc(`${ws}_malformed_ghost`).get()).exists, false);
    assert.equal((await db.collection('workspaces').doc(ws).get()).data()?.name, 'Restored name');
  });

  test('AUD-02: refuses an unbalanced ledger entry in the backup, and changes nothing', async () => {
    await assert.rejects(restoreWorkspaceBackup(db, ws, {
      workspace: { id: ws, name: 'Broken' },
      customers: [{ id: `${ws}_c9`, name: 'Would be added' }],
      transactions: [{ id: `${ws}_bad`, date: '2026-03-01', status: 'completed', lines: [{ accountId: 'a', amountCents: 10000 }, { accountId: 'b', amountCents: -9000 }] }],
    }), (err: unknown) => err instanceof RestoreError && err.status === 400 && /not a valid ledger entry/.test(err.message));
    assert.equal((await db.collection('transactions').doc(`${ws}_bad`).get()).exists, false);
    assert.equal((await db.collection('customers').doc(`${ws}_c9`).get()).exists, false);
    assert.equal((await db.collection('customers').doc(`${ws}_c1`).get()).exists, true, 'the previous restore is untouched');
    assert.equal((await db.collection('workspaces').doc(ws).get()).data()?.name, 'Restored name');
  });

  test('refuses a record id that belongs to another workspace, and changes nothing', async () => {
    await assert.rejects(restoreWorkspaceBackup(db, ws, {
      workspace: { id: ws, name: 'Hijack' },
      customers: [{ id: `${ws}_c2`, name: 'Fine' }, { id: `${other}_c1`, name: 'Taken over' }],
    }), (err: unknown) => err instanceof RestoreError && err.status === 409);
    assert.equal((await db.collection('customers').doc(`${other}_c1`).get()).data()?.name, 'Their customer');
    assert.equal((await db.collection('customers').doc(`${other}_c1`).get()).data()?.workspaceId, other);
    assert.equal((await db.collection('customers').doc(`${ws}_c1`).get()).exists, true);
    assert.equal((await db.collection('customers').doc(`${ws}_c2`).get()).exists, false);
    assert.equal((await db.collection('workspaces').doc(ws).get()).data()?.name, 'Restored name');
  });

  test('never restores ownership, roles, billing, entitlement grants, credits or overrides (#1335 C4)', async () => {
    await restoreWorkspaceBackup(db, ws, {
      workspace: {
        id: ws, uid: 'attacker', name: 'Renamed', plan: 'enterprise', bypassBilling: true,
        computeCreditBalance: 999999, roles: { attacker: 'owner' }, members: ['attacker'],
        planBeforeGrant: 'free', bypassBillingGrantId: 'grant_injected', bypassBillingUntil: null,
        legacyBypassBilling: true, aiCreditsGranted: 999999, aiUnlimited: true,
        aiCreditsPlanOverride: 'enterprise', maxSeats: 999, maxEntities: 999,
        subscriptionPlan: 'enterprise', subscriptionStatus: 'active', planEndsAt: '2099-01-01T00:00:00.000Z',
      },
      // The grant ledger is not a restorable collection: an injected record must not appear.
      platformGrants: [{ id: 'grant_injected', uid: 'owner-1', kind: 'complimentary', level: 'full', scope: 'all_owned_workspaces', status: 'active', reason: 'injected' }],
    });
    const data = (await db.collection('workspaces').doc(ws).get()).data();
    assert.equal(data?.name, 'Renamed');
    assert.equal(data?.uid, 'owner-1');
    assert.equal(data?.plan, 'starter');
    assert.equal(data?.bypassBilling, undefined);
    assert.equal(data?.computeCreditBalance, undefined);
    assert.deepEqual(data?.roles, { 'v-1': 'viewer' });
    assert.equal(data?.members, undefined);
    for (const field of ['planBeforeGrant', 'bypassBillingGrantId', 'bypassBillingUntil', 'legacyBypassBilling',
      'aiCreditsGranted', 'aiUnlimited', 'aiCreditsPlanOverride', 'maxSeats', 'maxEntities',
      'subscriptionPlan', 'subscriptionStatus', 'planEndsAt']) {
      assert.equal(data?.[field], undefined, `restore must not set protected entitlement/billing field ${field}`);
    }
    assert.equal((await db.collection('platformGrants').doc('grant_injected').get()).exists, false, 'no grant row is created by a restore');
  });

  test('AUD-02: a document whose fields have the wrong type refuses the backup; a valid one keeps fields no schema knows', async () => {
    await assert.rejects(restoreWorkspaceBackup(db, ws, {
      invoices: [{ id: `${ws}_bad`, status: 'sent', amountCents: '100' }],
    }), (err: unknown) => err instanceof RestoreError && err.status === 400 && /invoices\/.*_bad is not a valid invoice \(amountCents/.test(err.message));
    assert.equal((await db.collection('invoices').doc(`${ws}_bad`).get()).exists, false);
    await restoreWorkspaceBackup(db, ws, {
      invoices: [{ id: `${ws}_good`, status: 'unpaid-legacy', amountCents: 100, someLaterField: 'kept' }],
    });
    const good = (await db.collection('invoices').doc(`${ws}_good`).get()).data();
    assert.equal(good?.someLaterField, 'kept');
    assert.equal(good?.status, 'unpaid-legacy');
  });

  test('rejects malformed backups', async () => {
    for (const bad of [null, 'text', { workspace: { id: other } }, { schemaVersion: 2 },
      { customers: 'not-a-list' }, { customers: [42] }, { customers: [{ id: 'a/b' }] }]) {
      await assert.rejects(restoreWorkspaceBackup(db, ws, bad), (err: unknown) => err instanceof RestoreError && err.status === 400);
    }
  });

  test('AUD-07: refuses a backup older than the current closed period without changing records', async () => {
    // Seed this test's own preconditions; do not rely on earlier tests' restore state.
    await db.collection('workspaces').doc(ws).set({ name: 'Restored name', lockDate: '2026-09-30' }, { merge: true });
    await db.collection('customers').doc(`${ws}_c1`).set({ workspaceId: ws, name: 'Existing customer for AUD-07' });
    const existing = await db.collection('customers').doc(`${ws}_c1`).get();
    assert.equal(existing.exists, true, 'precondition: this test seeded the current customer');

    // A backup without a close date is older than the current closed books.
    await assert.rejects(restoreWorkspaceBackup(db, ws, {
      workspace: { id: ws, name: 'Must not replace closed books' },
      customers: [{ id: `${ws}_replacement`, name: 'Must not be written' }],
    }), (err: unknown) => err instanceof RestoreError && err.status === 409 && /Books are closed through 2026-09-30/.test(err.message));

    // A dated backup is also refused when it predates the current lock date.
    await assert.rejects(restoreWorkspaceBackup(db, ws, {
      workspace: { id: ws, name: 'Also must not replace closed books', lockDate: '2026-08-31' },
      customers: [{ id: `${ws}_replacement`, name: 'Must not be written' }],
    }), (err: unknown) => err instanceof RestoreError && err.status === 409 && /can't replace the months closed since/.test(err.message));

    assert.equal((await db.collection('customers').doc(`${ws}_c1`).get()).exists, true,
      'refused restore preserves the existing customer');
    assert.equal((await db.collection('customers').doc(`${ws}_replacement`).get()).exists, false,
      'refused restore writes no replacement customer');
    assert.equal((await db.collection('workspaces').doc(ws).get()).data()?.name, 'Restored name',
      'refused restore preserves workspace settings');
    await db.collection('workspaces').doc(ws).set({ lockDate: null }, { merge: true });
  });
});

test('the restore endpoint is owner-only', async () => {
  const { serverSource } = await import('./helpers/serverSource');
  const server = serverSource();
  assert.match(server, /app\.post\("\/api\/v1\/workspaces\/:workspaceId\/restore", apiAuthenticate, requireWorkspaceRole\(\['owner'\]\)/);
});
