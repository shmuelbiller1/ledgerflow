/**
 * #1335 E6/E7/E10/E12 pure checks: least-privilege support capability matrix, tester environment
 * reset eligibility, subscription masking, confirmation gates before any database work, and
 * operational overview nulls when database queries fail.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from '../server/db/firestore';
import { createAdminInvitation } from '../server/services/adminInvitationService';
import { setMailTransportForTests } from '../server/services/mailer';
import { MemoryDb } from './helpers/commandTestUtils';
import {
  PLATFORM_ADMIN_CAPABILITIES, SUPPORT_CAPABILITY_IDS, SUPPORT_ROLE_IDS, SUPPORT_ROLE_MATRIX,
  capabilitiesFor, hasSupportCapability, normalizeSupportRoles, supportRoleMatrix,
} from '../lib/supportRoles';
import { RESET_CONFIRMATION, testerResetEligibility } from '../server/services/testerCohortService';
import { buildBillingOps, buildOperationalOverview, maskSubscriptionId } from '../server/services/adminOperationsService';
import { buildSupportTimeline } from '../server/services/adminOperationsService';
import { DELETE_CONFIRMATION, EXPORT_CONFIRMATION, createDataRightsRequest, executeDataRightsDeletion, runDataRightsExport } from '../server/services/dataRightsService';

test('E6: the matrix is least-privilege and keeps staff roles separate from platform admin', () => {
  assert.equal(SUPPORT_ROLE_IDS.length, 6);
  assert.equal(supportRoleMatrix().length, 6);
  assert.deepEqual([...PLATFORM_ADMIN_CAPABILITIES].sort(), [...SUPPORT_CAPABILITY_IDS].sort());
  // no support role gets staff.assign: only a platform admin can change support roles
  for (const id of SUPPORT_ROLE_IDS) {
    assert.equal(SUPPORT_ROLE_MATRIX[id].capabilities.includes('staff.assign'), false, `${id} must not assign staff roles`);
    assert.ok(SUPPORT_ROLE_MATRIX[id].capabilities.length >= 1, `${id} has at least one capability`);
  }
  // separation of duties
  assert.deepEqual(capabilitiesFor({ roles: ['support_viewer'], active: true }), ['operations.view']);
  assert.deepEqual(capabilitiesFor({ roles: ['billing_manager'], active: true }), ['billing.view']);
  assert.equal(hasSupportCapability({ roles: ['billing_manager'], active: true }, 'operations.view'), false);
  assert.equal(hasSupportCapability({ roles: ['support_agent'], active: true }, 'notes.write'), true);
  assert.equal(hasSupportCapability({ roles: ['support_agent'], active: true }, 'cohort.reset'), false);
  assert.equal(hasSupportCapability({ roles: ['access_manager'], active: true }, 'cohort.reset'), true);
  assert.equal(hasSupportCapability({ roles: ['access_manager'], active: true }, 'staff.assign'), false);
  assert.equal(hasSupportCapability({ roles: ['data_rights_manager'], active: true }, 'billing.view'), false);
  assert.equal(hasSupportCapability({ roles: ['support_viewer'], active: false }, 'operations.view'), false, 'revoked assignment is inert');
  assert.equal(hasSupportCapability({ roles: ['unknown_role'], active: true }, 'operations.view'), false);
  assert.equal(hasSupportCapability({ platformAdmin: true }, 'staff.assign'), true);
  // multiple roles union; admin gets all
  assert.deepEqual(capabilitiesFor({ roles: ['support_agent', 'billing_manager'], active: true }), ['billing.view', 'cohort.feedback', 'notes.write', 'operations.view']);
  assert.deepEqual(capabilitiesFor({ platformAdmin: true }), [...SUPPORT_CAPABILITY_IDS].sort());
});

test('E6: role list normalization refuses empty/unknown and de-duplicates', () => {
  assert.deepEqual(normalizeSupportRoles(['support_viewer', 'support_viewer']), ['support_viewer']);
  assert.throws(() => normalizeSupportRoles([]), /at least one/);
  assert.throws(() => normalizeSupportRoles(['owner']), /Unknown support role/);
  assert.throws(() => normalizeSupportRoles('support_viewer'), /at least one/);
});

test('E4: invitation record is saved before email; save failure sends no email and email failure removes the record', async () => {
  const actor = { uid: 'admin_1', email: 'admin@example.test', platformAdmin: true };
  const input = { email: 'invitee@example.test', role: 'support_viewer', reason: 'Help with support inbox' };
  let sends = 0;
  setMailTransportForTests(async () => { sends += 1; return { delivered: true, provider: 'test' }; });
  try {
    const base = new MemoryDb();
    const failingSave = {
      collection(name: string) {
        const coll = base.collection(name);
        if (name !== 'adminInvitations') return coll;
        return {
          where: (field: string, op: string, value: unknown) => coll.where(field, op, value),
          doc: (id?: string) => {
            const ref = coll.doc(id);
            return { get: () => ref.get(), set: async () => { throw new Error('invitation save failed'); }, delete: () => ref.delete() };
          },
        };
      },
    } as unknown as Firestore;
    await assert.rejects(() => createAdminInvitation(failingSave, actor, input), /invitation save failed/);
    assert.equal(sends, 0, 'no email is sent when the record cannot be saved first');

    const db = new MemoryDb();
    setMailTransportForTests(async () => { sends += 1; throw new Error('mail provider down'); });
    await assert.rejects(
      () => createAdminInvitation(db as unknown as Firestore, actor, input),
      (err: unknown) => (err as { status?: number }).status === 502,
    );
    assert.equal(sends, 1, 'the email was attempted after the record was saved');
    assert.equal(db.entries('adminInvitations').length, 0, 'the failed send leaves no pending invitation record');
  } finally {
    setMailTransportForTests(null);
  }
});

test('E12: a data-rights verification record and its audit entry commit together', async () => {
  const actor = { uid: 'admin_1', email: 'admin@example.test' };
  const input = {
    subjectUid: 'subject_1', type: 'export', reason: 'Subject requested a copy of their data',
    identityVerification: { method: 'verified_email' as const, reference: 'mail-thread-42' },
  };
  const base = new MemoryDb();
  base.seed('users/subject_1', { id: 'subject_1', email: 'Subject@Example.test' });

  const saved = await createDataRightsRequest(base as unknown as Firestore, actor, input);
  assert.equal(base.entries('dataRightsRequests').length, 1);
  assert.equal(base.entries('auditLogs').length, 1, 'the audit entry is stored with the request');
  assert.equal(base.entries('auditLogs')[0].data.entityId, saved.id);

  // A failed audit write rolls the transaction back: no request without its audit trail.
  const failing = new MemoryDb();
  failing.seed('users/subject_1', { id: 'subject_1', email: 'subject@example.test' });
  const failingAuditDb = {
    collection: (name: string) => failing.collection(name),
    runTransaction: (handler: (tx: unknown) => Promise<unknown>) => failing.runTransaction(async tx => {
      const wrapped = new Proxy(tx, {
        get(target, prop) {
          if (prop === 'set') {
            return (ref: { path?: string }, data: Record<string, unknown>, options?: { merge?: boolean }) => {
              if (String(ref?.path || '').startsWith('auditLogs/')) throw new Error('audit write failed');
              return target.set(ref, data, options);
            };
          }
          const value = Reflect.get(target, prop) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      return handler(wrapped);
    }),
  } as unknown as Firestore;
  await assert.rejects(() => createDataRightsRequest(failingAuditDb, actor, input), /audit write failed/);
  assert.equal(failing.entries('dataRightsRequests').length, 0, 'no verification record survives a failed audit write');
  assert.equal(failing.entries('auditLogs').length, 0);
});

test('E7: only a tester-owned, isolated, unpaid environment can be reset', () => {
  assert.deepEqual(testerResetEligibility({ environment: 'demo', isTestEnvironment: true, plan: 'free' }), { eligible: true, reason: null, liveAccount: false });
  assert.equal(testerResetEligibility({ environment: 'sandbox', isTestEnvironment: true }).eligible, true);
  const real = testerResetEligibility({ environment: 'production', isTestEnvironment: true });
  assert.equal(real.eligible, false);
  assert.match(real.reason || '', /not marked as an isolated test environment/);
  const missingMarker = testerResetEligibility({ environment: 'demo' });
  assert.equal(missingMarker.eligible, false);
  const paidBySub = testerResetEligibility({ environment: 'demo', isTestEnvironment: true, stripeSubscriptionId: 'sub_live_900' });
  assert.equal(paidBySub.eligible, false);
  assert.equal(paidBySub.liveAccount, true);
  const paidByStatus = testerResetEligibility({ environment: 'demo', isTestEnvironment: true, subscriptionStatus: 'past_due' });
  assert.equal(paidByStatus.eligible, false);
  assert.equal(paidByStatus.liveAccount, true);
  assert.equal(testerResetEligibility(null).eligible, false);
  assert.equal(RESET_CONFIRMATION, 'RESET TEST ENVIRONMENT');
});

test('E11: subscription ids are always masked; a missing id stays null', () => {
  assert.equal(maskSubscriptionId('sub_live_1234567890'), 'sub_••••7890');
  assert.equal(maskSubscriptionId('1234567890'), '••••7890');
  assert.equal(maskSubscriptionId('abc'), '••••');
  assert.equal(maskSubscriptionId(''), null);
  assert.equal(maskSubscriptionId(undefined), null);
  assert.equal(maskSubscriptionId(123), null);
});

test('E12: export and deletion confirmations are checked before any database work', async () => {
  const actor = { uid: 'admin_1', email: 'admin@example.test' };
  const fakeDb = {} as Firestore;
  await assert.rejects(
    runDataRightsExport(fakeDb, actor, 'dr_12345678', 'wrong phrase'),
    (err: unknown) => (err as { status?: number }).status === 400 && /EXPORT PERSONAL DATA/.test((err as Error).message),
  );
  assert.equal(EXPORT_CONFIRMATION, 'EXPORT PERSONAL DATA');
  await assert.rejects(
    executeDataRightsDeletion(fakeDb, actor, 'dr_12345678', 'delete now'),
    (err: unknown) => (err as { status?: number }).status === 400 && /DELETE ACCOUNT/.test((err as Error).message),
  );
  assert.equal(DELETE_CONFIRMATION, 'DELETE ACCOUNT');
});

test('E9/E10: timeline validates its target; overview reports null (not zero) when queries fail', async () => {
  const failing = {
    pool: { query: async () => { throw new Error('database unavailable'); } },
    tableSource: (name: string) => `public."${name}"`,
    collection: () => ({ doc: () => ({ get: async () => { throw new Error('database unavailable'); } }) }),
  } as unknown as Firestore;
  await assert.rejects(buildSupportTimeline(failing, {}), (err: unknown) => (err as { status?: number }).status === 400);
  await assert.rejects(buildSupportTimeline(failing, { workspaceId: 'bad id with spaces' }), (err: unknown) => (err as { status?: number }).status === 400);
  const timeline = await buildSupportTimeline(failing, { userId: 'user-1' });
  assert.deepEqual(timeline.entries, []);
  assert.ok(timeline.sourcesUnavailable.includes('platformGrants') || timeline.sourcesUnavailable.includes('adminNotes'));
  assert.ok(timeline.sourcesUnavailable.length > 0, 'unavailable sources are named, not hidden');

  const overview = await buildOperationalOverview(failing, new Date('2026-12-21T00:00:00.000Z'));
  assert.equal(overview.metrics.suspendedAccounts.value, null);
  assert.match(overview.metrics.suspendedAccounts.note || '', /not reported as zero/);
  assert.equal(overview.metrics.outboxDeadLetter.value, null);
  assert.ok(overview.unavailable.includes('suspendedAccounts'));
  assert.ok(overview.unavailable.includes('lastDailyRun'));
  assert.equal(overview.lastDailyRun, null);
  assert.ok(overview.jobs.length > 0);
  assert.ok(overview.schedules.length > 0);
  assert.equal(overview.checkedAt, '2026-12-21T00:00:00.000Z');
});

test('E11: billing ops is read-only and fails closed on missing database', async () => {
  const failing = { collection: () => ({ where: () => ({ limit: () => ({ get: async () => { throw new Error('down'); } }) }), doc: () => ({ get: async () => { throw new Error('down'); } }) }) } as unknown as Firestore;
  await assert.rejects(buildBillingOps(failing, 'user-1'));
});
