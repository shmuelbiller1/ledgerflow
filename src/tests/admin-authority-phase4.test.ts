import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from '../server/db/firestore';
import { MemoryDb } from './helpers/commandTestUtils';
import { setMailTransportForTests } from '../server/services/mailer';
import {
  openSupportSessionAction, listWorkspaceSupportSessions, readWorkspaceBooks,
  freezeWorkspaceAction, unfreezeWorkspaceAction, setWorkspaceSecurityAction,
  postLedgerCorrectionAction, requestOwnerRestoreAction, approveOwnerRestoreAction,
  suspendPersonAction, reactivatePersonAction, revokeTenantApiKeyAction,
  createTenantApiKeyRefused, unpostLedgerEntryRefused,
  type PlatformAdminActor,
} from '../areas/platform/server/admin/adminActions';
import { supportSessionId, supportSessionStatus, SUPPORT_SESSION_MAX_MS } from '../areas/platform/domain/admin/supportSession';
import { evaluateAction, type EvaluationFacts } from '../areas/platform/domain/authz/evaluate';
import { getDeclaredAction } from '../areas/platform/server/authz/declarations';
import { decide } from '../areas/platform/server/authz/decide';
import type { AuthzRequest } from '../areas/platform/domain/authz/types';

const NOW = 1_800_000_000_000;
const WS = 'ws_phase4_fictional';
const adminA: PlatformAdminActor = { uid: 'admin_a', email: 'admin-a@example.test', adminStepUpAt: NOW - 60_000 };
const adminB: PlatformAdminActor = { uid: 'admin_b', email: 'admin-b@example.test', adminStepUpAt: NOW - 60_000 };
const REASON = 'Investigate the reported posting problem';

function setup(): { db: MemoryDb; mail: Array<{ to: string; subject: string; text?: string }> } {
  const db = new MemoryDb();
  db.seed('admins/admin_a', { uid: 'admin_a', isAdmin: true });
  db.seed('admins/admin_b', { uid: 'admin_b', isAdmin: true });
  db.seed('users/admin_a', { uid: 'admin_a', email: adminA.email, role: 'admin' });
  db.seed('users/admin_b', { uid: 'admin_b', email: adminB.email, role: 'admin' });
  db.seed(`workspaces/${WS}`, {
    uid: 'owner_1', name: 'Fictional Books Ltd', members: ['owner_1'], roles: { owner_1: 'owner' },
    status: 'active', security: { requireTwoStep: true },
  });
  db.seed('users/owner_1', { uid: 'owner_1', email: 'owner-1@example.test', accountStatus: 'active' });
  db.seed(`transactions/tx_orig`, { id: 'tx_orig', workspaceId: WS, status: 'posted', totalAmountCents: 12500, lines: [] });
  const mail: Array<{ to: string; subject: string; text?: string }> = [];
  setMailTransportForTests(async message => {
    mail.push(message);
    return { delivered: true, provider: 'test' };
  });
  return { db, mail };
}

afterEach(() => setMailTransportForTests(null));

function fs(db: MemoryDb): Firestore {
  return db as unknown as Firestore;
}

