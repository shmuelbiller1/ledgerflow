/**
 * SEC-12: removing a two-step code happens between the browser and Supabase, so the server notices at the
 * next sign-in. Each sign-in records whether the account has a verified authenticator (read by the server,
 * never taken from the browser). When the previous sign-in had one and this one has none, the person and
 * the workspace's owner are told, once, and it is audited. Runs on the migrated test database.
 */
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Firestore } from '../server/db/pgFirestore';
import { recordAuthEvent } from '../server/services/authAuditService';

const url = process.env.LF_TEST_DATABASE_URL;
const suffix = randomBytes(6).toString('hex');
const workspaceId = `ws_sec12tw_${suffix}`;
const ownerUid = `u_sec12_owner_${suffix}`;
const uid = `u_sec12_acct_${suffix}`;

describe('SEC-12 two-step removed alert', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  before(async () => {
    db = new Firestore({ connectionString: url, max: 4 });
    await db.collection('workspaces').doc(workspaceId).set({
      id: workspaceId, name: 'SEC-12 test', uid: ownerUid, members: [ownerUid, uid], roles: { [uid]: 'accountant' },
    });
  });
  after(async () => {
    if (!db) return;
    for (const doc of (await db.collection('notifications').where('workspaceId', '==', workspaceId).get()).docs) await doc.ref.delete();
    for (const doc of (await db.collection('loginAudits').where('uid', '==', uid).get()).docs) await doc.ref.delete();
    for (const doc of (await db.collection('auditLogs').where('workspaceId', '==', workspaceId).get()).docs) await doc.ref.delete();
    await db.collection('workspaces').doc(workspaceId).delete();
    await db.terminate();
  });

  const signIn = (at: string, authenticator: boolean | undefined, metadata?: Record<string, string | number | boolean>) =>
    recordAuthEvent({ uid, email: 'acct@example.com', event: 'login', workspaceId, ip: '203.0.113.10', timestamp: at, authenticator, metadata }, db);
  const removed = async () => (await db.collection('notifications').where('workspaceId', '==', workspaceId).get()).docs
    .map(d => d.data()).filter(n => n.kind === 'security.two_step_removed');

  test('code at one sign-in, none at the next: the person and the owner are told once, and it is audited', async () => {
    await signIn('2026-12-01T09:00:00.000Z', false);
    assert.equal((await removed()).length, 0, 'never having had a code is not an event');

    await signIn('2026-12-02T09:00:00.000Z', true);
    assert.equal((await removed()).length, 0);

    // the browser cannot fake the reading: its own metadata.twoStep is overwritten by the server's
    await signIn('2026-12-03T09:00:00.000Z', true, { twoStep: false });
    assert.equal((await removed()).length, 0);

    await signIn('2026-12-04T09:00:00.000Z', false);
    const told = await removed();
    assert.deepEqual(told.map(n => n.uid).sort(), [ownerUid, uid].sort());
    assert.match(String(told[0].message), /^acct@example\.com had two-step login at the sign-in of 2026-12-03 09:00 UTC and has none now\./);
    const audits = (await db.collection('auditLogs').where('workspaceId', '==', workspaceId).get()).docs.map(d => d.data());
    assert.equal(audits.filter(a => a.action === 'TWO_STEP_REMOVED').length, 1);

    await signIn('2026-12-05T09:00:00.000Z', false);
    assert.equal((await removed()).length, 2, 'still off at the next sign-in: no second alert');
  });

  test('a sign-in where the server could not read the code (unknown) never alerts, and the next sign-in compares with that unknown', async () => {
    await signIn('2026-12-06T09:00:00.000Z', true);
    await signIn('2026-12-07T09:00:00.000Z', undefined);
    await signIn('2026-12-08T09:00:00.000Z', false);
    assert.equal((await removed()).length, 2, 'unknown in between: the comparison is with an unknown, so no alert');
  });
});
