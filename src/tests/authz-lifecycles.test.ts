/**
 * Phase 3 lifecycle models:
 *  - pure membership and credential machine, and pure outbox delivery machine;
 *  - model-based tests with fast-check fc.commands (a model and the real system), 30 steps in CI;
 *  - the same commands run through the real runner on Postgres when LF_TEST_DATABASE_URL is set
 *    (fictional data, fakes only, runtime clock from phase 0).
 */
import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import fc from 'fast-check';
import {
  AUTHORITY_READ_WINDOW_MS, applyMembershipEvent, credentialAuthority, initialMembership,
  type CredentialKind, type MembershipEvent, type MembershipState, type MembershipStatus,
} from '../areas/platform/domain/lifecycles/membership';
import {
  OUTBOX_BACKOFF_MS, canClaimOutbox, claimOutbox, createOutboxEvent, deliverNoticeRecipients,
  finishOutboxAttempt, recordSubscriberOutcome, replayDeadLetter,
  type OutboxEventState, type OutboxRecipient,
} from '../areas/platform/domain/lifecycles/outbox';
import { MembershipRunner, OutboxRunner } from '../areas/platform/server/lifecycles/lifecycleRunner';
import type { Role } from '../areas/platform/domain/authz/types';
import { createFaultRuntime } from './fakes/faultRuntime';
import { modelOptions, modelSteps } from './helpers/longRun';

const NOW = 1_800_000_000_000;
const ROLES: readonly Role[] = ['viewer', 'bookkeeper', 'accountant', 'owner'];
const CREDENTIAL_KINDS: readonly CredentialKind[] = ['session', 'flo', 'partner_app', 'key'];
const EXPECTED_BACKOFF = [30_000, 120_000, 600_000, 3_600_000];

function roleRank(role: Role | undefined): number {
  return role ? ROLES.indexOf(role) : -1;
}

