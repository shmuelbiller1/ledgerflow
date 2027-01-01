/**
 * S-48 (#1025): after deleting an account, scanning the person's data stores for that email must
 * return ZERO rows of the raw email — support messages, error logs, sign-in history and audit logs
 * (the four the task names) plus the invites erasure hole that #1025 also closes.
 *
 * The deletion service pseudonymises the top-level email fields of the four audit/PII collections
 * (so a scan for the RAW email finds nothing) and removes the invites that carried the email or the
 * uid. This suite exercises the real deleteAccount over the live test database and asserts the scan.
 *
 * Skips cleanly when LF_TEST_DATABASE_URL is not configured (e.g. the sandbox unit run); the full
 * assertion runs in CI where the database is available.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getDb } from '../server/db/firestore';
import type { Firestore } from '../server/db/firestore';
import { deleteAccount } from '../server/services/accountDeletionService';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('S-48: account deletion leaves no email behind', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const aliceUid = crypto.randomUUID();
  const bobUid = crypto.randomUUID();
  const aliceEmail = `alice.${suffix}@example.test`;
  const soloWsId = `ws_s48_solo_${suffix}`;
  const sharedWsId = `ws_s48_shared_${suffix}`;
  let db: Firestore;

  before(async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    db = getDb();
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{}'::jsonb), ($3::uuid, $4, now(), '{}'::jsonb)`,
      [aliceUid, aliceEmail, bobUid, `bob.${suffix}@example.test`],
    );
    const now = new Date().toISOString();
    // Alice owns a solo workspace (scheduled for deletion) and is a co-owner of a shared one (she leaves).
    await db.collection('workspaces').doc(soloWsId).set({ currency: 'USD', id: soloWsId, name: 'Solo S48 Books', uid: aliceUid, members: [aliceUid], roles: { [aliceUid]: 'owner' }, createdAt: now });
    await db.collection('workspaces').doc(sharedWsId).set({ currency: 'USD', id: sharedWsId, name: 'Shared S48 Books', uid: aliceUid, members: [aliceUid, bobUid], roles: { [aliceUid]: 'owner', [bobUid]: 'owner' }, createdAt: now });
    await db.collection('users').doc(aliceUid).set({ uid: aliceUid, email: aliceEmail, role: 'client', createdAt: now });
    // PII that must not survive with the raw email
    await db.collection('loginAudits').doc(`login_${suffix}`).set({ id: `login_${suffix}`, uid: aliceUid, email: aliceEmail, event: 'login', timestamp: now });
    await db.collection('auditLogs').doc(`audit_${suffix}`).set({ id: `audit_${suffix}`, workspaceId: soloWsId, uid: aliceUid, email: aliceEmail, action: 'INVOICE_CREATED', entityType: 'invoice', entityId: 'inv1', timestamp: now, details: {} });
    await db.collection('supportMessages').doc(`msg_${suffix}`).set({ id: `msg_${suffix}`, workspaceId: soloWsId, ticketId: `t_${suffix}`, authorUid: aliceUid, authorRole: 'user', authorEmail: aliceEmail, body: 'help', createdAt: now });
    await db.collection('errorLogs').doc(`err_${suffix}`).set({ id: `err_${suffix}`, workspaceId: soloWsId, userId: aliceUid, userEmail: aliceEmail, userAgent: 'Mozilla/5.0 Alice laptop', message: 'boom', createdAt: now });
    // #1025: an invite addressed to Alice (email) and one she sent (invitedByUid)
    await db.collection('invites').doc(`inv_to_${suffix}`).set({ id: `inv_to_${suffix}`, workspaceId: sharedWsId, email: aliceEmail, role: 'viewer', expiresAt: '2099-01-01T00:00:00Z', token: `tok_to_${suffix}`, status: 'pending', createdAt: now });
    await db.collection('invites').doc(`inv_by_${suffix}`).set({ id: `inv_by_${suffix}`, workspaceId: sharedWsId, email: `carol.${suffix}@example.test`, role: 'bookkeeper', expiresAt: '2099-01-01T00:00:00Z', token: `tok_by_${suffix}`, invitedByUid: aliceUid, status: 'pending', createdAt: now });
  });

  after(async () => {
    if (db) {
      await db.collection('workspaces').doc(soloWsId).delete().catch(() => {});
      await db.collection('workspaces').doc(sharedWsId).delete().catch(() => {});
      await db.collection('users').doc(aliceUid).delete().catch(() => {});
      await db.collection('loginAudits').doc(`login_${suffix}`).delete().catch(() => {});
      await db.collection('supportMessages').doc(`msg_${suffix}`).delete().catch(() => {});
      await db.collection('errorLogs').doc(`err_${suffix}`).delete().catch(() => {});
      await db.collection('invites').doc(`inv_to_${suffix}`).delete().catch(() => {});
      await db.collection('invites').doc(`inv_by_${suffix}`).delete().catch(() => {});
      await db.pool.query(`delete from public."auditLogs" where workspace_id in ($1, $2)`, [soloWsId, sharedWsId]);
      await db.pool.query(`delete from auth.users where id = any($1::uuid[])`, [[aliceUid, bobUid]]);
      await db.pool.query(`delete from public.users where id = any($1::text[])`, [[aliceUid, bobUid]]);
    }
  });

  it('deletes the account and leaves zero raw-email rows in the named stores, and scrubs invites', async () => {
    const result = await deleteAccount(db, { uid: aliceUid, email: aliceEmail }, async () => {});
    assert.equal(result.scheduledForDeletion.includes(soloWsId), true);
    assert.equal(result.left.includes(sharedWsId), true);

    // The four named collections: a scan for the RAW email returns nothing.
    const login = await db.collection('loginAudits').where('email', '==', aliceEmail).get();
    assert.equal(login.docs.length, 0, 'loginAudits still held the raw email');

    const audit = await db.collection('auditLogs').where('email', '==', aliceEmail).get();
    assert.equal(audit.docs.length, 0, 'auditLogs still held the raw email');

    const msg = await db.collection('supportMessages').where('authorEmail', '==', aliceEmail).get();
    assert.equal(msg.docs.length, 0, 'supportMessages still held the raw email');

    const err = await db.collection('errorLogs').where('userEmail', '==', aliceEmail).get();
    assert.equal(err.docs.length, 0, 'errorLogs still held the raw email');

    // #1025: invites ADDRESSED TO the erased email are removed; invites they SENT stay for
    // erasure/audit history, but their inviter uid is cleared. Acceptance refuses an explicit null
    // inviter, so the retained row is not a usable path into the living workspace.
    const invTo = await db.collection('invites').where('email', '==', aliceEmail).get();
    assert.equal(invTo.docs.length, 0, 'an invite addressed to the erased email remained');

    const invBy = await db.collection('invites').where('invitedByUid', '==', aliceUid).get();
    assert.equal(invBy.docs.length, 0, 'a sent invite still named the erased uid as inviter');
    const kept = await db.collection('invites').doc(`inv_by_${suffix}`).get();
    assert.equal(kept.exists, true, 'a sent invite was deleted (it should be retained for erasure history)');
    assert.equal(kept.data()?.invitedByUid ?? null, null, 'the sent invite still named the erased person as inviter');
    assert.equal(kept.data()?.email, `carol.${suffix}@example.test`, 'the other member/invitee on a sent invite was altered');

    // A co-owner's own data is untouched by the deletion.
    const shared = await db.collection('workspaces').doc(sharedWsId).get();
    assert.equal((shared.data()?.members as string[]).includes(bobUid), true);
  });
});