describe('phase 4 platform admin actions', () => {
  test('no workspace read without an open support session', async () => {
    const { db } = setup();
    await assert.rejects(
      readWorkspaceBooks(fs(db), adminA, { workspaceId: WS, reason: REASON, now: NOW }, async () => ({ secret: true })),
      (error: Error & { code?: string }) => error.code === 'PRINCIPAL_NOT_ALLOWED',
    );
    const request: AuthzRequest = {
      action: 'platform.workspace.read_books',
      principal: {
        kind: 'platform_admin', id: 'admin_a', credentialId: 'admin:a', credentialIssuedAt: 0,
        assurance: { aal: 'aal2', stepUpAt: NOW - 1000 },
      },
      workspaceId: WS, facts: { reason: REASON },
    };
    const decision = await decide(request, { db: fs(db), now: NOW, record: false });
    assert.equal(decision.allow, false);
    if (!decision.allow) assert.equal(decision.code, 'PRINCIPAL_NOT_ALLOWED');
  });

  test('workspace read succeeds inside an open support session and refuses once it expires at two hours', async () => {
    const { db } = setup();
    const opened = await openSupportSessionAction(fs(db), adminA, { workspaceId: WS, reason: REASON, now: NOW });
    assert.equal(opened.status, 'open');
    assert.equal(opened.expiresAt, NOW + SUPPORT_SESSION_MAX_MS);
    assert.equal(SUPPORT_SESSION_MAX_MS, 2 * 60 * 60 * 1000);

    const listed = await listWorkspaceSupportSessions(fs(db), WS);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].adminUid, 'admin_a');
    assert.equal(listed[0].reason, REASON);
    assert.ok(Number(listed[0].expiresAt) <= NOW + SUPPORT_SESSION_MAX_MS);

    const data = await readWorkspaceBooks(fs(db), adminA, { workspaceId: WS, reason: REASON, now: NOW + 60_000 }, async () => ({ rows: 3 }));
    assert.deepEqual(data, { rows: 3 });

    const decisionAtExpiry = await decide({
      action: 'platform.workspace.read_books',
      principal: { kind: 'platform_admin', id: 'admin_a', credentialId: 'admin:a', credentialIssuedAt: 0, assurance: { aal: 'aal2', stepUpAt: NOW + SUPPORT_SESSION_MAX_MS - 1000 } },
      workspaceId: WS, facts: { reason: REASON },
    }, { db: fs(db), now: NOW + SUPPORT_SESSION_MAX_MS, record: false });
    assert.equal(decisionAtExpiry.allow, false);
    if (!decisionAtExpiry.allow) assert.equal(decisionAtExpiry.code, 'PRINCIPAL_NOT_ALLOWED');
    assert.equal(supportSessionStatus(db.read(`supportSessions/${supportSessionId('admin_a', WS)}`), NOW + SUPPORT_SESSION_MAX_MS), 'expired');
    await assert.rejects(
      readWorkspaceBooks(fs(db), adminA, { workspaceId: WS, reason: REASON, now: NOW + SUPPORT_SESSION_MAX_MS }, async () => ({ rows: 3 })),
    );
  });

  test('stale or missing admin step-up is refused', async () => {
    const { db } = setup();
    await assert.rejects(
      openSupportSessionAction(fs(db), { ...adminA, adminStepUpAt: NOW - 600_001 }, { workspaceId: WS, reason: REASON, now: NOW }),
      (error: Error & { code?: string }) => error.code === 'ADMIN_STEP_UP_REQUIRED',
    );
    await assert.rejects(
      openSupportSessionAction(fs(db), { uid: 'admin_a', email: adminA.email }, { workspaceId: WS, reason: REASON, now: NOW }),
      (error: Error & { code?: string }) => error.code === 'ADMIN_STEP_UP_REQUIRED',
    );
  });

  test('owner notice is sent after commit with admin, action and reason', async () => {
    const { db, mail } = setup();
    await freezeWorkspaceAction(fs(db), adminA, { workspaceId: WS, reason: REASON, now: NOW });
    const rows = db.entries('notifications');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].data.uid, 'owner_1');
    assert.match(String(rows[0].data.title), /platform\.workspace\.freeze/);
    assert.match(String(rows[0].data.message), /admin-a@example\.test/);
    assert.match(String(rows[0].data.message), /platform\.workspace\.freeze/);
    assert.match(String(rows[0].data.message), new RegExp(REASON));
    assert.equal(mail.length, 1);
    assert.equal(mail[0].to, 'owner-1@example.test');
    assert.match(mail[0].subject, /platform\.workspace\.freeze/);
    assert.match(mail[0].text || '', /admin-a@example\.test/);
    assert.match(mail[0].text || '', new RegExp(REASON));
    assert.equal(db.read(`workspaces/${WS}`)?.status, 'frozen');
    const auditRows = db.entries('auditLogs');
    assert.ok(auditRows.some(row => row.data.details && (row.data.details as Record<string, unknown>).reason === REASON));
  });

  test('a written reason of at least 10 characters is required on the audit row', async () => {
    const { db } = setup();
    await assert.rejects(
      freezeWorkspaceAction(fs(db), adminA, { workspaceId: WS, reason: 'short', now: NOW }),
      (error: Error & { code?: string }) => error.code === 'REASON_REQUIRED',
    );
    assert.equal(db.read(`workspaces/${WS}`)?.status, 'active');
  });

  test('freeze and unfreeze leave books untouched', async () => {
    const { db } = setup();
    const before = db.read('transactions/tx_orig');
    await freezeWorkspaceAction(fs(db), adminA, { workspaceId: WS, reason: REASON, now: NOW });
    assert.equal(db.read(`workspaces/${WS}`)?.status, 'frozen');
    assert.deepEqual(db.read('transactions/tx_orig'), before);
    await unfreezeWorkspaceAction(fs(db), adminA, { workspaceId: WS, reason: REASON, now: NOW + 1000 });
    assert.equal(db.read(`workspaces/${WS}`)?.status, 'active');
    assert.deepEqual(db.read('transactions/tx_orig'), before);
  });

  test('security.set only turns protections on; turning one off is refused', async () => {
    const { db } = setup();
    await setWorkspaceSecurityAction(fs(db), adminA, {
      workspaceId: WS, reason: REASON, now: NOW, protections: { requireTwoStep: true, twoPersonReview: true },
    });
    const security = db.read(`workspaces/${WS}`)?.security as Record<string, unknown>;
    assert.equal(security.twoPersonReview, true);
    await assert.rejects(
      setWorkspaceSecurityAction(fs(db), adminA, {
        workspaceId: WS, reason: REASON, now: NOW, protections: { requireTwoStep: false },
      }),
      (error: Error & { code?: string }) => error.code === 'ROLE_REQUIRED',
    );
    assert.equal((db.read(`workspaces/${WS}`)?.security as Record<string, unknown>).requireTwoStep, true);
  });

  test('ledger correction posts a new reversing or adjusting entry and never edits in place', async () => {
    const { db } = setup();
    const original = db.read('transactions/tx_orig');
    const posted = await postLedgerCorrectionAction(fs(db), adminA, {
      workspaceId: WS, reason: REASON, now: NOW,
      correction: { kind: 'reversal', reversalOf: 'tx_orig', description: 'Reverse duplicate', lines: [] },
    });
    assert.notEqual(posted.id, 'tx_orig');
    assert.equal(posted.status, 'posted');
    assert.deepEqual(db.read('transactions/tx_orig'), original);
    assert.equal(db.entries('transactions').length, 2);
    await assert.rejects(
      postLedgerCorrectionAction(fs(db), adminA, {
        workspaceId: WS, reason: REASON, now: NOW,
        correction: { kind: 'reversal', reversalOf: 'tx_orig', entryId: 'tx_orig', inPlace: true, lines: [] },
      }),
      (error: Error & { code?: string }) => error.code === 'FIELD_NOT_ALLOWED',
    );
  });

  test('person suspend fires the authority-ended event from phase 3; reactivate restores the profile', async () => {
    const { db } = setup();
    await suspendPersonAction(fs(db), adminA, { targetUid: 'owner_1', reason: REASON, now: NOW });
    assert.equal(db.read('users/owner_1')?.accountStatus, 'suspended');
    const events = db.entries('authorityEvents');
    assert.equal(events.length, 1);
    assert.equal(events[0].data.kind, 'person_suspended');
    assert.deepEqual(events[0].data.by, { kind: 'platform_admin', id: 'admin_a' });
    await reactivatePersonAction(fs(db), adminA, { targetUid: 'owner_1', reason: REASON, now: NOW + 1000 });
    assert.equal(db.read('users/owner_1')?.accountStatus, 'active');
  });

  test('owner restore needs every owner gone or suspended and two different admins', async () => {
    const { db } = setup();
    await assert.rejects(
      requestOwnerRestoreAction(fs(db), adminA, { workspaceId: WS, restoreUid: 'owner_1', reason: REASON, now: NOW }),
      (error: Error & { code?: string }) => error.code === 'ROLE_REQUIRED',
    );
    await suspendPersonAction(fs(db), adminA, { targetUid: 'owner_1', reason: REASON, now: NOW });
    const request = await requestOwnerRestoreAction(fs(db), adminA, { workspaceId: WS, restoreUid: 'owner_1', reason: REASON, now: NOW + 2000 });
    await assert.rejects(
      approveOwnerRestoreAction(fs(db), adminA, { requestId: request.id, now: NOW + 3000 }),
      (error: Error & { code?: string }) => error.code === 'TWO_ADMIN_REQUIRED',
    );
    await approveOwnerRestoreAction(fs(db), adminB, { requestId: request.id, now: NOW + 4000 });
    assert.equal((db.read(`workspaces/${WS}`)?.roles as Record<string, unknown>).owner_1, 'owner');
    assert.equal(db.read(`ownerRestoreRequests/${request.id}`)?.status, 'approved');
    assert.equal(db.read(`ownerRestoreRequests/${request.id}`)?.approvedBy, 'admin_b');
  });

  test('unpost and tenant key creation are refused; key revocation is allowed', async () => {
    const { db } = setup();
    db.seed('apiKeys/key_1', { id: 'key_1', workspaceId: WS, status: 'active', name: 'Fictional key' });
    await assert.rejects(
      unpostLedgerEntryRefused(fs(db), adminA, { workspaceId: WS, entryId: 'tx_orig', reason: REASON, now: NOW }),
      (error: Error & { code?: string }) => error.code === 'PRINCIPAL_NOT_ALLOWED',
    );
    await assert.rejects(
      createTenantApiKeyRefused(fs(db), adminA, { workspaceId: WS, reason: REASON, now: NOW }),
      (error: Error & { code?: string }) => error.code === 'PRINCIPAL_NOT_ALLOWED',
    );
    assert.equal(db.read('transactions/tx_orig')?.status, 'posted');
    assert.equal(db.entries('apiKeys').length, 1);
    await revokeTenantApiKeyAction(fs(db), adminA, { workspaceId: WS, keyId: 'key_1', reason: REASON, now: NOW });
    assert.equal(db.read('apiKeys/key_1')?.status, 'revoked');
  });

  test('declarations carry platform_admin only, 600s step-up, ownerNotice always and reason minimum 10', () => {
    const ids = [
      'platform.workspace.read_books', 'platform.support_session.open',
      'platform.workspace.freeze', 'platform.workspace.unfreeze',
      'platform.person.suspend', 'platform.person.reactivate',
      'platform.ledger.correction.post', 'platform.workspace.security.set',
      'platform.workspace.owner.restore', 'platform.apikey.revoke',
      'platform.ledger.unpost', 'platform.apikey.create',
    ];
    for (const id of ids) {
      const declaration = getDeclaredAction(id);
      assert.ok(declaration, `missing declaration ${id}`);
      assert.deepEqual(Object.keys(declaration!.principals), ['platform_admin']);
      assert.equal(declaration!.assurance?.adminStepUpSec, 600);
      assert.equal(declaration!.recheckInTransaction, true);
      assert.equal(declaration!.ownerNotice, 'always');
      assert.ok((declaration!.reasonMinLength ?? 0) >= 10);
    }
    for (const id of ['platform.directory.grant.create', 'platform.directory.grant.extend', 'platform.directory.grant.revoke', 'platform.directory.plan_override.set', 'platform.directory.global_config.set']) {
      const declaration = getDeclaredAction(id);
      assert.ok(declaration, `missing directory declaration ${id}`);
      assert.equal(declaration!.assurance?.adminStepUpSec, 600);
      assert.equal(declaration!.ownerNotice, undefined);
    }
    assert.equal(getDeclaredAction('platform.workspace.read_books')?.supportSession, true);
    const refused = evaluateAction(getDeclaredAction('platform.ledger.unpost'), {
      action: 'platform.ledger.unpost',
      principal: { kind: 'platform_admin', id: 'admin_a', credentialId: 'admin:a', credentialIssuedAt: 0, assurance: { aal: 'aal2', stepUpAt: NOW } },
      workspaceId: WS, facts: { reason: REASON },
    }, { now: NOW, adminDirectoryGrant: true, workspace: { exists: true }, supportSessionOpen: true, reason: REASON } as EvaluationFacts);
    assert.equal(refused.allow, false);
    if (!refused.allow) assert.equal(refused.code, 'PRINCIPAL_NOT_ALLOWED');
  });
});