describe('phase 3: pure lifecycle machines', () => {
  test('membership: revoke then retry never runs the removed person queued action; no credential outlives authority past the 5 s read window', () => {
    assert.equal(AUTHORITY_READ_WINDOW_MS, 5_000);
    let state = initialMembership('u_actor');
    state = applyMembershipEvent(state, { type: 'invite', at: NOW, by: 'u_owner', role: 'owner' });
    state = applyMembershipEvent(state, { type: 'accept', at: NOW });
    for (const kind of CREDENTIAL_KINDS) {
      state = applyMembershipEvent(state, {
        type: 'issue_credential', at: NOW,
        credential: { id: `cred_${kind}`, kind, issuedAt: NOW, roleCeiling: kind === 'key' ? 'bookkeeper' : 'owner' },
      });
    }
    state = applyMembershipEvent(state, { type: 'queue_work', at: NOW, workId: 'work_1' });
    for (const kind of CREDENTIAL_KINDS) {
      assert.equal(credentialAuthority(state, `cred_${kind}`, NOW + 1, 'write').allowed, true);
    }
    // Suspend: reads may pass for 5 s, writes, money and credentials close at once.
    const suspended = applyMembershipEvent(state, { type: 'suspend', at: NOW + 10 });
    for (const kind of CREDENTIAL_KINDS) {
      assert.equal(credentialAuthority(suspended, `cred_${kind}`, NOW + 10 + 4_000, 'read').allowed, true, `${kind} read at 4 s`);
      assert.equal(credentialAuthority(suspended, `cred_${kind}`, NOW + 10 + 4_000, 'write').allowed, false, `${kind} write at 4 s`);
      assert.equal(credentialAuthority(suspended, `cred_${kind}`, NOW + 10 + 4_000, 'money').allowed, false, `${kind} money at 4 s`);
      assert.equal(credentialAuthority(suspended, `cred_${kind}`, NOW + 10 + 6_000, 'read').allowed, false, `${kind} read at 6 s`);
    }
    // Removed: retry queued work never runs it.
    const removed = applyMembershipEvent(state, { type: 'remove', at: NOW + 100 });
    const retried = applyMembershipEvent(removed, { type: 'retry_queued_work', at: NOW + 200, workId: 'work_1' });
    assert.deepEqual(retried.ranWorkIds, []);
    assert.equal(retried.queuedWork.find(item => item.id === 'work_1')?.status, 'blocked_authz');
    assert.equal(retried.queuedWork.find(item => item.id === 'work_1')?.code, 'NOT_A_MEMBER');
    // Deleted closes every credential and blocks work too.
    const deleted = applyMembershipEvent(state, { type: 'delete', at: NOW + 100 });
    assert.equal(deleted.status, 'deleted');
    for (const kind of CREDENTIAL_KINDS) {
      assert.equal(credentialAuthority(deleted, `cred_${kind}`, NOW + 100 + 6_000, 'read').allowed, false);
    }
  });

  test('membership: a demotion revokes credentials whose ceiling is above the new role', () => {
    let state = initialMembership('u_actor');
    state = applyMembershipEvent(state, { type: 'invite', at: NOW, by: 'u_owner', role: 'owner' });
    state = applyMembershipEvent(state, { type: 'accept', at: NOW });
    state = applyMembershipEvent(state, {
      type: 'issue_credential', at: NOW,
      credential: { id: 'cred_key', kind: 'key', issuedAt: NOW, roleCeiling: 'accountant' },
    });
    const demoted = applyMembershipEvent(state, { type: 'demote', at: NOW + 50, role: 'bookkeeper' });
    assert.equal(demoted.role, 'bookkeeper');
    assert.equal(credentialAuthority(demoted, 'cred_key', NOW + 6_000, 'read').allowed, false);
  });

  test('outbox: back-off steps are 30 s, 2 min, 10 min and 1 h, then dead letter at max attempts', () => {
    assert.deepEqual([...OUTBOX_BACKOFF_MS], EXPECTED_BACKOFF);
    let state = createOutboxEvent({ id: 'evt_1', at: NOW, maxAttempts: 5 });
    let at = NOW;
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      state = claimOutbox(state, at);
      assert.equal(state.attempts, attempt);
      state = recordSubscriberOutcome(state, 'webhooks.outbound', { ok: false, error: 'upstream down' });
      state = finishOutboxAttempt(state, at);
      assert.equal(state.status, 'retry');
      assert.equal((state.nextAttemptAt ?? 0) - at, EXPECTED_BACKOFF[attempt - 1]);
      assert.equal(canClaimOutbox(state, at), false);
      at = state.nextAttemptAt ?? at;
    }
    state = claimOutbox(state, at);
    state = recordSubscriberOutcome(state, 'webhooks.outbound', { ok: false, error: 'upstream down' });
    state = finishOutboxAttempt(state, at);
    assert.equal(state.status, 'dead_letter');
    assert.equal(canClaimOutbox(state, at + 7 * 24 * 3_600_000), false);
    const replayed = replayDeadLetter(state, at + 10);
    assert.equal(replayed.status, 'pending');
    assert.equal(canClaimOutbox(replayed, at + 10), true);
  });

  test('outbox: each subscriber succeeds at most once and the recipient is checked on every attempt', () => {
    let state = createOutboxEvent({
      id: 'evt_2', at: NOW, maxAttempts: 5,
      recipients: [{ id: 'person_a' }, { id: 'person_b' }] as OutboxRecipient[],
    });
    state = claimOutbox(state, NOW);
    // First attempt: the subscriber fails; nobody got the notice yet.
    state = recordSubscriberOutcome(state, 'webhooks.outbound', { ok: false, error: 'timeout' });
    state = finishOutboxAttempt(state, NOW);
    assert.equal(state.status, 'retry');
    // person_b left between attempts; person_a still has authority.
    const nextAt = state.nextAttemptAt ?? NOW;
    state = claimOutbox(state, nextAt);
    state = deliverNoticeRecipients(state, nextAt, recipientId => recipientId !== 'person_b');
    assert.deepEqual(state.deliveredTo, ['person_a']);
    assert.equal(state.recipientChecks.some(check => check.recipientId === 'person_b' && check.at === nextAt && check.active === false), true);
    // A duplicate subscriber success for the same subscriber is ignored.
    state = recordSubscriberOutcome(state, 'webhooks.outbound', { ok: true });
    state = recordSubscriberOutcome(state, 'webhooks.outbound', { ok: true });
    assert.deepEqual(state.subscriberSuccessLog, ['webhooks.outbound']);
    state = finishOutboxAttempt(state, nextAt);
    assert.equal(state.status, 'delivered');
    assert.equal(state.deliveredTo.filter(id => id === 'person_a').length, 1);
    assert.equal(state.deliveredTo.includes('person_b'), false);
  });
});

// ---------------------------------------------------------------------------
// Synchronous model-based tests with fc.commands (a model and the real machine).
// ---------------------------------------------------------------------------

interface CredentialModel {
  kind: CredentialKind;
  roleCeiling?: Role;
  revokedAt: number | null;
  issuedAt: number;
}

class MembershipModel {
  status: MembershipStatus = 'invited';
  role?: Role;
  authorityEndedAt: number | null = null;
  now = NOW;
  credentials = new Map<string, CredentialModel>();
  queued = new Map<string, 'queued' | 'done' | 'blocked_authz'>();
  ran: string[] = [];
  private credentialSeq = 0;

  nextCredentialId(): string {
    this.credentialSeq += 1;
    return `cred_${this.credentialSeq}`;
  }
}

class MembershipReal {
  state: MembershipState = initialMembership('u_actor');
  now = NOW;
}

