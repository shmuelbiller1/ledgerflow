/**
 * Pin: the login audit keeps a real sign-in, a resumed session and a workspace open apart
 * (commits d810c5715 and fb3665d09; follow-up of the Appwalk complaint of "23 USER_LOGIN rows in
 * 68 minutes" from workspace opens counted as sign-ins). Opening a workspace must write only
 * WORKSPACE_OPENED, never USER_LOGIN. Runs on the migrated test database.
 */
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Firestore } from '../server/db/pgFirestore';
import { recordAuthEvent } from '../server/services/authAuditService';

const url = process.env.LF_TEST_DATABASE_URL;
const suffix = randomBytes(6).toString('hex');
const uid = `u_login_pin_${suffix}`;
const ip = '203.0.113.10';
const wsLogin = `ws_login_pin_signin_${suffix}`;
const wsResume = `ws_login_pin_resume_${suffix}`;
const wsOpened = `ws_login_pin_opened_${suffix}`;
const workspaces = [wsLogin, wsResume, wsOpened];

let lastStampMs = 0;
const nextTimestamp = () => {
  lastStampMs = Math.max(lastStampMs + 1, Date.now() + 1);
  return new Date(lastStampMs).toISOString();
};

describe('login audit split pin', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;

  before(async () => {
    db = new Firestore({ connectionString: url, max: 4 });
    for (const [id, name] of [[wsLogin, 'Login pin sign-in'], [wsResume, 'Login pin resume'], [wsOpened, 'Login pin open']]) {
      await db.collection('workspaces').doc(id).set({ id, currency: 'USD', name, uid, members: [uid] });
    }
  });

  after(async () => {
    if (!db) return;
    for (const ws of workspaces) {
      for (const doc of (await db.collection('auditLogs').where('workspaceId', '==', ws).get()).docs) await doc.ref.delete();
      await db.collection('workspaces').doc(ws).delete();
    }
    for (const doc of (await db.collection('loginAudits').where('uid', '==', uid).get()).docs) await doc.ref.delete();
    await db.terminate();
  });

  const storedLoginRows = async (workspaceId: string) =>
    (await db.collection('loginAudits').where('uid', '==', uid).get()).docs.map(d => d.data()).filter(r => r.workspaceId === workspaceId);
  const storedAuditRows = async (workspaceId: string) =>
    (await db.collection('auditLogs').where('workspaceId', '==', workspaceId).get()).docs.map(d => d.data());

  const cases = [
    { event: 'login', action: 'USER_LOGIN', description: 'User authenticated and entered workspace session', workspaceId: wsLogin },
    { event: 'session_resumed', action: 'SESSION_RESUMED', description: 'User resumed an existing session', workspaceId: wsResume },
    { event: 'workspace_opened', action: 'WORKSPACE_OPENED', description: 'User opened a workspace', workspaceId: wsOpened },
  ] as const;

  for (const c of cases) {
    test(`${c.event} stores event ${c.event} and workspace action ${c.action} for its workspace`, async () => {
      const loginAuditId = await recordAuthEvent({
        uid, email: 'member@example.test', event: c.event, workspaceId: c.workspaceId, ip, userAgent: 'TestAgent/1.0', timestamp: nextTimestamp(),
      }, db);
      assert.ok(loginAuditId, 'recordAuthEvent returns the loginAudits row id');

      const loginRows = await storedLoginRows(c.workspaceId);
      assert.equal(loginRows.length, 1, 'one loginAudits row for this workspace');
      assert.equal(loginRows[0].id, loginAuditId);
      assert.equal(loginRows[0].event, c.event);
      assert.equal(loginRows[0].uid, uid);
      assert.equal(loginRows[0].workspaceId, c.workspaceId);

      const auditRows = await storedAuditRows(c.workspaceId);
      assert.equal(auditRows.length, 1, 'one workspace auditLogs row for this event');
      const row = auditRows[0];
      assert.equal(row.action, c.action);
      assert.equal(row.workspaceId, c.workspaceId);
      assert.equal(row.uid, uid);
      assert.equal(row.entityType, 'auth');
      assert.equal(row.entityId, uid);
      assert.equal(row.details.description, c.description);
      assert.equal(row.details.loginAuditId, loginAuditId);
      assert.equal(row.details.ip, ip);

      if (c.event === 'workspace_opened') {
        assert.equal(auditRows.filter(r => r.action === 'USER_LOGIN').length, 0, 'opening a workspace never writes USER_LOGIN');
        assert.equal(loginRows.filter(r => r.event === 'login').length, 0, 'opening a workspace never writes a login event');
      }
    });
  }

  test('only the real sign-in workspace has a USER_LOGIN row', async () => {
    assert.deepEqual((await storedAuditRows(wsLogin)).map(r => r.action), ['USER_LOGIN']);
    assert.deepEqual((await storedAuditRows(wsResume)).map(r => r.action), ['SESSION_RESUMED']);
    assert.deepEqual((await storedAuditRows(wsOpened)).map(r => r.action), ['WORKSPACE_OPENED']);
    assert.deepEqual((await storedLoginRows(wsLogin)).map(r => r.event), ['login']);
    assert.deepEqual((await storedLoginRows(wsResume)).map(r => r.event), ['session_resumed']);
    assert.deepEqual((await storedLoginRows(wsOpened)).map(r => r.event), ['workspace_opened']);
  });
});
