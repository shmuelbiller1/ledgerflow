/**
 * S-11: Session hardening & API-key / legacy-route privilege boundary reproduction suite.
 *
 * Proves three live security gaps on main (reported to AI #1 per the 17 Nov coordination rule):
 *  1. `authRoutes.ts` mounts `/api/v1/auth/{revoke-sessions,delete-account,audit,login-audits}`
 *     behind `apiAuthenticate`, and `requiredApiKeyScope()` has no `/auth/` branch, so a
 *     workspace `lf_id_` API key with `write:transactions` / `read:transactions` can read
 *     personal sign-in history, revoke all personal sessions, and DELETE the key creator's account.
 *  2. `commandExecutor.ts:416` exempts `legacyRoute: true` from `risk: 'high'` `aal2`/human-only
 *     enforcement (`POST /api/v1/workspaces/:id/restore` vs `POST /api/v1/commands/workspace.restore`).
 *  3. Owner-sensitive controls (`POST /api/v1/keys/provision`, `PUT /api/v1/workspaces/:id/security/two-step`)
 *     accept stale `auth_time` `aal1` tokens when workspace 2FA is not yet enforced.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { callApi, closeServer, listenOnRandomPort, restoreEnv, signTestJwt, useLiveApiEnv } from './helpers/liveApiServer';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('S-11: session hardening & API-key auth-route boundary', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsId = `ws_s11_${tag}`;
  const ownerUid = crypto.randomUUID();
  const ownerEmail = `owner.s11.${tag}@example.test`;
  const keyId = `lf_id_${wsId}_${crypto.randomBytes(8).toString('hex')}`;
  // Own auth-rate-limit bucket: never share 127.0.0.1 with other files running in parallel.
  const authIp = `198.51.100.${10 + (parseInt(tag.slice(0, 2), 16) % 200)}`;
  const authLimitId = `rl_${crypto.createHash('sha256').update(JSON.stringify(['auth', '', authIp])).digest('hex')}`;
  let apiKey = '';
  let tokenAal1Stale = '';
  let server: Server | undefined;
  let base = '';
  let prevEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;

  const api = (method: string, routePath: string, auth?: string, body?: unknown) =>
    callApi(base, method, routePath, { token: auth, body, headers: { 'X-Forwarded-For': authIp } });

  before(async () => {
    prevEnv = useLiveApiEnv('s11-hardening');

    const [{ getDb }, { createApp }] = await Promise.all([
      import('../server/db/firestore'),
      import('../../server'),
    ]);
    db = getDb();
    await db.pool.query(`delete from public."rateLimitEntries" where id = $1`, [authLimitId]);

    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{}'::jsonb)`,
      [ownerUid, ownerEmail],
    );

    const now = new Date().toISOString();
    await db.collection('workspaces').doc(wsId).set({ currency: 'USD',
      id: wsId,
      name: 'S11 Workspace',
      uid: ownerUid,
      members: [ownerUid],
      roles: { [ownerUid]: 'owner' },
      plan: 'pro',
      bypassBilling: true,
      computeCreditBalance: 10000,
      requireTwoStep: false,
      createdAt: now,
    });

    const rawSecret = crypto.randomBytes(16).toString('hex');
    apiKey = `${keyId}.${rawSecret}`;
    const keyHash = crypto.createHash('sha256').update(rawSecret).digest('hex');
    await db.collection('apiKeys').doc(keyId).set({
      id: keyId,
      uid: ownerUid,
      workspaceId: wsId,
      name: 'Tx Integration Key',
      scopes: ['read:transactions', 'write:transactions'],
      keyHash,
      expiresAt: 'never',
      createdAt: now,
    });
    await db.collection('loginAudits').doc(`la_${tag}`).set({
      id: `la_${tag}`,
      uid: ownerUid,
      event: 'login',
      ip: '203.0.113.42',
      userAgent: 'TestBrowser/1.0',
      email: ownerEmail,
      timestamp: now,
    });

    tokenAal1Stale = await signTestJwt({ uid: ownerUid, email: ownerEmail, aal: 'aal1', authTimeOffsetSec: -7200, userMetadata: { email_verified: true } });

    const app = await createApp();
    ({ server, base } = await listenOnRandomPort(app));
  });

  after(async () => {
    await closeServer(server);
    if (db) {
      await db.pool.query(`delete from public."rateLimitEntries" where id = $1`, [authLimitId]);
      await db.pool.query(`delete from public."loginAudits" where id = $1`, [`la_${tag}`]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = $1`, [wsId]);
      await db.pool.query(`delete from public."apiKeys" where workspace_id = $1`, [wsId]);
      await db.pool.query(`delete from public.workspaces where id = $1`, [wsId]);
      await db.pool.query(`delete from public.users where id = $1`, [ownerUid]);
      await db.pool.query(`delete from auth.users where id = $1::uuid`, [ownerUid]);
    }
    restoreEnv(prevEnv);
  });

  // #941: these state the secure outcome and are todo until the fix lands, so fixing the gap turns them green, not CI red
  it('S-11 #941: a workspace write:transactions API key cannot read sign-in history, revoke sessions or delete the account', async () => {
    try {
      assert.equal((await api('GET', '/api/v1/auth/login-audits', apiKey)).status, 403);
      assert.equal((await api('POST', '/api/v1/auth/revoke-sessions', apiKey, {})).status, 403);
      assert.equal((await api('DELETE', '/api/v1/auth/delete-account', apiKey)).status, 403);
      assert.equal((await db.pool.query(`select 1 from auth.users where id = $1::uuid`, [ownerUid])).rows.length, 1);
    } finally {
      // while the gap is open the key really does delete the account: put it back for the remaining tests
      await db.pool.query(
        `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
         values ($1::uuid, $2, now(), '{}'::jsonb) on conflict (id) do nothing`,
        [ownerUid, ownerEmail],
      );
      await db.collection('workspaces').doc(wsId).update({ status: 'active', deletedAt: null, scheduledPurgeAt: null });
    }
  });

  it('S-11: /api/v1/commands/workspace.restorebackup refuses a stale aal1 session (403 TWO_STEP_REQUIRED)', async () => {
    const cmdRes = await api('POST', '/api/v1/commands/workspace.restorebackup', tokenAal1Stale, {
      workspaceId: wsId,
      input: { backup: { schemaVersion: 1, workspaceId: wsId, collections: {} } },
    });
    assert.equal(cmdRes.status, 403);
    assert.equal((cmdRes.json as { code?: string }).code, 'TWO_STEP_REQUIRED');

  });

  it('S-11 #941: the legacy /restore route refuses a stale aal1 session the same way', async () => {
    const legacyRes = await api('POST', `/api/v1/workspaces/${wsId}/restore`, tokenAal1Stale, { invalid: true });
    assert.equal((legacyRes.json as { code?: string }).code, 'TWO_STEP_REQUIRED');
  });

  it('S-11 #941: a stale two-hour-old aal1 session cannot provision workspace API keys', async () => {
    const provisioned = await api('POST', '/api/v1/keys/provision', tokenAal1Stale, {
      workspaceId: wsId,
      name: 'Stale Session Key',
      scopes: ['read:transactions', 'write:transactions'],
    });
    assert.equal(provisioned.status, 403);
    assert.equal((provisioned.json as { code?: string }).code, 'RECENT_SIGN_IN_REQUIRED');
    assert.doesNotMatch(String((provisioned.json as { apiKey?: string }).apiKey || ''), /^lf_id_/);
  });
});