function assertMembershipMirror(model: MembershipModel, real: MembershipState): void {
  assert.equal(real.status, model.status);
  assert.equal(real.role, model.role);
  assert.equal(real.authorityEndedAt, model.authorityEndedAt);
  assert.deepEqual(real.ranWorkIds, model.ran);
  for (const [id, credential] of model.credentials) {
    const stored = real.credentials.find(entry => entry.id === id);
    assert.ok(stored, `missing credential ${id}`);
    assert.equal(stored.revokedAt ?? null, credential.revokedAt);
    assert.equal(stored.kind, credential.kind);
  }
  for (const [id, status] of model.queued) {
    assert.equal(real.queuedWork.find(item => item.id === id)?.status, status, `work ${id}`);
  }
  // Invariants every step must keep:
  // 1. each queued action ran at most once;
  assert.equal(new Set(real.ranWorkIds).size, real.ranWorkIds.length);
  // 2. no credential outlives authority beyond the 5 s read window;
  for (const credential of real.credentials) {
    if (real.status === 'member') continue;
    const endedAt = credential.revokedAt ?? real.authorityEndedAt;
    if (endedAt == null) continue;
    if (model.now - endedAt > AUTHORITY_READ_WINDOW_MS) {
      for (const use of ['read', 'write', 'money', 'credential'] as const) {
        assert.equal(credentialAuthority(real, credential.id, model.now, use).allowed, false, `${credential.id} ${use}`);
      }
    }
    if (model.now >= endedAt) {
      for (const use of ['write', 'money', 'credential'] as const) {
        assert.equal(credentialAuthority(real, credential.id, model.now, use).allowed, false, `${credential.id} ${use}`);
      }
    }
  }
  // 3. a blocked queued action never ran.
  for (const item of real.queuedWork) {
    if (item.status === 'blocked_authz') assert.equal(real.ranWorkIds.includes(item.id), false);
  }
}

function membershipCommands(): fc.Arbitrary<fc.Command<MembershipModel, MembershipReal>>[] {
  const roleArb = fc.constantFrom<Role>(...ROLES);
  const workArb = fc.constantFrom('work_1', 'work_2', 'work_3');
  const msArb = fc.constantFrom(1_000, 4_000, 5_000, 6_000, 60_000);
  const invite = fc.constantFrom<Role>(...ROLES).map(role => ({
    check: (m: MembershipModel) => m.status === 'invited',
    run: (m: MembershipModel, r: MembershipReal) => {
      const event: MembershipEvent = { type: 'invite' as const, at: m.now, by: 'u_owner', role };
      m.role = role;
      r.state = applyMembershipEvent(r.state, event);
      assertMembershipMirror(m, r.state);
    },
    toString: () => `invite(${role})`,
  }) as fc.Command<MembershipModel, MembershipReal>);
  const accept = {
    check: (m: MembershipModel) => m.status === 'invited' && m.role !== undefined,
    run: (m: MembershipModel, r: MembershipReal) => {
      m.status = 'member';
      m.authorityEndedAt = null;
      r.state = applyMembershipEvent(r.state, { type: 'accept', at: m.now });
      assertMembershipMirror(m, r.state);
    },
    toString: () => 'accept',
  } as fc.Command<MembershipModel, MembershipReal>;
  const issue = fc.constantFrom<CredentialKind>(...CREDENTIAL_KINDS).chain(kind => roleArb.map(role => {
    const credential: fc.Command<MembershipModel, MembershipReal> = {
      check: (m: MembershipModel) => m.status === 'member',
      run: (m: MembershipModel, r: MembershipReal) => {
        const id = m.nextCredentialId();
        m.credentials.set(id, { kind, roleCeiling: role, revokedAt: null, issuedAt: m.now });
        r.state = applyMembershipEvent(r.state, {
          type: 'issue_credential', at: m.now,
          credential: { id, kind, issuedAt: m.now, roleCeiling: role },
        });
        assertMembershipMirror(m, r.state);
      },
      toString: () => `issue(${kind},${role})`,
    };
    return credential;
  }));
  const queue = workArb.map(workId => ({
    check: (m: MembershipModel) => !m.queued.has(workId),
    run: (m: MembershipModel, r: MembershipReal) => {
      m.queued.set(workId, 'queued');
      r.state = applyMembershipEvent(r.state, { type: 'queue_work', at: m.now, workId });
      assertMembershipMirror(m, r.state);
    },
    toString: () => `queue(${workId})`,
  }) as fc.Command<MembershipModel, MembershipReal>);
  const retry = workArb.map(workId => ({
    check: (m: MembershipModel) => m.queued.get(workId) === 'queued',
    run: (m: MembershipModel, r: MembershipReal) => {
      const beforeRan = m.ran.length;
      if (m.status === 'member') {
        m.queued.set(workId, 'done');
        m.ran.push(workId);
      } else {
        m.queued.set(workId, 'blocked_authz');
      }
      r.state = applyMembershipEvent(r.state, { type: 'retry_queued_work', at: m.now, workId });
      assert.equal(r.state.ranWorkIds.length, beforeRan + (m.status === 'member' ? 1 : 0), 'revoke then retry never runs');
      assertMembershipMirror(m, r.state);
    },
    toString: () => `retry(${workId})`,
  }) as fc.Command<MembershipModel, MembershipReal>);
  const demote = roleArb.map(role => ({
    check: (m: MembershipModel) => m.status === 'member' && roleRank(role) < roleRank(m.role),
    run: (m: MembershipModel, r: MembershipReal) => {
      m.role = role;
      for (const credential of m.credentials.values()) {
        if (credential.revokedAt == null && credential.roleCeiling && roleRank(credential.roleCeiling) > roleRank(role)) {
          credential.revokedAt = m.now;
        }
      }
      r.state = applyMembershipEvent(r.state, { type: 'demote', at: m.now, role });
      assertMembershipMirror(m, r.state);
    },
    toString: () => `demote(${role})`,
  }) as fc.Command<MembershipModel, MembershipReal>);
  const end = (type: 'suspend' | 'remove' | 'delete', next: MembershipStatus) => ({
    check: (m: MembershipModel) => {
      if (type === 'suspend') return m.status === 'member' || m.status === 'invited';
      if (type === 'remove') return m.status === 'member' || m.status === 'suspended' || m.status === 'invited';
      return m.status !== 'deleted';
    },
    run: (m: MembershipModel, r: MembershipReal) => {
      m.status = next;
      m.authorityEndedAt = m.now;
      for (const credential of m.credentials.values()) {
        if (credential.revokedAt == null) credential.revokedAt = m.now;
      }
      for (const [id, status] of m.queued) {
        if (status === 'queued') m.queued.set(id, 'blocked_authz');
      }
      r.state = applyMembershipEvent(r.state, { type, at: m.now });
      assertMembershipMirror(m, r.state);
    },
    toString: () => type,
  }) as fc.Command<MembershipModel, MembershipReal>;
  const advance = msArb.map(ms => ({
    check: () => true,
    run: (m: MembershipModel, r: MembershipReal) => {
      m.now += ms;
      r.now = m.now;
      assertMembershipMirror(m, r.state);
    },
    toString: () => `advance(${ms})`,
  }) as fc.Command<MembershipModel, MembershipReal>);
  const readCheck = fc.constant(undefined).map(() => ({
    check: (m: MembershipModel) => m.credentials.size > 0,
    run: (m: MembershipModel, r: MembershipReal) => {
      for (const credential of r.state.credentials) {
        const expectedRevoked = m.credentials.get(credential.id)?.revokedAt ?? null;
        const stillMember = m.status === 'member';
        const read = credentialAuthority(r.state, credential.id, m.now, 'read');
        const write = credentialAuthority(r.state, credential.id, m.now, 'write');
        if (stillMember && expectedRevoked == null) {
          assert.equal(read.allowed, true);
          assert.equal(write.allowed, true);
        }
        if (expectedRevoked != null) {
          assert.equal(write.allowed, false);
          const withinWindow = m.now - expectedRevoked <= AUTHORITY_READ_WINDOW_MS;
          assert.equal(read.allowed, withinWindow);
        }
      }
    },
    toString: () => 'check credentials',
  }) as fc.Command<MembershipModel, MembershipReal>);
  return [invite, fc.constant(accept), issue, queue, retry, demote, fc.constant(end('suspend', 'suspended')), fc.constant(end('remove', 'removed')), fc.constant(end('delete', 'deleted')), advance, readCheck];
}

