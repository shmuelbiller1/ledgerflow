/**
 * SEC-13 slices (a) and (b) — route authorization matrix for:
 *   (a) the 11 platform-admin and system-cron routes in `src/server/routes/adminRoutes.ts`;
 *   (b) public-token, inbound-webhook, and status routes in
 *       `customerPortalRoutes.ts` (3), `estimateSignRoutes.ts` (3),
 *       `inboundWebhookGatewayRoutes.ts` (1), `apiStatusRoutes.ts` (1),
 *       and `registrationStatusRoutes.ts` (1).
 *
 * Every route proves:
 *   - signed-out / missing-secret caller is refused;
 *   - cross-workspace or wrong-secret / wrong-token / expired-token caller is refused with target data untouched;
 *   - low-role caller (non-admin on admin/system routes; viewer on writer-only link routes) is refused (403);
 *   - authorized caller (platform admin, valid cron secret, writer role, or valid public token / HMAC) succeeds.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { TestSignIn } from './helpers/testSignIn';
import { registerAdminRoutes } from '../server/routes/adminRoutes';
import { portalLinkRouter, publicPortalRouter } from '../server/routes/customerPortalRoutes';
import { invoicePayLinkRouter } from '../areas/sales/server/invoicePayLinkRoutes';
import { signLinkRouter, publicEstimateRouter } from '../server/routes/estimateSignRoutes';
import {
  dispatchInboundWebhookRequest,
  registerInboundWebhookGatewayRoutes,
} from '../server/routes/inboundWebhookGatewayRoutes';
import { registerApiStatusRoutes } from '../server/routes/apiStatusRoutes';
import { registerRegistrationStatusRoutes } from '../server/routes/registrationStatusRoutes';
import {
  registerInboundWebhookProcessor,
  signInboundWebhookPayload,
} from '../server/integrations/inboundWebhookGateway';
import { upsertIntegrationConnection } from '../server/integrations/connectionVault';
import { createPortalLink, portalView, revokePortalLink } from '../server/services/customerPortalService';
import { createSignLink, estimateSignLinkId, hashSigningToken, signEstimate, signView } from '../server/services/estimateSignService';
import type { Firestore, Transaction } from '../server/db/firestore';
import type { ServerContext } from '../server/http/serverKit';
import { MockTransactionalDb } from './helpers/mockTransactionalDb';
import {
  insertUser,
  makeAccount,
  makeWorkspace,
  mintJwt,
  readDoc,
  refused,
  request,
  restoreEnv,
  saveEnv,
  setTestEnv,
  startServer,
  type CreateApp,
  type Db,
} from './helpers/secHarness';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

/** Query-capable extension of MockTransactionalDb for portal/estimate/webhook in-memory checks. */
class QueryableMockDb extends MockTransactionalDb {
  override collection(collName: string) {
    const base = super.collection(collName);
    const filterDocs = (preds: Array<[string, string, unknown]>, max?: number) => {
      const matched: Array<{
        id: string;
        data: () => Record<string, unknown>;
        ref: { id: string; key: string; update: (patch: Record<string, unknown>) => Promise<void> };
      }> = [];
      for (const [k, raw] of this.data.entries()) {
        if (!k.startsWith(`${collName}/`)) continue;
        const id = k.slice(collName.length + 1);
        const docData = raw as Record<string, unknown>;
        const ok = preds.every(([field, op, val]) => {
          if (op === '==') return docData[field] === val;
          if (op === 'in' && Array.isArray(val)) return val.includes(docData[field]);
          return false;
        });
        if (!ok) continue;
        matched.push({
          id,
          data: () => JSON.parse(JSON.stringify(docData)),
          ref: {
            id,
            key: k,
            update: async (patch: Record<string, unknown>) => {
              const cur = (this.data.get(k) as Record<string, unknown> | undefined) ?? {};
              this.data.set(k, { ...cur, ...patch });
            },
          },
        });
        if (max !== undefined && matched.length >= max) break;
      }
      return matched;
    };

    const buildQuery = (preds: Array<[string, string, unknown]> = [], max?: number) => ({
      where: (field: string, op: string, val: unknown) => buildQuery([...preds, [field, op, val]], max),
      limit: (n: number) => buildQuery(preds, n),
      orderBy: () => buildQuery(preds, max),
      count: () => ({
        get: async () => ({ data: () => ({ count: filterDocs(preds, max).length }) }),
      }),
      get: async () => ({ docs: filterDocs(preds, max) }),
    });

    return {
      ...base,
      doc: (docId?: string) => {
        const d = base.doc(docId);
        return {
          ...d,
          create: async (val: Record<string, unknown>) => {
            this.data.set(d.key, JSON.parse(JSON.stringify(val)));
          },
          set: async (val: Record<string, unknown>, opts?: { merge?: boolean }) => {
            const cur = (this.data.get(d.key) as Record<string, unknown> | undefined) ?? {};
            this.data.set(d.key, opts?.merge ? { ...cur, ...val } : JSON.parse(JSON.stringify(val)));
          },
          update: async (patch: Record<string, unknown>) => {
            const cur = (this.data.get(d.key) as Record<string, unknown> | undefined) ?? {};
            this.data.set(d.key, { ...cur, ...patch });
          },
          delete: async () => {
            this.data.delete(d.key);
          },
        };
      },
      where: (field: string, op: string, val: unknown) => buildQuery([[field, op, val]]),
      limit: (n: number) => buildQuery([], n),
      orderBy: () => buildQuery([]),
      count: () => ({
        get: async () => ({ data: () => ({ count: filterDocs([]).length }) }),
      }),
      get: async () => ({ docs: filterDocs([]) }),
    };
  }
}

const adminFixtureUids: string[] = [];
const authFixtureUids: string[] = [];

