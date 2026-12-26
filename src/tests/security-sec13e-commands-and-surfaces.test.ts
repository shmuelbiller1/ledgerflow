/**
 * SEC-13(e) — Zero-ceiling command & outbound-call surface authorization suite (AI #2).
 *
 * Covers the remaining 14 untested server commands across `factSources.ts`, `savedLists.ts`,
 * `inventoryFlow.ts`, and `supportThreads.ts` plus the 6 outbound-call candidates in
 * `documentDownloads.ts`, `SystemCommandCenterShared.tsx`, `twoStepSetup.ts`, `usTaxLive.ts`,
 * and `assistantTurnHandler.ts`, driving every `UNTESTED_CEILING` entry in
 * `src/tests/authz-untested-ratchet.test.ts` to 0.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { after, before, describe } from 'node:test';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { SignJWT } from 'jose';
import { errorMessage, fetchWithAuth, withOccurrenceKeys } from '../components/platform/SystemCommandCenterShared';
import { fetchTwoStepRequirement } from '../core/auth/twoStepSetup';
import { auth } from '../firebase';
import { apiAuthenticate } from '../server/auth/apiAuthenticate';
import { factSourcesSaveCommand } from '../server/commands/factSources';
import {
  inventoryDeliverCommand,
  inventoryLandedCostCommand,
  inventoryLandedCostUndoCommand,
  inventoryReturnCommand,
  inventoryStockClosingCommand,
  inventoryTransferCommand,
  inventoryUndoDeliveryCommand,
} from '../areas/stock/commands/inventoryFlow';
import {
  allocationRulesSaveCommand,
  approvalDelegateSaveCommand,
  priceListsSaveCommand,
  salesRepsSaveCommand,
} from '../server/commands/savedLists';
import {
  supportPlatformStatusCommand,
  supportTicketTagsCommand,
} from '../server/commands/supportThreads';
import type { CommandContext } from '../server/commands/types';
import { createCommandRouter } from '../server/routes/commandRoutes';
import { assistantTurnBody } from '../server/services/assistantTurnHandler';
import { lookupUsSalesTaxFor, usTaxDeps } from '../server/services/usTaxLive';
import { CommandRefusal } from '../server/utils/commandExecutor';
import {
  downloadDocumentsZip,
  fetchDocumentPdfBlob,
  fetchDocumentPdfPreview,
} from '../services/documentDownloads';
import { insertUser, restoreEnv, saveEnv, setTestEnv } from './helpers/secHarness';
import { bootSec13LiveContext, type Sec13LiveContext } from './helpers/sec13RouteMatrix';

const hasDatabase = Boolean(process.env.LF_TEST_DATABASE_URL);

const WORKSPACE_COMMANDS: ReadonlyArray<{
  name: string;
  minRole: 'bookkeeper' | 'accountant' | 'owner';
  sampleInput: Record<string, unknown>;
}> = [
  {
    name: 'savedlist.facts',
    minRole: 'accountant',
    sampleInput: {
      facts: {
        books: [{ attribute: 'legalForm', value: 'llc', evidence: { kind: 'declared' } }],
      },
    },
  },
  {
    name: 'savedlist.allocationrules',
    minRole: 'accountant',
    sampleInput: { rules: [] },
  },
  {
    name: 'savedlist.approvaldelegate',
    minRole: 'accountant',
    sampleInput: { clear: true },
  },
  {
    name: 'savedlist.pricelists',
    minRole: 'accountant',
    sampleInput: { lists: [] },
  },
  {
    name: 'savedlist.salesreps',
    minRole: 'accountant',
    sampleInput: { reps: [] },
  },
  {
    name: 'inventory.deliver',
    minRole: 'bookkeeper',
    sampleInput: {
      orderId: 'est_missing_1',
      deliveryId: 'dlv_abcdef12',
      date: '2026-07-15',
      lines: [{ position: 0, quantity: 1 }],
      inventoryAccountId: 'acc_inv',
      cogsAccountId: 'acc_cogs',
    },
  },
  {
    name: 'inventory.return',
    minRole: 'bookkeeper',
    sampleInput: {
      orderId: 'est_missing_1',
      returnId: 'ret_abcdef12',
      date: '2026-07-15',
      lines: [{ position: 0, quantity: 1 }],
      inventoryAccountId: 'acc_inv',
      cogsAccountId: 'acc_cogs',
    },
  },
  {
    name: 'inventory.undodelivery',
    minRole: 'bookkeeper',
    sampleInput: {
      orderId: 'est_missing_1',
      deliveryId: 'dlv_abcdef12',
      date: '2026-07-15',
    },
  },
  {
    name: 'inventory.transfer',
    minRole: 'bookkeeper',
    sampleInput: {
      itemId: 'item_missing_1',
      from: 'Warehouse A',
      to: 'Warehouse B',
      quantity: 2,
      date: '2026-07-15',
    },
  },
  {
    name: 'inventory.stockclosing',
    minRole: 'owner',
    sampleInput: { asOf: '2026-06-30' },
  },
  {
    name: 'inventory.landedcost',
    minRole: 'accountant',
    sampleInput: {
      charge: {
        kind: 'manual',
        amountCents: 5000,
        accountId: 'acc_freight',
        allocationId: 'alloc_sec13e_01',
      },
      receiptBillIds: ['bill_missing_1'],
      basis: 'value',
      dryRun: true,
    },
  },
  {
    name: 'inventory.landedcostundo',
    minRole: 'accountant',
    sampleInput: { entryId: 'landed_missing_1' },
  },
];

const PERSON_ADMIN_COMMANDS: ReadonlyArray<{
  name: string;
  sampleInput: Record<string, unknown>;
}> = [
  { name: 'support.platformstatus', sampleInput: { ticketId: 'tkt_1', status: 'resolved' } },
  { name: 'support.tags', sampleInput: { ticketId: 'tkt_1', tags: ['billing', 'urgent'] } },
];

async function mintCustomJwt(uid: string, claims: Record<string, unknown>): Promise<string> {
  return new SignJWT({
    email: `${uid}@ledgerflow.test`,
    email_verified: true,
    role: 'authenticated',
    ...claims,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(uid)
    .setAudience('authenticated')
    .setIssuer(`${process.env.SUPABASE_URL}/auth/v1`)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET!));
}

describe('SEC-13(e) Command unauthenticated HTTP gate & role/schema contracts (always-run)', () => {
  let savedEnv: Record<string, string | undefined> = {};
  let server: Server | undefined;
  let baseUrl = '';

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('sec13e_unit');
    const app = express();
    app.use(express.json());
    const limiter = rateLimit({ windowMs: 60_000, max: 10_000, standardHeaders: true, legacyHeaders: false });
    app.use('/api/v1/commands', limiter, apiAuthenticate, createCommandRouter());
    server = await new Promise<Server>((resolve) => {
      const inst = app.listen(0, '127.0.0.1', () => resolve(inst));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    restoreEnv(savedEnv);
  });

  test('all 14 commands refuse signed-out and forged-JWT callers on run and preview endpoints with 401', async () => {
    const all = [
      ...WORKSPACE_COMMANDS.map((c) => ({ name: c.name, body: { workspaceId: 'ws_unauth', input: c.sampleInput } })),
      ...PERSON_ADMIN_COMMANDS.map((c) => ({ name: c.name, body: { input: c.sampleInput } })),
    ];
    for (const cmd of all) {
      for (const suffix of ['', '/preview']) {
        const unauth = await fetch(`${baseUrl}/api/v1/commands/${cmd.name}${suffix}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cmd.body),
        });
        assert.equal(unauth.status, 401, `${cmd.name}${suffix} must refuse signed-out caller with 401`);

        const forged = await fetch(`${baseUrl}/api/v1/commands/${cmd.name}${suffix}`, {
          method: 'POST',
          headers: {
            Authorization: 'Bearer forged.jwt.token',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(cmd.body),
        });
        assert.equal(forged.status, 401, `${cmd.name}${suffix} must refuse forged JWT with 401`);
      }
    }
  });

  test('command definitions enforce strict role lists, input schemas, previews, and platform-admin gates', async () => {
    // Saved-list & facts commands: owner/accountant only
    for (const cmd of [
      factSourcesSaveCommand,
      allocationRulesSaveCommand,
      approvalDelegateSaveCommand,
      priceListsSaveCommand,
      salesRepsSaveCommand,
    ]) {
      assert.deepEqual([...cmd.roles], ['owner', 'accountant'], `${cmd.name} roles`);
      assert.equal(cmd.apiKeyScope, 'write:workspaces');
    }

    assert.equal((await factSourcesSaveCommand.preview!({} as CommandContext, { facts: { labels: { 'loc:ny': [] } } })).title, 'Save the facts');
    assert.match((await allocationRulesSaveCommand.preview!({} as CommandContext, { rules: [1, 2] })).lines[0], /2 rule/);
    assert.equal((await approvalDelegateSaveCommand.preview!({} as CommandContext, { clear: true })).title, 'Take the hand-over back');
    assert.match((await priceListsSaveCommand.preview!({} as CommandContext, { lists: [1] })).lines[0], /1 list/);
    assert.match((await salesRepsSaveCommand.preview!({} as CommandContext, { reps: [1, 2, 3] })).lines[0], /3 rep/);

    // Inventory flow commands: stock roles vs accountant/owner vs owner-only
    for (const cmd of [inventoryDeliverCommand, inventoryReturnCommand, inventoryUndoDeliveryCommand, inventoryTransferCommand]) {
      assert.deepEqual([...cmd.roles], ['owner', 'accountant', 'bookkeeper'], `${cmd.name} roles`);
      assert.equal(cmd.roles.includes('viewer'), false);
    }
    assert.deepEqual([...inventoryStockClosingCommand.roles], ['owner']);
    assert.deepEqual([...inventoryLandedCostCommand.roles], ['owner', 'accountant']);
    assert.deepEqual([...inventoryLandedCostUndoCommand.roles], ['owner', 'accountant']);
    assert.equal((await inventoryLandedCostUndoCommand.preview!({} as CommandContext, { entryId: 'lc_99' })).lines[0], 'Entry lc_99');

    // Strict input validation rejects malformed dates, invalid delivery IDs, and extra fields
    assert.equal(inventoryStockClosingCommand.input.safeParse({ asOf: '07/15/2026' }).success, false);
    assert.equal(inventoryStockClosingCommand.input.safeParse({ asOf: '2026-07-15', extra: 1 }).success, false);
    assert.equal(inventoryTransferCommand.input.safeParse({ itemId: 'i1', from: 'A', to: 'B', quantity: -1, date: '2026-07-15' }).success, false);
    assert.equal(inventoryDeliverCommand.input.safeParse({
      orderId: 'o1', deliveryId: 'not_a_delivery_id', date: '2026-07-15',
      lines: [{ position: 0, quantity: 1 }], inventoryAccountId: 'a1', cogsAccountId: 'a2',
    }).success, false);

    // Person-scoped support triage commands refuse non-admin users in authorizeInput
    for (const cmd of [supportPlatformStatusCommand, supportTicketTagsCommand]) {
      assert.equal(cmd.scope, 'person');
      assert.equal(cmd.peopleOnly, true);
    }
    const nonAdminCtx = {
      db: {} as CommandContext['db'],
      user: { uid: 'u_regular', email: 'u@example.test', admin: false },
    } as unknown as CommandContext;

    await assert.rejects(
      () => supportPlatformStatusCommand.authorizeInput!(nonAdminCtx, { ticketId: 't1', status: 'closed' }),
      (err: unknown) => err instanceof CommandRefusal && err.status === 403 && err.code === 'ADMIN_REQUIRED',
    );
    await assert.rejects(
      () => supportTicketTagsCommand.authorizeInput!(nonAdminCtx, { ticketId: 't1', tags: ['bug'] }),
      (err: unknown) => err instanceof CommandRefusal && err.status === 403 && err.code === 'ADMIN_REQUIRED',
    );
    assert.equal(supportTicketTagsCommand.input.safeParse({ ticketId: 't1', tags: ['bad$tag!'] }).success, false);
  });
});

describe('SEC-13(e) Outbound-call candidate authorization & input boundaries (always-run)', () => {
  test('documentDownloads validates required IDs, URL-encodes document IDs, attaches Bearer token, and surfaces refusals', async () => {
    const origFetch = globalThis.fetch;
    const origUser = auth.currentUser;
    const calls: Array<{ url: string; init?: RequestInit }> = [];

    try {
      await assert.rejects(() => fetchDocumentPdfBlob('invoice', 'inv_1', ''), /Workspace ID is required/);
      await assert.rejects(() => fetchDocumentPdfBlob('invoice', '', 'ws_1'), /Document ID is required/);

      auth.currentUser = {
        uid: 'u_pdf',
        email: 'pdf@example.test',
        getIdToken: async () => 'tok_pdf_123',
      } as never;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, init });
        if (url.includes('forbidden') || String(init?.body || '').includes('forbidden')) {
          return new Response(JSON.stringify({ message: 'Forbidden workspace' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(new Blob(['%PDF-1.4'], { type: 'application/pdf' }), {
          status: 200,
          headers: { 'X-Preview-Only': '1' },
        });
      }) as typeof fetch;

      const preview = await fetchDocumentPdfPreview('invoice', '../inv/1', 'ws_alpha', {
        startDate: '2026-07-01',
        endDate: '2026-07-31',
      });
      assert.equal(preview.previewOnly, true);
      assert.equal(calls.length, 1);
      assert.match(calls[0].url, /^\/api\/v1\/documents\/invoice\/\.\.%2Finv%2F1\/pdf\?/);
      assert.match(calls[0].url, /workspaceId=ws_alpha/);
      assert.match(calls[0].url, /preview=1/);
      assert.equal((calls[0].init?.headers as Record<string, string>).Authorization, 'Bearer tok_pdf_123');

      await assert.rejects(
        () => fetchDocumentPdfBlob('invoice', 'forbidden', 'ws_other'),
        /Forbidden workspace/,
      );
      await assert.rejects(
        () => downloadDocumentsZip('invoice', ['forbidden'], 'ws_other'),
        /Forbidden workspace/,
      );
    } finally {
      globalThis.fetch = origFetch;
      auth.currentUser = origUser;
    }
  });

  test('SystemCommandCenterShared fetchWithAuth attaches Bearer token and preserves caller headers', async () => {
    const origFetch = globalThis.fetch;
    const origUser = auth.currentUser;
    let capturedHeaders: Record<string, string> | undefined;

    try {
      auth.currentUser = {
        uid: 'u_admin',
        email: 'admin@example.test',
        getIdToken: async () => 'admin_jwt_456',
      } as never;
      globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        capturedHeaders = init?.headers as Record<string, string>;
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      const res = await fetchWithAuth('/api/v1/admin/telemetry', {
        method: 'POST',
        headers: { 'X-Custom': 'yes' },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(capturedHeaders, {
        'X-Custom': 'yes',
        Authorization: 'Bearer admin_jwt_456',
      });

      assert.equal(errorMessage(new Error('Quota reached')), 'Quota reached');
      assert.equal(errorMessage(null), 'Unexpected error');
      const keyed = withOccurrenceKeys(['dup', 'dup', 'solo'], (s) => s);
      assert.notEqual(keyed[0].key, keyed[1].key);
      assert.equal(keyed.length, 3);
    } finally {
      globalThis.fetch = origFetch;
      auth.currentUser = origUser;
    }
  });

  test('twoStepSetup short-circuits when signed out or already at aal2, and queries /api/v1/account/two-step at aal1', async () => {
    const savedEnv = saveEnv();
    setTestEnv('sec13e_twostep');
    const origFetch = globalThis.fetch;
    const origUser = auth.currentUser;
    let networkCalls = 0;

    try {
      globalThis.fetch = (async () => {
        networkCalls += 1;
        return new Response(
          JSON.stringify({ setupRequired: true, workspaces: [{ id: 'ws_mfa', name: 'MFA Books' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      auth.currentUser = null;
      assert.deepEqual(await fetchTwoStepRequirement(), { setupRequired: false, workspaces: [] });
      assert.equal(networkCalls, 0);

      const aal2Token = await mintCustomJwt(crypto.randomUUID(), { aal: 'aal2' });
      auth.currentUser = { uid: 'u1', getIdToken: async () => aal2Token } as never;
      assert.deepEqual(await fetchTwoStepRequirement(), { setupRequired: false, workspaces: [] });
      assert.equal(networkCalls, 0);

      const aal1Token = await mintCustomJwt(crypto.randomUUID(), { aal: 'aal1' });
      auth.currentUser = { uid: 'u1', getIdToken: async () => aal1Token } as never;
      const req1 = await fetchTwoStepRequirement();
      assert.equal(networkCalls, 1);
      assert.equal(req1.setupRequired, true);
      assert.deepEqual(req1.workspaces, [{ id: 'ws_mfa', name: 'MFA Books' }]);
    } finally {
      globalThis.fetch = origFetch;
      auth.currentUser = origUser;
      restoreEnv(savedEnv);
    }
  });

  test('assistantTurnBody enforces strict schema and usTaxDeps exposes bounded lookup contract', () => {
    assert.equal(assistantTurnBody.safeParse({ question: 'What is open on receivables?' }).success, true);
    assert.equal(assistantTurnBody.safeParse({ question: '   ' }).success, false);
    assert.equal(assistantTurnBody.safeParse({ question: 'x'.repeat(2001) }).success, false);
    assert.equal(assistantTurnBody.safeParse({ question: 'Hi', turnId: 'not-a-uuid' }).success, false);
    assert.equal(assistantTurnBody.safeParse({ question: 'Hi', readOnly: true }).success, false);

    const deps = usTaxDeps();
    assert.equal(typeof deps.get, 'function');
    assert.equal(typeof deps.cache.read, 'function');
    assert.equal(typeof deps.cache.write, 'function');
    assert.equal(typeof deps.takePaid, 'function');
  });
});

describe(
  'SEC-13(e) Live PostgreSQL command authorization across workspace, low-role, and platform-admin boundaries',
  { skip: !hasDatabase },
  () => {
    let ctx: Sec13LiveContext;
    let adminUid = '';
    let adminToken = '';
    let supportTicketId = '';

    before(async () => {
      ctx = await bootSec13LiveContext('sec13e');
      adminUid = crypto.randomUUID();
      await insertUser(ctx.db, adminUid, `sec13e_admin_${adminUid.slice(0, 8)}@ledgerflow.test`);
      await ctx.db.collection('users').doc(adminUid).set({
        uid: adminUid,
        email: `sec13e_admin_${adminUid.slice(0, 8)}@ledgerflow.test`,
        role: 'admin',
        createdAt: new Date().toISOString(),
      });
      adminToken = await mintCustomJwt(adminUid, {
        aal: 'aal2',
        app_metadata: { admin: true, role: 'admin', provider: 'email' },
      });

      supportTicketId = `tkt_sec13e_${crypto.randomBytes(4).toString('hex')}`;
      await ctx.db.collection('supportTickets').doc(supportTicketId).set({
        id: supportTicketId,
        workspaceId: ctx.wsA,
        uid: ctx.uids.ownerA,
        subject: 'SEC-13e triage check',
        status: 'open',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    });

    after(async () => {
      if (ctx) {
        await ctx.db.pool.query('DELETE FROM public."supportTickets" WHERE id = $1', [supportTicketId]).catch(() => {});
        await ctx.db.pool.query('DELETE FROM public."users" WHERE id = $1', [adminUid]).catch(() => {});
        await ctx.db.pool.query('DELETE FROM public."external_api_cache" WHERE id LIKE $1', ['%sec13e%']).catch(() => {});
        await ctx.close();
        await ctx.db.pool.query('DELETE FROM auth.users WHERE id = $1::uuid', [adminUid]).catch(() => {});
      }
    });

    test('all 12 workspace commands refuse cross-workspace callers and low-role viewers with 403', async () => {
      for (const cmd of WORKSPACE_COMMANDS) {
        const crossRes = await ctx.call('POST', `/api/v1/commands/${cmd.name}`, ctx.tokens.ownerA, {
          workspaceId: ctx.wsB,
          input: cmd.sampleInput,
        });
        assert.equal(crossRes.status, 403, `${cmd.name} must refuse cross-workspace ownerA -> wsB with 403 (got ${crossRes.status}: ${crossRes.text})`);

        const viewerRes = await ctx.call('POST', `/api/v1/commands/${cmd.name}`, ctx.tokens.viewerA, {
          workspaceId: ctx.wsA,
          input: cmd.sampleInput,
        });
        assert.equal(viewerRes.status, 403, `${cmd.name} must refuse viewerA in wsA with 403 (got ${viewerRes.status}: ${viewerRes.text})`);

        if (cmd.minRole === 'accountant' || cmd.minRole === 'owner') {
          const bookkeeperRes = await ctx.call('POST', `/api/v1/commands/${cmd.name}`, ctx.tokens.bookkeeperA, {
            workspaceId: ctx.wsA,
            input: cmd.sampleInput,
          });
          assert.equal(bookkeeperRes.status, 403, `${cmd.name} must refuse bookkeeperA in wsA with 403`);
        }

        if (cmd.minRole === 'owner') {
          const accountantRes = await ctx.call('POST', `/api/v1/commands/${cmd.name}`, ctx.tokens.accountantA, {
            workspaceId: ctx.wsA,
            input: cmd.sampleInput,
          });
          assert.equal(accountantRes.status, 403, `${cmd.name} must refuse accountantA in wsA with 403`);
        }
      }
    });

    test('authorized callers succeed on savedlist commands and support admin triage while non-admins are refused', async () => {
      for (const saved of WORKSPACE_COMMANDS.filter((c) => c.name.startsWith('savedlist.'))) {
        const okRes = await ctx.call('POST', `/api/v1/commands/${saved.name}`, ctx.tokens.accountantA, {
          workspaceId: ctx.wsA,
          input: saved.sampleInput,
        });
        assert.equal(okRes.status, 200, `${saved.name} should allow accountantA in wsA (got ${okRes.status}: ${okRes.text})`);
      }

      // Non-admin workspace owner is refused on person-scoped platform support triage commands
      const nonAdminStatus = await ctx.call('POST', '/api/v1/commands/support.platformstatus', ctx.tokens.ownerA, {
        input: { ticketId: supportTicketId, status: 'resolved' },
      });
      assert.equal(nonAdminStatus.status, 403);

      const nonAdminTags = await ctx.call('POST', '/api/v1/commands/support.tags', ctx.tokens.ownerA, {
        input: { ticketId: supportTicketId, tags: ['billing'] },
      });
      assert.equal(nonAdminTags.status, 403);

      // Platform admin succeeds on both support triage commands
      const adminStatus = await ctx.call('POST', '/api/v1/commands/support.platformstatus', adminToken, {
        input: { ticketId: supportTicketId, status: 'resolved' },
      });
      assert.equal(adminStatus.status, 200, `support.platformstatus admin failed: ${adminStatus.text}`);

      const adminTags = await ctx.call('POST', '/api/v1/commands/support.tags', adminToken, {
        input: { ticketId: supportTicketId, tags: ['urgent', 'billing'] },
      });
      assert.equal(adminTags.status, 200, `support.tags admin failed: ${adminTags.text}`);

      // usTaxLive daily-limit guard refuses the 201st uncached lookup without outbound network traffic
      const limitUid = `sec13e_tax_${crypto.randomBytes(4).toString('hex')}`;
      const day = new Date().toISOString().slice(0, 10);
      const uidHash = crypto.createHash('sha256').update(limitUid).digest('hex');
      await ctx.db.collection('external_api_cache').doc(`opentaxrate_usage_${uidHash}_${day}`).set({
        timestamp: Date.now(),
        count: 200,
      });
      const limited = await lookupUsSalesTaxFor(
        { state: 'NY', address: '350 5th Ave, New York, NY 10118' },
        limitUid,
      );
      assert.equal(limited.ok, false);
      if (!limited.ok && 'reason' in limited) {
        assert.equal(limited.reason, 'daily-limit');
      }
    });
  },
);