describe(`phase 3: membership and credential model (fc.commands, ${modelSteps()} steps)`, () => {
  test('every ordering keeps the revoke/retry and 5 s credential rules', () => {
    fc.assert(fc.property(
      fc.commands(membershipCommands(), { maxCommands: modelSteps() }),
      commands => {
        const setup = { model: new MembershipModel(), real: new MembershipReal() };
        fc.modelRun(() => setup, commands);
        assertMembershipMirror(setup.model, setup.real.state);
      },
    ), modelOptions(70501, 60));
  });
});

// Outbox model for synchronous fc.commands.
class OutboxModel {
  status: 'pending' | 'processing' | 'retry' | 'delivered' | 'dead_letter' = 'pending';
  attempts = 0;
  maxAttempts = 5;
  nextAttemptAt: number | null = NOW;
  processingStartedAt: number | null = null;
  completed = new Set<string>();
  successLog: string[] = [];
  failures: string[] = [];
  recipients = new Set(['person_a', 'person_b']);
  deliveredTo = new Set<string>();
  checks: Array<{ recipientId: string; at: number; active: boolean; delivered: boolean }> = [];
  now = NOW;
}

class OutboxReal {
  state: OutboxEventState = createOutboxEvent({
    id: 'evt_model', at: NOW, maxAttempts: 5,
    recipients: [{ id: 'person_a' }, { id: 'person_b' }],
  });
  now = NOW;
}

function outboxModelClaimable(m: OutboxModel): boolean {
  if (m.status === 'delivered' || m.status === 'dead_letter') return false;
  if (m.status === 'processing') return m.processingStartedAt != null && m.now - m.processingStartedAt >= 5 * 60 * 1000;
  return m.nextAttemptAt != null && m.nextAttemptAt <= m.now;
}

