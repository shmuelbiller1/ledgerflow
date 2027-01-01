/**
 * ACC-7 / #1335 review follow-up: the platform-grant lifecycle under real-world races.
 *
 * Owner P1s and CodeRabbit findings this suite pins down:
 *  - P1/ownership: one ownership definition (creator + co-owners) for grant writes AND enforcement,
 *    and the ownership decision is re-validated INSIDE the grant transaction (a demotion between
 *    the pre-check and the transaction must reject the grant, never half-apply it).
 *  - P1/plan restore: revocation restores the CURRENT commercial plan (`subscriptionPlan`), never a
 *    stale pre-grant snapshot over a newer Stripe write; an audited override the grant never
 *    displaced survives; the baseline is recorded independently of the bypass flag.
 *  - P1/multi-grant: one deterministic mirror rule for create/revoke/expire — a remaining tester
 *    keeps the bypass but not the ended complimentary grant's plan; the resolver reports the tester
 *    label from every covering grant and the strongest complimentary plan.
 *  - P1/sweep: expiry rechecks the due time under the transaction (extended grants are skipped),
 *    an already-ended grant is a safe no-op that does not abort the sweep, and a per-grant failure
 *    is reported while the rest still run.
 *  - P1/billing: the charge path and the assistant-credit balance both consume the ONE bypass
 *    answer, so a stale `bypassBilling: true` mirror after expiry can no longer zero charges or
 *    keep credits unlimited.
 *  - P2/malformed expiry: a corrupted expiry is inactive (never indefinite) and reported.
 *  - Legacy bypass: a pre-#1335 `bypassBilling=true` survives a grant's whole lifecycle.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { useLiveApiEnv } from './helpers/liveApiServer';
import {
  createPlatformGrant,
  revokePlatformGrant,
  expireDuePlatformGrants,
  listPlatformGrants,
  workspaceBillingBypassed,
} from '../server/services/platformGrantService';
import {
  aiSpendBypassed,
  platformGrantActive,
  resolveEffectiveEntitlement,
  type PlatformGrantRecord,
} from '../lib/entitlements';
import { chargeUsageAndTrace } from '../server/services/usageBilling';
import { assistantUsage, requirePlanCapacity } from '../server/middleware/planCapacity';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

type Db = Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;

const actor = { uid: '', email: '' };
function grantRow(uid: string, over: Partial<PlatformGrantRecord> = {}): PlatformGrantRecord {
  return {
    id: `grant_${crypto.randomBytes(6).toString('hex')}`,
    uid,
    kind: 'complimentary',
    level: 'full',
    scope: 'all_owned_workspaces',
    reason: 'fixture',
    grantedBy: { uid: 'fixture-admin', email: 'fixture@example.test' },
    grantedAt: new Date().toISOString(),
    expiresAt: null,
    status: 'active',
    ...over,
  };
}

describe('ACC-7 resolver rules (pure)', () => {
  const now = new Date('2026-12-11T12:00:00.000Z');
  const uid = 'owner-1';

  it('tester grants keep hard AI spend limits even when workspace billing is bypassed', () => {
    assert.equal(aiSpendBypassed(true, true), false, 'tester access is not unlimited external AI spend');
    assert.equal(aiSpendBypassed(true, false), true, 'ordinary complimentary access keeps its current bypass');
    assert.equal(aiSpendBypassed(false, false), false, 'a paid or free non-bypassed workspace remains governed by AI limits');
  });

  it('reports the tester label and strongest plan from ALL covering grants, and never Stripe with the grant plan', () => {
    const tester = grantRow(uid, { id: 'grant_tester', kind: 'tester', level: undefined, grantedAt: '2026-12-01T00:00:00.000Z' });
    const full = grantRow(uid, { id: 'grant_full', level: 'full', grantedAt: '2026-12-05T00:00:00.000Z' });
    const ws = {
      id: 'ws1', uid, plan: 'enterprise',
      bypassBilling: true, bypassBillingGrantId: 'grant_full', bypassBillingUntil: null,
      stripeSubscriptionId: 'sub_1', subscriptionStatus: 'active',
      // Stripe's own plan field was never written here: the meter shows Enterprise from the grant.
    };
    const e = resolveEffectiveEntitlement(ws, [tester, full], now);
    assert.equal(e.billingBypassed, true);
    assert.equal(e.tester, true, 'an active tester grant keeps its label even when a permanent grant decides access');
    assert.equal(e.effectivePlan, 'enterprise');
    assert.equal(e.planSource, 'platform_grant');
    assert.equal(e.paid.subscriptionPlan, null, 'the grant plan must never be reported as the Stripe plan (C3)');
    assert.deepEqual(e.discrepancies, [], JSON.stringify(e.discrepancies));
  });

  it('treats a malformed expiry as inactive and reports it; null expiry stays valid (P2)', () => {
    const corrupt = grantRow(uid, { id: 'grant_corrupt', expiresAt: 'not-a-date' });
    assert.equal(platformGrantActive(corrupt, now), false, 'malformed expiry is never indefinite access');
    assert.equal(platformGrantActive({ status: 'active', expiresAt: null }, now), true, 'no expiry is still no expiry');
    const e = resolveEffectiveEntitlement(
      { id: 'ws2', uid, plan: 'free', bypassBilling: true, bypassBillingGrantId: 'grant_corrupt' },
      [corrupt], now);
    assert.equal(e.billingBypassed, false, 'the corrupt grant cannot bypass billing');
    assert.ok(e.discrepancies.some(d => d.includes('malformed expiry')), JSON.stringify(e.discrepancies));
  });

  it('reports a mirror that disagrees with the deciding grant instead of accepting it (C5)', () => {
    const g = grantRow(uid, { id: 'grant_a' });
    const missing = resolveEffectiveEntitlement({ id: 'ws3', uid, plan: 'free' }, [g], now);
    assert.ok(missing.discrepancies.some(d => d.includes('bypass mirror is off')), JSON.stringify(missing.discrepancies));
    const other = resolveEffectiveEntitlement(
      { id: 'ws3', uid, plan: 'free', bypassBilling: true, bypassBillingGrantId: 'grant_other', bypassBillingUntil: null },
      [g], now);
    assert.ok(other.discrepancies.some(d => d.includes('while grant grant_a decides access')), JSON.stringify(other.discrepancies));
  });

  it('review P1: a grant that expired before the sweep releases the stale plan mirror at read time', () => {
    // Free workspace, complimentary grant raised the meter to enterprise, the sweep has not run:
    // no covering grant and the baseline still recorded — enforcement must resolve the REAL plan.
    const stale = resolveEffectiveEntitlement(
      { id: 'ws_stale', uid, plan: 'enterprise', planBeforeGrant: 'free',
        bypassBilling: true, bypassBillingGrantId: 'grant_gone', bypassBillingUntil: null },
      [], now);
    assert.equal(stale.billingBypassed, false, 'the expired grant stops bypassing billing');
    assert.equal(stale.effectivePlan, 'free', 'the Free workspace must not keep Enterprise capacity');
    assert.equal(stale.planSource, 'grant_baseline');
    // Stripe wrote its own plan meanwhile: Stripe wins, exactly like mirrorForOutcome's restore
    const paid = resolveEffectiveEntitlement(
      { id: 'ws_stale_paid', uid, plan: 'enterprise', planBeforeGrant: 'free',
        subscriptionPlan: 'pro', stripeSubscriptionId: 'sub_x', subscriptionStatus: 'active' },
      [], now);
    assert.equal(paid.effectivePlan, 'pro', "the current Stripe plan wins over the stale mirror");
    assert.equal(paid.planSource, 'grant_baseline');
  });

  it('review P2: a co-owner grant decides here exactly as it does in enforcement', () => {
    const coGrant = grantRow('owner-B', { id: 'grant_co', level: 'full' });
    const ws = { id: 'ws_co', uid: 'owner-A', plan: 'free',
      bypassBilling: true, bypassBillingGrantId: 'grant_co', bypassBillingUntil: null };
    const withOwners = resolveEffectiveEntitlement({ ...ws, ownerUids: ['owner-A', 'owner-B'] }, [coGrant], now);
    assert.equal(withOwners.billingBypassed, true, "the co-owner's grant covers the workspace");
    assert.deepEqual(withOwners.discrepancies, [], JSON.stringify(withOwners.discrepancies));
    const creatorOnly = resolveEffectiveEntitlement(ws, [coGrant], now);
    assert.equal(creatorOnly.billingBypassed, false, 'without the owner set only the creator counts (as before)');
  });

  it('review P2: a preserved legacy bypass keeps the resolver’s live answer through the pre-sweep window', () => {
    // The grant expired, the mirror still points at it (until passed, id set): the OLD conditions
    // answer false and the workspace loses its original indefinite access until the sweep runs.
    const e = resolveEffectiveEntitlement(
      { id: 'ws_legacy_win', uid, plan: 'free', legacyBypassBilling: true,
        bypassBilling: true, bypassBillingGrantId: 'grant_gone', bypassBillingUntil: '2026-12-10T00:00:00.000Z' },
      [], now);
    assert.equal(e.billingBypassed, true,
      'the preserved legacy entitlement is honored in the live answer, not only after mirror cleanup');
    assert.equal(e.effectivePlan, 'free', 'legacy bypass answers the seats/API gates, not a plan upgrade');
  });
});

describe('ACC-7: platform grant lifecycle under races', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const adminUid = crypto.randomUUID();
  const ownerA = `ownerA_${tag}`;
  const ownerB = `ownerB_${tag}`;
  const wsCoOwned = `ws_acc7_coowned_${tag}`;
  const wsPlan = `ws_acc7_plan_${tag}`;
  const wsStripe = `ws_acc7_stripe_${tag}`;
  const wsLegacy = `ws_acc7_legacy_${tag}`;
  const wsMulti = `ws_acc7_multi_${tag}`;
  const wsStale = `ws_acc7_stale_${tag}`;
  const wsCredit = `ws_acc7_credit_${tag}`;
  const grantUids = [ownerA, ownerB, `legacy_${tag}`, `multi_${tag}`, `stale_${tag}`, `race_${tag}`];
  const wsIds = [wsCoOwned, wsPlan, wsStripe, wsLegacy, wsMulti, wsStale, wsCredit];
  let db: Db;
  let prevEnv: Record<string, string | undefined> = {};

  before(async () => {
    prevEnv = useLiveApiEnv('acc7-grants');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    actor.uid = adminUid;
    actor.email = `admin.acc7.${tag}@example.test`;
    const now = new Date().toISOString();
    await db.collection('users').doc(adminUid).set({ uid: adminUid, email: actor.email, role: 'admin', updatedAt: now });
    await db.collection('admins').doc(adminUid).set({ uid: adminUid, email: actor.email, isAdmin: true, updatedAt: now });
  });

  after(async () => {
    if (db) {
      await db.pool.query('delete from public."workspaces" where id = any($1::text[])', [wsIds]);
      await db.pool.query('delete from public.admins where id = $1', [adminUid]);
      await db.pool.query('delete from public.users where id = $1', [adminUid]);
      await db.pool.query(`delete from public."platformGrants" where data->>'uid' = any($1::text[])`, [grantUids]);
      await db.pool.query('delete from public."workspaceShards" where id like any($1::text[])', [wsIds.map(w => `shard_${w}_%`)]);
      await db.pool.query('delete from public."billingLedgerTraces" where workspace_id = any($1::text[])', [wsIds]);
      await db.pool.query('delete from public."auditLogs" where workspace_id = any($1::text[])', [wsIds]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = 'system' and data->>'uid' = $1`, [adminUid]);
      await db.pool.query('delete from public."idempotencyKeys" where id like $1', [`%${tag}%`]);
      await db.terminate();
    }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });

  it('P1 ownership: a co-owner grant is honoured by enforcement, and follows an ownership transfer', async () => {
    await db.collection('workspaces').doc(wsCoOwned).set({
      currency: 'USD', uid: ownerA, name: 'Acc7 CoOwned', plan: 'free',
      members: [ownerA, ownerB], roles: { [ownerA]: 'owner', [ownerB]: 'owner' },
      createdAt: new Date().toISOString(),
    });
    const wsData = (await db.collection('workspaces').doc(wsCoOwned).get()).data()!;

    await createPlatformGrant(db, actor, {
      uid: ownerB, email: `b.${tag}@example.test`, kind: 'tester', reason: 'co-owner tester access for review P1',
    });
    assert.equal(await workspaceBillingBypassed(db, wsData, wsCoOwned), true,
      'a grant to the CO-OWNER must bypass billing for the workspace (same ownership policy)');

    // ownership transfer: B is demoted, A (no grant) is now the only owner
    await db.collection('workspaces').doc(wsCoOwned).update({
      members: [ownerA], roles: { [ownerA]: 'owner' },
    });
    const moved = (await db.collection('workspaces').doc(wsCoOwned).get()).data()!;
    assert.equal(await workspaceBillingBypassed(db, moved, wsCoOwned), false,
      'after the transfer nobody with a grant owns the workspace anymore');
  });

  it('P1 ownership: the grant transaction re-validates ownership and rejects a stale selection atomically', async () => {
    const wsId = `ws_acc7_race_${tag}`;
    wsIds.push(wsId);
    await db.collection('workspaces').doc(wsId).set({
      currency: 'USD', uid: ownerA, name: 'Acc7 Race', plan: 'free',
      members: [ownerA, ownerB], roles: { [ownerA]: 'owner', [ownerB]: 'owner' },
      createdAt: new Date().toISOString(),
    });

    // Simulate the race: the demotion commits between the pre-check and the transaction body.
    const racing = Object.create(db) as Db;
    let demoted = false;
    (racing as unknown as { runTransaction: unknown }).runTransaction = async (fn: unknown) => {
      if (!demoted) {
        demoted = true;
        await db.collection('workspaces').doc(wsId).update({ members: [ownerA], roles: { [ownerA]: 'owner' } });
      }
      return (db as unknown as { runTransaction: (f: unknown) => unknown }).runTransaction(fn);
    };

    await assert.rejects(
      () => createPlatformGrant(racing, actor, {
        uid: ownerB, email: `b.${tag}@example.test`, kind: 'tester',
        scope: 'selected_workspaces', workspaceIds: [wsId],
        reason: 'selection goes stale mid-flight',
      }),
      (err: Error & { status?: number }) => {
        assert.ok([400, 409].includes(err.status ?? 0), `expected a rejection, got ${err.status}: ${err.message}`);
        return true;
      },
      'the in-transaction ownership re-read must reject the stale selection',
    );
    const rows = await db.collection('platformGrants').where('uid', '==', ownerB)
      .where('status', '==', 'active').get();
    const leaked = rows.docs.filter(d => (d.data() as { reason?: string }).reason === 'selection goes stale mid-flight');
    assert.equal(leaked.length, 0, 'the rejected grant must leave no row behind (all-or-nothing)');
  });

  it('P1 plan restore: revocation restores the CURRENT Stripe plan, not the pre-grant snapshot', async () => {
    await db.collection('workspaces').doc(wsStripe).set({
      currency: 'USD', uid: `stripe_${tag}`, name: 'Acc7 Stripe', plan: 'growth',
      subscriptionPlan: 'growth', stripeSubscriptionId: `sub_${tag}`, subscriptionStatus: 'active',
      members: [`stripe_${tag}`], createdAt: new Date().toISOString(),
    });
    const uid = `stripe_${tag}`;
    grantUids.push(uid);
    const { grant } = await createPlatformGrant(db, actor, {
      uid, email: `stripe.${tag}@example.test`, kind: 'complimentary', level: 'full',
      reason: 'complimentary full while subscribed',
    });
    let ws = (await db.collection('workspaces').doc(wsStripe).get()).data()!;
    assert.equal(ws.plan, 'enterprise');
    assert.equal(ws.planBeforeGrant, 'growth');

    // Stripe upgrades/downgrades DURING the grant (the webhook writes plan + subscriptionPlan)
    await db.collection('workspaces').doc(wsStripe).update({ plan: 'pro', subscriptionPlan: 'pro' });

    await revokePlatformGrant(db, actor, grant.id, 'review P1: restore current entitlement');
    ws = (await db.collection('workspaces').doc(wsStripe).get()).data()!;
    assert.equal(ws.plan, 'pro', 'the newer Stripe plan wins over the stale growth snapshot');
    assert.equal(ws.planBeforeGrant, null);
    assert.equal(ws.bypassBilling, false);
  });

  it('P1 plan restore: an audited override the grant never displaced survives its revocation', async () => {
    await db.collection('workspaces').doc(wsPlan).set({
      currency: 'USD', uid: ownerA, name: 'Acc7 Plan', plan: 'pro',
      members: [ownerA], createdAt: new Date().toISOString(),
    });
    const { grant } = await createPlatformGrant(db, actor, {
      uid: ownerA, email: `a.${tag}@example.test`, kind: 'tester', reason: 'tester on an audited Pro override',
    });
    await revokePlatformGrant(db, actor, grant.id, 'review P1: do not downgrade what the grant never changed');
    const ws = (await db.collection('workspaces').doc(wsPlan).get()).data()!;
    assert.equal(ws.plan, 'pro', 'a tester grant must not turn the audited Pro override into Free');
    assert.equal(ws.bypassBilling, false);
  });

  it('review P2: a second grant cycle restores the displaced plan, not Free', async () => {
    const uid = `cycle_${tag}`;
    grantUids.push(uid);
    const wsId = `ws_acc7_cycle_${tag}`;
    wsIds.push(wsId);
    await db.collection('workspaces').doc(wsId).set({
      currency: 'USD', uid, name: 'Acc7 Cycle', plan: 'pro',
      members: [uid], createdAt: new Date().toISOString(),
    });
    const first = await createPlatformGrant(db, actor, {
      uid, email: `cycle.${tag}@example.test`, kind: 'complimentary', level: 'full', reason: 'first cycle',
    });
    let ws = (await db.collection('workspaces').doc(wsId).get()).data()!;
    assert.equal(ws.plan, 'enterprise');
    assert.equal(ws.planBeforeGrant, 'pro');
    await revokePlatformGrant(db, actor, first.grant.id, 'end of the first cycle');
    ws = (await db.collection('workspaces').doc(wsId).get()).data()!;
    assert.equal(ws.plan, 'pro');
    assert.equal(ws.planBeforeGrant, null);

    const second = await createPlatformGrant(db, actor, {
      uid, email: `cycle.${tag}@example.test`, kind: 'complimentary', level: 'full', reason: 'second cycle',
    });
    ws = (await db.collection('workspaces').doc(wsId).get()).data()!;
    assert.equal(ws.plan, 'enterprise');
    assert.equal(ws.planBeforeGrant, 'pro', 'a cleared baseline is fresh again for the next cycle');
    await revokePlatformGrant(db, actor, second.grant.id, 'end of the second cycle');
    ws = (await db.collection('workspaces').doc(wsId).get()).data()!;
    assert.equal(ws.plan, 'pro', 'the second cycle must restore Pro, not Free');
    assert.equal(ws.planBeforeGrant, null);
  });

  it('review P2: a retried create with the same operation id replays the committed grant', async () => {
    const uid = `opid_${tag}`;
    grantUids.push(uid);
    const operationId = `op-${tag}-${crypto.randomBytes(4).toString('hex')}`;
    const input = { uid, email: `opid.${tag}@example.test`, kind: 'tester' as const, reason: 'stable operation identity', operationId };
    const first = await createPlatformGrant(db, actor, input);
    const retry = await createPlatformGrant(db, actor, input);
    assert.equal(retry.grant.id, first.grant.id, 'the replay returns the ORIGINAL committed grant');
    let rows = await db.collection('platformGrants').where('uid', '==', uid).get();
    assert.equal(rows.size, 1, 'the retry must not create a second active grant');

    // a genuinely separate operation carries its own id and creates its own grant
    const separate = await createPlatformGrant(db, actor, { ...input, operationId: `${operationId}-b` });
    assert.notEqual(separate.grant.id, first.grant.id);
    rows = await db.collection('platformGrants').where('uid', '==', uid).get();
    assert.equal(rows.size, 2);

    // the same operation id with a different payload is refused, never silently replayed
    await assert.rejects(
      () => createPlatformGrant(db, actor, { ...input, reason: 'a different request under the same id' }),
      (err: Error & { status?: number }) => err.status === 409,
      'an operation id is bound to its payload');
  });

  it('review P2: the operation id fingerprint carries the expiry POLICY, not the computed date', async () => {
    const uid = `opexp_${tag}`;
    grantUids.push(uid);
    const operationId = `opexp-${tag}-${crypto.randomBytes(4).toString('hex')}`;
    const base = {
      uid, email: `opexp.${tag}@example.test`, kind: 'complimentary' as const, level: 'full' as const,
      reason: 'expiry policy in the fingerprint', operationId,
    };
    const first = await createPlatformGrant(db, actor, { ...base, durationDays: 30 });
    // the same id with a different expiry POLICY is a different request: refused, never replayed
    // (a permanent grant replayed with a finite expiry must not silently stay permanent)
    await assert.rejects(
      () => createPlatformGrant(db, actor, { ...base, durationDays: 90 }),
      (err: Error & { status?: number }) => err.status === 409,
      'changing durationDays under the same operation id must be refused');
    // an unchanged retry of the SAME policy still replays the committed grant
    const retry = await createPlatformGrant(db, actor, { ...base, durationDays: 30 });
    assert.equal(retry.grant.id, first.grant.id, 'the identical retry replays');
    await revokePlatformGrant(db, actor, first.grant.id, 'test cleanup for the expiry fingerprint case');
  });

  it('review P2: revoking one owner’s grant keeps the mirror bypassed for the co-owner’s grant', async () => {
    await db.collection('workspaces').doc(wsCoOwned).set({
      currency: 'USD', uid: ownerA, name: 'Acc7 CoOwned', plan: 'free',
      members: [ownerA, ownerB], roles: { [ownerA]: 'owner', [ownerB]: 'owner' },
      createdAt: new Date().toISOString(),
    });
    const bGrant = await createPlatformGrant(db, actor, {
      uid: ownerB, email: `b.${tag}@example.test`, kind: 'tester', reason: 'co-owner coverage for the mirror',
    });
    const aGrant = await createPlatformGrant(db, actor, {
      uid: ownerA, email: `a.${tag}@example.test`, kind: 'complimentary', level: 'full',
      reason: 'second owner complimentary access',
    });
    let ws = (await db.collection('workspaces').doc(wsCoOwned).get()).data()!;
    assert.equal(ws.bypassBilling, true, 'both owners cover the workspace');
    await revokePlatformGrant(db, actor, aGrant.grant.id, 'review P2: the co-owner still covers this workspace');
    ws = (await db.collection('workspaces').doc(wsCoOwned).get()).data()!;
    assert.equal(ws.bypassBilling, true, 'the co-owner grant still covers — the mirror must stay bypassed');
    assert.equal(ws.bypassBillingGrantId, bGrant.grant.id, 'the deciding grant is the co-owner’s');
  });

  it('review P2: a plan the grant never displaced survives its complimentary revocation', async () => {
    const eqUid = `equal_${tag}`;
    const wsEqual = `ws_acc7_equal_${tag}`;
    wsIds.push(wsEqual);
    grantUids.push(eqUid);
    await db.collection('workspaces').doc(wsEqual).set({
      currency: 'USD', uid: eqUid, name: 'Acc7 Equal', plan: 'enterprise',
      members: [eqUid], createdAt: new Date().toISOString(),
    });
    const { grant } = await createPlatformGrant(db, actor, {
      uid: eqUid, email: `equal.${tag}@example.test`, kind: 'complimentary', level: 'full',
      reason: 'workspace already sits on the grant plan',
    });
    let ws = (await db.collection('workspaces').doc(wsEqual).get()).data()!;
    assert.equal(ws.plan, 'enterprise');
    assert.equal(ws.planBeforeGrant ?? null, null, 'nothing was displaced, so no baseline is recorded');
    await revokePlatformGrant(db, actor, grant.id, 'review P2: never downgrade a plan the grant did not change');
    ws = (await db.collection('workspaces').doc(wsEqual).get()).data()!;
    assert.equal(ws.plan, 'enterprise', 'Enterprise must not become Free after a full grant/revoke cycle');
    assert.equal(ws.bypassBilling, false);
  });

  it('review P2: restore ignores a stale subscriptionPlan once the subscription pointer is gone', async () => {
    const staleUid = `staleplan_${tag}`;
    const wsStalePlan = `ws_acc7_staleplan_${tag}`;
    wsIds.push(wsStalePlan);
    grantUids.push(staleUid);
    await db.collection('workspaces').doc(wsStalePlan).set({
      currency: 'USD', uid: staleUid, name: 'Acc7 StalePlan', plan: 'growth',
      members: [staleUid], createdAt: new Date().toISOString(),
    });
    const { grant } = await createPlatformGrant(db, actor, {
      uid: staleUid, email: `staleplan.${tag}@example.test`, kind: 'complimentary', level: 'full',
      reason: 'complimentary over a subscribed growth plan',
    });
    // the subscription was canceled: the pointer is gone but a stale subscriptionPlan copy lingers
    await db.collection('workspaces').doc(wsStalePlan).update({
      stripeSubscriptionId: null, subscriptionStatus: 'canceled', subscriptionPlan: 'pro',
    });
    await revokePlatformGrant(db, actor, grant.id, 'review P2: no live subscription, no commercial restore');
    const ws = (await db.collection('workspaces').doc(wsStalePlan).get()).data()!;
    assert.equal(ws.plan, 'growth', 'the recorded baseline wins over the stale Stripe copy');
    assert.equal(ws.planBeforeGrant, null);
  });

  it('P1 expiry-before-sweep: capacity and assistant limits resolve the plan, not the stale mirror', async () => {
    const uid = `staleplan_${tag}`;
    grantUids.push(uid);
    const wsId = `ws_acc7_staleplan_${tag}`;
    wsIds.push(wsId);
    // A Free workspace whose grant raised the mirror to enterprise, expired before the sweep ran.
    await db.collection('workspaces').doc(wsId).set({
      currency: 'USD', uid, name: 'Acc7 StalePlan', plan: 'enterprise', planBeforeGrant: 'free',
      bypassBilling: false, bypassBillingGrantId: null, bypassBillingUntil: null,
      entityCount: 3, members: [uid], createdAt: new Date().toISOString(),
    });

    // Free allows 1 entity; the stale Enterprise mirror (50) must not let entity #4 through.
    const res = {
      statusCode: 200, jsonBody: null as unknown,
      status(code: number) { this.statusCode = code; return this; },
      json(body: unknown) { this.jsonBody = body; return this; },
    };
    let nextCalled = false;
    const handler = requirePlanCapacity('entities', db);
    await handler(
      { body: { workspaceId: wsId } } as never,
      res as never,
      (() => { nextCalled = true; }) as never,
    );
    assert.equal(nextCalled, false, 'the stale Enterprise mirror must not grant Enterprise capacity');
    assert.equal(res.statusCode, 402, JSON.stringify(res.jsonBody));

    // Assistant limits follow the same enforced plan: Free = 50 turns, not Enterprise's 25,000.
    const usage = await assistantUsage(db, wsId);
    assert.ok(usage?.limits, 'a non-bypassed workspace reports its limits');
    assert.equal(usage!.limits!.costCents, 25, 'the Free allowance applies until the sweep releases the mirror');
  });

  it('A5 tester access does not remove assistant spend and turn ceilings', async () => {
    const uid = `tester_ai_${tag}`;
    const wsId = `ws_acc7_tester_ai_${tag}`;
    grantUids.push(uid);
    wsIds.push(wsId);
    await db.collection('workspaces').doc(wsId).set({
      currency: 'USD', uid, name: 'Acc7 Tester AI', plan: 'free', members: [uid], createdAt: new Date().toISOString(),
    });
    const { grant } = await createPlatformGrant(db, actor, {
      uid, email: `tester-ai.${tag}@example.test`, kind: 'tester', reason: 'synthetic tester spend cap regression',
    });
    const ws = (await db.collection('workspaces').doc(wsId).get()).data()!;
    const usage = await assistantUsage(db, wsId, ws);
    assert.ok(usage?.limits, 'tester access retains plan-derived model-turn and cost limits');
    assert.equal(usage?.credits?.unlimited, false, 'tester grant does not make AI credits unlimited');
    await revokePlatformGrant(db, actor, grant.id, 'fixture done');
  });

  it('P1 multi-grant: revoking the full grant leaves the tester bypass but restores the plan meter', async () => {
    const uid = `multi_${tag}`;
    await db.collection('workspaces').doc(wsMulti).set({
      currency: 'USD', uid, name: 'Acc7 Multi', plan: 'free',
      members: [uid], createdAt: new Date().toISOString(),
    });
    const tester = await createPlatformGrant(db, actor, {
      uid, email: `multi.${tag}@example.test`, kind: 'tester', reason: 'tester cohort first',
    });
    const full = await createPlatformGrant(db, actor, {
      uid, email: `multi.${tag}@example.test`, kind: 'complimentary', level: 'full',
      reason: 'then complimentary full',
    });

    let ws = (await db.collection('workspaces').doc(wsMulti).get()).data()!;
    assert.equal(ws.plan, 'enterprise');
    assert.equal(ws.planBeforeGrant, 'free', 'the baseline is recorded even though the tester already set the bypass flag');

    const grants = [tester.grant, full.grant] as PlatformGrantRecord[];
    const both = resolveEffectiveEntitlement(
      { id: wsMulti, uid, plan: String(ws.plan), bypassBilling: true, bypassBillingGrantId: String(ws.bypassBillingGrantId), bypassBillingUntil: null },
      grants, new Date());
    assert.equal(both.tester, true, 'the tester label survives while both grants are active');
    assert.equal(both.effectivePlan, 'enterprise');

    await revokePlatformGrant(db, actor, full.grant.id, 'review P1: recompute from the remaining grants');
    ws = (await db.collection('workspaces').doc(wsMulti).get()).data()!;
    assert.equal(ws.bypassBilling, true, 'the remaining tester grant still bypasses billing');
    assert.equal(ws.bypassBillingGrantId, tester.grant.id, 'the mirror id follows the remaining grant');
    assert.equal(ws.plan, 'free', 'the ended full grant’s Enterprise meter is gone; the tester never owned a plan');
    assert.equal(ws.planBeforeGrant, null);
  });

  it('legacy bypass: a pre-#1335 flag survives a grant’s whole lifecycle', async () => {
    const uid = `legacy_${tag}`;
    await db.collection('workspaces').doc(wsLegacy).set({
      currency: 'USD', uid, name: 'Acc7 Legacy', plan: 'free',
      bypassBilling: true,
      members: [uid], createdAt: new Date().toISOString(),
    });
    const { grant } = await createPlatformGrant(db, actor, {
      uid, email: `legacy.${tag}@example.test`, kind: 'tester', reason: 'grant over a legacy bypass',
    });
    let ws = (await db.collection('workspaces').doc(wsLegacy).get()).data()!;
    assert.equal(ws.legacyBypassBilling, true, 'the pre-#1335 access is preserved when the grant takes the mirror over');

    await revokePlatformGrant(db, actor, grant.id, 'revoking the grant must not revoke the legacy access');
    ws = (await db.collection('workspaces').doc(wsLegacy).get()).data()!;
    assert.equal(ws.bypassBilling, true, 'the original legacy bypass is still there');
    assert.equal(ws.bypassBillingGrantId, null);
    assert.equal(await workspaceBillingBypassed(db, ws, wsLegacy), true);
  });

  it('review P2: the preserved legacy bypass answers in the expiry window, before the sweep clears the mirror', async () => {
    const uid = `legacywin_${tag}`;
    const wsId = `ws_acc7_legacywin_${tag}`;
    wsIds.push(wsId);
    await db.collection('workspaces').doc(wsId).set({
      currency: 'USD', uid, name: 'Acc7 Legacy Window', plan: 'free',
      bypassBilling: true, members: [uid], createdAt: new Date().toISOString(),
    });
    const expiresAt = new Date(Date.now() + 1200).toISOString();
    const { grant } = await createPlatformGrant(db, actor, {
      uid, email: `legacywin.${tag}@example.test`, kind: 'tester',
      reason: 'short grant over a legacy bypass', expiresAt,
    });
    while (Date.parse(expiresAt) > Date.now()) await sleep(50);
    const ws = (await db.collection('workspaces').doc(wsId).get()).data()!;
    assert.ok(ws.bypassBillingGrantId, 'precondition: the mirror still carries the expired grant (no sweep yet)');
    assert.equal(await workspaceBillingBypassed(db, ws, wsId), true,
      'the preserved legacy entitlement answers immediately, not only after the daily sweep');
    await revokePlatformGrant(db, actor, grant.id, 'cleanup');
  });

  /** The sweep covers every due grant in the database, and other test files run beside this one: show it only ours. */
  const sweepOnly = (ids: string[]): Db => {
    const own = Object.create(db) as Db;
    (own as unknown as { collection: unknown }).collection = (name: string) => {
      const rows = db.collection(name);
      if (name !== 'platformGrants') return rows;
      return {
        doc: (id: string) => rows.doc(id),
        where: (...args: Parameters<typeof rows.where>) => {
          const query = rows.where(...args); // a longer query built on this one stays the real one
          const due = query.get.bind(query);
          return Object.assign(query, { get: async () => ({ docs: (await due()).docs.filter(row => ids.includes(row.id)) }) });
        },
      };
    };
    return own;
  };

  it('P1 sweep: an extension landed after the snapshot wins — the sweep skips, never expires it', async () => {
    const uid = `race_${tag}`;
    const wsId = `ws_acc7_sweep_${tag}`;
    wsIds.push(wsId);
    await db.collection('workspaces').doc(wsId).set({
      currency: 'USD', uid, name: 'Acc7 Sweep', plan: 'free', members: [uid],
      createdAt: new Date().toISOString(),
    });
    const soon = new Date(Date.now() + 1500).toISOString();
    const { grant } = await createPlatformGrant(db, actor, {
      uid, email: `sweep.${tag}@example.test`, kind: 'tester', reason: 'short-lived tester', expiresAt: soon,
    });
    while (Date.parse(soon) > Date.now()) await sleep(25);

    const racing = sweepOnly([grant.id]);
    let extended = false;
    (racing as unknown as { runTransaction: unknown }).runTransaction = async (fn: unknown) => {
      if (!extended) {
        extended = true;
        await db.collection('platformGrants').doc(grant.id).update({
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        });
      }
      return (db as unknown as { runTransaction: (f: unknown) => unknown }).runTransaction(fn);
    };
    const result = await expireDuePlatformGrants(racing, new Date());
    assert.deepEqual(result.skipped, [grant.id], 'the extended grant is skipped, not expired');
    const row = (await db.collection('platformGrants').doc(grant.id).get()).data()!;
    assert.equal(row.status, 'active', 'an extension must survive the sweep');
  });

  it('P1 sweep: an already-revoked or failing grant never aborts the rest of the sweep', async () => {
    const uid = `race_${tag}`;
    const wsId = `ws_acc7_sweep2_${tag}`;
    wsIds.push(wsId);
    await db.collection('workspaces').doc(wsId).set({
      currency: 'USD', uid, name: 'Acc7 Sweep2', plan: 'free', members: [uid],
      createdAt: new Date().toISOString(),
    });
    const soon = new Date(Date.now() + 1500).toISOString();
    const a = await createPlatformGrant(db, actor, {
      uid, email: `sweep.${tag}@example.test`, kind: 'tester', reason: 'due grant A', expiresAt: soon,
    });
    const b = await createPlatformGrant(db, actor, {
      uid, email: `sweep.${tag}@example.test`, kind: 'tester', reason: 'due grant B', expiresAt: soon,
    });
    while (Date.parse(soon) > Date.now()) await sleep(25);

    // Race the FIRST transaction: A gets revoked by another operator just before its sweep write.
    const racing = sweepOnly([a.grant.id, b.grant.id]);
    let first = true;
    (racing as unknown as { runTransaction: unknown }).runTransaction = async (fn: unknown) => {
      if (first) {
        first = false;
        await db.collection('platformGrants').doc(a.grant.id).update({
          status: 'revoked', revokedAt: new Date().toISOString(),
          revokedBy: actor, revokeReason: 'concurrent operator', updatedAt: new Date().toISOString(),
        });
      }
      return (db as unknown as { runTransaction: (f: unknown) => unknown }).runTransaction(fn);
    };
    const raced = await expireDuePlatformGrants(racing, new Date());
    assert.ok(raced.skipped.includes(a.grant.id), `A is a safe no-op: ${JSON.stringify(raced)}`);
    assert.ok(raced.expired.includes(b.grant.id), `B still gets swept: ${JSON.stringify(raced)}`);
    assert.equal((await db.collection('platformGrants').doc(b.grant.id).get()).data()!.status, 'expired');

    // A transient per-grant failure is reported, and the other due grant still runs.
    const soon2 = new Date(Date.now() + 1500).toISOString();
    const c = await createPlatformGrant(db, actor, {
      uid, email: `sweep.${tag}@example.test`, kind: 'tester', reason: 'due grant C', expiresAt: soon2,
    });
    const d = await createPlatformGrant(db, actor, {
      uid, email: `sweep.${tag}@example.test`, kind: 'tester', reason: 'due grant D', expiresAt: soon2,
    });
    while (Date.parse(soon2) > Date.now()) await sleep(25);
    const failing = sweepOnly([c.grant.id, d.grant.id]);
    let boom = true;
    (failing as unknown as { runTransaction: unknown }).runTransaction = async (fn: unknown) => {
      if (boom) {
        boom = false;
        throw new Error('transient transaction failure');
      }
      return (db as unknown as { runTransaction: (f: unknown) => unknown }).runTransaction(fn);
    };
    const failedRun = await expireDuePlatformGrants(failing, new Date());
    assert.equal(failedRun.failed.length, 1, JSON.stringify(failedRun));
    assert.equal(failedRun.expired.length, 1, JSON.stringify(failedRun));
    const ids = new Set([failedRun.failed[0].id, failedRun.expired[0]]);
    assert.deepEqual(ids, new Set([c.grant.id, d.grant.id]));
    const failedId = failedRun.failed[0].id;
    assert.equal((await db.collection('platformGrants').doc(failedId).get()).data()!.status, 'active',
      'the failed grant is untouched — the sweep reports it instead of corrupting it');
  });

  it('P2 malformed expiry: inert for enforcement and ignored by the sweep, never indefinite', async () => {
    const uid = `stale_${tag}`;
    const wsId = `ws_acc7_malformed_${tag}`;
    wsIds.push(wsId);
    const badId = `grant_bad_${tag}`;
    await db.collection('workspaces').doc(wsId).set({
      currency: 'USD', uid, name: 'Acc7 Malformed', plan: 'free',
      bypassBilling: true, bypassBillingGrantId: badId, bypassBillingUntil: 'not-a-date',
      members: [uid], createdAt: new Date().toISOString(),
    });
    await db.collection('platformGrants').doc(badId).set(grantRow(uid, { id: badId, expiresAt: 'not-a-date' }));
    const ws = (await db.collection('workspaces').doc(wsId).get()).data()!;
    assert.equal(await workspaceBillingBypassed(db, ws, wsId), false, 'a corrupted expiry grants no access');
    const swept = await expireDuePlatformGrants(db, new Date());
    assert.ok(!swept.expired.includes(badId), 'the sweep does not flip a row it cannot parse');
    assert.equal((await db.collection('platformGrants').doc(badId).get()).data()!.status, 'active');
  });

  it('P1 billing: the charge path consumes the ONE bypass answer — a stale mirror cannot zero the charge', async () => {
    const uid = `stale_${tag}`;
    const wsId = wsStale;
    const soon = new Date(Date.now() + 1500).toISOString();
    await db.collection('workspaces').doc(wsId).set({
      currency: 'USD', uid, name: 'Acc7 Stale', plan: 'free',
      members: [uid], createdAt: new Date().toISOString(),
    });
    const { grant } = await createPlatformGrant(db, actor, {
      uid, email: `stale.${tag}@example.test`, kind: 'tester', reason: 'grant that will lapse', expiresAt: soon,
    });
    while (Date.parse(soon) > Date.now()) await sleep(25);
    // The grant lapsed but no sweep/mirror write happened: the workspace still carries the mirror.
    const stale = (await db.collection('workspaces').doc(wsId).get()).data()!;
    assert.equal(stale.bypassBilling, true, 'fixture: the stale mirror is exactly the bug scenario');

    const charged = await chargeUsageAndTrace({
      db, workspaceId: wsId, baseWeight: 5, baseCents: 100, isCustomKeyUsed: false,
      wsData: stale, trace: { algorithmName: 'ACC7_TEST', complexityFormat: 'simple', executionTimeMs: 1 },
    });
    assert.ok(charged, 'the charge still runs');
    const after = (await db.collection('workspaces').doc(wsId).get()).data()!;
    assert.ok(Number(after.apiQuotaTotalCentsUsed || 0) > 0,
      'the stale mirror must not zero the charge after the grant expired');

    // Control: with a live grant the same charge is zero (bypass intact).
    const live = await createPlatformGrant(db, actor, {
      uid, email: `stale.${tag}@example.test`, kind: 'tester', reason: 'fresh grant for the control',
    });
    const liveWs = (await db.collection('workspaces').doc(wsId).get()).data()!;
    const beforeLive = Number(liveWs.apiQuotaTotalCentsUsed || 0);
    await chargeUsageAndTrace({
      db, workspaceId: wsId, baseWeight: 5, baseCents: 100, isCustomKeyUsed: false,
      wsData: liveWs, trace: { algorithmName: 'ACC7_TEST', complexityFormat: 'simple', executionTimeMs: 1 },
    });
    const afterLive = (await db.collection('workspaces').doc(wsId).get()).data()!;
    assert.equal(Number(afterLive.apiQuotaTotalCentsUsed || 0), beforeLive, 'an active grant still zeroes the charge');
    await revokePlatformGrant(db, actor, live.grant.id, 'control done');
    await revokePlatformGrant(db, actor, grant.id, 'fixture done');
  });

  it('P1 credits: assistant usage takes the ONE bypass answer — a stale mirror cannot keep credits unlimited', async () => {
    const uid = `stale_${tag}`;
    const wsId = wsCredit;
    const now = new Date();
    await db.collection('workspaces').doc(wsId).set({
      currency: 'USD', uid, name: 'Acc7 Credit', plan: 'free',
      bypassBilling: true, bypassBillingGrantId: 'grant_lapsed',
      members: [uid], createdAt: new Date().toISOString(),
    });
    const ws = (await db.collection('workspaces').doc(wsId).get()).data()!;
    const stale = await assistantUsage(db, wsId, ws, now, db.pool, false);
    assert.ok(stale?.credits, 'the balance resolves');
    assert.equal(stale.credits.unlimited, false,
      'billing applies again after expiry: the stale mirror must not keep credits unlimited');
    const bypassed = await assistantUsage(db, wsId, ws, now, db.pool, true);
    assert.equal(bypassed?.credits?.unlimited, true, 'an active bypass is still unlimited');
  });

  it('P1: a tester revoked before the sweep cannot erase the complimentary grant’s baseline', async () => {
    const uid = `overlap_${tag}`;
    const wsO = `ws_acc7_overlap_${tag}`;
    wsIds.push(wsO);
    await db.collection('workspaces').doc(wsO).set({
      currency: 'USD', uid, name: 'Acc7 Overlap', plan: 'free', members: [uid],
      createdAt: new Date().toISOString(),
    });
    const tester = await createPlatformGrant(db, actor, {
      uid, email: `overlap.${tag}@example.test`, kind: 'tester', reason: 'long tester grant',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const due = new Date(Date.now() + 150).toISOString();
    const full = await createPlatformGrant(db, actor, {
      uid, email: `overlap.${tag}@example.test`, kind: 'complimentary', level: 'full',
      reason: 'complimentary overlapping the tester', expiresAt: due,
    });
    let ws = (await db.collection('workspaces').doc(wsO).get()).data()!;
    assert.equal(ws.plan, 'enterprise');
    assert.equal(ws.planBeforeGrant, 'free');

    // the complimentary grant expires (by time) but the sweep has not run yet, and the operator
    // revokes the tester first: `covering` sees neither grant, so the old clear branch fired here
    while (Date.parse(due) > Date.now()) await sleep(25);
    await revokePlatformGrant(db, actor, tester.grant.id, 'review P1: revoke before the sweep');
    ws = (await db.collection('workspaces').doc(wsO).get()).data()!;
    assert.equal(ws.planBeforeGrant, 'free',
      'the baseline provenance must survive until the sweep releases the meter');
    assert.equal(ws.bypassBilling, false, 'no active grant remains for the bypass flag');

    // enforcement meanwhile answers through the retained baseline — never stale Enterprise
    const { resolveEffectiveEntitlement } = await import('../lib/entitlements');
    const ent = resolveEffectiveEntitlement({
      id: wsO, uid, plan: String(ws.plan), planBeforeGrant: String(ws.planBeforeGrant),
      bypassBilling: false, members: [uid],
    } as never, [], new Date());
    assert.equal(ent.effectivePlan, 'free', 'a retained baseline keeps enforcing Free');

    // the sweep then restores the meter from that provenance
    const swept = await expireDuePlatformGrants(db, new Date());
    assert.ok(swept.expired.includes(full.grant.id), JSON.stringify(swept));
    ws = (await db.collection('workspaces').doc(wsO).get()).data()!;
    assert.equal(ws.plan, 'free', 'the expired complimentary grant’s sweep restores Free');
    assert.equal(ws.planBeforeGrant, null, 'the restored baseline is consumed');
  });

  it('P2: a plan override keeps a co-owner’s covering grant on the workspace mirror', async () => {
    const { applyPlanOverride } = await import('../server/services/platformGrantService');
    const a = `ovr_a_${tag}`;
    const b = `ovr_b_${tag}`;
    const wsOvr = `ws_ovr_${tag}`;
    wsIds.push(wsOvr);
    grantUids.push(b);
    await db.collection('workspaces').doc(wsOvr).set({
      currency: 'USD', uid: a, name: 'Acc7 Override Coowner', plan: 'free',
      roles: { [a]: 'owner', [b]: 'owner' }, members: [a, b],
      createdAt: new Date().toISOString(),
    });
    const bGrant = await createPlatformGrant(db, actor, {
      uid: b, email: `ovr.b.${tag}@example.test`, kind: 'complimentary', level: 'full',
      reason: 'co-owner grant survives an override on the other owner',
    });
    try {
      await applyPlanOverride(db, actor, { uid: a, email: `ovr.a.${tag}@example.test` },
        { bypassBilling: false, plan: 'free' }, 'review P2: co-owner coverage');
      const ws = (await db.collection('workspaces').doc(wsOvr).get()).data()!;
      assert.equal(ws.bypassBilling, true, 'the co-owner’s active grant keeps the bypass');
      assert.equal(ws.bypassBillingGrantId, bGrant.grant.id, 'the mirror id names that grant');
      assert.equal(ws.plan, 'free', 'the override still decides this person’s plan');
    } finally {
      await revokePlatformGrant(db, actor, bGrant.grant.id, 'round4 cleanup');
    }
    const ws = (await db.collection('workspaces').doc(wsOvr).get()).data()!;
    assert.equal(ws.bypassBilling, false, 'revoke the co-owner grant and the mirror clears too');
  });

  it('the daily expiry job fails loudly when a due grant cannot be ended', async () => {
    const { runDailyPlatformGrantExpiry } = await import('../server/services/platformGrantService');
    const tag2 = crypto.randomBytes(3).toString('hex');
    const wsF = `ws_cronfail_${tag2}`;
    const gF = `pg_cronfail_${tag2}`;
    const ownerF = crypto.randomUUID();
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{"provider":"password"}'::jsonb)`,
      [ownerF, `cronfail.${tag2}@example.test`]);
    await db.collection('users').doc(ownerF).set({
      uid: ownerF, email: `cronfail.${tag2}@example.test`, role: 'client',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    // a due grant whose end transaction fails transiently — the sweep reports it in `failed`
    await db.collection('platformGrants').doc(gF).set({
      workspaceId: wsF, uid: ownerF, scope: 'billing-bypass', status: 'active',
      reason: 'review', durationDays: 1,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      createdBy: ownerF, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    const { getDb } = await import('../server/db/firestore');
    const realDb = getDb();
    const realRun = realDb.runTransaction.bind(realDb);
    let first = true;
    (realDb as unknown as { runTransaction: unknown }).runTransaction = async (fn: unknown) => {
      if (first) {
        first = false;
        throw new Error('transient transaction failure');
      }
      return realRun(fn as Parameters<typeof realRun>[0]);
    };
    try {
      await assert.rejects(
        () => runDailyPlatformGrantExpiry(),
        /failed/i,
        'the cron job must throw instead of reporting success while a due grant survived',
      );
      assert.equal(first, false, 'the failure came from the due grant’s end transaction');
    } finally {
      (realDb as unknown as { runTransaction: unknown }).runTransaction = realRun;
      await db.collection('platformGrants').doc(gF).delete();
      await db.collection('users').doc(ownerF).delete();
      await db.pool.query('delete from auth.sessions where user_id = $1::uuid', [ownerF]);
      await db.pool.query('delete from auth.users where id = $1::uuid', [ownerF]);
      // only this file's own rows: the other test files share the 'system' audit log and read theirs back
      await db.pool.query(`delete from public."auditLogs" where workspace_id = $1
        or (workspace_id = 'system' and (data->>'uid' = any($2::text[]) or data->>'entityId' = any($2::text[])))`, [wsF, [ownerF, wsF, gF]]);
    }
  });

  it('B3: the grant list orders by grant time before the page limit', async () => {
    const rows = await listPlatformGrants(db);
    assert.ok(rows.length >= 1, 'the fixture grants exist');
    const times = rows.map(r => r.grantedAt);
    const sorted = [...times].sort((a, b) => b.localeCompare(a));
    assert.deepEqual(times, sorted, 'newest first, from the query itself');
  });
});
