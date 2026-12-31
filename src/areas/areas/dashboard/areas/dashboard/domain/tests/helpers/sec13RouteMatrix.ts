/**
 * Shared route-authorization matrix runner for SEC-13 slices (c) and (d).
 * Keeps setup and assertion loops in one place so the SEC-13 suites stay free
 * of duplicated boilerplate while testing every route for:
 *   1. Signed-out & forged-JWT refusal (401)
 *   2. Cross-workspace refusal (ownerA targeting wsB)
 *   3. Under-privileged workspace role refusal (403)
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  insertUser,
  makeAccount,
  makeWorkspace,
  mintJwt,
  request,
  restoreEnv,
  saveEnv,
  setTestEnv,
  startServer,
  type ApiResult,
  type CreateApp,
  type Db,
} from './secHarness';

export type RefusedRole = 'viewer' | 'bookkeeper' | 'accountant' | null;

export interface Sec13RouteSpec {
  label: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: (wsId: string) => string;
  body?: (wsId: string, peerWsId: string) => Record<string, unknown>;
  refusedRole: RefusedRole;
  /** Expected status when ownerA targets wsB (defaults to [403]). */
  crossWsStatuses?: readonly number[];
  /** Expected status when refusedRole targets wsA (defaults to [403]). */
  lowRoleStatuses?: readonly number[];
}

export async function verifyUnauthenticatedGate(
  baseUrl: string,
  routes: readonly Sec13RouteSpec[],
): Promise<void> {
  for (const route of routes) {
    const url = `${baseUrl}${route.path('ws_unauth')}`;
    const bodyObj = route.body?.('ws_unauth', 'ws_unauth_peer');

    const unauthRes = await fetch(url, {
      method: route.method,
      headers: bodyObj ? { 'Content-Type': 'application/json' } : {},
      ...(bodyObj ? { body: JSON.stringify(bodyObj) } : {}),
    });
    assert.equal(unauthRes.status, 401, `${route.label} must refuse signed-out caller with 401`);

    const forgedRes = await fetch(url, {
      method: route.method,
      headers: {
        Authorization: 'Bearer invalid.jwt.signature',
        ...(bodyObj ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(bodyObj ? { body: JSON.stringify(bodyObj) } : {}),
    });
    assert.equal(forgedRes.status, 401, `${route.label} must refuse invalid JWT with 401`);
  }
}

export interface Sec13LiveContext {
  db: Db;
  base: string;
  wsA: string;
  wsA2: string;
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
  call: (method: string, path: string, token?: string, body?: unknown) => Promise<ApiResult>;
  seedAccount: (ws: string, id: string, code: string, name: string, type: string) => Promise<void>;
  close: (extraTables?: readonly string[]) => Promise<void>;
}

export async function bootSec13LiveContext(prefix: string): Promise<Sec13LiveContext> {
  const savedEnv = saveEnv();
  setTestEnv(prefix);

  const tag = `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
  const wsA = `${tag}_wsA`;
  const wsA2 = `${tag}_wsA2`;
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
    await insertUser(db, uid, `${tag}_${roleKey}@ledgerflow.test`);
  }

  await makeWorkspace(
    db,
    wsA,
    `${prefix} Workspace A`,
    uids.ownerA,
    {
      [uids.ownerA]: 'owner',
      [uids.accountantA]: 'accountant',
      [uids.bookkeeperA]: 'bookkeeper',
      [uids.viewerA]: 'viewer',
    },
    { uid: uids.ownerA },
  );

  await makeWorkspace(
    db,
    wsA2,
    `${prefix} Sister Workspace A2`,
    uids.ownerA,
    {
      [uids.ownerA]: 'owner',
      [uids.viewerA]: 'viewer',
    },
    { uid: uids.ownerA },
  );

  await makeWorkspace(
    db,
    wsB,
    `${prefix} Workspace B`,
    uids.ownerB,
    { [uids.ownerB]: 'owner' },
    { uid: uids.ownerB },
  );

  const tokens = {
    ownerA: await mintJwt(uids.ownerA, `${tag}_ownerA@ledgerflow.test`),
    accountantA: await mintJwt(uids.accountantA, `${tag}_accountantA@ledgerflow.test`),
    bookkeeperA: await mintJwt(uids.bookkeeperA, `${tag}_bookkeeperA@ledgerflow.test`),
    viewerA: await mintJwt(uids.viewerA, `${tag}_viewerA@ledgerflow.test`),
    ownerB: await mintJwt(uids.ownerB, `${tag}_ownerB@ledgerflow.test`),
  };

  let active = await startServer(srvMod.createApp as unknown as CreateApp);
  let callsOnCurrentServer = 0;

  const rotateIfNeeded = async () => {
    if (callsOnCurrentServer < 50) return;
    const prev = active.server;
    active = await startServer(srvMod.createApp as unknown as CreateApp);
    callsOnCurrentServer = 0;
    await new Promise<void>((resolve) => prev.close(() => resolve()));
  };

  return {
    db,
    get base() {
      return active.base;
    },
    wsA,
    wsA2,
    wsB,
    uids,
    tokens,
    async call(method, path, token, body) {
      await rotateIfNeeded();
      callsOnCurrentServer += 1;
      return request(active.base, method, path, token, body);
    },
    seedAccount: (ws, id, code, name, type) => makeAccount(db, id, ws, code, name, type, type),
    async close(extraTables: readonly string[] = []) {
      await new Promise<void>((resolve) => active.server.close(() => resolve()));
      try {
        const tables = new Set([
          'transactions',
          'chartAccounts',
          'auditLogs',
          'documents',
          'idempotencyRecords',
          ...extraTables,
        ]);
        for (const t of tables) {
          await db.pool
            .query(`DELETE FROM public."${t}" WHERE workspace_id = ANY($1::text[])`, [[wsA, wsA2, wsB]])
            .catch(() => {});
        }
        await db.pool.query('DELETE FROM public."workspaces" WHERE id = ANY($1::text[])', [[wsA, wsA2, wsB]]);
        await db.pool.query('DELETE FROM auth.users WHERE id = ANY($1::uuid[])', [Object.values(uids)]);
      } finally {
        restoreEnv(savedEnv);
      }
    },
  };
}

export async function verifyCrossWorkspaceAndRoleGates(
  ctx: Sec13LiveContext,
  routes: readonly Sec13RouteSpec[],
): Promise<void> {
  const roleToken = {
    viewer: ctx.tokens.viewerA,
    bookkeeper: ctx.tokens.bookkeeperA,
    accountant: ctx.tokens.accountantA,
  } as const;

  for (const route of routes) {
    const crossBody = route.body?.(ctx.wsB, ctx.wsA);
    const crossRes = await ctx.call(route.method, route.path(ctx.wsB), ctx.tokens.ownerA, crossBody);
    const allowedCross = route.crossWsStatuses ?? [403];
    assert.ok(
      allowedCross.includes(crossRes.status),
      `${route.label} must refuse cross-workspace ownerA -> wsB with ${allowedCross.join('/')} (got ${crossRes.status}: ${crossRes.text})`,
    );

    if (route.refusedRole) {
      const lowBody = route.body?.(ctx.wsA, ctx.wsA2);
      const lowRes = await ctx.call(route.method, route.path(ctx.wsA), roleToken[route.refusedRole], lowBody);
      const allowedLow = route.lowRoleStatuses ?? [403];
      assert.ok(
        allowedLow.includes(lowRes.status),
        `${route.label} must refuse ${route.refusedRole} in wsA with ${allowedLow.join('/')} (got ${lowRes.status}: ${lowRes.text})`,
      );
    }
  }
}