function assertOutboxMirror(m: OutboxModel, s: OutboxEventState): void {
  assert.equal(s.status, m.status);
  assert.equal(s.attempts, m.attempts);
  assert.equal(s.nextAttemptAt, m.nextAttemptAt);
  assert.deepEqual([...s.completedSubscribers].sort(), [...m.completed].sort());
  // every subscriber succeeds at most once per event
  assert.equal(new Set(s.subscriberSuccessLog).size, s.subscriberSuccessLog.length);
  assert.deepEqual([...s.deliveredTo].sort(), [...m.deliveredTo].sort());
  assert.equal(new Set(s.deliveredTo).size, s.deliveredTo.length);
  assert.equal(s.recipientChecks.length, m.checks.length);
  // a recipient is delivered on an attempt only when that attempt's check found them active
  for (const check of s.recipientChecks) {
    if (check.delivered) assert.equal(check.active, true);
    if (!check.active) assert.equal(check.delivered, false);
  }
}

function outboxCommands(): fc.Arbitrary<fc.Command<OutboxModel, OutboxReal>>[] {
  const subscriberArb = fc.constantFrom('webhooks.outbound', 'analytics.projection', 'partner.sync');
  const msArb = fc.constantFrom(1_000, 30_000, 120_000, 600_000, 3_600_000);
  const activeSetArb = fc.subarray(['person_a', 'person_b'] as const);
  const claim = {
    check: (m: OutboxModel) => outboxModelClaimable(m),
    run: (m: OutboxModel, r: OutboxReal) => {
      const next = claimOutbox(r.state, m.now);
      assert.notEqual(next, r.state);
      m.status = 'processing';
      m.attempts += 1;
      m.processingStartedAt = m.now;
      m.failures = [];
      r.state = next;
      assertOutboxMirror(m, r.state);
    },
    toString: () => 'claim',
  } as fc.Command<OutboxModel, OutboxReal>;
  const success = subscriberArb.map(subscriberId => ({
    check: (m: OutboxModel) => m.status === 'processing' && !m.completed.has(subscriberId),
    run: (m: OutboxModel, r: OutboxReal) => {
      m.completed.add(subscriberId);
      m.successLog.push(subscriberId);
      r.state = recordSubscriberOutcome(r.state, subscriberId, { ok: true });
      assertOutboxMirror(m, r.state);
    },
    toString: () => `success(${subscriberId})`,
  }) as fc.Command<OutboxModel, OutboxReal>);
  const duplicateSuccess = subscriberArb.map(subscriberId => ({
    check: (m: OutboxModel) => m.status === 'processing' && m.completed.has(subscriberId),
    run: (m: OutboxModel, r: OutboxReal) => {
      const before = m.successLog.length;
      r.state = recordSubscriberOutcome(r.state, subscriberId, { ok: true });
      assert.equal(r.state.subscriberSuccessLog.length, before, 'a subscriber succeeds at most once');
      assertOutboxMirror(m, r.state);
    },
    toString: () => `duplicateSuccess(${subscriberId})`,
  }) as fc.Command<OutboxModel, OutboxReal>);
  const fail = subscriberArb.map(subscriberId => ({
    check: (m: OutboxModel) => m.status === 'processing' && !m.completed.has(subscriberId),
    run: (m: OutboxModel, r: OutboxReal) => {
      const entry = `${subscriberId}: upstream down`;
      if (!m.failures.includes(entry)) m.failures.push(entry);
      r.state = recordSubscriberOutcome(r.state, subscriberId, { ok: false, error: 'upstream down' });
      assertOutboxMirror(m, r.state);
    },
    toString: () => `fail(${subscriberId})`,
  }) as fc.Command<OutboxModel, OutboxReal>);
  const finish = {
    check: (m: OutboxModel) => m.status === 'processing',
    run: (m: OutboxModel, r: OutboxReal) => {
      if (m.failures.length === 0) {
        m.status = 'delivered';
        m.processingStartedAt = null;
        m.nextAttemptAt = null;
      } else if (m.attempts >= m.maxAttempts) {
        m.status = 'dead_letter';
        m.processingStartedAt = null;
      } else {
        m.status = 'retry';
        m.processingStartedAt = null;
        m.nextAttemptAt = m.now + EXPECTED_BACKOFF[Math.min(Math.max(0, m.attempts - 1), EXPECTED_BACKOFF.length - 1)];
      }
      r.state = finishOutboxAttempt(r.state, m.now);
      assertOutboxMirror(m, r.state);
    },
    toString: () => 'finish',
  } as fc.Command<OutboxModel, OutboxReal>;
  const advance = msArb.map(ms => ({
    check: () => true,
    run: (m: OutboxModel, r: OutboxReal) => {
      m.now += ms;
      r.now = m.now;
      assertOutboxMirror(m, r.state);
    },
    toString: () => `advance(${ms})`,
  }) as fc.Command<OutboxModel, OutboxReal>);
  const deliver = activeSetArb.map(active => ({
    check: (m: OutboxModel) => m.recipients.size > m.deliveredTo.size,
    run: (m: OutboxModel, r: OutboxReal) => {
      const activeSet = new Set<string>(active);
      for (const recipient of m.recipients) {
        if (m.deliveredTo.has(recipient)) continue;
        const isActive = activeSet.has(recipient);
        m.checks.push({ recipientId: recipient, at: m.now, active: isActive, delivered: isActive });
        if (isActive) m.deliveredTo.add(recipient);
      }
      r.state = deliverNoticeRecipients(r.state, m.now, recipientId => activeSet.has(recipientId));
      assertOutboxMirror(m, r.state);
    },
    toString: () => `deliver(${active.join('+')})`,
  }) as fc.Command<OutboxModel, OutboxReal>);
  const replay = {
    check: (m: OutboxModel) => m.status === 'dead_letter',
    run: (m: OutboxModel, r: OutboxReal) => {
      m.status = 'pending';
      m.attempts = 0;
      m.nextAttemptAt = m.now;
      m.processingStartedAt = null;
      m.failures = [];
      r.state = replayDeadLetter(r.state, m.now);
      assertOutboxMirror(m, r.state);
    },
    toString: () => 'replay',
  } as fc.Command<OutboxModel, OutboxReal>;
  return [fc.constant(claim), success, duplicateSuccess, fail, fc.constant(finish), advance, deliver, fc.constant(replay)];
}

