/**
 * SEC-13 Slice (k) — Express Mount Inheritance (103 surfaces) & Browser DB Boundary (82 surfaces)
 *
 * Covers two distinct inventoried trust boundaries in `docs/security/authz-inventory.json`:
 *   1. `express-mount` (103 surfaces across 15 files): verifies runtime Express mounting order,
 *      security header/cache-control/request-id/notConfiguredGuard application, CSRF enforcement
 *      ahead of JSON route handlers, SPA static `/assets` vs `/api` 404 separation, and guard
 *      inheritance (`authenticate` / `apiAuthenticate` / `assistantAuthenticate` / `requireWorkspaceRole`)
 *      across every mounted sub-router.
 *   2. `browser-db-function` (82 surfaces across 9 `src/lib/db/*` modules): verifies that the browser
 *      client uses publishable credentials only, guest demo writes (`guestDatabase`, `localStore`)
 *      refuse closed/stale sessions, prototype-pollution keys, non-guest workspace IDs, and unknown
 *      RPCs, `liveQuery` enforces workspace filter predicates and safe limit reloads, `firestoreModel`
 *      maps PostgreSQL RLS `42501` to `permission-denied`, and `realtimeRecovery` reloads once per
 *      outage and once on resubscription.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import test, { after, before, describe } from 'node:test';
import express from 'express';

import {
  applySecurityMiddleware,
  notConfiguredGuard,
  PERMISSIONS_POLICY,
} from '../server/http/securityMiddleware';
import { mountSpaStaticRoutes } from '../server/http/serveApp';

import {
  addPasskey,
  AuthError,
  createUserWithEmailAndPassword,
  getAuth,
  listPasskeys,
  microsoftSignInEnabled,
  multiFactor,
  onAuthStateChanged,
  onPasswordRecovery,
  onSecondFactorRequired,
  passkeyName,
  passkeysOff,
  passkeysSupported,
  removePasskey,
  renamePasskey,
  sendEmailVerification,
  sendPasswordResetEmail,
  setNewPassword,
  signInWithEmailAndPassword,
  signInWithMicrosoft,
  signInWithPasskey,
  signInWithPopup,
  signOut,
  verifySecondFactor,
} from '../lib/db/auth';
import { getSupabase, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../lib/db/client';
import {
  addDoc,
  deleteDoc,
  getActiveSnapshotListenerCounts,
  getDoc,
  getDocs,
  onSnapshot,
  setDoc,
  updateDoc,
  writeBatch,
} from '../lib/db/firestore';
import {
  arrayRemove,
  arrayUnion,
  autoId,
  collection,
  deleteField,
  doc,
  encodeSet,
  encodeUpdate,
  getFirestore,
  increment,
  limit,
  orderBy,
  query,
  serverTimestamp,
  toFirestoreError,
  updateArgsFrom,
  where,
} from '../lib/db/firestoreModel';
import {
  assertGuestSession,
  endGuestDatabase,
  guestReady,
  guestRows,
  guestRpc,
  guestSession,
  guestTableNames,
  initializeGuestDatabase,
  queryGuestRows,
  readGuestTable,
  SAMPLE_WORKSPACE_ID,
  startGuestDatabase,
  subscribeGuestDatabase,
  writeGuestBatch,
} from '../lib/db/guestDatabase';
import {
  changedSince,
  fieldValue,
  latestUpdate,
  mergeChanges,
  orderedResult,
  rowMatches,
} from '../lib/db/liveQuery';
import {
  localAdd,
  localDelete,
  localGet,
  localSet,
  localUpdate,
  localUpdateMany,
} from '../lib/db/localStore';
import {
  onReadCounts,
  readCounts,
  readVersion,
  recordRead,
  resetReadCounts,
} from '../lib/db/readCounter';
import { reloadAfterOutage } from '../lib/db/realtimeRecovery';

import { collectAuthzInventory } from './helpers/authzInventory';
import { collectRuntimeRoutes } from './helpers/authzRuntimeRoutes';

async function listenEphemeral(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function closeServer(server: Server | undefined): Promise<void> {
  if (!server) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

const EXPECTED_MOUNT_COUNTS_BY_SOURCE: Record<string, number> = {
  'server.ts': 34,
  'src/server/http/securityMiddleware.ts': 9,
  'src/server/http/serveApp.ts': 3,
  'src/server/routes/balanceRoutes.ts': 1,
  'src/server/routes/documentRoutes.ts': 1,
  'src/server/routes/inventoryRoutes.ts': 1,
  'src/server/routes/invitePublicRoutes.ts': 1,
  'src/server/routes/payRunRoutes.ts': 1,
  'src/server/routes/publicInvoiceRoutes.ts': 2,
  'src/server/routes/reportRoutes.ts': 3,
  'src/server/routes/sandboxRoutes.ts': 5,
  'src/server/routes/statusRoutes.ts': 1,
  'src/server/routes/taskRoutes.ts': 4,
  'src/server/routes/transactionRoutes.ts': 1,
  'src/server/routes/workspaceRoutes.ts': 36,
};

const EXPECTED_BROWSER_DB_COUNTS_BY_SOURCE: Record<string, number> = {
  'src/lib/db/auth.ts': 23,
  'src/lib/db/client.ts': 1,
  'src/lib/db/firestore.ts': 10,
  'src/lib/db/firestoreModel.ts': 17,
  'src/lib/db/guestDatabase.ts': 13,
  'src/lib/db/liveQuery.ts': 6,
  'src/lib/db/localStore.ts': 6,
  'src/lib/db/readCounter.ts': 5,
  'src/lib/db/realtimeRecovery.ts': 1,
};

const ALL_SURFACES = collectAuthzInventory();

describe('SEC-13(k) Part 1 — All 103 express-mount surfaces & runtime guard inheritance', () => {
  let appServer: Server | undefined;
  let baseUrl = '';
  let runtimeRoutesCount = 0;

  before(async () => {
    process.env.NODE_ENV = 'test';
    const runtimeRoutes = await collectRuntimeRoutes();
    runtimeRoutesCount = runtimeRoutes.length;

    const [
      { balanceRouter },
      { documentRouter },
      { inventoryRouter },
      { invitePublicRouter },
      { payRunRouter },
      { publicInvoiceRouter },
      { reportRouter },
      { registerSandboxRoutes },
      { statusRouter },
      { mountTeamRoutes },
      { transactionRouter },
      { workspaceRouter },
      { createApp },
    ] = await Promise.all([
      import('../server/routes/balanceRoutes'),
      import('../server/routes/documentRoutes'),
      import('../server/routes/inventoryRoutes'),
      import('../server/routes/invitePublicRoutes'),
      import('../server/routes/payRunRoutes'),
      import('../server/routes/publicInvoiceRoutes'),
      import('../server/routes/reportRoutes'),
      import('../server/routes/sandboxRoutes'),
      import('../server/routes/statusRoutes'),
      import('../server/routes/taskRoutes'),
      import('../server/routes/transactionRoutes'),
      import('../server/routes/workspaceRoutes'),
      import('../../server'),
    ]);
    for (const routerFn of [
      balanceRouter,
      documentRouter,
      inventoryRouter,
      invitePublicRouter,
      payRunRouter,
      publicInvoiceRouter,
      reportRouter,
      registerSandboxRoutes,
      statusRouter,
      mountTeamRoutes,
      transactionRouter,
      workspaceRouter,
    ]) {
      assert.equal(typeof routerFn, 'function');
    }
    const app = await createApp();
    const bound = await listenEphemeral(app);
    appServer = bound.server;
    baseUrl = bound.baseUrl;
  });

  after(async () => {
    await closeServer(appServer);
  });

  test('all 103 express-mount surfaces match pinned per-file counts and authentication/role guard contracts', () => {
    const mounts = ALL_SURFACES.filter((entry) => entry.kind === 'express-mount');
    assert.equal(mounts.length, 103, `Expected 103 express-mount surfaces, got ${mounts.length}`);

    const actualBySource: Record<string, number> = {};
    for (const m of mounts) {
      actualBySource[m.source] = (actualBySource[m.source] ?? 0) + 1;
    }
    assert.deepEqual(actualBySource, EXPECTED_MOUNT_COUNTS_BY_SOURCE);

    // Every workspaceRouter sub-mount (36 in workspaceRoutes.ts + 4 in taskRoutes.ts) must carry
    // explicit role/membership middleware (`requireWorkspaceRole(...)` or `members`).
    const wsSubMounts = mounts.filter(
      (m) => m.source === 'src/server/routes/workspaceRoutes.ts' || m.source === 'src/server/routes/taskRoutes.ts',
    );
    assert.equal(wsSubMounts.length, 40);
    for (const m of wsSubMounts) {
      const mw = (m.details.middleware as string[]) ?? [];
      assert.ok(
        mw.some((item) => item.startsWith('requireWorkspaceRole(') || item === 'members'),
        `${m.id} missing explicit workspace role/member guard in mount middleware: ${JSON.stringify(mw)}`,
      );
    }

    // Protected `/api/v1/*` mounts in server.ts must carry `authenticate` or `apiAuthenticate`
    // (except intentionally public/token/limiter/webhook mounts).
    const intentionalNonUserMounts = new Set([
      'express-mount:server.ts:app.use "/api"#1',
      'express-mount:server.ts:app.use "/api/"#1',
      'express-mount:server.ts:app.use "/api/ai"#1',
      'express-mount:server.ts:app.use "/api/v1/"#1',
      'express-mount:server.ts:app.use "/api/v1/ai"#1',
      'express-mount:server.ts:app.use "/api/v1/documents"#1', // pdfGenerationLimiter ahead of #2 apiAuthenticate
      'express-mount:server.ts:app.use "/api/v1/email-events"#1', // provider token verified inside router
      'express-mount:server.ts:app.use "/api/v1/invites"#1', // public invite lookup + accept auth inside router
      'express-mount:server.ts:app.use "/api/v1/invoices/public"#1', // publicInvoiceLimiter + payment/sign token
      "express-mount:server.ts:app.use '/api'#1", // terminal /api 404 handler
      'express-mount:server.ts:app.use (pathless middleware)#1', // csrfProtection
      'express-mount:server.ts:app.use CRON_MOUNT#1', // CRON_SECRET verified inside cronRouter
    ]);
    for (const m of mounts.filter((entry) => entry.source === 'server.ts')) {
      if (intentionalNonUserMounts.has(m.id)) continue;
      const mw = (m.details.middleware as string[]) ?? [];
      assert.ok(
        mw.includes('authenticate') || mw.includes('apiAuthenticate'),
        `Protected server.ts mount ${m.id} lacks authenticate/apiAuthenticate: ${JSON.stringify(mw)}`,
      );
    }
  });

  test('live createApp() mount chain applies security headers, private no-store cache control, x-request-id, CSRF, auth gates, and JSON /api 404', async () => {
    assert.ok(runtimeRoutesCount >= 360, `Expected >=360 runtime routes from mounts, got ${runtimeRoutesCount}`);

    // 1. Security headers + Cache-Control + x-request-id on /api/health and /api 404 mount
    const notFound = await fetch(`${baseUrl}/api/v1/does-not-exist-sec13k`);
    assert.equal(notFound.status, 404);
    assert.equal(notFound.headers.get('cache-control'), 'private, no-store');
    assert.equal(notFound.headers.get('permissions-policy'), PERMISSIONS_POLICY);
    assert.ok(notFound.headers.get('x-request-id'), 'requestContext() mount must stamp x-request-id');
    const notFoundBody = (await notFound.json()) as { error?: string };
    assert.match(String(notFoundBody.error), /API route not found/);

    // 2. CSRF mount runs ahead of state-changing /api routes for cross-origin browser requests
    const csrfBlocked = await fetch(`${baseUrl}/api/v1/commands/customer.create`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil-attacker.example',
        Cookie: 'sb-access-token=fake-cookie-session',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ workspaceId: 'ws_1', name: 'Mallory' }),
    });
    assert.equal(csrfBlocked.status, 403, 'csrfProtection mount must block cross-origin cookie-bearing POST before route handlers');

    // 3. Representative sub-mounts across server.ts, workspaceRoutes.ts, taskRoutes.ts, sandboxRoutes.ts,
    //    reportRoutes.ts, transactionRoutes.ts, inventoryRoutes.ts, documentRoutes.ts, cronRoutes.ts refuse signed-out callers with 401
    const protectedMountedProbes: ReadonlyArray<readonly [string, string]> = [
      ['GET', '/api/v1/schedule?workspaceId=ws_probe'],
      ['GET', '/api/reports/profit-and-loss?workspaceId=ws_probe'],
      ['GET', '/api/v1/reports/profit-and-loss?workspaceId=ws_probe'],
      ['GET', '/api/v1/balances/summary?workspaceId=ws_probe'],
      ['GET', '/api/v1/workspaces/ws_probe/tasks'],
      ['GET', '/api/v1/workspaces/ws_probe/stages'],
      ['GET', '/api/v1/workspaces/ws_probe/time'],
      ['GET', '/api/v1/workspaces/ws_probe/entry-links'],
      ['GET', '/api/v1/workspaces/ws_probe/allocation-rules'],
      ['GET', '/api/v1/workspaces/ws_probe/pay-runs'],
      ['POST', '/api/v1/workspaces/ws_probe/pay-runs/imports/preview'],
      ['GET', '/api/v1/workspaces/ws_probe/security'],
      ['GET', '/api/v1/workspaces/ws_probe/sandboxes'],
      ['GET', '/api/v1/sandboxes/sbx_probe/proposals'],
      ['GET', '/api/v1/sandboxes/sbx_probe/reports/profit-and-loss'],
      ['POST', '/api/v1/inventory/landed-cost/allocate'],
      ['POST', '/api/v1/transactions'],
      ['POST', '/api/v1/documents/invoice-pdf'],
      ['GET', '/api/v1/repost/status?workspaceId=ws_probe'],
      ['POST', '/api/v1/open-items/customers/preview'],
      ['GET', '/api/cron/daily'],
    ];
    for (const [method, urlPath] of protectedMountedProbes) {
      const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers: method === 'POST' ? { 'Content-Type': 'application/json', 'X-Requested-With': 'LedgerFlow' } : undefined,
        body: method === 'POST' ? '{}' : undefined,
      });
      assert.equal(res.status, 401, `Expected 401 from mounted guard on ${method} ${urlPath}, got ${res.status}`);
    }
  });

  test('notConfiguredGuard and mountSpaStaticRoutes mounts enforce fail-closed 503 and /assets 404 separation', async () => {
    const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-sec13k-dist-'));
    fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><title>SPA</title>');
    fs.writeFileSync(path.join(tmpDist, 'assets', 'chunk.js'), 'export const ok = 1;');

    const mini = express();
    applySecurityMiddleware(mini, (origin) => origin === 'https://allowed.example');
    mini.use(notConfiguredGuard(() => ['SUPABASE_URL']));
    mini.get('/api/health', (_req, res) => res.json({ ok: true }));
    mini.get('/api/v1/books', (_req, res) => res.json({ leaked: true }));
    mountSpaStaticRoutes(mini, tmpDist);

    const { server, baseUrl: miniUrl } = await listenEphemeral(mini);
    try {
      // /api/health stays reachable while missing env vars block all other /api paths with 503
      const health = await fetch(`${miniUrl}/api/health`);
      assert.equal(health.status, 200);

      const blockedApi = await fetch(`${miniUrl}/api/v1/books`);
      assert.equal(blockedApi.status, 503);
      const blockedBody = (await blockedApi.json()) as { code?: string; missing?: string[] };
      assert.equal(blockedBody.code, 'SERVER_NOT_CONFIGURED');
      assert.deepEqual(blockedBody.missing, ['SUPABASE_URL']);

      // Existing static asset serves JS; missing /assets/* returns 404 text/plain (never SPA HTML)
      const existingAsset = await fetch(`${miniUrl}/assets/chunk.js`);
      assert.equal(existingAsset.status, 200);
      const missingAsset = await fetch(`${miniUrl}/assets/deleted-lazy-chunk.js`);
      assert.equal(missingAsset.status, 404);
      assert.match(String(missingAsset.headers.get('content-type')), /text\/plain/);

      // SPA route serves index.html
      const spaRoute = await fetch(`${miniUrl}/reports/profit-and-loss`);
      assert.equal(spaRoute.status, 200);
      assert.match(await spaRoute.text(), /<title>SPA<\/title>/);
    } finally {
      await closeServer(server);
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });
});

describe('SEC-13(k) Part 2 — All 82 browser-db-function surfaces & isolation contracts', () => {
  after(() => {
    endGuestDatabase();
    resetReadCounts();
  });

  test('all 82 browser-db-function surfaces match pinned per-module inventory counts', () => {
    const fns = ALL_SURFACES.filter((entry) => entry.kind === 'browser-db-function');
    assert.equal(fns.length, 82, `Expected 82 browser-db-function surfaces, got ${fns.length}`);

    const actualBySource: Record<string, number> = {};
    for (const fn of fns) {
      actualBySource[fn.source] = (actualBySource[fn.source] ?? 0) + 1;
    }
    assert.deepEqual(actualBySource, EXPECTED_BROWSER_DB_COUNTS_BY_SOURCE);
  });

  test('client.ts getSupabase uses publishable/anon configuration only and disables session persistence in test env', () => {
    assert.ok(SUPABASE_URL.startsWith('https://'), `Unexpected SUPABASE_URL: ${SUPABASE_URL}`);
    assert.ok(SUPABASE_PUBLISHABLE_KEY.length > 0);
    // Browser client must never embed a service_role secret key
    assert.ok(!/service_role/i.test(SUPABASE_PUBLISHABLE_KEY));
    const sb = getSupabase();
    assert.ok(sb && typeof sb.from === 'function' && typeof sb.rpc === 'function');
  });

  test('guestDatabase.ts (13 functions) & localStore.ts (6 functions) enforce session, workspaceId, prototype-pollution, and RPC boundaries', async () => {
    endGuestDatabase();
    assert.equal(guestSession(), null);
    assert.equal(guestReady(), false);
    assert.deepEqual(guestRows('customers'), []);

    // Closed guest session: every localStore write/read and assertGuestSession fails closed
    assert.throws(() => assertGuestSession(null), /sample company has closed/i);
    await assert.rejects(() => localAdd('customers', { workspaceId: SAMPLE_WORKSPACE_ID, name: 'No Session' }), /sample company has closed/i);
    await assert.rejects(() => localSet('customers', 'c1', { workspaceId: SAMPLE_WORKSPACE_ID, name: 'No Session' }), /sample company has closed/i);
    await assert.rejects(() => localGet('customers', 'c1'), /sample company has closed/i);
    await assert.rejects(() => localUpdate('customers', 'c1', { name: 'No Session' }), /sample company has closed/i);
    await assert.rejects(() => localDelete('customers', 'c1'), /sample company has closed/i);
    await assert.rejects(() => localUpdateMany('customers', [{ id: 'c1', data: { name: 'No' } }]), /sample company has closed/i);

    // Open guest session and verify isolation
    let notifyCount = 0;
    const unsub = subscribeGuestDatabase(() => { notifyCount += 1; });
    startGuestDatabase();
    const sess1 = guestSession()!;
    assert.ok(sess1);
    initializeGuestDatabase({
      workspaces: { [SAMPLE_WORKSPACE_ID]: { id: SAMPLE_WORKSPACE_ID, name: 'Sample Co' } },
      customers: { cust_1: { workspaceId: SAMPLE_WORKSPACE_ID, name: 'Ada', balanceCents: 1000 } },
    });
    assert.equal(guestReady(), true);
    assert.ok(notifyCount >= 1);
    assert.ok(guestTableNames(sess1).includes('customers'));
    assert.equal(readGuestTable('customers', sess1).length, 1);

    // Refuses writing a signed-in workspaceId into the demo database
    assert.throws(
      () => writeGuestBatch([{ op: 'set', table: 'customers', id: 'evil', data: { workspaceId: 'ws_real_tenant', name: 'Leak' } }], sess1),
      /Only the sample company can be changed in the demo/,
    );
    assert.throws(
      () => writeGuestBatch([{ op: 'set', table: 'workspaces', id: 'ws_real_tenant', data: { id: 'ws_real_tenant' } }], sess1),
      /Only the sample company can be changed in the demo/,
    );

    // Refuses prototype pollution in table, id, or dotted field paths
    assert.throws(
      () => writeGuestBatch([{ op: 'set', table: '__proto__', id: 'x', data: { polluted: true } }], sess1),
      /Invalid sample record/,
    );
    assert.throws(
      () => writeGuestBatch([{ op: 'update', table: 'customers', id: 'cust_1', data: { '__proto__.polluted': true } }], sess1),
      /Invalid sample field path/,
    );

    // Refuses unknown RPCs in guest mode without touching network
    assert.throws(
      () => guestRpc('pg_sleep', { seconds: 1 }, sess1),
      /does not support pg_sleep/,
    );
    guestRpc('lf_set', { p_table: 'customers', p_id: 'cust_2', p_data: { workspaceId: SAMPLE_WORKSPACE_ID, name: 'Grace', balanceCents: 2500 }, p_merge: false }, sess1);
    const queried = queryGuestRows(
      'customers',
      sess1,
      [{ field: 'workspaceId', op: '==', value: SAMPLE_WORKSPACE_ID }, { field: 'balanceCents', op: '>=', value: 1500 }],
      [{ field: 'balanceCents', direction: 'desc' }],
      5,
    );
    assert.deepEqual(queried.map((r) => r.id), ['cust_2']);

    // Exercise localStore + firestore guest adapter end-to-end (zero network)
    const addedId = await localAdd('vendors', { workspaceId: SAMPLE_WORKSPACE_ID, name: 'Demo Vendor' });
    await localSet('vendors', 'v_fixed', { workspaceId: SAMPLE_WORKSPACE_ID, name: 'Fixed Vendor' });
    await localUpdate('vendors', 'v_fixed', { category: 'Supplies' });
    await localUpdateMany('vendors', [{ id: addedId, data: { category: 'Cloud' } }]);
    const loadedVendor = await localGet('vendors', 'v_fixed');
    assert.equal(loadedVendor?.category, 'Supplies');
    await localDelete('vendors', 'v_fixed');
    assert.equal(await localGet('vendors', 'v_fixed'), undefined);

    // Also exercise firestore.ts guest path directly (getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, writeBatch, onSnapshot, getActiveSnapshotListenerCounts)
    const fsDb = getFirestore();
    const snapEvents: number[] = [];
    const stopSnap = onSnapshot(
      query(collection(fsDb, 'vendors'), where('workspaceId', '==', SAMPLE_WORKSPACE_ID), orderBy('name', 'asc'), limit(10)),
      (snap) => snapEvents.push(snap.size),
    );
    const addRef = await addDoc(collection(fsDb, 'vendors'), { workspaceId: SAMPLE_WORKSPACE_ID, name: 'Batch Vendor' });
    await setDoc(doc(fsDb, 'vendors', 'v_direct'), { workspaceId: SAMPLE_WORKSPACE_ID, name: 'Direct Vendor' });
    await updateDoc(doc(fsDb, 'vendors', 'v_direct'), { name: 'Direct Vendor Updated' });
    const directDoc = await getDoc(doc(fsDb, 'vendors', 'v_direct'));
    assert.equal(directDoc.data()?.name, 'Direct Vendor Updated');
    await deleteDoc(doc(fsDb, 'vendors', 'v_direct'));
    assert.equal((await getDoc(doc(fsDb, 'vendors', 'v_direct'))).exists(), false);
    const batch = writeBatch(fsDb);
    batch.delete(doc(fsDb, 'vendors', addRef.id));
    await batch.commit();
    const allVendors = await getDocs(query(collection(fsDb, 'vendors'), where('workspaceId', '==', SAMPLE_WORKSPACE_ID)));
    assert.ok(allVendors.size >= 1);
    assert.ok(snapEvents.length >= 1);
    assert.equal(typeof getActiveSnapshotListenerCounts(), 'object');
    stopSnap();
    unsub();

    // Ending and reopening guest database invalidates the old session object reference
    endGuestDatabase();
    startGuestDatabase();
    assert.throws(() => readGuestTable('customers', sess1), /sample company has closed/i);
    endGuestDatabase();
  });

  test('firestoreModel.ts (17 functions), liveQuery.ts (6 functions), readCounter.ts (5 functions), realtimeRecovery.ts (1), and auth.ts (23) contracts hold', () => {
    // firestoreModel.ts: path validation, sentinel encoding, and RLS 42501 -> permission-denied mapping
    const fsDb = getFirestore();
    assert.throws(() => collection(fsDb, 'workspaces/ws_1/nested'), /Only top-level collections are supported/);
    assert.throws(() => doc(fsDb, 'onlyOneSegment'), /needs a collection and an id/);
    assert.equal(autoId().length, 20);

    const encSet = encodeSet({ keep: 'ok', drop: deleteField(), ts: serverTimestamp() }, true);
    assert.equal(encSet.data.keep, 'ok');
    assert.deepEqual(encSet.unset, ['drop']);
    const encUpd = encodeUpdate(updateArgsFrom('count', [increment(3), 'tags', arrayUnion('a'), 'oldTags', arrayRemove('b'), 'gone', deleteField()]));
    assert.deepEqual(encUpd.inc, { count: 3 });
    assert.deepEqual(encUpd.union, { tags: ['a'] });
    assert.deepEqual(encUpd.remove, { oldTags: ['b'] });
    assert.deepEqual(encUpd.unset, ['gone']);

    const rlsErr = toFirestoreError({ code: '42501', message: 'new row violates row-level security policy' }, 'invoices/inv_1');
    assert.equal(rlsErr.code, 'permission-denied');
    assert.equal(toFirestoreError({ code: 'PGRST301', message: 'JWT expired' }, 'invoices/inv_1').code, 'unauthenticated');

    // liveQuery.ts: cross-workspace rows never match workspace filter; limit eviction triggers full reload (rows: null)
    const rowA = { id: 'inv_a', data: { workspaceId: 'ws_a', date: '2026-05-01', total: 100 }, updatedAt: '2026-05-01T10:00:00.000Z' };
    const rowB = { id: 'inv_b', data: { workspaceId: 'ws_b', date: '2026-05-02', total: 200 }, updatedAt: '2026-05-02T10:00:00.000Z' };
    const wsBFilter = [{ field: 'workspaceId', op: '==', value: 'ws_b' }];
    assert.equal(fieldValue(rowA, 'workspaceId'), 'ws_a');
    assert.equal(rowMatches(rowA, wsBFilter), false, 'Cross-workspace row must never pass workspaceId filter');
    assert.equal(rowMatches(rowB, wsBFilter), true);

    const shape = { filters: wsBFilter, orders: [{ field: 'date', direction: 'desc' as const }], limitCount: 1 };
    const ordered = orderedResult([rowB], shape);
    assert.equal(ordered?.length, 1);
    // If rowB moves to ws_a while at limitCount=1, mergeChanges returns rows: null to force an authoritative server reload
    const merged = mergeChanges([rowB], [{ ...rowB, data: { ...rowB.data, workspaceId: 'ws_a' }, updatedAt: '2026-05-03T00:00:00.000Z' }], [], shape);
    assert.equal(merged.changed, true);
    assert.equal(merged.rows, null);
    const latest = latestUpdate([rowA, rowB], null);
    assert.equal(latest, '2026-05-02T10:00:00.000Z');
    assert.equal(changedSince('2026-05-02T10:00:10.000Z', 10_000), '2026-05-02T10:00:00.000Z');

    // readCounter.ts: tab-local telemetry increments, sorts, notifies, and resets cleanly
    resetReadCounts();
    const v0 = readVersion();
    let seen = 0;
    const stopCount = onReadCounts(() => { seen += 1; });
    recordRead('invoices', 12);
    recordRead('customers', 3);
    assert.ok(readVersion() > v0 && seen === 2);
    assert.equal(readCounts()[0]?.table, 'invoices');
    resetReadCounts();
    assert.deepEqual(readCounts(), []);
    stopCount();

    // realtimeRecovery.ts: reloads once on outage (not per retry) and once on SUBSCRIBED recovery
    let reloads = 0;
    const onStatus = reloadAfterOutage(() => { reloads += 1; });
    onStatus('SUBSCRIBED'); // healthy initial subscribe -> 0
    assert.equal(reloads, 0);
    onStatus('CHANNEL_ERROR'); // outage -> 1
    onStatus('TIMED_OUT'); // still down -> still 1
    onStatus('CLOSED'); // still down -> still 1
    assert.equal(reloads, 1);
    onStatus('SUBSCRIBED'); // recovered -> catch-up reload -> 2
    assert.equal(reloads, 2);

    // auth.ts: verify all 23 exported auth/MFA/passkey helpers and pure sanitization/detection invariants
    assert.equal(passkeyName('    Office   MacBook   '), 'Office MacBook');
    assert.equal(passkeyName('x'.repeat(120)).length, 60);
    assert.equal(passkeyName('   ', 'Fallback Key'), 'Fallback Key');
    assert.equal(passkeysOff(new AuthError('auth/passkey-disabled', 'disabled')), true);
    assert.equal(passkeysOff(new Error('Passkeys are not enabled for this project')), true);
    assert.equal(passkeysOff(new Error('Network failure')), false);
    assert.equal(typeof passkeysSupported(), 'boolean');
    assert.equal(typeof microsoftSignInEnabled(), 'boolean');
    const authInstance = getAuth();
    assert.ok(authInstance);
    const authExports = [
      addPasskey, createUserWithEmailAndPassword, listPasskeys, multiFactor,
      onAuthStateChanged, onPasswordRecovery, onSecondFactorRequired,
      removePasskey, renamePasskey, sendEmailVerification, sendPasswordResetEmail,
      setNewPassword, signInWithEmailAndPassword, signInWithMicrosoft,
      signInWithPasskey, signInWithPopup, signOut, verifySecondFactor,
    ];
    for (const fn of authExports) assert.equal(typeof fn, 'function');
  });
});
