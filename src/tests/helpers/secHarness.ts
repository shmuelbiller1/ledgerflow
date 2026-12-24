/**
 * Shared harness for the SEC cross-workspace suites (SEC-2a and friends).
 * Written once so new suites do not copy-paste the S-8 setup blocks: Sonar's
 * duplication gate counts verbatim test setup as duplicated new code.
 */
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';

export type Db = Awaited<ReturnType<(typeof import('../../server/db/firestore'))['getDb']>>;
export type CreateApp = () => Promise<{ listen: (port: number, host: string, cb: () => void) => Server }>;

const ENV_KEYS = ['DATABASE_URL', 'SUPABASE_JWT_SECRET', 'SUPABASE_URL', 'SESSION_SECRET', 'SYSTEM_SALT', 'INVITE_SECRET', 'RATE_LIMIT_HIGH'] as const;

export function saveEnv(): Record<string, string | undefined> {
  return Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
}

export function restoreEnv(saved: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

export function setTestEnv(prefix: string): void {
  process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
  process.env.SUPABASE_JWT_SECRET ||= `test-${prefix}-jwt-secret-at-least-32-chars-long!`;
  process.env.SUPABASE_URL ||= `https://${prefix}.supabase.test`;
  process.env.SESSION_SECRET ||= `test-${prefix}-session-secret-000000000000001`;
  process.env.SYSTEM_SALT ||= `test-${prefix}-system-salt-000000000000000001`;
  process.env.INVITE_SECRET ||= `test-${prefix}-invite-secret-0000000000000001`;
  process.env.RATE_LIMIT_HIGH = '1000';
}

export async function mintJwt(uid: string, email: string): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  return new SignJWT({ email, email_verified: true, aal: 'aal2', role: 'authenticated', user_metadata: { email_verified: true }, auth_time: nowSec, amr: [{ method: 'password', timestamp: nowSec }] })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(uid)
    .setAudience('authenticated')
    .setIssuer(`${process.env.SUPABASE_URL}/auth/v1`)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET!));
}

export interface ApiResult { status: number; json: unknown; text: string }

export async function request(base: string, method: string, path: string, auth?: string, body?: unknown): Promise<ApiResult> {
  const headers: Record<string, string> = { 'X-LedgerFlow-Request': '1' };
  if (auth) headers.Authorization = `Bearer ${auth}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json: unknown = text;
  try { json = JSON.parse(text); } catch { /* raw text */ }
  return { status: res.status, json, text };
}

export async function withServer<T>(createApp: CreateApp, fn: (base: string) => Promise<T>): Promise<T> {
  const app = await createApp();
  const srv = await new Promise<Server>(resolve => {
    const inst = app.listen(0, '127.0.0.1', () => resolve(inst));
  });
  try {
    return await fn(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>(resolve => srv.close(() => resolve()));
  }
}

export async function startServer(createApp: CreateApp): Promise<{ server: Server; base: string }> {
  const app = await createApp();
  const server = await new Promise<Server>(resolve => {
    const inst = app.listen(0, '127.0.0.1', () => resolve(inst));
  });
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** Start the app on a free local port and point APP_URL at it. */
export async function startTestServer(createApp: CreateApp): Promise<{ server: Server; base: string }> {
  const started = await startServer(createApp);
  process.env.APP_URL = started.base;
  return started;
}

/** Close the test server, if one was started. */
export async function stopTestServer(server: Server | undefined): Promise<void> {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
}

/** Delete a test workspace's rows from the given public tables. */
export async function deleteWorkspaceRows(db: Db, tables: readonly string[], workspaceIds: readonly string[]): Promise<void> {
  for (const table of tables) {
    await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [workspaceIds]).catch(() => {});
  }
}

export async function insertUser(db: Db, uid: string, email: string): Promise<void> {
  await db.pool.query(
    `INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
     VALUES ($1::uuid, $2, now(), '{}'::jsonb, '{}'::jsonb)
     ON CONFLICT (id) DO UPDATE SET email_confirmed_at = now()`,
    [uid, email],
  );
}

export async function makeWorkspace(db: Db, ws: string, name: string, owner: string, roles: Record<string, string>, extra: Record<string, unknown> = {}): Promise<void> {
  const now = new Date().toISOString();
  await db.collection('workspaces').doc(ws).set({
    id: ws, name, ownerUid: owner, members: Object.keys(roles), roles,
    currency: 'USD', baseCurrency: 'USD', plan: 'enterprise', bypassBilling: true,
    computeCreditBalance: 100000, createdAt: now, updatedAt: now, ...extra,
  });
}

export async function makeAccount(db: Db, id: string, ws: string, code: string, name: string, type: string, category: string): Promise<void> {
  await db.collection('chartAccounts').doc(id).set({ id, workspaceId: ws, code, name, type, category, currency: 'USD', status: 'active', isActive: true });
}

export async function makeApiKey(db: Db, id: string, ws: string, uid: string, scopes: string[]): Promise<string> {
  const secret = crypto.randomBytes(32).toString('hex');
  await db.collection('apiKeys').doc(id).set({
    id, workspaceId: ws, uid, name: 'SEC harness key',
    keyHash: crypto.createHash('sha256').update(secret).digest('hex'),
    scopes, expiresAt: 'never', rateLimitPerMinute: 1000, createdAt: new Date().toISOString(),
  });
  return `${id}.${secret}`;
}

export const countRows = (db: Db) => async (table: string, ws: string) =>
  (await db.pool.query<{ c: number }>(`SELECT count(*)::int AS c FROM public."${table}" WHERE workspace_id = $1`, [ws])).rows[0].c;

export interface RlsProbe {
  /** Row count of a public table restricted to one workspace, as the browser role. */
  countIn: (table: string, ws: string) => Promise<number>;
  /** An INSERT whose data claims another workspace must fail with the RLS 42501 (rolled back). */
  expectRlsInsert: (table: string, id: string, data: Record<string, unknown>) => Promise<void>;
}

/**
 * One transaction-scoped PostgreSQL session as the browser `authenticated` role with the given
 * JWT claims, shared by the SEC suites' RLS cases (S-8 probes other tables itself). Everything
 * runs inside one BEGIN ... ROLLBACK, so probes never persist rows.
 */
export async function withBrowserRole(db: Db, uid: string, email: string, fn: (probe: RlsProbe) => Promise<void>): Promise<void> {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE authenticated');
    await client.query(
      `SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)`,
      [uid, JSON.stringify({ sub: uid, role: 'authenticated', email })],
    );
    const probe: RlsProbe = {
      countIn: (table, ws) =>
        client.query<{ c: number }>(`SELECT count(*)::int AS c FROM public."${table}" WHERE workspace_id = $1`, [ws]).then(r => r.rows[0].c),
      expectRlsInsert: async (table, id, data) => {
        await client.query('SAVEPOINT rls_insert');
        await assert.rejects(
          client.query(`INSERT INTO public."${table}" (id, data) VALUES ($1, $2::jsonb)`, [id, JSON.stringify(data)]),
          (err: { code?: string }) => err.code === '42501',
        );
        await client.query('ROLLBACK TO SAVEPOINT rls_insert');
      },
    };
    await fn(probe);
  } finally {
    try { await client.query('ROLLBACK'); } finally { client.release(); }
  }
}

export const readDoc = (db: Db) => async (collection: string, id: string) =>
  (await db.collection(collection).doc(id).get()).data() as Record<string, unknown> | undefined;

export const refused = (status: number) => [400, 403, 404, 409].includes(status);