describe(`phase 3: outbox delivery model (fc.commands, ${modelSteps()} steps)`, () => {
  test('every ordering keeps subscriber-once, recipient check each attempt and the back-off steps', () => {
    fc.assert(fc.property(
      fc.commands(outboxCommands(), { maxCommands: modelSteps() }),
      commands => {
        const setup = { model: new OutboxModel(), real: new OutboxReal() };
        fc.modelRun(() => setup, commands);
        assertOutboxMirror(setup.model, setup.real.state);
      },
    ), modelOptions(70502, 60));
  });
});

// ---------------------------------------------------------------------------
// Real runners on Postgres (skipped when LF_TEST_DATABASE_URL is unset).
// ---------------------------------------------------------------------------

const PG = Boolean(process.env.LF_TEST_DATABASE_URL);

describe(`phase 3: membership model on Postgres (real runner, fc.commands, ${modelSteps()} steps)`, { skip: !PG && 'needs LF_TEST_DATABASE_URL' }, () => {
  let db: Awaited<ReturnType<typeof import('../server/db/firestore')['getDb']>>;
  before(async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
  });

  test('membership and credential transitions match the model on the real database', async () => {
    const personId = `u_lifecycle_${Date.now().toString(36)}`;
    const runtime = createFaultRuntime({ now: NOW, faults: { moveClockMs: 0 } });
    fc.assert(fc.asyncProperty(
      fc.commands(asyncMembershipCommands(), { maxCommands: modelSteps() }),
      async commands => {
        await db.collection('users').doc(personId).set({ uid: personId, membershipLifecycle: initialMembership(personId) });
        const setup = {
          model: { state: initialMembership(personId), now: NOW, clock: runtime.clock },
          real: { runner: new MembershipRunner(db, runtime), personId, runtime: runtime.clock, state: initialMembership(personId) },
        };
        await fc.asyncModelRun(() => setup, commands);
        assert.equal(setup.real.state.status, setup.model.state.status);
        assert.deepEqual(setup.real.state.ranWorkIds, setup.model.state.ranWorkIds);
        assert.deepEqual(setup.real.state.credentials.map(c => [c.id, c.revokedAt ?? null]), setup.model.state.credentials.map(c => [c.id, c.revokedAt ?? null]));
      },
    ), modelOptions(70503, 15));
  });
});

