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
import { recordAuthEvent, recordTwoStepCheck } from '../server/services/authAuditService';

const url = process.env.LF_TEST_DATABASE_URL;
const suffix = randomBytes(6).toString('hex');
const workspaceId = `ws_sec12tw_${suffix}`;
const ownerUid = `u_sec12_owner_${suffix}`;
const uid = `u_sec12_acct_${suffix}`;
const secondWs = `ws_sec12tw2_${suffix}`;
const secondOwner = `u_sec12_owner2_${suffix}`;

describe('SEC-12 two-step removed alert', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  before(async () => {
    db = new Firestore({ connectionString: url, max: 4 });
    await db.collection('workspaces').doc(workspaceId).set({ currency: 'USD',
      id: workspaceId, name: 'SEC-12 test', uid: ownerUid, members: [ownerUid, uid], roles: { [uid]: 'accountant' },
    });
    // the same person is also in a second workspace, with its own owner, which requires two-step
    await db.collection('workspaces').doc(secondWs).set({ currency: 'USD',
      id: secondWs, name: 'SEC-12 second', uid: secondOwner, members: [secondOwner, uid], roles: { [uid]: 'bookkeeper' }, requireTwoStep: true,
    });
  });
  after(async () => {
    if (!db) return;
    for (const ws of [workspaceId, secondWs]) {
      for (const doc of (await db.collection('notifications').where('workspaceId', '==', ws).get()).docs) await doc.ref.delete();
      for (const doc of (await db.collection('auditLogs').where('workspaceId', '==', ws).get()).docs) await doc.ref.delete();
    }
    await db.collection('workspaces').doc(secondWs).delete();
    for (const doc of (await db.collection('loginAudits').where('uid', '==', uid).get()).docs) await doc.ref.delete();
    for (const doc of (await db.collection('auditLogs').where('workspaceId', '==', workspaceId).get()).docs) await doc.ref.delete();
    await db.collection('workspaces').doc(workspaceId).delete();
    await db.terminate();
  });

  const signIn = (at: string, authenticator: boolean | undefined, metadata?: Record<string, string | number | boolean>) =>
    recordAuthEvent({ uid, email: 'acct@example.com', event: 'login', workspaceId, ip: '203.0.113.10', timestamp: at, authenticator, metadata }, db);
  const removed = async (ws: string = workspaceId) => (await db.collection('notifications').where('workspaceId', '==', ws).get()).docs
    .map(d => d.data()).filter(n => n.kind === 'security.two_step_removed');

  test('code at one sign-in, none at the next: the person and the owner are told once, and it is audited', async () => {
    await signIn('2026-11-01T09:00:00.000Z', false);
    assert.equal((await removed()).length, 0, 'never having had a code is not an event');

    await signIn('2026-11-02T09:00:00.000Z', true);
    assert.equal((await removed()).length, 0);

    // the browser cannot fake the reading: its own metadata.twoStep is overwritten by the server's
    await signIn('2026-11-03T09:00:00.000Z', true, { twoStep: false });
    assert.equal((await removed()).length, 0);

    // logouts and token refreshes in between cannot push the last reading out of view (Codex #1157)
    for (let i = 0; i < 60; i++) {
      await recordAuthEvent({ uid, event: i % 2 ? 'logout' : 'token_refresh', ip: '203.0.113.10', timestamp: `2026-11-03T1${i % 10}:${String(i).padStart(2, '0')}:00.000Z` }, db);
    }
    await signIn('2026-11-04T09:00:00.000Z', false);
    const told = await removed();
    assert.deepEqual(told.map(n => n.uid).sort(), [ownerUid, uid].sort());
    // the code is the account's: the other workspace and its owner hear it too (Codex #1157)
    assert.deepEqual((await removed(secondWs)).map(n => n.uid).sort(), [secondOwner, uid].sort());
    assert.match(String(told[0].message), /^acct@example\.com had two-step login at the sign-in of 2026-11-03 09:00 UTC and has none now\./);
    for (const ws of [workspaceId, secondWs]) {
      const audits = (await db.collection('auditLogs').where('workspaceId', '==', ws).get()).docs.map(d => d.data());
      assert.equal(audits.filter(a => a.action === 'TWO_STEP_REMOVED').length, 1, ws);
    }

    await signIn('2026-11-05T09:00:00.000Z', false);
    assert.equal((await removed()).length, 2, 'still off at the next sign-in: no second alert');
  });

  test('a sign-in where the server could not read the code (unknown) never alerts, and the next sign-in compares with that unknown', async () => {
    await signIn('2026-11-06T09:00:00.000Z', true);
    await signIn('2026-11-07T09:00:00.000Z', undefined);
    await signIn('2026-11-08T09:00:00.000Z', false);
    assert.equal((await removed()).length, 2, 'unknown in between: the comparison is with an unknown, so no alert');
  });

  test('a workspace that requires two-step blocks the sign-in record, so the setup check reports the removal (Codex #1157)', async () => {
    await signIn('2026-11-09T09:00:00.000Z', true);
    const before = (await removed()).length;
    assert.equal(await recordTwoStepCheck(db, { uid, email: 'acct@example.com', ip: '198.51.100.7' }), true);
    assert.equal((await removed()).length, before + 2, 'the person and the owner are told');
    // asked again while setting up: nothing new, and no extra rows
    assert.equal(await recordTwoStepCheck(db, { uid, email: 'acct@example.com' }), false);
    // a new code set up afterwards does not hide it: the next sign-in compares with the check that saw none
    await signIn('2026-11-10T09:00:00.000Z', true);
    assert.equal((await removed()).length, before + 2);
  });

  test('a resumed session is a reading point too: a removed code alerts on resume', async () => {
    const before = (await removed()).length;
    await signIn('2027-01-01T09:00:00.000Z', true);
    assert.equal((await removed()).length, before);
    await recordAuthEvent({
      uid, email: 'acct@example.com', event: 'session_resumed', workspaceId, ip: '203.0.113.10',
      timestamp: '2027-01-01T10:00:00.000Z', authenticator: false,
    }, db);
    assert.equal((await removed()).length, before + 2, 'the person and the owner are told when a resumed session has no code');
    await recordAuthEvent({
      uid, email: 'acct@example.com', event: 'session_resumed', workspaceId, ip: '203.0.113.10',
      timestamp: '2027-01-01T11:00:00.000Z', authenticator: false,
    }, db);
    assert.equal((await removed()).length, before + 2, 'a later resume with the code still off does not alert twice');
  });

  test('a workspace open is a reading point too: a removed code alerts when a workspace opens', async () => {
    const before = (await removed()).length;
    await signIn('2027-01-02T09:00:00.000Z', true);
    assert.equal((await removed()).length, before);
    await recordAuthEvent({
      uid, email: 'acct@example.com', event: 'workspace_opened', workspaceId, ip: '203.0.113.10',
      timestamp: '2027-01-02T10:00:00.000Z', authenticator: false,
    }, db);
    assert.equal((await removed()).length, before + 2, 'the person and the owner are told when a workspace opens with no code');
    await recordAuthEvent({
      uid, email: 'acct@example.com', event: 'workspace_opened', workspaceId, ip: '203.0.113.10',
      timestamp: '2027-01-02T11:00:00.000Z', authenticator: false,
    }, db);
    assert.equal((await removed()).length, before + 2, 'a later workspace open with the code still off does not alert twice');
  });
});
