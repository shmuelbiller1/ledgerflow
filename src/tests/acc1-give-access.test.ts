/**
 * ACC-1: the owner's "Give access" — one email, one level, every workspace that person owns changes, each with
 * an audit line; making them a platform admin is a separate tick.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { Firestore } from '../server/db/pgFirestore';
import { GiveAccessSchema, workspaceFieldsFor } from '../server/routes/giveAccessRoutes';

const url = process.env.LF_TEST_DATABASE_URL;

test('each level sets the fields the server already reads (bypassBilling, plan)', () => {
  assert.deepEqual(workspaceFieldsFor('full'), { bypassBilling: true, plan: 'enterprise' });
  assert.equal(workspaceFieldsFor('tester').bypassBilling, true);
  assert.deepEqual(workspaceFieldsFor('pro'), { bypassBilling: false, plan: 'pro' });
  assert.deepEqual(workspaceFieldsFor('none'), { bypassBilling: false, plan: 'free' });
  assert.equal(GiveAccessSchema.parse({ email: ' Dana@Example.com ', level: 'growth' }).email, 'dana@example.com');
  assert.throws(() => GiveAccessSchema.parse({ email: 'not-an-email', level: 'full' }));
  assert.throws(() => GiveAccessSchema.parse({ email: 'a@b.co', level: 'gold' }));
  assert.equal(GiveAccessSchema.parse({ email: 'admin@example.com', makeAdmin: true }).makeAdmin, true,
    'an admin-only grant is valid without a commercial access level');
  assert.equal(GiveAccessSchema.parse({ email: 'admin@example.com', removeAdmin: true }).removeAdmin, true,
    'an admin-only revocation is valid without a commercial access level');
  assert.throws(() => GiveAccessSchema.parse({ email: 'admin@example.com' }),
    'a request with neither access nor an admin change is still refused');
});

describe('Give access (database)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const sfx = crypto.randomBytes(4).toString('hex');
  const target = { uid: `dana_${sfx}`, email: `dana_${sfx}@example.com` };
  const ws = [`ws_acc1a_${sfx}`, `ws_acc1b_${sfx}`, `ws_acc1other_${sfx}`, `ws_acc1coowner_${sfx}`];
  let db: Firestore;

  before(async () => {
    process.env.DATABASE_URL = url;
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('users').doc('admin-1').set({ uid: 'admin-1', email: 'admin@ledgerflow.test', role: 'admin' }, { merge: true });
    await db.collection('admins').doc('admin-1').set({ uid: 'admin-1', email: 'admin@ledgerflow.test', isAdmin: true }, { merge: true });
    await db.collection('workspaces').doc(ws[0]).set({ currency: 'USD', uid: target.uid, name: 'Dana One', plan: 'free', members: [target.uid] });
    await db.collection('workspaces').doc(ws[1]).set({ currency: 'USD', uid: target.uid, name: 'Dana Two', plan: 'growth', members: [target.uid], stripeSubscriptionId: 'sub_test' });
    await db.collection('workspaces').doc(ws[3]).set({ currency: 'USD', uid: 'founder-x', name: 'Co-owned', plan: 'free', members: ['founder-x', target.uid], roles: { [target.uid]: 'owner' } });
    await db.collection('workspaces').doc(ws[2]).set({ currency: 'USD', uid: 'someone-else', name: 'Not Dana', plan: 'free', members: ['someone-else', target.uid] });
  });

  after(async () => {
    for (const id of ws) await db.pool.query('delete from public."workspaces" where id = $1', [id]);
    await db.pool.query('delete from public."users" where id = $1', [target.uid]);
    await db.pool.query('delete from public."users" where id = $1', ['admin-1']);
    await db.pool.query('delete from public."admins" where id = $1', ['admin-1']);
    await db.pool.query('delete from public."idempotencyKeys" where id like $1', [`%${sfx}%`]);
    await db.terminate();
  });

  test('full access: the workspaces she created or co-owns are free with no limits; one she only belongs to is untouched; audited', async () => {
    const { giveAccess } = await import('../server/routes/giveAccessRoutes');
    const r = await giveAccess(db, { uid: 'admin-1', email: 'admin@ledgerflow.test' }, target, { level: 'full', makeAdmin: true });
    assert.deepEqual(r.workspaces.map(w => w.id).sort(), [ws[0], ws[1], ws[3]].sort());
    assert.equal(r.madeAdmin, true);
    assert.deepEqual(r.stillBilled, ['Dana Two'], 'a paid subscription is reported, not cancelled');
    for (const id of [ws[0], ws[1]]) {
      const d = (await db.collection('workspaces').doc(id).get()).data()!;
      assert.deepEqual([d.bypassBilling, d.plan], [true, 'enterprise']);
    }
    assert.equal((await db.collection('workspaces').doc(ws[2]).get()).data()?.bypassBilling, undefined);
    assert.equal((await db.collection('users').doc(target.uid).get()).data()?.role, 'admin');
    const audit = await db.pool.query(`select count(*)::int as n from public."auditLogs" where data->>'action' = 'ADMIN_ACCESS_GIVEN' and workspace_id = any($1)`, [[ws[0], ws[1]]]);
    assert.equal(audit.rows[0].n, 2);
  });

  test('taking it away: back to Free, free access off, with a replayable override and billing warning', async () => {
    const { giveAccess } = await import('../server/routes/giveAccessRoutes');
    const input = { level: 'none' as const, operationId: `op_none_${sfx}` };
    const first = await giveAccess(db, { uid: 'admin-1', email: 'admin@ledgerflow.test' }, target, input);
    assert.deepEqual(first.stillBilled, ['Dana Two'], 'the test subscription is reported, never cancelled');
    const retry = await giveAccess(db, { uid: 'admin-1', email: 'admin@ledgerflow.test' }, target, input);
    assert.deepEqual(retry, first, 'the compatibility adapter replays the committed plan override');
    const d = (await db.collection('workspaces').doc(ws[1]).get()).data()!;
    assert.deepEqual([d.bypassBilling, d.plan], [false, 'free']);
    assert.equal(d.stripeSubscriptionId, 'sub_test', 'paid facts remain untouched');
  });

  test('a retried operation id replays the recorded role outcome and never re-grants a revoked admin (review P1)', async () => {
    const { giveAccess } = await import('../server/routes/giveAccessRoutes');
    const rev = { uid: `rev_${sfx}`, email: `rev_${sfx}@example.com` };
    const opId = `op_role_${sfx}`.padEnd(12, '0');
    try {
      // 1. the original submission: make them a platform admin (a lost response follows)
      const first = await giveAccess(db, { uid: 'admin-1', email: 'admin@ledgerflow.test' }, rev, { makeAdmin: true, operationId: opId });
      assert.equal(first.madeAdmin, true);
      assert.equal((await db.collection('users').doc(rev.uid).get()).data()?.role, 'admin');
      // 2. another operator removes the role before the retry arrives (the co-admin from test 1)
      await giveAccess(db, { uid: target.uid, email: target.email }, rev, { removeAdmin: true });
      assert.notEqual((await db.collection('users').doc(rev.uid).get()).data()?.role, 'admin');
      // 3. the SAME request is retried with the SAME operation id: the grant replays, and the role
      //    mutation must NOT run again — the revocation stands.
      const retry = await giveAccess(db, { uid: 'admin-1', email: 'admin@ledgerflow.test' }, rev, { makeAdmin: true, operationId: opId });
      assert.equal(retry.madeAdmin, true, 'the recorded outcome is replayed to the caller');
      assert.notEqual((await db.collection('users').doc(rev.uid).get()).data()?.role, 'admin',
        'the retry must not reinstate an admin another operator removed');
      assert.equal((await db.collection('admins').doc(rev.uid).get()).data()?.isAdmin ?? false, false,
        'the directory index agrees: still not an admin');
    } finally {
      await db.collection('users').doc(rev.uid).delete();
      await db.collection('admins').doc(rev.uid).delete();
      await db.pool.query('delete from public."idempotencyKeys" where id = $1', [`system:GIVE_ACCESS_ROLE:${opId}`]);
    }
  });

  test('an admin-only revocation that fails reports the failure and leaves the role standing (review P1)', async () => {
    const { giveAccess } = await import('../server/routes/giveAccessRoutes');
    // At this point the directory holds exactly ONE administrator (dana, from test 1), so removing
    // her would leave none — the directory transaction refuses. Any directory failure takes this
    // same path: giveAccess must report adminError with removedAdmin false, never silence it, and
    // the person's role must be untouched.
    await db.collection('users').doc('admin-1').delete();
    await db.collection('admins').doc('admin-1').delete();
    const r = await giveAccess(db, { uid: 'admin-1', email: 'admin@ledgerflow.test' }, target, { removeAdmin: true });
    assert.equal(r.removedAdmin, false, 'nothing committed');
    assert.ok(r.adminError, 'the failure is surfaced to the route');
    assert.equal((await db.collection('users').doc(target.uid).get()).data()?.role, 'admin',
      'the person is still a platform admin');
  });
});