async function mintAnonJwt(uid: string, admin = false): Promise<string> {
  const configuredDbUrl = process.env.LF_TEST_DATABASE_URL || process.env.DATABASE_URL || '';
  if (configuredDbUrl.startsWith('postgres')) {
    // A valid signed token needs a live auth row (missing/deleted rows fail closed).
    try {
      const { getDb } = await import('../server/db/firestore');
      const now = new Date().toISOString();
      const db = getDb();
      await db.pool.query(
        `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, now(), '{}'::jsonb) on conflict (id) do update set email_confirmed_at = now()`,
        [uid, `${uid}@sec13.test`],
      );
      authFixtureUids.push(uid);
      if (admin) {
        // #1335 C2: admin rights are verified against the directory, so the fixture writes the rows a
        // real administrator has (grant-admin writes users.role + the admins index alongside claims).
        await db.collection('users').doc(uid).set({ uid, email: `${uid}@sec13.test`, role: 'admin', updatedAt: now }, { merge: true });
        await db.collection('admins').doc(uid).set({ uid, email: `${uid}@sec13.test`, isAdmin: true, updatedAt: now }, { merge: true });
        adminFixtureUids.push(uid);
      }
    } catch { /* no usable database: the claims fast path is the only path */ }
  }
  const nowSec = Math.floor(Date.now() / 1000);
  return new TestSignIn({
    is_anonymous: true,
    email_verified: true,
    aal: 'aal2',
    role: 'authenticated',
    auth_time: nowSec,
    amr: [{ method: 'password', timestamp: nowSec }],
    app_metadata: admin ? { admin: true, role: 'admin', provider: 'anonymous' } : { provider: 'anonymous' },
  })
    .setSubject(uid)
    .setAudience('authenticated')
    .setIssuer(`${process.env.SUPABASE_URL}/auth/v1`)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign();
}

