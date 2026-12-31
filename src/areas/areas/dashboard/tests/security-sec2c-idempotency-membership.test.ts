/**
 * SEC-2c — LF-05 (membership defaulting) and LF-03 (idempotency authorization order),
 * from the internal security companion that translated the Odoo 20 chained-findings
 * lessons into LedgerFlow test groups.
 *
 * LF-05: `getWorkspaceUserRole` (src/server/auth/workspaceRole.ts) is a leaf lookup that
 * answers `'viewer'` for any uid the workspace does not mention — by design, so the safety
 * burden sits on every caller. This suite pins the runtime consequence: on the workspace
 * GET routes a *non-member* must be rejected (403/404) exactly like — and before — any role
 * check, never silently downgraded to a viewer read. The sweep covers viewer-permitted
 * endpoints and role-restricted ones (where even a member viewer is refused).
 *
 * LF-03: the command pipeline must authorize (membership + role) BEFORE it reads or writes
 * any `idempotencyKeys` row, so a refused caller can neither reserve a predictable explicit
 * `operationId` (blocking the real submitter with a 409) nor poison an implicit content key.
 * The scoped key `workspaceId:operationType:operationId` must keep workspaces independent,
 * and a second actor reusing an explicit id is refused (409, pinned current behaviour).
 *
 * Every refusal is paired with positive controls (the same request succeeding for a member
 * with the right role) and independent database reads. This file does not certify all of
 * LF-01…LF-07; the remaining groups are later slices.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import {
  countRows, insertUser, makeAccount, makeWorkspace, mintJwt,
  request, restoreEnv, saveEnv, setTestEnv, startServer, withServer,
  type CreateApp, type Db,
} from './helpers/secHarness';
import { deriveScopedOperationKey } from '../server/utils/idempotency';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('SEC-2c: membership defaulting (LF-05) and idempotency authorization order (LF-03)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsA = `ws_s2ca_${tag}`;
  const wsB = `ws_s2cb_${tag}`;
  const ownerA = crypto.randomUUID();
  const bookkeeperA = crypto.randomUUID();
  const viewerA = crypto.randomUUID();
  const ownerB = crypto.randomUUID();
  const markerB = `BRAVO-SEC2C-${tag}`;
  let tokOwnerA = '';
  let tokBookkeeperA = '';
  let tokViewerA = '';
  let tokOwnerB = '';
  let server: Server | undefined;
  let createApp: CreateApp | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  const rows = () => countRows(db);
  // Independent before/after row snapshots for denial bracketing (financial, audit, outbox).
  const snap = async () => ({
    tx: { A: await rows()('transactions', wsA), B: await rows()('transactions', wsB) },
    pay: { A: await rows()('payments', wsA), B: await rows()('payments', wsB) },
    audit: { A: await rows()('auditLogs', wsA), B: await rows()('auditLogs', wsB) },
    outbox: { A: await rows()('outboxEvents', wsA), B: await rows()('outboxEvents', wsB) },
  });

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('sec2c');
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    const now = new Date().toISOString();

    for (const [uid, local] of [[ownerA, 'ownerA'], [bookkeeperA, 'bkA'], [viewerA, 'viewerA'], [ownerB, 'ownerB']] as const) {
      await insertUser(db, uid, `${local}_${tag}@sec2c.test`);
    }
    await makeWorkspace(db, wsA, 'Alpha SEC2C', ownerA, { [ownerA]: 'owner', [bookkeeperA]: 'bookkeeper', [viewerA]: 'viewer' },
      { defaultAccountMappings: { ar: `${wsA}_ar` } });
    await makeWorkspace(db, wsB, `Bravo SEC2C Confidential ${markerB}`, ownerB, { [ownerB]: 'owner' },
      { defaultAccountMappings: { ar: `${wsB}_ar` } });
    for (const [id, ws, code, name, type, category] of [
      [`${wsA}_cash`, wsA, '1000', 'Alpha Cash', 'Asset', 'Cash'],
      [`${wsA}_ar`, wsA, '1100', 'Alpha Accounts Receivable', 'Asset', 'Accounts Receivable'],
      [`${wsB}_cash`, wsB, '1000', 'Bravo Cash', 'Asset', 'Cash'],
      [`${wsB}_ar`, wsB, '1100', 'Bravo Accounts Receivable', 'Asset', 'Accounts Receivable'],
    ] as const) {
      await makeAccount(db, id, ws, code, name, type, category);
    }
    await db.collection('customers').doc(`${wsA}_cust`).set({
      id: `${wsA}_cust`, workspaceId: wsA, name: 'Alpha Client Co', email: 'billing@alpha.test', createdAt: now,
    });
    await db.collection('customers').doc(`${wsB}_cust`).set({
      id: `${wsB}_cust`, workspaceId: wsB, name: 'Bravo Client Co', email: 'billing@bravo.test', createdAt: now,
    });

    tokOwnerA = await mintJwt(ownerA, `ownerA_${tag}@sec2c.test`);
    tokBookkeeperA = await mintJwt(bookkeeperA, `bkA_${tag}@sec2c.test`);
    tokViewerA = await mintJwt(viewerA, `viewerA_${tag}@sec2c.test`);
    tokOwnerB = await mintJwt(ownerB, `ownerB_${tag}@sec2c.test`);

    createApp = appModule.createApp;
    ({ server } = await startServer(createApp));
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
  });

  it('LF-05 sweep: a non-member is refused on workspace GET routes, never downgraded to a viewer read', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string) => request(fresh, m, p, a);
      // Pin the leaf behaviour the sweep guards against: an unknown uid reads as 'viewer'.
      const { getWorkspaceUserRole } = await import('../server/auth/workspaceRole');
      assert.equal(await getWorkspaceUserRole(db, wsA, crypto.randomUUID()), 'viewer');

      // [path builder, viewerAllowed] — the role-restricted ones refuse even a member viewer.
      const endpoints: Array<[string, (ws: string) => string, boolean]> = [
        ['usage', ws => `/api/v1/workspaces/${ws}/usage`, true],
        ['modules/records', ws => `/api/v1/workspaces/${ws}/modules/records`, true],
        ['roles', ws => `/api/v1/workspaces/${ws}/roles`, true],
        ['repost queue', ws => `/api/v1/repost/queue?workspaceId=${ws}`, true],
        ['stock-closing', ws => `/api/v1/inventory/stock-closing?workspaceId=${ws}`, true],
        ['invites', ws => `/api/v1/workspaces/${ws}/invites`, false],
        ['webhooks', ws => `/api/v1/webhooks?workspaceId=${ws}`, false],
        ['integrations', ws => `/api/v1/integrations?workspaceId=${ws}`, false],
      ];

      for (const [name, path, viewerAllowed] of endpoints) {
        // Member owner positive control: the route works in the member's own workspace.
        const member = await call('GET', path(wsA), tokOwnerA);
        assert.equal(member.status, 200, `${name}: owner reading own workspace should succeed, got ${member.status} (${member.text.slice(0, 160)})`);
        // Role enforcement control: a member viewer is refused exactly where the role says so.
        const viewer = await call('GET', path(wsA), tokViewerA);
        assert.equal(viewer.status, viewerAllowed ? 200 : 403, `${name}: member viewer expected ${viewerAllowed ? 200 : 403}, got ${viewer.status}`);
        // LF-05 invariant: the same token against Tenant B's workspace is a membership refusal,
        // specifically 403 or 404 — never a downgrade to a viewer read and never an unrelated
        // status like 400/409 that the shared refused() helper would tolerate.
        const stranger = await call('GET', path(wsB), tokOwnerA);
        assert.ok([403, 404].includes(stranger.status), `${name}: non-member must be 403/404, got ${stranger.status} (${stranger.text.slice(0, 160)})`);
        assert.equal(stranger.status === 200, false, `${name}: non-member must not be served as a viewer`);
        assert.equal(stranger.text.includes(ownerB) || stranger.text.includes('Bravo SEC2C'), false, `${name}: refusal must not leak Tenant B data`);
        // Tenant B's own member reads B fine (the route is not simply broken).
        const bMember = await call('GET', path(wsB), tokOwnerB);
        assert.equal(bMember.status, 200, `${name}: Tenant B owner reading own workspace should succeed, got ${bMember.status} (${bMember.text.slice(0, 160)})`);
      }
    });
  });

  it('LF-03: authorization runs before idempotency reservation; scoped keys never cross workspaces', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string, b?: unknown) => request(fresh, m, p, a, b);
      const X = `sec2c_${tag}`;
      const jKey = deriveScopedOperationKey(wsA, 'TRANSACTION_CREATE', X);
      const jBody = (desc: string) => ({
        workspaceId: wsA, operationId: X,
        input: { transaction: { workspaceId: wsA, date: '2026-07-10', description: desc, lines: [
          { accountId: `${wsA}_ar`, amountCents: 25000 }, { accountId: `${wsA}_cash`, amountCents: -25000 },
        ] } },
      });
      const keyCount = async (key: string) =>
        (await db.pool.query('SELECT count(*)::int AS c FROM public."idempotencyKeys" WHERE id = $1', [key])).rows[0].c;
      const before = await snap();
      const aTxBefore = before.tx.A;
      const bTxBefore = before.tx.B;

      // A viewer is refused by role BEFORE any key is reserved: the predictable id stays free.
      assert.equal(await keyCount(jKey), 0);
      const viewerTry = await call('POST', '/api/v1/commands/journal.create', tokViewerA, jBody('viewer probe'));
      assert.equal(viewerTry.status, 403, `viewer journal must be 403, got ${viewerTry.status} (${viewerTry.text.slice(0, 160)})`);
      assert.deepEqual(await snap(), before, 'a denied viewer leaves no financial, audit or outbox row in either workspace');
      assert.equal(await keyCount(jKey), 0, 'a refused viewer must not reserve the operation id');

      // The real submitter therefore succeeds with the same id (no pre-blocked 409).
      const ownerTry = await call('POST', '/api/v1/commands/journal.create', tokOwnerA, jBody('owner entry'));
      assert.equal(ownerTry.status, 200, `owner journal should succeed, got ${ownerTry.status} (${ownerTry.text.slice(0, 200)})`);
      assert.equal(await keyCount(jKey), 1, 'the successful command stores its idempotency record');
      const stored = (await db.pool.query(`SELECT data->>'actor' AS actor FROM public."idempotencyKeys" WHERE id = $1`, [jKey])).rows[0];
      assert.equal(stored.actor, ownerA);
      assert.equal(await rows()('transactions', wsA), aTxBefore + 1);

      // The owner's own retry replays (no second posting); a different actor with the same
      // explicit id is refused; Tenant B's same id is an independent namespace.
      const retry = await call('POST', '/api/v1/commands/journal.create', tokOwnerA, jBody('owner entry'));
      assert.equal(retry.status, 200, `replay should succeed, got ${retry.status}`);
      assert.equal((retry.json as { replayed?: boolean }).replayed, true, 'the retry must be answered as a replay');
      assert.equal(await rows()('transactions', wsA), aTxBefore + 1, 'a replay must not post again');
      const afterPermitted = await snap();
      const other = await call('POST', '/api/v1/commands/journal.create', tokBookkeeperA, jBody('bookkeeper different payload'));
      assert.equal(other.status, 409, `another actor reusing the id must be 409, got ${other.status} (${other.text.slice(0, 160)})`);
      assert.equal(/another user/i.test(other.text), true, 'the cross-user refusal must be the scoped-actor one');
      assert.deepEqual(await snap(), afterPermitted, 'the cross-actor 409 leaves no financial, audit or outbox row in either workspace');
      assert.equal(await rows()('transactions', wsA), aTxBefore + 1);

      const bTry = await call('POST', '/api/v1/commands/journal.create', tokOwnerB, {
        workspaceId: wsB, operationId: X,
        input: { transaction: { workspaceId: wsB, date: '2026-07-10', description: 'Bravo same-id entry', lines: [
          { accountId: `${wsB}_ar`, amountCents: 30000 }, { accountId: `${wsB}_cash`, amountCents: -30000 },
        ] } },
      });
      assert.equal(bTry.status, 200, `Tenant B using the same operation id must succeed independently, got ${bTry.status} (${bTry.text.slice(0, 200)})`);
      assert.equal(await keyCount(deriveScopedOperationKey(wsB, 'TRANSACTION_CREATE', X)), 1, 'Tenant B stores its own scoped record');
      assert.equal(await rows()('transactions', wsB), bTxBefore + 1);
    });
  });

  it('LF-03: implicit content keys — a refused viewer reserves nothing; identical content stays actor-scoped, never a cross-user replay', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string, b?: unknown) => request(fresh, m, p, a, b);
      const pBody = {
        workspaceId: wsA, amountCents: 12345, cashAccountId: `${wsA}_cash`, customerId: `${wsA}_cust`, paymentDate: '2026-07-10',
      };
      // The implicit key's hash is the command's own idempotency hash (payment.receive defines one),
      // so the test counts records for the workspace/operation/actor instead of recomputing the key.
      const payKeys = async (actor?: string) =>
        (await db.pool.query(
          `SELECT count(*)::int AS c FROM public."idempotencyKeys"
           WHERE data->>'workspaceId' = $1 AND data->>'operationType' = 'PAYMENT_CREATE'
             AND ($2::text IS NULL OR data->>'actor' = $2)`,
          [wsA, actor ?? null],
        )).rows[0].c;
      const aPayBefore = await rows()('payments', wsA);
      const keysBefore = await payKeys();
      const implicitBefore = await snap();

      // The viewer's refused attempt must not create an implicit key (no reservation, no poison).
      const viewerTry = await call('POST', '/api/v1/payments', tokViewerA, pBody);
      assert.equal(viewerTry.status, 403, `viewer payment must be 403, got ${viewerTry.status} (${viewerTry.text.slice(0, 160)})`);
      assert.equal(await payKeys(), keysBefore, 'a refused viewer must not reserve an implicit content key');
      assert.deepEqual(await snap(), implicitBefore, 'a denied viewer leaves no financial, audit or outbox row in either workspace');

      // The bookkeeper's legitimate payment succeeds and owns exactly one new implicit record.
      const bkTry = await call('POST', '/api/v1/payments', tokBookkeeperA, pBody);
      assert.equal(bkTry.status, 200, `bookkeeper payment should succeed, got ${bkTry.status} (${bkTry.text.slice(0, 200)})`);
      assert.equal(await rows()('payments', wsA), aPayBefore + 1);
      assert.equal(await payKeys(), keysBefore + 1);
      assert.equal(await payKeys(bookkeeperA), 1);
      assert.equal(await payKeys(ownerA), 0);

      // A different actor repeating the same content posts its own payment: the implicit hash
      // is actor-scoped by design (`uid: ctx.actor` in the payment fingerprint), so identical
      // headerless entries by two teammates are two events, never a cross-user replay or a
      // shared-key 409. This actor-scoping is what removes the companion's oracle concern.
      const ownerTry = await call('POST', '/api/v1/payments', tokOwnerA, pBody);
      assert.equal(ownerTry.status, 200, `a second actor's identical submission must execute independently, got ${ownerTry.status} (${ownerTry.text.slice(0, 160)})`);
      assert.equal(await rows()('payments', wsA), aPayBefore + 2, 'the second actor posts its own payment');
      assert.equal(await payKeys(bookkeeperA), 1, 'the bookkeeper keeps exactly one implicit record');
      assert.equal(await payKeys(ownerA), 1, 'the owner gets exactly one implicit record of their own');

      // The owner's own immediate retry replays instead of posting a third time.
      const ownerRetry = await call('POST', '/api/v1/payments', tokOwnerA, pBody);
      assert.equal(ownerRetry.status, 200, `same-actor retry should succeed, got ${ownerRetry.status}`);
      assert.equal((ownerRetry.json as { data?: { replayed?: boolean } }).data?.replayed, true, 'the same-actor retry must be answered as a replay');
      assert.equal(await rows()('payments', wsA), aPayBefore + 2, 'the retry must not post again');
    });
  });
});
