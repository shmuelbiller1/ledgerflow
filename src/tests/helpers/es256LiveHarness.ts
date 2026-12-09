/**
 * Asymmetric ES256 live PostgreSQL + `createApp()` harness for route tests.
 * Mints real ES256 JWTs verified against an in-memory JWKS (`setSigningKeysForTests`),
 * so new route suites never depend on the legacy shared-secret sign-in path.
 */
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { setSigningKeysForTests } from '../../server/auth/supabaseAuth';
import { TEST_CURRENCY } from './testCurrency';

export type LiveDb = Awaited<ReturnType<(typeof import('../../server/db/firestore'))['getDb']>>;

export interface Es256ApiResult {
  status: number;
  json: unknown;
  text: string;
}

export interface Es256LiveContext {
  db: LiveDb;
  base: string;
  wsA: string;
  wsB: string;
  uids: {
    ownerA: string;
    accountantA: string;
    bookkeeperA: string;
    viewerA: string;
    ownerB: string;
  };
  tokens: {
    ownerA: string;
    accountantA: string;
    bookkeeperA: string;
    viewerA: string;
    ownerB: string;
  };
  call: (method: string, path: string, token?: string, body?: unknown) => Promise<Es256ApiResult>;
  seedAccount: (ws: string, id: string, code: string, name: string, type: string, category?: string) => Promise<void>;
  close: (extraTables?: readonly string[]) => Promise<void>;
}

const ENV_KEYS = ['NODE_ENV', 'DATABASE_URL', 'SUPABASE_URL', 'SESSION_SECRET', 'SYSTEM_SALT', 'INVITE_SECRET', 'RATE_LIMIT_HIGH'] as const;

export async function bootEs256LiveContext(prefix: string): Promise<Es256LiveContext> {
  const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
  process.env.SUPABASE_URL ||= `https://${prefix}.supabase.test`;
  process.env.SESSION_SECRET ||= `test-${prefix}-session-secret-000000000000001`;
  process.env.SYSTEM_SALT ||= `test-${prefix}-system-salt-000000000000000001`;
  process.env.INVITE_SECRET ||= `test-${prefix}-invite-secret-0000000000000001`;
  process.env.RATE_LIMIT_HIGH = '1000';

  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true });
  const kid = `${prefix}-es256-1`;
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' };
  setSigningKeysForTests(createLocalJWKSet({ keys: [jwk] }));
  const issuer = `${process.env.SUPABASE_URL}/auth/v1`;

  const signEs256 = (uid: string, email: string) =>
    new SignJWT({ email, email_verified: true, aal: 'aal2', role: 'authenticated', user_metadata: { email_verified: true } })
      .setProtectedHeader({ alg: 'ES256', kid, typ: 'JWT' })
      .setSubject(uid)
      .setAudience('authenticated')
      .setIssuer(issuer)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(privateKey);

  const tag = `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
  const wsA = `${tag}_wsA`;
  const wsB = `${tag}_wsB`;
  const uids = {
    ownerA: crypto.randomUUID(),
    accountantA: crypto.randomUUID(),
    bookkeeperA: crypto.randomUUID(),
    viewerA: crypto.randomUUID(),
    ownerB: crypto.randomUUID(),
  };

  const [{ getDb }, srvMod] = await Promise.all([
    import('../../server/db/firestore'),
    import('../../../server'),
  ]);
  const db = getDb();

  for (const [roleKey, uid] of Object.entries(uids)) {
    await db.pool.query(
      `INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
       VALUES ($1::uuid, $2, now(), '{}'::jsonb, '{}'::jsonb)
       ON CONFLICT (id) DO UPDATE SET email_confirmed_at = now()`,
      [uid, `${tag}_${roleKey}@ledgerflow.test`],
    );
  }

  const now = new Date().toISOString();
  const rolesA = {
    [uids.ownerA]: 'owner',
    [uids.accountantA]: 'accountant',
    [uids.bookkeeperA]: 'bookkeeper',
    [uids.viewerA]: 'viewer',
  };
  await db.collection('workspaces').doc(wsA).set({
    id: wsA, uid: uids.ownerA, name: `${prefix} A`, ownerUid: uids.ownerA,
    members: Object.keys(rolesA), roles: rolesA,
    currency: TEST_CURRENCY, baseCurrency: TEST_CURRENCY,
    plan: 'enterprise', bypassBilling: true, computeCreditBalance: 100_000, createdAt: now, updatedAt: now,
  });
  await db.collection('workspaces').doc(wsB).set({
    id: wsB, uid: uids.ownerB, name: `${prefix} B`, ownerUid: uids.ownerB,
    members: [uids.ownerB], roles: { [uids.ownerB]: 'owner' },
    currency: TEST_CURRENCY, baseCurrency: TEST_CURRENCY,
    plan: 'enterprise', bypassBilling: true, computeCreditBalance: 100_000, createdAt: now, updatedAt: now,
  });

  const tokens = {
    ownerA: await signEs256(uids.ownerA, `${tag}_ownerA@ledgerflow.test`),
    accountantA: await signEs256(uids.accountantA, `${tag}_accountantA@ledgerflow.test`),
    bookkeeperA: await signEs256(uids.bookkeeperA, `${tag}_bookkeeperA@ledgerflow.test`),
    viewerA: await signEs256(uids.viewerA, `${tag}_viewerA@ledgerflow.test`),
    ownerB: await signEs256(uids.ownerB, `${tag}_ownerB@ledgerflow.test`),
  };

  const app = await srvMod.createApp();
  const server = await new Promise<Server>(resolve => {
    const inst = app.listen(0, '127.0.0.1', () => resolve(inst));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    db,
    base,
    wsA,
    wsB,
    uids,
    tokens,
    async call(method, path, token, body) {
      const headers: Record<string, string> = { 'X-LedgerFlow-Request': '1' };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(`${base}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json: unknown = text;
      try { json = JSON.parse(text); } catch { /* plain text */ }
      return { status: res.status, json, text };
    },
    async seedAccount(ws, id, code, name, type, category = '') {
      await db.collection('chartAccounts').doc(id).set({
        id, workspaceId: ws, code, name, type, category, currency: TEST_CURRENCY, status: 'active', isActive: true,
      });
    },
    async close(extraTables = []) {
      await new Promise<void>(resolve => server.close(() => resolve()));
      setSigningKeysForTests(null);
      const tables = [...new Set([...extraTables, 'auditLogs', 'notifications', 'numberingSeries', 'idempotencyKeys', 'chartAccounts'])];
      for (const table of tables) {
        await db.pool.query(`DELETE FROM public."${table}" WHERE workspace_id = ANY($1::text[])`, [[wsA, wsB]]).catch(() => undefined);
      }
      await db.pool.query(`DELETE FROM public."workspaces" WHERE id = ANY($1::text[])`, [[wsA, wsB]]).catch(() => undefined);
      for (const uid of Object.values(uids)) {
        await db.pool.query(`DELETE FROM auth.users WHERE id = $1::uuid`, [uid]).catch(() => undefined);
      }
      await db.terminate();
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    },
  };
}