function asyncMembershipCommands(): fc.Arbitrary<fc.AsyncCommand<{ state: MembershipState; now: number; clock: { now(): number; advance(ms: number): void; set(ms: number): void } }, { runner: MembershipRunner; personId: string; runtime: { now(): number; advance(ms: number): void; set(ms: number): void }; state: MembershipState }>>[] {
  const roleArb = fc.constantFrom<Role>(...ROLES);
  type Model = { state: MembershipState; now: number; clock: { now(): number; advance(ms: number): void; set(ms: number): void } };
  type Real = { runner: MembershipRunner; personId: string; runtime: { now(): number; advance(ms: number): void; set(ms: number): void }; state: MembershipState };
  const msArb = fc.constantFrom(1_000, 4_000, 6_000);
  return [
    fc.constantFrom<Role>(...ROLES).map(role => ({
      check: (m: Model) => m.state.status === 'invited',
      run: async (m: Model, r: Real) => {
        const input: MembershipEvent = { type: 'invite', at: m.now, by: 'u_owner', role };
        m.state = applyMembershipEvent(m.state, input);
        r.state = await r.runner.apply(r.personId, { type: 'invite', by: 'u_owner', role });
        assert.equal(r.state.role, m.state.role);
      },
      toString: () => `invite(${role})`,
    })),
    fc.constant({
      check: (m: Model) => m.state.status === 'invited' && m.state.role !== undefined,
      run: async (m: Model, r: Real) => {
        m.state = applyMembershipEvent(m.state, { type: 'accept', at: m.now });
        r.state = await r.runner.apply(r.personId, { type: 'accept' });
        assert.equal(r.state.status, m.state.status);
      },
      toString: () => 'accept',
    }),
    fc.constantFrom<CredentialKind>(...CREDENTIAL_KINDS).chain(kind => roleArb.map(role => ({
      check: (m: Model) => m.state.status === 'member',
      run: async (m: Model, r: Real) => {
        const id = `cred_${r.state.credentials.length + 1}_${kind}`;
        const event: MembershipEvent = { type: 'issue_credential', at: m.now, credential: { id, kind, roleCeiling: role, issuedAt: m.now } };
        m.state = applyMembershipEvent(m.state, event);
        r.state = await r.runner.apply(r.personId, { type: 'issue_credential', credential: { id, kind, roleCeiling: role, issuedAt: m.now } });
        assert.deepEqual(r.state.credentials.map(c => c.id), m.state.credentials.map(c => c.id));
      },
      toString: () => `issue(${kind})`,
    }))),
    fc.constantFrom('work_1', 'work_2').map(workId => ({
      check: (m: Model) => !m.state.queuedWork.some(item => item.id === workId),
      run: async (m: Model, r: Real) => {
        const event: MembershipEvent = { type: 'queue_work', at: m.now, workId };
        m.state = applyMembershipEvent(m.state, event);
        r.state = await r.runner.apply(r.personId, { type: 'queue_work', workId });
        assert.deepEqual(r.state.queuedWork.map(w => w.id), m.state.queuedWork.map(w => w.id));
      },
      toString: () => `queue(${workId})`,
    })),
    fc.constantFrom('work_1', 'work_2').map(workId => ({
      check: (m: Model) => m.state.queuedWork.some(item => item.id === workId && item.status === 'queued'),
      run: async (m: Model, r: Real) => {
        const event: MembershipEvent = { type: 'retry_queued_work', at: m.now, workId };
        const before = m.state.ranWorkIds.length;
        m.state = applyMembershipEvent(m.state, event);
        r.state = await r.runner.apply(r.personId, { type: 'retry_queued_work', workId });
        assert.equal(r.state.ranWorkIds.length, before + (m.state.status === 'member' ? 1 : 0));
        assert.deepEqual(r.state.ranWorkIds, m.state.ranWorkIds);
      },
      toString: () => `retry(${workId})`,
    })),
    roleArb.map(role => ({
      check: (m: Model) => m.state.status === 'member' && roleRank(role) < roleRank(m.state.role),
      run: async (m: Model, r: Real) => {
        const event: MembershipEvent = { type: 'demote', at: m.now, role };
        m.state = applyMembershipEvent(m.state, event);
        r.state = await r.runner.apply(r.personId, { type: 'demote', role });
        assert.equal(r.state.role, m.state.role);
      },
      toString: () => `demote(${role})`,
    })),
    ...(['suspend', 'remove', 'delete'] as const).map((type) => fc.constant({
      check: (m: Model) => m.state.status !== 'deleted' && (type !== 'suspend' || m.state.status !== 'suspended'),
      run: async (m: Model, r: Real) => {
        const event: MembershipEvent = { type, at: m.now };
        m.state = applyMembershipEvent(m.state, event);
        r.state = await r.runner.apply(r.personId, { type });
        assert.equal(r.state.status, m.state.status);
        assert.deepEqual(r.state.ranWorkIds, m.state.ranWorkIds);
      },
      toString: () => type,
    })),
    msArb.map(ms => ({
      check: () => true,
      run: async (m: Model, r: Real) => {
        m.now += ms;
        r.runtime.advance(ms);
        r.state = await r.runner.load(r.personId);
        assert.deepEqual(r.state.ranWorkIds, m.state.ranWorkIds);
      },
      toString: () => `advance(${ms})`,
    })),
  ] as fc.Arbitrary<fc.AsyncCommand<Model, Real>>[];
}

