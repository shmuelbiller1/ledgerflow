/**
 * Asymmetric ES256 live PostgreSQL + `createApp()` harness and shared workspace seeder
 * for Odoo parity route tests. Mints ES256 JWTs against an in-memory JWKS so new suites
 * never rely on the legacy shared-secret sign-in path.
 */
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe } from 'node:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { setSigningKeysForTests } from '../../server/auth/supabaseAuth';
import type { MemoryDb } from './commandTestUtils';
import { TEST_CURRENCY } from './testCurrency';
import { ROLLOUT_ALL_ON } from '../../areas/platform/domain/rolloutControls';

export type LiveDb = Awaited<ReturnType<(typeof import('../../server/db/firestore'))['getDb']>>;
export type Es256Actor = 'ownerA' | 'accountantA' | 'bookkeeperA' | 'viewerA' | 'ownerB';
export type AccountSeedSpec = readonly [key: string, code: string, name: string, type: string, category?: string];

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
  uids: Record<Es256Actor, string>;
  tokens: Record<Es256Actor, string>;
  call: (method: string, path: string, token?: string, body?: unknown) => Promise<Es256ApiResult>;
  seedAccount: (ws: string, id: string, code: string, name: string, type: string, category?: string) => Promise<void>;
  /** Mint with this harness's ES256 key, including a session_id claim for tests that seed auth.sessions. */
  mintSessionToken: (actor: Es256Actor, sessionId: string) => Promise<string>;
  close: (extraTables?: readonly string[]) => Promise<void>;
}

export function seedMemoryRoleWorkspace(
  db: MemoryDb,
  workspaceId: string,
  name: string,
  ownerUid: string,
  roles: Record<string, string>,
): void {
  db.seed(`workspaces/${workspaceId}`, {
    id: workspaceId,
    name,
    ownerUid,
    uid: ownerUid,
    currency: TEST_CURRENCY,
    baseCurrency: TEST_CURRENCY,
    members: Object.keys(roles),
    roles,
    rolloutControls: ROLLOUT_ALL_ON,
  });
}

const ACTOR_ROLES: ReadonlyArray<readonly [Es256Actor, 'A' | 'B', string]> = [
  ['ownerA', 'A', 'owner'],
  ['accountantA', 'A', 'accountant'],
  ['bookkeeperA', 'A', 'bookkeeper'],
  ['viewerA', 'A', 'viewer'],
  ['ownerB', 'B', 'owner'],
];

const ENV_KEYS = ['NODE_ENV', 'DATABASE_URL', 'SUPABASE_URL', 'SESSION_SECRET', 'SYSTEM_SALT', 'INVITE_SECRET', 'RATE_LIMIT_HIGH'] as const;
const SHARED_CLEANUP_TABLES = ['outboxEvents', 'auditLogs', 'notifications', 'numberingSeries', 'idempotencyKeys', 'chartAccounts'] as const;

export function describePostgresEs256(
  title: string,
  prefix: string,
  initialAccountsA: readonly AccountSeedSpec[],
  extraCleanupTables: readonly string[],
  defineTests: (getCtx: () => Es256LiveContext) => void,
): void {
  describe(title, { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
    let ctx: Es256LiveContext | undefined;
    before(async () => {
      ctx = await bootEs256LiveContext(prefix, initialAccountsA);
    });
    after(async () => {
      if (ctx) await ctx.close(extraCleanupTables);
    });
    defineTests(() => ctx!);
  });
}

