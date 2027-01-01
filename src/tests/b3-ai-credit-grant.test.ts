/**
 * B3 (#1335): explicit AI-credit grants use the ONE existing credit meter
 * (`aiCreditsGranted` / `aiCreditsGrantedMonth` read by `aiCreditBalance`) with grant records as
 * the authority. Preview writes nothing; missing, expired and revoked grants stop counting;
 * amount validation is a safety ceiling, never a price policy.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { grantAiCreditsForMonth, MAX_GRANT_AI_CREDITS, type PlatformGrantRecord } from '../lib/entitlements';
import { aiCreditsMirrorUpdate, validateGrantAiCredits } from '../server/services/platformGrantCredits';
import { useLiveApiEnv } from './helpers/liveApiServer';

const now = new Date('2026-12-21T12:00:00.000Z');
const grant = (over: Partial<PlatformGrantRecord> = {}): PlatformGrantRecord => ({
  id: `g_${crypto.randomBytes(3).toString('hex')}`, uid: 'u1', kind: 'tester', scope: 'all_owned_workspaces',
  reason: 'fixture', grantedBy: { uid: 'admin', email: 'admin@example.test' },
  grantedAt: '2026-12-01T00:00:00.000Z', expiresAt: null, status: 'active', ...over,
});

test('B3: credit validation and the one-month sum are pure and fail closed', () => {
  assert.equal(validateGrantAiCredits(undefined), undefined);
  assert.equal(validateGrantAiCredits(2500), 2500);
  for (const bad of [0, -1, 1.5, MAX_GRANT_AI_CREDITS + 1, Number.NaN, '2500']) {
    assert.throws(() => validateGrantAiCredits(bad), (e: unknown) => (e as { status?: number }).status === 400);
  }
  assert.equal(grantAiCreditsForMonth([grant({ aiCredits: 1000 }), grant({ id: 'g2', aiCredits: 250 })], now), 1250);
  assert.equal(grantAiCreditsForMonth([grant({ aiCredits: 1000, expiresAt: '2026-12-20T00:00:00.000Z' })], now), 0, 'expired grant stops counting');
  assert.equal(grantAiCreditsForMonth([grant({ aiCredits: 1000, status: 'revoked' })], now), 0);
  assert.equal(grantAiCreditsForMonth([grant({ aiCredits: 1000, grantedAt: '2026-11-30T23:59:59.000Z' })], now), 0, 'credits do not roll into another month');
});

test('B3: mirror update writes only for grant-owned credits and clears on end', () => {
  const g = grant({ aiCredits: 500 });
  assert.deepEqual(aiCreditsMirrorUpdate({}, [g], now), { aiCreditsGranted: 500, aiCreditsGrantedMonth: '2026-12', aiCreditsGrantSource: 'platform_grant' });
  assert.deepEqual(aiCreditsMirrorUpdate({}, [grant()], now), {}, 'a grant without credits does not touch a manual workspace value');
  assert.deepEqual(aiCreditsMirrorUpdate({ aiCreditsGrantSource: 'platform_grant', aiCreditsGranted: 500 }, [], now, true),
    { aiCreditsGranted: 0, aiCreditsGrantedMonth: null, aiCreditsGrantSource: 'platform_grant' },
    'revoking or expiring the credit grant clears the mirror before the sweep');
});

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('B3: explicit AI-credit grant against PostgreSQL', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const uid = `ai_credit_${tag}`;
  const ws = `ws_ai_credit_${tag}`;
  const wsExpired = `ws_ai_credit_exp_${tag}`;
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;
  let env: Record<string, string | undefined> = {};
  const actor = { uid: `admin_${tag}`, email: `admin.${tag}@example.test` };

  before(async () => {
    env = useLiveApiEnv('b3-ai-credits');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    const now = new Date().toISOString();
    await db.collection('users').doc(actor.uid).set({ uid: actor.uid, email: actor.email, role: 'admin', updatedAt: now });
    await db.collection('admins').doc(actor.uid).set({ uid: actor.uid, email: actor.email, isAdmin: true, updatedAt: now });
    for (const [id, name] of [[ws, 'B3 Credits'], [wsExpired, 'B3 Expired Credits']] as const) {
      await db.collection('workspaces').doc(id).set({
        id, uid, name, currency: 'USD', plan: 'free', members: [uid], roles: { [uid]: 'owner' }, createdAt: new Date().toISOString(),
      });
    }
  });

  after(async () => {
    if (db) {
      await db.pool.query('delete from public."workspaces" where id = any($1::text[])', [[ws, wsExpired]]);
      await db.pool.query('delete from public.admins where id = $1', [actor.uid]);
      await db.pool.query('delete from public.users where id = $1', [actor.uid]);
      await db.pool.query(`delete from public."platformGrants" where data->>'uid' = $1`, [uid]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = any($1::text[]) or (workspace_id = 'system' and data->>'uid' = $2)`, [[ws, wsExpired], actor.uid]);
      await db.pool.query('delete from public."billingLedgerTraces" where workspace_id = any($1::text[])', [[ws, wsExpired]]);
      await db.pool.query('delete from public."idempotencyKeys" where id like $1', [`%${tag}%`]);
      await db.terminate();
    }
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });

  test('preview shows before/after credits and writes nothing; create mirrors; overlapping grants sum; revoke clears', async () => {
    const { createPlatformGrant, revokePlatformGrant } = await import('../server/services/platformGrantService');
    const { previewPlatformGrant } = await import('../server/services/platformGrantPreview');
    const { assistantUsage } = await import('../server/middleware/planCapacity');
    const preview = await previewPlatformGrant(db, {
      uid, email: `${uid}@example.test`, kind: 'complimentary', level: 'growth', scope: 'all_owned_workspaces', aiCredits: 2000,
    });
    const target = preview.workspaces.find(w => w.id === ws)!;
    assert.equal(target.before.aiCreditsGranted, 0);
    assert.equal(target.after.aiCreditsGranted, 2000);
    assert.equal(preview.aiCredits.grant, 2000);
    assert.equal((await db.collection('platformGrants').where('uid', '==', uid).get()).size, 0, 'preview writes no grant');

    const first = await createPlatformGrant(db, actor, {
      uid, email: `${uid}@example.test`, kind: 'complimentary', level: 'growth', scope: 'all_owned_workspaces',
      reason: 'B3 explicit credits fixture', aiCredits: 2000,
    });
    const second = await createPlatformGrant(db, actor, {
      uid, email: `${uid}@example.test`, kind: 'tester', scope: 'all_owned_workspaces',
      reason: 'B3 overlapping credits fixture', aiCredits: 700,
    });
    let wsData = (await db.collection('workspaces').doc(ws).get()).data()!;
    assert.equal(wsData.aiCreditsGranted, 2700, 'active covering grant credits sum on the one meter');
    assert.equal(wsData.aiCreditsGrantedMonth, new Date().toISOString().slice(0, 7));
    assert.equal(wsData.aiCreditsGrantSource, 'platform_grant');
    let usage = await assistantUsage(db, ws, wsData);
    assert.equal(usage?.credits?.granted, 2700);
    assert.equal(usage?.credits?.left, (usage?.credits?.included ?? 0) + 2700, 'balance uses the same credit meter');

    await revokePlatformGrant(db, actor, first.grant.id, 'B3 fixture revoke one');
    wsData = (await db.collection('workspaces').doc(ws).get()).data()!;
    assert.equal(wsData.aiCreditsGranted, 700, 'the remaining active grant still counts');
    await revokePlatformGrant(db, actor, second.grant.id, 'B3 fixture revoke two');
    wsData = (await db.collection('workspaces').doc(ws).get()).data()!;
    assert.equal(wsData.aiCreditsGranted, 0);
    usage = await assistantUsage(db, ws, wsData);
    assert.equal(usage?.credits?.granted, 0);
  });

  test('an expired grant stops counting at read time before the sweep clears the mirror', async () => {
    const { createPlatformGrant } = await import('../server/services/platformGrantService');
    const { assistantUsage } = await import('../server/middleware/planCapacity');
    const created = await createPlatformGrant(db, actor, {
      uid, email: `${uid}@example.test`, kind: 'tester', scope: 'selected_workspaces', workspaceIds: [wsExpired],
      reason: 'B3 expired-before-sweep fixture', aiCredits: 300, expiresAt: new Date(Date.now() + 2000).toISOString(),
    });
    await db.pool.query(
      `update public."platformGrants" set data = data || jsonb_build_object('expiresAt', $2::text) where id = $1`,
      [created.grant.id, new Date(Date.now() - 60_000).toISOString()]);
    const wsData = (await db.collection('workspaces').doc(wsExpired).get()).data()!;
    assert.equal(wsData.aiCreditsGranted, 300, 'mirror still holds the amount before the sweep');
    const usage = await assistantUsage(db, wsExpired, wsData);
    assert.equal(usage?.credits?.granted, 0, 'expired grant credits stop counting immediately');
  });

  test('an invalid AI-credit amount is refused before any grant or mirror write', async () => {
    const { createPlatformGrant } = await import('../server/services/platformGrantService');
    for (const bad of [0, -5, 2.5, MAX_GRANT_AI_CREDITS + 1]) {
      await assert.rejects(
        () => createPlatformGrant(db, actor, {
          uid, email: `${uid}@example.test`, kind: 'tester', scope: 'all_owned_workspaces',
          reason: 'B3 invalid credits fixture', aiCredits: bad,
        }),
        (e: unknown) => (e as { status?: number }).status === 400);
    }
    const wsData = (await db.collection('workspaces').doc(ws).get()).data()!;
    assert.equal(wsData.aiCreditsGranted, 0, 'no mirror value written on refusal');
  });
});