describe('SEC-13(a,b) Express HTTP middleware & token/webhook boundaries (always-run)', () => {
  let savedEnv: Record<string, string | undefined> = {};
  let prevCron: string | undefined;
  let server: Server | undefined;
  let base = '';
  let tokClient = '';
  let tokAdmin = '';
  const cronSecret = 'sec13-cron-secret-deterministic-32b!';
  const userId = crypto.randomUUID();

  before(async () => {
    savedEnv = saveEnv();
    prevCron = process.env.CRON_SECRET;
    setTestEnv('sec13local');
    process.env.CRON_SECRET = cronSecret;

    tokClient = await mintAnonJwt(crypto.randomUUID(), false);
    tokAdmin = await mintAnonJwt(crypto.randomUUID(), true);

    const app = express();
    // Mount raw webhook route BEFORE express.json() exactly as createApp() does.
    registerInboundWebhookGatewayRoutes(app);
    app.use(express.json());

    const ctx = { apiLogs: [] } as unknown as ServerContext;
    registerAdminRoutes(app, ctx);
    registerApiStatusRoutes(app, ctx);
    registerRegistrationStatusRoutes(app, ctx);
    app.use('/api/v1/workspaces/:workspaceId/customers/:customerId/portal-link', portalLinkRouter);
    app.use('/api/v1/workspaces/:workspaceId/invoices/:invoiceId/pay-link', invoicePayLinkRouter);
    app.use('/api/v1/invoices/public/portal', publicPortalRouter);
    app.use('/api/v1/workspaces/:workspaceId/estimates/:estimateId/sign-link', signLinkRouter);
    app.use('/api/v1/invoices/public/estimate', publicEstimateRouter);

    server = await new Promise<Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
    restoreEnv(savedEnv);
    // the minted admin directories exist only for this suite
    if ((authFixtureUids.length || adminFixtureUids.length) && (process.env.LF_TEST_DATABASE_URL || '').startsWith('postgres')) {
      try {
        const { getDb } = await import('../server/db/firestore');
        const db = getDb();
        await Promise.all([
          ...adminFixtureUids.flatMap(uid => [
            db.collection('admins').doc(uid).delete(),
            db.collection('users').doc(uid).delete(),
          ]),
          ...authFixtureUids.map(uid => db.pool.query('delete from auth.users where id = $1::uuid', [uid])),
        ]);
      } catch { /* best effort */ }
    }
  });

  it('refuses signed-out and non-admin callers on all 11 admin and system routes, while allowing platform admin on global-config', async () => {
    const adminCases: Array<[string, string, unknown?]> = [
      ['GET', '/api/v1/admin/telemetry'],
      ['PUT', '/api/v1/admin/workspaces/ws_target', { plan: 'pro' }],
      ['GET', '/api/v1/admin/users'],
      ['PUT', `/api/v1/admin/users/${userId}`, { customLimit: 10 }],
      ['PUT', `/api/v1/admin/users/${userId}/role`, { role: 'client' }],
      ['GET', '/api/v1/admin/audit-logs'],
      ['GET', '/api/v1/admin/error-logs'],
      ['GET', '/api/v1/admin/global-config'],
      ['PUT', '/api/v1/admin/global-config', {
        creditCostMultiplier: 1,
        quotaCentsMultiplier: 1,
        bypassBilling: false,
        customKeyCreditCharge: 10,
        customKeyCentsCharge: 0,
        maxRegistrationLimit: 100,
        freeWorkspaceTxCap: 100,
      }],
      ['POST', '/api/v1/admin/integrity/orphan-scan', { workspaceId: 'ws_target' }],
    ];

    for (const [method, path, body] of adminCases) {
      const signedOut = await request(base, method, path, undefined, body);
      assert.equal(signedOut.status, 401, `signed-out ${method} ${path} must be 401, got ${signedOut.status}`);

      const lowRole = await request(base, method, path, tokClient, body);
      assert.equal(lowRole.status, 403, `non-admin ${method} ${path} must be 403, got ${lowRole.status}`);
    }

    for (const sysPath of ['/api/v1/system/recurring/process', '/api/v1/system/telemetry/errors/digest']) {
      const signedOut = await request(base, 'POST', sysPath, undefined, {});
      assert.equal(signedOut.status, 403, `signed-out POST ${sysPath} must be 403`);

      const wrongSecretRes = await fetch(`${base}${sysPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Cron-Secret': 'wrong-cron-secret' },
        body: '{}',
      });
      assert.equal(wrongSecretRes.status, 403, `wrong X-Cron-Secret on ${sysPath} must be 403`);

      const nonAdmin = await request(base, 'POST', sysPath, tokClient, {});
      assert.equal(nonAdmin.status, 403, `non-admin POST ${sysPath} must be 403`);
    }

    const adminConfigOk = await request(base, 'GET', '/api/v1/admin/global-config', tokAdmin);
    if ((process.env.DATABASE_URL || '').startsWith('postgres')) {
      assert.equal(adminConfigOk.status, 200, 'platform admin GET /api/v1/admin/global-config succeeds');
      assert.equal((adminConfigOk.json as { status?: string }).status, 'success');
    } else {
      assert.equal(adminConfigOk.status, 503, 'without a database the admin directory check refuses');
    }
  });

  it('refuses signed-out callers on portal-link, pay-link, sign-link, and status routes, and hides totalUsers on unauthenticated registration-status', async () => {
    assert.equal((await request(base, 'POST', '/api/v1/workspaces/ws_a/customers/cust_a/portal-link', undefined, {})).status, 401);
    assert.equal((await request(base, 'DELETE', '/api/v1/workspaces/ws_a/customers/cust_a/portal-link')).status, 401);
    assert.equal((await request(base, 'DELETE', '/api/v1/workspaces/ws_a/invoices/inv_a/pay-link')).status, 401);
    assert.equal((await request(base, 'POST', '/api/v1/workspaces/ws_a/estimates/est_a/sign-link', undefined, {})).status, 401);
    assert.equal((await request(base, 'GET', '/api/v1/status?workspaceId=ws_a')).status, 401);

    assert.equal((await request(base, 'GET', '/api/v1/invoices/public/portal/invalid_token')).status, 404);
    assert.equal((await request(base, 'GET', '/api/v1/invoices/public/estimate/invalid_token')).status, 404);
    assert.equal(
      (await request(base, 'POST', '/api/v1/invoices/public/estimate/invalid_token/sign', undefined, { name: 'Ada Lovelace', agree: true })).status,
      404,
    );

    const regPublic = await request(base, 'GET', '/api/v1/public/registration-status');
    assert.equal(regPublic.status, 200);
    assert.equal('totalUsers' in (regPublic.json as Record<string, unknown>), false, 'unauthenticated registration-status must not disclose totalUsers');

    const regBadBearer = await request(base, 'GET', '/api/v1/public/registration-status', 'forged.jwt.token');
    assert.equal(regBadBearer.status, 200);
    assert.equal('totalUsers' in (regBadBearer.json as Record<string, unknown>), false, 'invalid token must not disclose totalUsers');
  });

  it('enforces portal token and estimate signing token scoping, revocation, expiry, and cross-workspace isolation', async () => {
    const mockDb = new QueryableMockDb();
    const db = mockDb as unknown as Firestore;
    mockDb.data.set('workspaces/ws_a', {
      id: 'ws_a', name: 'Alpha Books', currency: 'USD',
      members: ['u_owner_a', 'u_bk_a', 'u_viewer_a'],
      roles: { u_owner_a: 'owner', u_bk_a: 'bookkeeper', u_viewer_a: 'viewer' },
    });
    mockDb.data.set('workspaces/ws_b', {
      id: 'ws_b', name: 'Bravo Secret Books', currency: 'USD',
      members: ['u_owner_b'],
      roles: { u_owner_b: 'owner' },
    });
    mockDb.data.set('customers/cust_a', { id: 'cust_a', workspaceId: 'ws_a', name: 'Alpha Client' });
    mockDb.data.set('customers/cust_b', { id: 'cust_b', workspaceId: 'ws_b', name: 'Bravo Confidential Client' });
    mockDb.data.set('invoices/inv_a_open', {
      id: 'inv_a_open', workspaceId: 'ws_a', customerId: 'cust_a', number: 'INV-A-100', invoiceNumber: 'INV-A-100',
      issueDate: '2026-11-01', dueDate: '2026-12-15', status: 'sent', currency: 'USD',
      totalAmountCents: 25000, amountCents: 25000, amountPaidCents: 0, paymentToken: 'pay_existing_token',
    });
    mockDb.data.set('invoices/inv_a_draft', {
      id: 'inv_a_draft', workspaceId: 'ws_a', customerId: 'cust_a', number: 'INV-A-DRAFT', invoiceNumber: 'INV-A-DRAFT',
      issueDate: '2026-11-02', dueDate: '2026-12-15', status: 'draft', currency: 'USD',
      totalAmountCents: 99000, amountCents: 99000, amountPaidCents: 0,
    });
    mockDb.data.set('invoices/inv_b_open', {
      id: 'inv_b_open', workspaceId: 'ws_b', customerId: 'cust_b', number: 'INV-B-SECRET', invoiceNumber: 'INV-B-SECRET',
      issueDate: '2026-11-01', dueDate: '2026-12-15', status: 'sent', currency: 'USD',
      totalAmountCents: 50000, amountCents: 50000, amountPaidCents: 0,
    });

    await assert.rejects(
      () => createPortalLink(db, { workspaceId: 'ws_a', uid: 'u_viewer_a', customerId: 'cust_a' }),
      /Only owners, accountants and bookkeepers/,
    );
    await assert.rejects(
      () => createPortalLink(db, { workspaceId: 'ws_a', uid: 'u_owner_a', customerId: 'cust_b' }),
      /That customer is not in this workspace/,
    );
    await assert.rejects(
      () => createPortalLink(db, { workspaceId: 'ws_b', uid: 'u_owner_a', customerId: 'cust_b' }),
      /Only owners, accountants and bookkeepers/,
    );

    const { token: portalTok } = await createPortalLink(db, { workspaceId: 'ws_a', uid: 'u_bk_a', customerId: 'cust_a' });
    assert.match(portalTok, /^cp_[a-f0-9]{48}$/);
    assert.equal(await portalView(db, `cp_${'0'.repeat(48)}`, '2026-12-04'), null, 'unknown valid-format portal token returns null');

    const view = await portalView(db, portalTok, '2026-12-04');
    assert.ok(view);
    assert.deepEqual(view.invoices.map(i => i.number), ['INV-A-100'], 'only sent invoices of cust_a in ws_a appear');

    await revokePortalLink(db, { workspaceId: 'ws_a', uid: 'u_owner_a', customerId: 'cust_a' });
    assert.equal(await portalView(db, portalTok, '2026-12-04'), null, 'revoked portal token stops working immediately');

    mockDb.data.set('estimates/est_a_tx_open', {
      id: 'est_a_tx_open', workspaceId: 'ws_a', number: 'EST-A-TX', status: 'sent',
      date: '2026-11-15', expiryDate: '2026-12-31', customerName: 'Alpha Client', currency: 'USD',
      amountCents: 10000, taxAmountCents: 0, lines: [],
    });
    const auditCountBeforeRollback = [...mockDb.data.keys()].filter(key => key.startsWith('auditLogs/')).length;
    await assert.rejects(
      () => mockDb.runTransaction(async tx => {
        await createSignLink(db, { workspaceId: 'ws_a', estimateId: 'est_a_tx_open', uid: 'u_owner_a' }, '2026-12-04', tx as unknown as Transaction);
        throw new Error('rollback command transaction');
      }),
      /rollback command transaction/,
    );
    assert.equal(
      mockDb.getDocData('estimateSignLinks', estimateSignLinkId('ws_a', 'est_a_tx_open')),
      undefined,
      'the signing link does not commit when the surrounding command transaction rolls back',
    );
    assert.equal(
      [...mockDb.data.keys()].filter(key => key.startsWith('auditLogs/')).length,
      auditCountBeforeRollback,
      'the creation audit row rolls back with the link',
    );

    mockDb.data.set('estimates/est_a_open', {
      id: 'est_a_open', workspaceId: 'ws_a', number: 'EST-A-1', status: 'sent',
      date: '2026-11-15', expiryDate: '2026-12-31', customerName: 'Alpha Client', currency: 'USD',
      amountCents: 40000, taxAmountCents: 0, lines: [{ description: 'Advisory', quantity: 1, amountCents: 40000 }],
    });
    mockDb.data.set('estimates/est_a_expired', {
      id: 'est_a_expired', workspaceId: 'ws_a', number: 'EST-A-EXP', status: 'sent',
      date: '2026-01-01', expiryDate: '2026-02-01', customerName: 'Alpha Client', currency: 'USD',
      amountCents: 15000, taxAmountCents: 0, lines: [],
    });
    const expiredToken = `es_${'a'.repeat(48)}`;
    mockDb.data.set('estimateSignLinks/legacy-expired-link', {
      workspaceId: 'ws_a', estimateId: 'est_a_expired', token: expiredToken,
      tokenHash: hashSigningToken(expiredToken), createdBy: 'u_owner_a', createdAt: '2026-01-01T00:00:00.000Z',
    });
    mockDb.data.set('estimates/est_a_role_change', {
      id: 'est_a_role_change', workspaceId: 'ws_a', number: 'EST-A-ROLE', status: 'sent',
      date: '2026-11-15', expiryDate: '2026-12-31', customerName: 'Alpha Client', currency: 'USD',
      amountCents: 30000, taxAmountCents: 0, lines: [],
    });
    mockDb.data.set('estimates/est_b_open', {
      id: 'est_b_open', workspaceId: 'ws_b', number: 'EST-B-SECRET', status: 'sent',
      date: '2026-11-15', expiryDate: '2026-12-31', customerName: 'Bravo Client', currency: 'USD',
      amountCents: 80000, taxAmountCents: 0, lines: [],
    });

    await assert.rejects(
      () => createSignLink(db, { workspaceId: 'ws_a', estimateId: 'est_a_open', uid: 'u_viewer_a' }, '2026-12-04'),
      /Only owners, accountants and bookkeepers/,
    );
    await assert.rejects(
      () => createSignLink(db, { workspaceId: 'ws_a', estimateId: 'est_b_open', uid: 'u_owner_a' }, '2026-12-04'),
      /That estimate is not in this workspace/,
    );

    const { token: signTok } = await createSignLink(db, { workspaceId: 'ws_a', estimateId: 'est_a_open', uid: 'u_owner_a' }, '2026-12-04');
    assert.match(signTok, /^es_[a-f0-9]{48}$/);
    assert.equal(mockDb.getDocData('estimates', 'est_a_open')?.signToken, undefined, 'the bearer token is absent from the member-readable estimate');
    assert.equal(mockDb.getDocData('estimateSignLinks', estimateSignLinkId('ws_a', 'est_a_open'))?.token, signTok, 'the token is held in the private link record');
    assert.equal(await signView(db, `es_${'f'.repeat(48)}`, '2026-12-04'), null);

    const { token: bookkeeperToken } = await createSignLink(db, { workspaceId: 'ws_a', estimateId: 'est_a_role_change', uid: 'u_bk_a' }, '2026-12-04');
    assert.ok(await signView(db, bookkeeperToken, '2026-12-04'));
    const workspace = mockDb.getDocData('workspaces', 'ws_a')!;
    mockDb.data.set('workspaces/ws_a', { ...workspace, roles: { ...(workspace.roles as Record<string, string>), u_bk_a: 'viewer' } });
    assert.equal(await signView(db, bookkeeperToken, '2026-12-04'), null, 'losing writer access hides the estimate from the old link');
    await assert.rejects(
      () => signEstimate(db, bookkeeperToken, { name: 'Alpha Signer', agree: true }, {}, '2026-12-04'),
      /no longer valid/i,
    );
    const { token: rotatedToken } = await createSignLink(db, { workspaceId: 'ws_a', estimateId: 'est_a_role_change', uid: 'u_owner_a' }, '2026-12-04');
    assert.notEqual(rotatedToken, bookkeeperToken, 'a remaining writer rotates a link whose creator was demoted');
    assert.equal(await signView(db, bookkeeperToken, '2026-12-04'), null);
    assert.ok(await signView(db, rotatedToken, '2026-12-04'));

    await assert.rejects(
      () => signEstimate(db, expiredToken, { name: 'Alpha Signer', agree: true }, {}, '2026-12-04'),
      /expired|no longer/i,
    );

    const openView = await signView(db, signTok, '2026-12-04');
    await assert.rejects(
      () => signEstimate(db, signTok, { name: 'Alpha Signer', agree: true }, {}, '2026-12-04'),
      /changed after you opened it/i,
      'a signature must name the words the page showed',
    );
    const signed = await signEstimate(db, signTok, { name: 'Alpha Signer', agree: true, terms: openView?.terms }, { ip: '127.0.0.1' }, '2026-12-04');
    assert.equal(signed.signedBy, 'Alpha Signer');
    assert.equal(mockDb.getDocData('estimates', 'est_a_open')?.status, 'accepted');
    await assert.rejects(
      () => signEstimate(db, signTok, { name: 'Replay Signer', agree: true }, {}, '2026-12-04'),
      /already accepted/i,
    );
  });

  it('refuses forged, expired, missing-body, and cross-workspace webhook signatures while accepting valid signed webhooks idempotently', async () => {
    const mockDb = new QueryableMockDb();
    const db = mockDb as unknown as Firestore;
    const secretA = 'whsec_alpha_secret_32_bytes_minimum!!';
    const secretB = 'whsec_bravo_secret_32_bytes_minimum!!';

    const connA = await upsertIntegrationConnection(db, {
      connectionId: 'intconn_ws_a',
      workspaceId: 'ws_a',
      actorUid: 'u_owner_a',
      provider: 'custom',
      displayName: 'Alpha Custom Webhook',
      status: 'connected',
      credentials: { webhookSecret: secretA },
    });
    const connB = await upsertIntegrationConnection(db, {
      connectionId: 'intconn_ws_b',
      workspaceId: 'ws_b',
      actorUid: 'u_owner_b',
      provider: 'custom',
      displayName: 'Bravo Custom Webhook',
      status: 'connected',
      credentials: { webhookSecret: secretB },
    });

    let delivered = 0;
    const unregister = registerInboundWebhookProcessor('custom', async () => {
      delivered += 1;
    });

    try {
      const dispatch = async (provider: string, connectionId: string, rawBody: Buffer | null, headers: Record<string, string>) => {
        let code = 200;
        let jsonBody: unknown;
        const req = {
          params: { provider },
          query: { connectionId },
          headers,
          body: rawBody,
        } as unknown as express.Request;
        const res = {
          headersSent: false,
          status(s: number) { code = s; return this; },
          json(b: unknown) { jsonBody = b; return this; },
        } as unknown as express.Response;
        await dispatchInboundWebhookRequest(req, res, db);
        return { status: code, body: jsonBody };
      };

      const raw = Buffer.from(JSON.stringify({ id: 'evt_sec13_1', type: 'payroll.processed' }), 'utf8');
      const nowSec = Math.floor(Date.now() / 1000);

      // 1. Missing raw body -> 400
      assert.equal((await dispatch('custom', connA.id, null, {})).status, 400);

      // 2. Unsupported provider -> 401
      assert.equal((await dispatch('unknown_provider', connA.id, raw, {})).status, 401);

      // 3. Missing signature -> 401
      assert.equal((await dispatch('custom', connA.id, raw, { 'x-webhook-timestamp': String(nowSec) })).status, 401);

      // 4. Expired timestamp -> 401
      const oldTs = nowSec - 900;
      const oldSig = signInboundWebhookPayload(secretA, raw, oldTs);
      assert.equal(
        (await dispatch('custom', connA.id, raw, { 'x-webhook-timestamp': String(oldTs), 'x-webhook-signature': oldSig })).status,
        401,
      );

      // 5. Cross-workspace attack: signing ws_b connectionId with ws_a's secret -> 401
      const crossSig = signInboundWebhookPayload(secretA, raw, nowSec);
      const crossRes = await dispatch('custom', connB.id, raw, {
        'x-webhook-timestamp': String(nowSec),
        'x-webhook-signature': crossSig,
      });
      assert.equal(crossRes.status, 401, 'signing another workspace connection with our secret must be refused 401');
      assert.equal(delivered, 0);

      // 6. Valid signature for ws_a -> 200, and duplicate replay -> deduplicated: true
      const validSig = signInboundWebhookPayload(secretA, raw, nowSec);
      const ok1 = await dispatch('custom', connA.id, raw, {
        'x-webhook-timestamp': String(nowSec),
        'x-webhook-signature': validSig,
      });
      assert.equal(ok1.status, 200);
      assert.equal((ok1.body as { deduplicated?: boolean }).deduplicated, false);
      assert.equal(delivered, 1);

      const ok2 = await dispatch('custom', connA.id, raw, {
        'x-webhook-timestamp': String(nowSec),
        'x-webhook-signature': validSig,
      });
      assert.equal(ok2.status, 200);
      assert.equal((ok2.body as { deduplicated?: boolean }).deduplicated, true);
      assert.equal(delivered, 1, 'replayed webhook must not invoke processor twice');

      // Also probe the mounted HTTP route /api/webhooks/:provider without connectionId -> 401
      const probe = (path: string) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw });
      assert.equal((await probe('/api/webhooks/custom')).status, 401);
      // Stripe has only the shared Connect endpoint: unset, nothing is accepted, a connection id included (#1513 LB-04)
      assert.equal((await probe('/api/webhooks/stripe')).status, 503);
      assert.equal((await probe(`/api/webhooks/stripe?connectionId=${connA.id}`)).status, 503);
    } finally {
      unregister();
    }
  });
});

describe('SEC-13(a,b) full createApp + PostgreSQL integration matrix', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsA = `ws_s13a_${tag}`;
  const wsB = `ws_s13b_${tag}`;
  const adminUid = crypto.randomUUID();
  const ownerA = crypto.randomUUID();
  const bookkeeperA = crypto.randomUUID();
  const viewerA = crypto.randomUUID();
  const ownerB = crypto.randomUUID();
  const custA = `cust_s13a_${tag}`;
  const custB = `cust_s13b_${tag}`;
  const estA = `est_s13a_${tag}`;
  const estB = `est_s13b_${tag}`;
  const cronSecret = `cron_s13_${tag}_secret_32_characters!!`;

  let savedEnv: Record<string, string | undefined> = {};
  let prevCron: string | undefined;
  let server: Server | undefined;
  let base = '';
  let db: Db;
  let tokAdmin = '';
  let tokOwnerA = '';
  let tokBookkeeperA = '';
  let tokViewerA = '';

  const mintPlatformAdminJwt = async (uid: string, email: string, authTimeSec = Math.floor(Date.now() / 1000), aal: 'aal1' | 'aal2' = 'aal2') => {
    return new TestSignIn({
      email,
      email_verified: true,
      aal,
      role: 'authenticated',
      app_metadata: { admin: true, role: 'admin', provider: 'email' },
      user_metadata: { email_verified: true },
      auth_time: authTimeSec,
      amr: [{ method: 'password', timestamp: authTimeSec }],
    })
      .setSubject(uid)
      .setAudience('authenticated')
      .setIssuer(`${process.env.SUPABASE_URL}/auth/v1`)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign();
  };

  before(async () => {
    savedEnv = saveEnv();
    prevCron = process.env.CRON_SECRET;
    setTestEnv('sec13pg');
    process.env.CRON_SECRET = cronSecret;

    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    const now = new Date().toISOString();

    for (const [uid, local] of [
      [adminUid, 'sysadmin'],
      [ownerA, 'ownerA'],
      [bookkeeperA, 'bkA'],
      [viewerA, 'viewerA'],
      [ownerB, 'ownerB'],
    ] as const) {
      await insertUser(db, uid, `${local}_${tag}@sec13.test`);
    }
    await db.collection('admins').doc(adminUid).set({
      uid: adminUid,
      email: `sysadmin_${tag}@sec13.test`,
      isAdmin: true,
      createdAt: now,
    });
    await db.collection('users').doc(adminUid).set({
      uid: adminUid,
      email: `sysadmin_${tag}@sec13.test`,
      role: 'admin',
      createdAt: now,
    });
    await db.collection('users').doc(viewerA).set({
      uid: viewerA,
      email: `viewerA_${tag}@sec13.test`,
      role: 'client',
      createdAt: now,
    });

    await makeWorkspace(db, wsA, 'Alpha SEC13', ownerA, {
      [ownerA]: 'owner',
      [bookkeeperA]: 'bookkeeper',
      [viewerA]: 'viewer',
    });
    await makeWorkspace(db, wsB, `BravoConfidential_${tag}`, ownerB, {
      [ownerB]: 'owner',
    });
    await makeAccount(db, `${wsA}_cash`, wsA, '1000', 'Alpha Cash', 'Asset', 'Current Asset');
    await makeAccount(db, `${wsA}_ar`, wsA, '1100', 'Alpha AR', 'Asset', 'Current Asset');

    await db.collection('customers').doc(custA).set({ id: custA, workspaceId: wsA, name: 'Alpha Customer', createdAt: now });
    await db.collection('customers').doc(custB).set({ id: custB, workspaceId: wsB, name: 'Bravo Secret Customer', createdAt: now });
    await db.collection('invoices').doc(`inv_${tag}`).set({
      id: `inv_${tag}`, workspaceId: wsA, customerId: custA, invoiceNumber: 'INV-S13-1',
      issueDate: '2026-11-01', dueDate: '2026-12-20', status: 'sent', currency: 'USD',
      subtotalCents: 15000, taxAmountCents: 0, totalAmountCents: 15000, amountCents: 15000, amountPaidCents: 0,
      paymentToken: `pay_${crypto.randomBytes(32).toString('hex')}`,
      lines: [{ description: 'Service', quantity: 1, unitPriceCents: 15000, amountCents: 15000 }],
      createdAt: now,
    });
    await db.collection('estimates').doc(estA).set({
      id: estA, workspaceId: wsA, number: 'EST-S13-A', status: 'sent',
      date: '2026-11-10', expiryDate: '2027-02-01', customerName: 'Alpha Customer', currency: 'USD',
      amountCents: 20000, taxAmountCents: 0,
      lines: [{ description: 'Retainer', quantity: 1, unitPriceCents: 20000, amountCents: 20000 }],
      createdAt: now,
    });
    await db.collection('estimates').doc(estB).set({
      id: estB, workspaceId: wsB, number: 'EST-S13-B', status: 'sent',
      date: '2026-11-10', expiryDate: '2027-02-01', customerName: 'Bravo Secret Customer', currency: 'USD',
      amountCents: 90000, taxAmountCents: 0,
      lines: [{ description: 'Secret', quantity: 1, unitPriceCents: 90000, amountCents: 90000 }],
      createdAt: now,
    });

    tokAdmin = await mintPlatformAdminJwt(adminUid, `sysadmin_${tag}@sec13.test`);
    tokOwnerA = await mintJwt(ownerA, `ownerA_${tag}@sec13.test`);
    tokBookkeeperA = await mintJwt(bookkeeperA, `bkA_${tag}@sec13.test`);
    tokViewerA = await mintJwt(viewerA, `viewerA_${tag}@sec13.test`);

    ({ server, base } = await startServer(appModule.createApp as CreateApp));
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
    restoreEnv(savedEnv);
  });

  it('slice (a): admin and system routes refuse signed-out and workspace-owner callers, and allow platform admin / cron secret', async () => {
    // Non-admin workspace owner is refused 403 across all admin routes
    assert.equal((await request(base, 'GET', '/api/v1/admin/telemetry', tokOwnerA)).status, 403);
    assert.equal((await request(base, 'PUT', `/api/v1/admin/workspaces/${wsB}`, tokOwnerA, { maxSeats: 99 })).status, 403);
    assert.equal((await request(base, 'GET', '/api/v1/admin/users', tokOwnerA)).status, 403);
    assert.equal((await request(base, 'PUT', `/api/v1/admin/users/${viewerA}`, tokOwnerA, { customLimit: 50 })).status, 403);
    assert.equal((await request(base, 'PUT', `/api/v1/admin/users/${viewerA}/role`, tokOwnerA, { role: 'admin' })).status, 403);
    assert.equal((await request(base, 'GET', '/api/v1/admin/audit-logs', tokOwnerA)).status, 403);
    assert.equal((await request(base, 'GET', '/api/v1/admin/error-logs', tokOwnerA)).status, 403);
    assert.equal((await request(base, 'GET', '/api/v1/admin/global-config', tokOwnerA)).status, 403);
    assert.equal((await request(base, 'POST', '/api/v1/admin/integrity/orphan-scan', tokOwnerA, { workspaceId: wsA })).status, 403);
    assert.equal((await request(base, 'POST', '/api/v1/system/recurring/process', tokOwnerA, {})).status, 403);
    assert.equal((await request(base, 'POST', '/api/v1/system/telemetry/errors/digest', tokOwnerA, {})).status, 403);

    // Platform admin succeeds across admin routes
    assert.equal((await request(base, 'GET', '/api/v1/admin/telemetry', tokAdmin)).status, 200);
    assert.equal((await request(base, 'PUT', `/api/v1/admin/workspaces/${wsA}`, tokAdmin, { maxSeats: 12 })).status, 200);
    assert.equal((await request(base, 'GET', '/api/v1/admin/users', tokAdmin)).status, 200);
    assert.equal((await request(base, 'PUT', `/api/v1/admin/users/${viewerA}`, tokAdmin, { customLimit: 25 })).status, 200);
    assert.equal((await request(base, 'PUT', `/api/v1/admin/users/${viewerA}/role`, tokAdmin, { role: 'client' })).status, 200);
    assert.equal((await request(base, 'GET', `/api/v1/admin/audit-logs?workspaceId=${wsA}`, tokAdmin)).status, 200);
    assert.equal((await request(base, 'GET', `/api/v1/admin/error-logs?workspaceId=${wsA}`, tokAdmin)).status, 200);
    assert.equal((await request(base, 'GET', '/api/v1/admin/global-config', tokAdmin)).status, 200);
    assert.equal((await request(base, 'PUT', '/api/v1/admin/global-config', tokAdmin, {
      creditCostMultiplier: 1,
      quotaCentsMultiplier: 1,
      bypassBilling: false,
      customKeyCreditCharge: 10,
      customKeyCentsCharge: 0,
      maxRegistrationLimit: 250,
      freeWorkspaceTxCap: 100,
    })).status, 200);
    assert.equal((await request(base, 'POST', '/api/v1/admin/integrity/orphan-scan', tokAdmin, { workspaceId: wsA })).status, 200);

    // Cron secret succeeds on system job routes (including CSRF custom header required on state-mutating POSTs)
    for (const sysPath of ['/api/v1/system/recurring/process', '/api/v1/system/telemetry/errors/digest']) {
      const cronRes = await fetch(`${base}${sysPath}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Cron-Secret': cronSecret,
          'X-LedgerFlow-Request': '1',
        },
        body: '{}',
      });
      assert.equal(cronRes.status, 200, `valid cron secret on ${sysPath} must succeed`);
    }

    // A person-triggered system write uses the same admin directory and fresh MFA step-up guards.
    const staleAdmin = await mintPlatformAdminJwt(adminUid, `sysadmin_${tag}@sec13.test`, Math.floor(Date.now() / 1000) - 3_600);
    for (const sysPath of ['/api/v1/system/recurring/process', '/api/v1/system/telemetry/errors/digest']) {
      const stale = await request(base, 'POST', sysPath, staleAdmin, {});
      assert.equal(stale.status, 403, `stale admin token on ${sysPath} must be refused`);
      assert.equal((stale.json as { code?: string }).code, 'ADMIN_STEP_UP_REQUIRED', `stale admin token on ${sysPath} needs step-up`);
      const fresh = await request(base, 'POST', sysPath, tokAdmin, {});
      assert.equal(fresh.status, 200, `fresh admin with MFA on ${sysPath} must succeed`);
    }
  });

  it('slice (b): portal links, estimate sign links, status, and registration-status enforce workspace/role/token boundaries', async () => {
    const read = readDoc(db);

    // Portal link routes
    assert.equal((await request(base, 'POST', `/api/v1/workspaces/${wsA}/customers/${custA}/portal-link`, undefined, {})).status, 401);
    assert.equal((await request(base, 'POST', `/api/v1/workspaces/${wsA}/customers/${custA}/portal-link`, tokViewerA, {})).status, 403);
    assert.ok(refused((await request(base, 'POST', `/api/v1/workspaces/${wsB}/customers/${custB}/portal-link`, tokOwnerA, {})).status));
    assert.ok(refused((await request(base, 'POST', `/api/v1/workspaces/${wsA}/customers/${custB}/portal-link`, tokOwnerA, {})).status));
    assert.equal((await read('customers', custB))?.portalToken, undefined, 'cross-workspace refusal left custB untouched');

    const createdPortal = await request(base, 'POST', `/api/v1/workspaces/${wsA}/customers/${custA}/portal-link`, tokBookkeeperA, {});
    assert.equal(createdPortal.status, 200);
    const portalToken = String((createdPortal.json as { token?: string }).token ?? '');
    assert.match(portalToken, /^cp_[a-f0-9]{48}$/);

    const portalOk = await request(base, 'GET', `/api/v1/invoices/public/portal/${portalToken}`);
    assert.equal(portalOk.status, 200);
    assert.equal(portalOk.text.includes(`BravoConfidential_${tag}`), false);

    assert.equal((await request(base, 'DELETE', `/api/v1/workspaces/${wsA}/customers/${custA}/portal-link`, tokViewerA)).status, 403);
    assert.equal((await request(base, 'DELETE', `/api/v1/workspaces/${wsA}/customers/${custA}/portal-link`, tokOwnerA)).status, 200);
    assert.equal((await request(base, 'GET', `/api/v1/invoices/public/portal/${portalToken}`)).status, 404);

    // Invoice payment link revoke through the mounted workspace route and public link
    const invoiceId = `inv_${tag}`;
    const invoiceToken = String((await read('invoices', invoiceId))?.paymentToken ?? '');
    assert.match(invoiceToken, /^pay_/);
    assert.equal((await request(base, 'GET', `/api/v1/invoices/public/${invoiceToken}`)).status, 200);
    const foreignInvoiceId = `inv_${tag}_b`;
    const foreignToken = `pay_${crypto.randomBytes(32).toString('hex')}`;
    await db.collection('invoices').doc(foreignInvoiceId).set({
      id: foreignInvoiceId, workspaceId: wsB, customerId: custB, invoiceNumber: 'INV-S13-B', issueDate: '2026-11-01', dueDate: '2026-12-20',
      status: 'sent', currency: 'USD', subtotalCents: 1000, taxAmountCents: 0, totalAmountCents: 1000, amountCents: 1000, amountPaidCents: 0,
      paymentToken: foreignToken, lines: [{ description: 'Service', quantity: 1, unitPriceCents: 1000, amountCents: 1000 }], createdAt: new Date().toISOString(),
    });
    const payLinkPath = `/api/v1/workspaces/${wsA}/invoices/${invoiceId}/pay-link`;
    assert.equal((await request(base, 'DELETE', payLinkPath)).status, 401);
    assert.equal((await request(base, 'DELETE', payLinkPath, tokViewerA)).status, 403);
    assert.ok(refused((await request(base, 'DELETE', `/api/v1/workspaces/${wsB}/invoices/${foreignInvoiceId}/pay-link`, tokOwnerA)).status), 'another workspace address is refused');
    assert.equal((await request(base, 'DELETE', `/api/v1/workspaces/${wsA}/invoices/${foreignInvoiceId}/pay-link`, tokOwnerA)).status, 404);
    assert.equal((await read('invoices', foreignInvoiceId))?.paymentToken, foreignToken, 'cross-workspace refusal left the link untouched');
    assert.equal((await request(base, 'DELETE', payLinkPath, tokBookkeeperA)).status, 200);
    assert.equal((await read('invoices', invoiceId))?.paymentToken, null);
    assert.equal((await request(base, 'GET', `/api/v1/invoices/public/${invoiceToken}`)).status, 404, 'the revoked public payment link no longer opens');

    // Estimate signing routes
    assert.equal((await request(base, 'POST', `/api/v1/workspaces/${wsA}/estimates/${estA}/sign-link`, undefined, {})).status, 401);
    assert.equal((await request(base, 'POST', `/api/v1/workspaces/${wsA}/estimates/${estA}/sign-link`, tokViewerA, {})).status, 403);
    assert.ok(refused((await request(base, 'POST', `/api/v1/workspaces/${wsB}/estimates/${estB}/sign-link`, tokOwnerA, {})).status));
    assert.ok(refused((await request(base, 'POST', `/api/v1/workspaces/${wsA}/estimates/${estB}/sign-link`, tokOwnerA, {})).status));
    assert.equal((await read('estimates', estB))?.signToken, undefined, 'cross-workspace refusal left estB untouched');

    const createdSign = await request(base, 'POST', `/api/v1/workspaces/${wsA}/estimates/${estA}/sign-link`, tokOwnerA, {});
    assert.equal(createdSign.status, 200);
    const signToken = String((createdSign.json as { token?: string }).token ?? '');
    assert.match(signToken, /^es_[a-f0-9]{48}$/);

    const signGet = await request(base, 'GET', `/api/v1/invoices/public/estimate/${signToken}`);
    assert.equal(signGet.status, 200);
    assert.equal(signGet.text.includes(`BravoConfidential_${tag}`), false);

    const signedOk = await request(base, 'POST', `/api/v1/invoices/public/estimate/${signToken}/sign`, undefined, {
      name: 'Alpha Signatory',
      agree: true,
      terms: (signGet.json as { estimate?: { terms?: string } }).estimate?.terms,
    });
    assert.equal(signedOk.status, 200);
    assert.equal((await request(base, 'POST', `/api/v1/invoices/public/estimate/${signToken}/sign`, undefined, {
      name: 'Replay Signatory',
      agree: true,
    })).status, 409);

    // /api/v1/status workspace boundary
    assert.equal((await request(base, 'GET', `/api/v1/status?workspaceId=${wsA}`)).status, 401);
    const crossStatus = await request(base, 'GET', `/api/v1/status?workspaceId=${wsB}`, tokOwnerA);
    assert.equal(crossStatus.status, 403, 'cross-workspace status query must be refused with 403');
    assert.equal(crossStatus.text.includes(`BravoConfidential_${tag}`), false, 'wsB name must never leak');
    const missingWsStatus = await request(base, 'GET', `/api/v1/status?workspaceId=${wsB}_nonexistent`, tokOwnerA);
    assert.equal(missingWsStatus.status, 403, 'nonexistent workspace status query must also answer 403 without existence leak');
    const ownStatus = await request(base, 'GET', `/api/v1/status?workspaceId=${wsA}`, tokViewerA);
    assert.equal(ownStatus.status, 200);

    // /api/v1/public/registration-status authenticated vs unauthenticated disclosure
    const unauthReg = await request(base, 'GET', '/api/v1/public/registration-status');
    assert.equal(unauthReg.status, 200);
    assert.equal('totalUsers' in (unauthReg.json as Record<string, unknown>), false);
    const authReg = await request(base, 'GET', '/api/v1/public/registration-status', tokOwnerA);
    assert.equal(authReg.status, 200);
    assert.equal(typeof (authReg.json as { totalUsers?: unknown }).totalUsers, 'number');
  });
});
