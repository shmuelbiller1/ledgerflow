/**
 * AI #3 P2: the API path for `workspace_opened` keeps the stolen-session checks. The server reads
 * whether the account has a verified authenticator (even after removal) and raises the new-network
 * and two-step-removed alerts. A workspace open is audited as WORKSPACE_OPENED, not USER_LOGIN.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { TestSignIn } from './helpers/testSignIn';
import type { Firestore } from '../server/db/firestore';
import type { ServerContext } from '../server/http/serverKit';

const url = process.env.LF_TEST_DATABASE_URL;
const issuer = 'https://auth-audit-workspace.example.test';
const pass: express.RequestHandler = (_req, _res, next) => next();
const context: ServerContext = { apiLogs: [], apiLimiter: pass, matchLimiter: pass, limiter: pass };

describe('workspace_opened audit API keeps stolen-session checks', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  let server: Server;
  let origin: string;
  const secretEnv = {
    DATABASE_URL: url, SUPABASE_URL: issuer,
    GEMINI_API_KEY: 'test-gemini-not-a-live-key', STRIPE_SECRET_KEY: 'sk_test_auth_audit_mock', CSP_TIGHTEN: 'report-only',
  };
  const savedEnv = Object.fromEntries(Object.keys(secretEnv).map(key => [key, process.env[key]]));

  before(async () => {
    Object.assign(process.env, secretEnv);
    db = (await import('../server/db/firestore')).getDb();
    const { registerAuthRoutes } = await import('../server/routes/authRoutes');
    const app = express();
    app.set('trust proxy', 'loopback');
    app.use(express.json());
    registerAuthRoutes(app, context);
    server = app.listen(0, '127.0.0.1', () => {
      origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    await new Promise<void>(resolve => server.once('listening', resolve));
  });

  after(async () => {
    await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()));
    await db?.terminate();
    for (const [key, old] of Object.entries(savedEnv)) {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    }
  });

  test('a workspace open from a new network and after removing two-step alerts and is not USER_LOGIN', async (t) => {
    const workspaceId = `ai3-auth-${randomUUID()}`;
    const factorId = randomUUID();
    const uid = randomUUID();
    const email = `audit-${uid.slice(0, 8)}@example.test`;
    await db.pool.query('insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())', [uid, email]);
    await db.collection('workspaces').doc(workspaceId).create({
      id: workspaceId, name: 'AI #3 audit test', uid, members: [uid], roles: { [uid]: 'owner' }, currency: 'USD',
    });
    t.after(async () => {
      await db.pool.query('delete from auth.mfa_factors where user_id = $1', [uid]);
      for (const table of ['notifications', 'auditLogs']) {
        await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [workspaceId]);
      }
      await db.pool.query("delete from public.\"loginAudits\" where data->>'uid' = $1", [uid]);
      await db.collection('workspaces').doc(workspaceId).delete();
      await db.pool.query('delete from auth.users where id = $1', [uid]);
    });

    const token = await new TestSignIn({ role: 'authenticated', email, aal: 'aal2', app_metadata: { provider: 'email' } })
      .setIssuer(`${issuer}/auth/v1`).setAudience('authenticated').setSubject(uid)
      .setIssuedAt().setExpirationTime('5m').sign();
    const audit = async (event: 'login' | 'workspace_opened', ip: string) => {
      const res = await fetch(`${origin}/api/v1/auth/audit`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`, 'content-type': 'application/json',
          'user-agent': 'AI3 test', 'x-forwarded-for': ip,
        },
        body: JSON.stringify({ event, workspaceId }),
      });
      assert.equal(res.status, 200, await res.clone().text());
      return ((await res.json()) as { id: string }).id;
    };

    // The account has a verified authenticator at the first reading.
    await db.pool.query(
      "insert into auth.mfa_factors (id, user_id, factor_type, status) values ($1, $2, 'totp', 'verified')",
      [factorId, uid],
    );
    const loginId = await audit('login', '203.0.113.50');

    // Remove the authenticator, then open a workspace from a network not seen at sign-in.
    await db.pool.query('delete from auth.mfa_factors where id = $1', [factorId]);
    const openedId = await audit('workspace_opened', '198.51.100.55');

    const notifications = (await db.collection('notifications').where('workspaceId', '==', workspaceId).get())
      .docs.map(d => d.data());
    assert.ok(notifications.some(n => n.kind === 'security.new_sign_in' && /198\.51\.100\.55/.test(String(n.message))),
      'workspace_opened from a new network alerts security.new_sign_in');
    assert.ok(notifications.some(n => n.kind === 'security.two_step_removed'),
      'workspace_opened after removing the authenticator alerts security.two_step_removed');

    const audits = (await db.collection('auditLogs').where('workspaceId', '==', workspaceId).get())
      .docs.map(d => d.data());
    assert.deepEqual(audits.filter(a => a.details?.loginAuditId === loginId).map(a => a.action), ['USER_LOGIN']);
    const openedActions = audits.filter(a => a.details?.loginAuditId === openedId).map(a => a.action);
    assert.ok(openedActions.includes('WORKSPACE_OPENED'), JSON.stringify(openedActions));
    assert.equal(openedActions.includes('USER_LOGIN'), false, 'a workspace open must not be counted as a user login');
  });
});
