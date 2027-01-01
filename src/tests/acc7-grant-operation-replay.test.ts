/** ACC-7: real-PostgreSQL replay contracts for grant extend, revoke and plan override. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { useLiveApiEnv } from './helpers/liveApiServer';
import {
  createPlatformGrant, revokePlatformGrant, extendPlatformGrant, applyPlanOverride,
} from '../server/services/platformGrantService';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
type Db = Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;

describe('ACC-7: grant operation replay', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const actor = { uid: `admin.replay.${tag}`, email: `admin.replay.${tag}@example.test` };
  const grantUids: string[] = [];
  const wsIds: string[] = [];
  let db: Db;
  let prevEnv: Record<string, string | undefined> = {};

  before(async () => {
    prevEnv = useLiveApiEnv('acc7-grant-replay');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    const now = new Date().toISOString();
    await db.collection('users').doc(actor.uid).set({ uid: actor.uid, email: actor.email, role: 'admin', updatedAt: now });
    await db.collection('admins').doc(actor.uid).set({ uid: actor.uid, email: actor.email, isAdmin: true, updatedAt: now });
  });

  after(async () => {
    if (db) {
      await db.pool.query('delete from public."workspaces" where id = any($1::text[])', [wsIds]);
      await db.pool.query('delete from public.admins where id = $1', [actor.uid]);
      await db.pool.query('delete from public.users where id = $1', [actor.uid]);
      await db.pool.query(`delete from public."platformGrants" where data->>'uid' = any($1::text[])`, [grantUids]);
      await db.pool.query('delete from public."auditLogs" where workspace_id = any($1::text[])', [wsIds]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = 'system' and data->>'uid' = $1`, [actor.uid]);
      await db.pool.query('delete from public."idempotencyKeys" where id like $1', [`%${tag}%`]);
      await db.terminate();
    }
    for (const [key, value] of Object.entries(prevEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  it('review P2: extend, revoke and plan override replay their committed outcomes', async () => {
    const uid = `oplifecycle_${tag}`;
    const wsId = `ws_acc7_oplifecycle_${tag}`;
    grantUids.push(uid);
    wsIds.push(wsId);
    await db.collection('workspaces').doc(wsId).set({
      currency: 'USD', uid, name: 'Acc7 Op Lifecycle', plan: 'free', members: [uid],
      stripeSubscriptionId: 'sub_test_acc7_oplifecycle', subscriptionStatus: 'active',
      createdAt: new Date().toISOString(),
    });
    const input = {
      uid, email: `oplifecycle.${tag}@example.test`, kind: 'tester' as const,
      reason: 'lifecycle replay fixture', scope: 'all_owned_workspaces' as const,
    };
    const created = await createPlatformGrant(db, actor, { ...input, operationId: `create-a-${tag}-lifecycle` });

    const expiresAt = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const extendOp = `extend-${tag}-lifecycle`;
    const extended = await extendPlatformGrant(db, actor, created.grant.id, expiresAt, 'extend replay fixture', extendOp);
    const extendedRetry = await extendPlatformGrant(db, actor, created.grant.id, expiresAt, 'extend replay fixture', extendOp);
    assert.deepEqual(extendedRetry, extended, 'an unchanged extend retry returns the recorded result');
    await assert.rejects(
      () => extendPlatformGrant(db, actor, created.grant.id, new Date(Date.now() + 31 * 86_400_000).toISOString(), 'extend replay fixture', extendOp),
      (err: Error & { status?: number }) => err.status === 409,
      'a different expiry cannot reuse the extend operation id',
    );

    const revokeOp = `revoke-${tag}-lifecycle`;
    const revoked = await revokePlatformGrant(db, actor, created.grant.id, 'revoke replay fixture', revokeOp);
    const revokedRetry = await revokePlatformGrant(db, actor, created.grant.id, 'revoke replay fixture', revokeOp);
    assert.deepEqual(revokedRetry, revoked, 'a retry replays revocation instead of refusing an already-ended grant');
    await assert.rejects(
      () => revokePlatformGrant(db, actor, created.grant.id, 'a different revocation reason', revokeOp),
      (err: Error & { status?: number }) => err.status === 409,
    );

    const second = await createPlatformGrant(db, actor, { ...input, reason: 'active grant for override replay', operationId: `create-b-${tag}-lifecycle` });
    const overrideOp = `override-${tag}-lifecycle`;
    const overridden = await applyPlanOverride(db, actor, { uid, email: input.email },
      { bypassBilling: false, plan: 'pro' }, 'override replay fixture', overrideOp);
    assert.deepEqual(overridden.revokedGrants, [second.grant.id]);
    assert.deepEqual(overridden.stillBilled, ['Acc7 Op Lifecycle'], 'the override reports, but never cancels, the test subscription');
    const overrideRetry = await applyPlanOverride(db, actor, { uid, email: input.email },
      { bypassBilling: false, plan: 'pro' }, 'override replay fixture', overrideOp);
    assert.deepEqual(overrideRetry, overridden, 'the retry returns the original revoked-grant and billing outcome');

    const stored = (await db.collection('workspaces').doc(wsId).get()).data()!;
    assert.equal(stored.plan, 'pro');
    assert.equal(stored.bypassBilling, false);
    assert.equal(stored.stripeSubscriptionId, 'sub_test_acc7_oplifecycle', 'paid facts are untouched');
    assert.equal((await db.collection('platformGrants').doc(second.grant.id).get()).data()?.status, 'revoked');
    const audits = await db.pool.query<{ n: number }>(
      `select count(*)::int as n from public."auditLogs" where workspace_id = $1 and data->>'action' = 'ADMIN_ACCESS_GIVEN'`, [wsId]);
    assert.equal(audits.rows[0].n, 3, 'two creates and one override audited once; no retry repeated the mutation');
  });

  it('review P2: a committed extension replays after its requested expiry has passed', async () => {
    const uid = `opexpired_${tag}`;
    const wsId = `ws_acc7_opexpired_${tag}`;
    grantUids.push(uid);
    wsIds.push(wsId);
    await db.collection('workspaces').doc(wsId).set({
      currency: 'USD', uid, name: 'Acc7 Op Expired', plan: 'free', members: [uid],
      createdAt: new Date().toISOString(),
    });
    const created = await createPlatformGrant(db, actor, {
      uid, email: `opexpired.${tag}@example.test`, kind: 'tester',
      reason: 'expired replay fixture', scope: 'all_owned_workspaces',
      operationId: `create-${tag}-expired`,
    });
    const expiry = new Date(Date.now() + 1200).toISOString();
    const extendOp = `extend-${tag}-expired`;
    const extended = await extendPlatformGrant(db, actor, created.grant.id, expiry, 'extend past expiry fixture', extendOp);

    // Let the requested expiry pass, then replay the unchanged request: it must return the
    // recorded success instead of failing the future-date validation (review P2).
    await new Promise(resolve => setTimeout(resolve, 1400));
    const replay = await extendPlatformGrant(db, actor, created.grant.id, expiry, 'extend past expiry fixture', extendOp);
    assert.deepEqual(replay, extended, 'the committed extension replays after its expiry passes');
    await assert.rejects(
      () => extendPlatformGrant(db, actor, created.grant.id, expiry, 'extend past expiry fixture', `extend-${tag}-fresh`),
      (err: Error & { status?: number }) => err.status === 400,
      'a new execution still refuses a past expiry',
    );
  });

});