describe('phase 3: outbox model on Postgres (real runner, fc.commands, 30 steps)', { skip: !PG && 'needs LF_TEST_DATABASE_URL' }, () => {
  let db: Awaited<ReturnType<typeof import('../server/db/firestore')['getDb']>>;
  before(async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
  });

  test('outbox transitions, subscriber-once, recipient checks and back-off match the model on the real database', async () => {
    const eventId = `evt_lifecycle_${Date.now().toString(36)}`;
    const runtime = createFaultRuntime({ now: NOW, faults: { moveClockMs: 0 } });
    type Model = { state: OutboxEventState; now: number };
    type Real = { runner: OutboxRunner; eventId: string; runtime: { now(): number; advance(ms: number): void; set(ms: number): void }; state: OutboxEventState; active: Set<string> };
    const subscriberArb = fc.constantFrom('webhooks.outbound', 'partner.sync');
    const msArb = fc.constantFrom(1_000, 30_000, 120_000, 600_000, 3_600_000);
    const activeArb = fc.subarray(['person_a', 'person_b'] as const);
    const cmds: fc.Arbitrary<fc.AsyncCommand<Model, Real>>[] = [
      fc.constant({
        check: (m: Model) => canClaimOutbox(m.state, m.now),
        run: async (m: Model, r: Real) => {
          m.state = claimOutbox(m.state, m.now);
          r.state = await r.runner.claim(r.eventId);
          assert.equal(r.state.status, 'processing');
          assert.equal(r.state.attempts, m.state.attempts);
        },
        toString: () => 'claim',
      }),
      subscriberArb.map(subscriberId => ({
        check: (m: Model) => m.state.status === 'processing' && !m.state.completedSubscribers.includes(subscriberId),
        run: async (m: Model, r: Real) => {
          m.state = recordSubscriberOutcome(m.state, subscriberId, { ok: true });
          r.state = await r.runner.subscriber(r.eventId, subscriberId, true);
          assert.deepEqual([...r.state.completedSubscribers].sort(), [...m.state.completedSubscribers].sort());
          assert.equal(new Set(r.state.subscriberSuccessLog).size, r.state.subscriberSuccessLog.length);
        },
        toString: () => `success(${subscriberId})`,
      })),
      subscriberArb.map(subscriberId => ({
        check: (m: Model) => m.state.status === 'processing' && !m.state.completedSubscribers.includes(subscriberId),
        run: async (m: Model, r: Real) => {
          m.state = recordSubscriberOutcome(m.state, subscriberId, { ok: false, error: 'upstream down' });
          r.state = await r.runner.subscriber(r.eventId, subscriberId, false, 'upstream down');
          assert.equal(r.state.attemptFailures.length, m.state.attemptFailures.length);
        },
        toString: () => `fail(${subscriberId})`,
      })),
      fc.constant({
        check: (m: Model) => m.state.status === 'processing',
        run: async (m: Model, r: Real) => {
          m.state = finishOutboxAttempt(m.state, m.now);
          r.state = await r.runner.finish(r.eventId);
          assert.equal(r.state.status, m.state.status);
          assert.equal(r.state.nextAttemptAt, m.state.nextAttemptAt);
        },
        toString: () => 'finish',
      }),
      activeArb.map(active => ({
        check: (m: Model) => m.state.recipients.length > m.state.deliveredTo.length,
        run: async (m: Model, r: Real) => {
          const activeSet = new Set<string>(active);
          m.state = deliverNoticeRecipients(m.state, m.now, id => activeSet.has(id));
          r.state = await r.runner.deliverRecipients(r.eventId, id => activeSet.has(id));
          assert.deepEqual([...r.state.deliveredTo].sort(), [...m.state.deliveredTo].sort());
          assert.equal(new Set(r.state.deliveredTo).size, r.state.deliveredTo.length);
          for (const check of r.state.recipientChecks) {
            if (!check.active) assert.equal(check.delivered, false);
          }
        },
        toString: () => `deliver(${active.join('+')})`,
      })),
      fc.constant({
        check: (m: Model) => m.state.status === 'dead_letter',
        run: async (m: Model, r: Real) => {
          m.state = replayDeadLetter(m.state, m.now);
          r.state = await r.runner.replay(r.eventId);
          assert.equal(r.state.status, 'pending');
        },
        toString: () => 'replay',
      }),
      msArb.map(ms => ({
        check: () => true,
        run: async (m: Model, r: Real) => {
          m.now += ms;
          r.runtime.advance(ms);
          r.state = await r.runner.load(r.eventId);
          assert.equal(r.state.status, m.state.status);
        },
        toString: () => `advance(${ms})`,
      })),
    ];
    fc.assert(fc.asyncProperty(
      fc.commands(cmds, { maxCommands: modelSteps() }),
      async commands => {
        const initial = createOutboxEvent({ id: eventId, at: NOW, maxAttempts: 5, recipients: [{ id: 'person_a' }, { id: 'person_b' }] });
        const runner = new OutboxRunner(db, runtime);
        await runner.create(eventId, initial.recipients, 5);
        const setup: { model: Model; real: Real } = {
          model: { state: initial, now: NOW },
          real: { runner, eventId, runtime: runtime.clock, state: initial, active: new Set(['person_a', 'person_b']) },
        };
        await fc.asyncModelRun(() => setup, commands);
        assert.equal(setup.real.state.status, setup.model.state.status);
        assert.equal(new Set(setup.real.state.subscriberSuccessLog).size, setup.real.state.subscriberSuccessLog.length);
      },
    ), modelOptions(70504, 12));
  });
});