export async function bootEs256LiveContext(
  prefix: string,
  initialAccountsA: readonly AccountSeedSpec[] = [],
): Promise<Es256LiveContext> {
  const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: process.env.LF_TEST_DATABASE_URL,
    SUPABASE_URL: process.env.SUPABASE_URL || `https://${prefix}.supabase.test`,
    SESSION_SECRET: process.env.SESSION_SECRET || `test-${prefix}-session-secret-000000000000001`,
    SYSTEM_SALT: process.env.SYSTEM_SALT || `test-${prefix}-system-salt-000000000000000001`,
    INVITE_SECRET: process.env.INVITE_SECRET || `test-${prefix}-invite-secret-0000000000000001`,
    RATE_LIMIT_HIGH: '1000',
  });

  const tag = `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
  const wsA = `${tag}_wsA`;
  const wsB = `${tag}_wsB`;
  const uids = {} as Record<Es256Actor, string>;
  const tokens = {} as Record<Es256Actor, string>;
  let db: LiveDb | undefined;
  let server: Server | undefined;

  const releaseResources = async (extraTables: readonly string[] = []) => {
    if (server) {
      const srv = server;
      server = undefined;
      await new Promise<void>(resolve => srv.close(() => resolve()));
    }
    setSigningKeysForTests(null);
    if (db) {
      const cleanup = [...new Set([...extraTables, ...SHARED_CLEANUP_TABLES])];
      for (const table of cleanup) {
        await db.pool.query(`DELETE FROM public."${table}" WHERE workspace_id = ANY($1::text[])`, [[wsA, wsB]]).catch(() => undefined);
      }
      await db.pool.query(`DELETE FROM public."workspaces" WHERE id = ANY($1::text[])`, [[wsA, wsB]]).catch(() => undefined);
      const insertedUids = Object.values(uids);
      if (insertedUids.length > 0) {
        await db.pool.query(`DELETE FROM auth.users WHERE id = ANY($1::uuid[])`, [insertedUids]).catch(() => undefined);
      }
      await db.terminate().catch(() => undefined);
      db = undefined;
    }
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };

  try {
    const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true });
    const kid = `${prefix}-es256-1`;
    setSigningKeysForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' }] }));
    const issuer = `${process.env.SUPABASE_URL}/auth/v1`;

    const [{ getDb }, srvMod] = await Promise.all([
      import('../../server/db/firestore'),
      import('../../../server'),
    ]);
    db = getDb();

    const rolesByBook: Record<'A' | 'B', Record<string, string>> = { A: {}, B: {} };
    for (const [actor, book, role] of ACTOR_ROLES) {
      const uid = crypto.randomUUID();
      const email = `${tag}_${actor}@ledgerflow.test`;
      uids[actor] = uid;
      rolesByBook[book][uid] = role;
      await db.pool.query(
        `INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
         VALUES ($1::uuid, $2, now(), '{}'::jsonb, '{}'::jsonb)`,
        [uid, email],
      );
      tokens[actor] = await new SignJWT({ email, email_verified: true, aal: 'aal2', role: 'authenticated', user_metadata: { email_verified: true } })
        .setProtectedHeader({ alg: 'ES256', kid, typ: 'JWT' })
        .setSubject(uid)
        .setAudience('authenticated')
        .setIssuer(issuer)
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(privateKey);
    }

    const now = new Date().toISOString();
    for (const [wsId, ownerUid, roles] of [[wsA, uids.ownerA, rolesByBook.A], [wsB, uids.ownerB, rolesByBook.B]] as const) {
      await db.collection('workspaces').doc(wsId).set({
        id: wsId, uid: ownerUid, name: wsId, ownerUid,
        members: Object.keys(roles), roles,
        currency: TEST_CURRENCY, baseCurrency: TEST_CURRENCY,
        plan: 'enterprise', bypassBilling: true, computeCreditBalance: 100_000, createdAt: now, updatedAt: now,
        rolloutControls: ROLLOUT_ALL_ON,
      });
    }

    const app = await srvMod.createApp();
    server = await new Promise<Server>(resolve => {
      const inst = app.listen(0, '127.0.0.1', () => resolve(inst));
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    for (const [key, code, name, type, category = ''] of initialAccountsA) {
      const id = `${wsA}_${key}`;
      await db.collection('chartAccounts').doc(id).set({
        id, workspaceId: wsA, code, name, type, category, currency: TEST_CURRENCY, status: 'active', isActive: true,
      });
    }

    const activeDb = db;
    return {
      db: activeDb,
      base,
      wsA,
      wsB,
      uids,
      tokens,
      async call(method, path, token, body) {
        const headers: Record<string, string> = { 'X-LedgerFlow-Request': '1' };
        if (token) headers.Authorization = `Bearer ${token}`;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const res = await fetch(`${base}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
        const text = await res.text();
        let json: unknown = text;
        try { json = JSON.parse(text); } catch { /* raw text */ }
        return { status: res.status, json, text };
      },
      async seedAccount(ws, id, code, name, type, category = '') {
        await activeDb.collection('chartAccounts').doc(id).set({
          id, workspaceId: ws, code, name, type, category, currency: TEST_CURRENCY, status: 'active', isActive: true,
        });
      },
      async mintSessionToken(actor, sessionId) {
        const email = `${tag}_${actor}@ledgerflow.test`;
        return new SignJWT({ email, email_verified: true, aal: 'aal2', role: 'authenticated', session_id: sessionId, user_metadata: { email_verified: true } })
          .setProtectedHeader({ alg: 'ES256', kid, typ: 'JWT' })
          .setSubject(uids[actor])
          .setAudience('authenticated')
          .setIssuer(issuer)
          .setIssuedAt()
          .setExpirationTime('1h')
          .sign(privateKey);
      },
      close: releaseResources,
    };
  } catch (err) {
    await releaseResources();
    throw err;
  }
}
