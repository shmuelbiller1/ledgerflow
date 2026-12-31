/**
 * An emergency approval and its two log lines are saved together or not at all, on the real database: an approval that
 * stands without a line in the history would be access nobody can see was given.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import type { Firestore, Transaction } from '../server/db/firestore';
import { FLO_COLLECTIONS } from '../server/services/floQualityService';
import { approveEmergencyGrant, createEmergencyGrant } from '../server/services/floEmergencyAccess';

describe('emergency approval and its log', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex'), workspaceId = `ws_emergency_${tag}`;
  let db: Firestore;
  before(async () => {
    process.env.DATABASE_URL ||= process.env.LF_TEST_DATABASE_URL;
    db = new (await import('../server/db/pgFirestore')).Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL! });
    await db.collection('workspaces').doc(workspaceId).set({ id: workspaceId, uid: `owner_${tag}`, name: 'Fern Studio', currency: 'EUR', plan: 'free' });
    for (const uid of [`a_${tag}`, `b_${tag}`]) {
      await db.collection('admins').doc(uid).set({ uid, isAdmin: true });
      await db.collection('users').doc(uid).set({ uid, role: 'admin' });
    }
  });
  after(async () => {
    if (db) {
      const ids = [`a_${tag}`, `b_${tag}`];
      await db.pool.query(`delete from ${db.tableSource(FLO_COLLECTIONS.emergencyAccess)} where workspace_id = $1`, [workspaceId]).catch(() => {});
      await db.pool.query(`delete from ${db.tableSource('admins')} where id = any($1::text[])`, [ids]).catch(() => {});
      await db.pool.query(`delete from ${db.tableSource('users')} where id = any($1::text[])`, [ids]).catch(() => {});
      await db.pool.query(`delete from ${db.tableSource('workspaces')} where id = $1`, [workspaceId]).catch(() => {});
    }
    await db?.terminate();
  });

  for (const broken of [FLO_COLLECTIONS.accessLog, 'auditLogs']) {
    test(`when ${broken} cannot be written nothing is approved, and trying again approves and logs`, async () => {
      const pending = await createEmergencyGrant(db, {
        workspaceId, ticket: 'SUP-45', reason: 'bug_investigation', justification: 'The customer asked us to inspect this answer after a wrong total.',
        minutes: 15, actorUid: `a_${tag}`, actorEmail: 'a@example.test', aal: 'aal2', authenticatedAt: new Date().toISOString(),
      });
      const approval = { id: pending.id, approverUid: `b_${tag}`, approverEmail: 'b@example.test' };
      const status = async () => (await db.collection(FLO_COLLECTIONS.emergencyAccess).doc(pending.id).get()).data()?.status;
      const failing = new Proxy(db, { get(target, key) {
        const value = Reflect.get(target, key, target) as unknown;
        if (key === 'runTransaction') return (work: (tx: Transaction) => Promise<unknown>) => target.runTransaction(tx => {
          const set = tx.set.bind(tx);
          tx.set = ((ref: Parameters<typeof set>[0], ...rest: [Parameters<typeof set>[1]]) => {
            if (ref.collectionId === broken) throw new Error('log unavailable');
            return set(ref, ...rest);
          }) as typeof tx.set;
          return work(tx);
        });
        return typeof value === 'function' ? value.bind(target) as unknown : value;
      } });
      await assert.rejects(approveEmergencyGrant(failing, approval), /log unavailable/);
      assert.equal(await status(), 'pending_approval');

      assert.equal((await approveEmergencyGrant(db, approval)).status, 'active');
      await approveEmergencyGrant(db, approval);
      assert.equal(await status(), 'active');
      const { rows } = await db.pool.query<{ access: number; audit: number }>(`select
        (select count(*)::int from ${db.tableSource(FLO_COLLECTIONS.accessLog)} where data->>'grantId' = $1 and data->>'action' = 'approve_emergency') as access,
        (select count(*)::int from ${db.tableSource('auditLogs')} where data->>'entityId' = $1 and data->>'action' = 'flo.emergency_access_approved') as audit`, [pending.id]);
      assert.deepEqual(rows, [{ access: 1, audit: 1 }], 'one line in each history');
    });
  }

  test('the service itself refuses an approver whose directory grant was revoked', async () => {
    const pending = await createEmergencyGrant(db, {
      workspaceId, ticket: 'SUP-46', reason: 'bug_investigation', justification: 'The customer asked us to inspect this answer after a wrong total.',
      minutes: 15, actorUid: `a_${tag}`, actorEmail: 'a@example.test', aal: 'aal2', authenticatedAt: new Date().toISOString(),
    });
    const approverUid = `b_${tag}`;
    await db.collection('admins').doc(approverUid).update({ isAdmin: false });
    await db.collection('users').doc(approverUid).update({ role: 'client' });
    try {
      await assert.rejects(
        approveEmergencyGrant(db, { id: pending.id, approverUid, approverEmail: 'b@example.test' }),
        /rights were removed/,
      );
      assert.equal((await db.collection(FLO_COLLECTIONS.emergencyAccess).doc(pending.id).get()).data()?.status, 'pending_approval');
    } finally {
      await db.collection('admins').doc(approverUid).update({ isAdmin: true });
      await db.collection('users').doc(approverUid).update({ role: 'admin' });
    }
  });
});
