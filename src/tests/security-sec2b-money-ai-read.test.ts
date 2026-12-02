/**
 * SEC-2b — wrong-object / cross-workspace matrix for the money surfaces the S-8/S-38/S-39
 * isolation suite probed only through the command door, plus the AI read tools and the two
 * remaining RLS tables. Every forbidden operation here is tried through the *legacy* HTTP
 * routes (which wrap the same commands with their own answer formats) or through the
 * sandbox/assistant read-tool door, so the suites stay complementary:
 *
 *  1. `POST /api/v1/payments` (legacy create): cross-workspace envelope, B invoice in an A
 *     allocation, viewer; positive control pays A's own invoice.
 *  2. `POST /api/v1/payments/:paymentId/apply` and `/void`: B payment id under A's envelope
 *     is a 404 with B's payment row, ledger, audit and outbox unchanged; positive controls
 *     apply and void A's own payment.
 *  3. `POST /api/v1/payments/credits/apply`, `/credits/auto-apply` and `/deposits` legacy
 *     routes with cross-workspace envelopes.
 *  4. `journal.create` (command) and `POST /api/v1/transactions` (legacy) with balanced lines
 *     whose accounts belong to Tenant B — the parent-child reuse case; the validator must
 *     refuse the account, not just the workspace.
 *  5. AI read tools bound to the sandbox workspace: `get_record`, `search_records` and the
 *     `records/:collection/:recordId` routes (person router and assistant token) never return
 *     Tenant B rows, and a B workspace path cannot address A's sandbox.
 *  6. Direct SQL as the browser role: `payments` and `bankLines` hide Tenant B rows and reject
 *     forged cross-tenant inserts (transactions/invoices/customers/accounts/audit are S-8's).
 *
 * Every refused money operation is bracketed by independent database reads. A case is
 * labelled NOT_REPRODUCED when the forbidden operation is refused with no row, audit or
 * outbox change in Tenant B. This file does not certify the whole SEC-2 matrix; SEC-2 stays
 * open for the remaining paths (browser functions on other collections, AI proposals on
 * foreign IDs).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import {
  countRows, insertUser, makeAccount, makeWorkspace, mintJwt,
  readDoc, refused, request, restoreEnv, saveEnv, setTestEnv, startServer, withBrowserRole, withServer,
  type CreateApp, type Db,
} from './helpers/secHarness';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('SEC-2b: money routes, journal accounts, AI read tools and RLS beyond documents', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsA = `ws_s2ba_${tag}`;
  const wsB = `ws_s2bb_${tag}`;
  const ownerA = crypto.randomUUID();
  const bookkeeperA = crypto.randomUUID();
  const viewerA = crypto.randomUUID();
  const ownerB = crypto.randomUUID();
  const invA = `inv_a_${tag}`;
  const invA2 = `inv_a2_${tag}`;
  const invB = `inv_b_${tag}`;
  const payB = `pay_b_${tag}`;
  const payAUndep = `pay_a_undep_${tag}`;
  const custB = `cust_b_${tag}`;
  let tokOwnerA = '';
  let tokBookkeeperA = '';
  let tokViewerA = '';
  let server: Server | undefined;
  let createApp: CreateApp | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  const rows = () => countRows(db);
  const read = () => readDoc(db);
  const bCounts = async () => ({
    payments: await rows()('payments', wsB),
    transactions: await rows()('transactions', wsB),
    audit: await rows()('auditLogs', wsB),
    outbox: await rows()('outboxEvents', wsB),
  });

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('sec2b');
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    const now = new Date().toISOString();

    for (const [uid, local] of [[ownerA, 'ownerA'], [bookkeeperA, 'bkA'], [viewerA, 'viewerA'], [ownerB, 'ownerB']] as const) {
      await insertUser(db, uid, `${local}_${tag}@sec2b.test`);
    }
    await makeWorkspace(db, wsA, 'Alpha SEC2B', ownerA, { [ownerA]: 'owner', [bookkeeperA]: 'bookkeeper', [viewerA]: 'viewer' },
      { defaultAccountMappings: { ar: `${wsA}_ar`, ap: `${wsA}_ap` } });
    await makeWorkspace(db, wsB, 'Bravo SEC2B Confidential', ownerB, { [ownerB]: 'owner' });
    for (const [id, ws, code, name, type, category] of [
      [`${wsA}_cash`, wsA, '1000', 'Alpha Cash', 'Asset', 'Cash'],
      [`${wsA}_ar`, wsA, '1100', 'Alpha Accounts Receivable', 'Asset', 'Accounts Receivable'],
      [`${wsA}_wages`, wsA, '6000', 'Alpha Wages', 'Expense', 'Operating Expense'],
      [`${wsB}_cash`, wsB, '1000', 'Bravo Cash', 'Asset', 'Cash'],
      [`${wsB}_ar`, wsB, '1100', 'Bravo Accounts Receivable', 'Asset', 'Accounts Receivable'],
    ] as const) {
      await makeAccount(db, id, ws, code, name, type, category);
    }
    const invoiceRow = (ws: string, number: string, amount: number) => ({
      workspaceId: ws, invoiceNumber: number, arAccountId: `${ws}_ar`, customerId: `${ws}_cust`, customerName: 'Client Co',
      issueDate: '2026-06-15', dueDate: '2026-07-15', status: 'sent', currency: 'USD',
      subtotalCents: amount, taxAmountCents: 0, totalAmountCents: amount, amountCents: amount, amountPaidCents: 0,
      lines: [{ description: 'Consulting', quantity: 1, unitPriceCents: amount, amountCents: amount }], createdAt: now,
    });
    for (const [id, ws, num] of [[invA, wsA, 'S2B-A-001'], [invA2, wsA, 'S2B-A-002'], [invB, wsB, 'S2B-B-001']] as const) {
      await db.collection('invoices').doc(id).set({ id, ...invoiceRow(ws, num, 100000) });
    }
    for (const [id, ws, name, mail] of [
      [`${wsA}_cust`, wsA, 'Alpha Client Co', 'billing@alpha.test'],
      [custB, wsB, 'Bravo Confidential Client', 'billing@bravo.test'],
    ] as const) {
      await db.collection('customers').doc(id).set({ id, workspaceId: ws, name, email: mail, createdAt: now });
    }
    const paymentRow = (ws: string, cents: number, cashId: string, extra: Record<string, unknown> = {}) => ({
      workspaceId: ws, uid: ws === wsA ? ownerA : ownerB, amountCents: cents, status: 'recorded', paymentDate: '2026-06-20',
      currency: 'USD', cashAccountId: cashId, customerId: `${ws}_cust`, createdAt: now, ...extra,
    });
    await db.collection('payments').doc(payB).set({ id: payB, unappliedCents: 100000, ...paymentRow(wsB, 100000, `${wsB}_cash`) });
    await db.collection('payments').doc(payAUndep).set({ id: payAUndep, ...paymentRow(wsA, 30000, `${wsA}_undeposited`, { paymentDate: '2026-06-18' }) });
    const bankLineRow = (ws: string, desc: string, cents: number) => ({
      workspaceId: ws, bankAccountId: `${ws}_cash`, date: '2026-06-15', description: desc, amountCents: cents, currency: 'USD', status: 'pending', createdAt: now,
    });
    for (const [id, ws, desc, cents] of [
      [`bl_a_${tag}`, wsA, 'Alpha pending line', 50000],
      [`bl_b_${tag}`, wsB, 'Bravo confidential line', 612000],
    ] as const) {
      await db.collection('bankLines').doc(id).set({ id, ...bankLineRow(ws, desc, cents) });
    }
    await makeAccount(db, `${wsA}_undeposited`, wsA, '1200', 'Alpha Undeposited Funds', 'Asset', 'Other Current Asset');
    await db.collection('creditNotes').doc(`credit_a_${tag}`).set({
      id: `credit_a_${tag}`, workspaceId: wsA, customerId: `${wsA}_cust`, number: 'CN-A-1',
      amountCents: 50000, remainingCents: 50000, currency: 'USD', status: 'open', date: '2026-06-16', createdAt: now,
    });
    // The credit's own issuance entry: postedCreditProblem only counts a usable credit once it is in the books.
    await db.collection('transactions').doc(`tx_credit_a_${tag}`).set({
      id: `tx_credit_a_${tag}`, workspaceId: wsA, uid: ownerA, date: '2026-06-16',
      description: 'Credit note CN-A-1 issuance', totalAmountCents: 50000, currency: 'USD', exchangeRate: 1,
      status: 'completed', type: 'journal', isCleared: true,
      lines: [{ accountId: `${wsA}_ar`, amountCents: 50000 }, { accountId: `${wsA}_cash`, amountCents: -50000 }],
      metadata: { creditNoteId: `credit_a_${tag}`, type: 'credit-note-issuance' }, createdAt: now,
    });

    tokOwnerA = await mintJwt(ownerA, `ownerA_${tag}@sec2b.test`);
    tokBookkeeperA = await mintJwt(bookkeeperA, `bkA_${tag}@sec2b.test`);
    tokViewerA = await mintJwt(viewerA, `viewerA_${tag}@sec2b.test`);

    createApp = appModule.createApp;
    ({ server } = await startServer(createApp));
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
  });

  it('legacy POST /api/v1/payments: B envelope, B invoice in an A allocation and viewers are refused; own payment succeeds', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string, b?: unknown) => request(fresh, m, p, a, b);
      const before = await bCounts();
      const invBBefore = await read()('invoices', invB);

      const payBody = (ws: string, extra: Record<string, unknown> = {}) => ({
        workspaceId: ws, amountCents: 10000, cashAccountId: `${ws}_cash`, paymentDate: '2026-06-30', ...extra,
      });
      // B envelope; B invoice allocated inside A's own envelope (parent-child reuse); viewer on the route.
      const createDenials: Array<[string, Record<string, unknown>, string]> = [
        [tokOwnerA, payBody(wsB), 'B envelope payment'],
        [tokOwnerA, payBody(wsA, { allocations: [{ documentId: invB, documentType: 'invoice', amountCents: 10000 }] }), 'payment allocated to B invoice'],
        [tokViewerA, payBody(wsA), 'viewer legacy payment'],
      ];
      for (const [auth, body, label] of createDenials) {
        const res = await call('POST', '/api/v1/payments', auth, body);
        assert.ok(refused(res.status) || (label === 'viewer legacy payment' && res.status === 403), `${label} must refuse, got ${res.status} (${res.text.slice(0, 160)})`);
      }
      assert.deepEqual(await bCounts(), before, 'refusals must leave B rows, audit and outbox unchanged');
      assert.deepEqual(await read()('invoices', invB), invBBefore);

      // Positive control: A owner pays A's own invoice through the same route.
      const own = await call('POST', '/api/v1/payments', tokOwnerA, {
        workspaceId: wsA, amountCents: 100000, cashAccountId: `${wsA}_cash`, paymentDate: '2026-06-30', customerId: `${wsA}_cust`,
        allocations: [{ documentId: invA, documentType: 'invoice', amountCents: 100000 }],
      });
      assert.equal(own.status, 200, `own payment should succeed, got ${own.status} (${own.text.slice(0, 200)})`);
      assert.deepEqual(await bCounts(), before, 'own payment must not touch B');
      assert.equal((await read()('invoices', invA))?.amountPaidCents, 100000);
    });
  });

  it('legacy apply/void routes: B payment id under A envelope is 404 with zero B change; own apply and void succeed', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string, b?: unknown) => request(fresh, m, p, a, b);
      const before = await bCounts();
      const payBBefore = await read()('payments', payB);
      const invBBefore = await read()('invoices', invB);

      let res = await call('POST', `/api/v1/payments/${payB}/apply`, tokOwnerA, {
        workspaceId: wsA, allocations: [{ documentId: invA, documentType: 'invoice', amountCents: 40000 }], date: '2026-06-30',
      });
      assert.equal(res.status, 404, `B payment under A envelope must be 404 not-found, got ${res.status} (${res.text.slice(0, 160)})`);
      res = await call('POST', `/api/v1/payments/${payB}/void`, tokOwnerA, { workspaceId: wsA });
      assert.equal(res.status, 404, `B payment void under A envelope must be 404, got ${res.status} (${res.text.slice(0, 160)})`);

      assert.deepEqual(await read()('payments', payB), payBBefore, 'refusals must leave B payment row unchanged');
      assert.deepEqual(await read()('invoices', invB), invBBefore);
      assert.deepEqual(await bCounts(), before, 'refusals must leave B rows, audit and outbox unchanged');

      // Positive control: record A's own unapplied payment, apply part of it, then void it.
      res = await call('POST', '/api/v1/payments', tokOwnerA, {
        workspaceId: wsA, amountCents: 40000, cashAccountId: `${wsA}_cash`, paymentDate: '2026-06-30', customerId: `${wsA}_cust`,
      });
      assert.equal(res.status, 200, `own unapplied payment should succeed, got ${res.status} (${res.text.slice(0, 200)})`);
      const ownPaymentId = (res.json as { data?: { paymentId?: string } }).data?.paymentId;
      assert.ok(ownPaymentId, 'route must answer with the payment id');
      res = await call('POST', `/api/v1/payments/${ownPaymentId}/apply`, tokOwnerA, {
        workspaceId: wsA, allocations: [{ documentId: invA2, documentType: 'invoice', amountCents: 20000 }], date: '2026-06-30',
      });
      assert.equal(res.status, 200, `own payment apply should succeed, got ${res.status} (${res.text.slice(0, 200)})`);
      assert.equal((await read()('invoices', invA2))?.amountPaidCents, 20000);
      res = await call('POST', `/api/v1/payments/${ownPaymentId}/void`, tokOwnerA, { workspaceId: wsA });
      assert.equal(res.status, 200, `own payment void should succeed, got ${res.status} (${res.text.slice(0, 200)})`);
      assert.equal((await read()('invoices', invA2))?.amountPaidCents, 0, 'void must put the document due again');
      assert.deepEqual(await bCounts(), before, 'own apply/void must not touch B');
    });
  });

  it('legacy credits and deposit routes: B envelopes are refused', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string, b?: unknown) => request(fresh, m, p, a, b);
      const before = await bCounts();

      // Schema-valid payloads only: with `credit_a` seeded and payB real, the workspace/ownership
      // checks are what refuse, not payload validation (CodeRabbit #1102).
      const creditDenials: Array<[string, unknown, string]> = [
        ['/credits/apply', { workspaceId: wsB, kind: 'customer', creditId: `credit_a_${tag}`, documentId: invB, amountCents: 5000 }, 'B envelope credit apply'],
        ['/credits/auto-apply', { workspaceId: wsB, kind: 'customer' }, 'B envelope auto-apply'],
        ['/deposits', { workspaceId: wsB, bankAccountId: `${wsB}_cash`, paymentIds: [payB] }, 'B envelope deposit of B payments'],
      ];
      for (const [path, body, label] of creditDenials) {
        const res = await call('POST', `/api/v1/payments${path}`, tokOwnerA, body);
        assert.ok(refused(res.status), `${label} must refuse, got ${res.status} (${res.text.slice(0, 160)})`);
      }
      // A's own usable credit aimed at Tenant B's invoice: the credit check passes, so the refusal
      // must be the document-ownership one, by message.
      const foreignDoc = await call('POST', '/api/v1/payments/credits/apply', tokOwnerA, {
        workspaceId: wsA, kind: 'customer', creditId: `credit_a_${tag}`, documentId: invB, amountCents: 5000, date: '2026-06-30',
      });
      assert.equal(foreignDoc.status, 404, `credit applied to B invoice must be 404, got ${foreignDoc.status} (${foreignDoc.text.slice(0, 160)})`);
      assert.equal(/invoice was not found/i.test(foreignDoc.text), true, `refusal must name the invoice ownership rule, got: ${foreignDoc.text.slice(0, 160)}`);

      assert.deepEqual(await bCounts(), before, 'refusals must leave B rows, audit and outbox unchanged');

      // Positive controls: A's own credit applies to A's own invoice, and A's own undeposited
      // payment deposits to A's bank, through the same routes.
      const applied = await call('POST', '/api/v1/payments/credits/apply', tokOwnerA, {
        workspaceId: wsA, kind: 'customer', creditId: `credit_a_${tag}`, documentId: invA2, amountCents: 20000, date: '2026-06-30',
      });
      assert.equal(applied.status, 200, `own credit application should succeed, got ${applied.status} (${applied.text.slice(0, 220)})`);
      assert.equal((await read()('creditNotes', `credit_a_${tag}`))?.remainingCents, 30000, 'credit remaining must drop by the applied amount');
      const deposited = await call('POST', '/api/v1/payments/deposits', tokOwnerA, {
        workspaceId: wsA, bankAccountId: `${wsA}_cash`, paymentIds: [payAUndep], date: '2026-06-30',
      });
      assert.equal(deposited.status, 200, `own deposit should succeed, got ${deposited.status} (${deposited.text.slice(0, 220)})`);
      assert.ok((await read()('payments', payAUndep))?.depositTransactionId, 'deposited payment must carry its deposit transaction');
      assert.deepEqual(await bCounts(), before, 'own credit/deposit must not touch B');
    });
  });

  it('journal entries: balanced lines through B accounts are refused on the command and the legacy route; own entry posts', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string, b?: unknown) => request(fresh, m, p, a, b);
      const before = await bCounts();
      const aTxBefore = await rows()('transactions', wsA);
      const aAuditBefore = await rows()('auditLogs', wsA);
      const aOutboxBefore = await rows()('outboxEvents', wsA);
      const foreignLines = [
        { accountId: `${wsB}_ar`, amountCents: 50000 },
        { accountId: `${wsB}_cash`, amountCents: -50000 },
      ];

      // FIXED (SEC-0c, the AI #20 PR this suite runs in): the masked-500 finding below is closed at
      // its root — PostingInputError carries status/code, so the doors answer 400 INVALID_INPUT with
      // a human message. The message names only the account id the CALLER supplied and says it does
      // not exist or does not belong to the workspace: no confirmation of B's data, nothing posts.
      for (const [actor, label] of [[tokOwnerA, 'owner'], [tokBookkeeperA, 'bookkeeper']] as const) {
        let res = await call('POST', '/api/v1/commands/journal.create', actor, {
          workspaceId: wsA,
          input: { transaction: { workspaceId: wsA, date: '2026-06-30', description: 'Foreign account probe', lines: foreignLines } },
        });
        assert.equal(res.status, 400, `journal through B accounts must be a 400 refusal for ${label}, got ${res.status} (${res.text.slice(0, 200)})`);
        assert.equal((res.json as { code?: string })?.code, 'INVALID_INPUT', `the refusal carries the documented code for ${label}`);
        assert.match(res.text, /does not exist or does not belong/i, 'the refusal states the ownership rule without confirming B');
        // Non-disclosure, tuned to the fixed contract: the answer may echo the account ID the
        // CALLER supplied (that string contains the B id by construction), but no server-side B
        // data — not B's workspace name, not B's account names, no B-only metadata.
        assert.equal(/Bravo|Confidential/i.test(res.text), false, 'the refusal must not surface Tenant B names');
        res = await call('POST', '/api/v1/transactions', actor, {
          workspaceId: wsA, date: '2026-06-30', description: 'Foreign account legacy probe', lines: foreignLines,
        });
        assert.notEqual(res.status, 200, `legacy journal through B accounts must not post for ${label}, got ${res.status}`);
        assert.equal(res.status >= 400 && res.status <= 500, true, `legacy refusal must be a 4xx/5xx answer for ${label}, got ${res.status} (${res.text.slice(0, 200)})`);
      }
      assert.equal(await rows()('transactions', wsA), aTxBefore, 'refused journals must not post in A');
      assert.equal(await rows()('auditLogs', wsA), aAuditBefore, 'refused journals must not append audit rows in A');
      assert.equal(await rows()('outboxEvents', wsA), aOutboxBefore, 'refused journals must not enqueue outbox events in A');
      assert.deepEqual(await bCounts(), before, 'refused journals must not touch B');

      const own = await call('POST', '/api/v1/commands/journal.create', tokOwnerA, {
        workspaceId: wsA,
        input: { transaction: { workspaceId: wsA, date: '2026-06-30', description: 'Own journal control', lines: [
          { accountId: `${wsA}_ar`, amountCents: 50000 }, { accountId: `${wsA}_cash`, amountCents: -50000 },
        ] } },
      });
      assert.equal(own.status, 200, `own journal should succeed, got ${own.status} (${own.text.slice(0, 200)})`);
      assert.equal(await rows()('transactions', wsA), aTxBefore + 1);
      assert.deepEqual(await bCounts(), before, 'own journal must not touch B');
    });
  });

  it('AI read tools: sandbox handles never answer with B rows; a B workspace path cannot address the sandbox', async () => {
    await withServer(createApp!, async fresh => {
      const call = (m: string, p: string, a?: string, b?: unknown) => request(fresh, m, p, a, b);
      let res = await call('POST', `/api/v1/workspaces/${wsA}/sandboxes/`, tokOwnerA, {});
      assert.equal(res.status, 201, `A owner opening sandbox should succeed, got ${res.status} (${res.text.slice(0, 160)})`);
      const sandboxA = (res.json as { sandbox: { id: string } }).sandbox.id;
      const assistantA = (res.json as { assistant: { token: string } }).assistant.token;
      const before = await bCounts();

      // Person router: B invoice id through A's sandbox handle.
      res = await call('GET', `/api/v1/workspaces/${wsA}/sandboxes/${sandboxA}/records/invoices/${invB}`, tokOwnerA);
      assert.equal(res.status, 404, `sandbox get_record of B invoice must be 404, got ${res.status} (${res.text.slice(0, 160)})`);
      assert.equal(res.text.includes('Bravo'), false, 'B content must not leak in the refusal');
      res = await call('GET', `/api/v1/workspaces/${wsA}/sandboxes/${sandboxA}/records/invoices/${invA}`, tokOwnerA);
      assert.equal(res.status, 200, `sandbox get_record of own invoice should succeed, got ${res.status}`);
      // Assistant router: the same tool door with the assistant token.
      res = await call('POST', `/api/v1/sandboxes/${sandboxA}/tools/get_record`, assistantA, { collection: 'invoices', id: invB });
      assert.equal(res.status, 404, `assistant get_record of B invoice must be 404, got ${res.status} (${res.text.slice(0, 160)})`);
      res = await call('POST', `/api/v1/sandboxes/${sandboxA}/tools/get_record`, assistantA, { collection: 'invoices', id: invA });
      assert.equal(res.status, 200, `assistant get_record of own invoice should succeed, got ${res.status}`);
      // Search must never surface B rows, even by B's secret name.
      res = await call('POST', `/api/v1/sandboxes/${sandboxA}/tools/search_records`, assistantA, { collections: ['customers', 'invoices'], text: 'Bravo Secret Client' });
      assert.equal(res.status, 200, `search should answer 200, got ${res.status} (${res.text.slice(0, 160)})`);
      const matches = (res.json as { matches?: unknown[] }).matches ?? [];
      assert.equal(matches.length, 0, 'B secret name must not match in A sandbox search');
      res = await call('POST', `/api/v1/sandboxes/${sandboxA}/tools/search_records`, assistantA, { collections: ['customers'], text: 'Client' });
      assert.equal(((res.json as { matches?: unknown[] }).matches ?? []).length >= 1, true, 'own search control should match A rows');
      // Tenant B's workspace path cannot address A's sandbox (non-member scope).
      res = await call('GET', `/api/v1/workspaces/${wsB}/sandboxes/${sandboxA}/records/customers`, tokOwnerA);
      assert.ok(refused(res.status), `B workspace path must not address A sandbox, got ${res.status} (${res.text.slice(0, 160)})`);

      assert.deepEqual(await bCounts(), before, 'read tools must not write anywhere in B');
    });
  });

  it('RLS: direct SQL as the browser role sees no B payments or bank lines and cannot insert into B', async () => {
    // Both B tables must actually hold rows, or the zero-visibility assertion would be vacuous.
    assert.ok(await read()('payments', payB), 'B payment fixture must exist');
    assert.ok(await read()('bankLines', `bl_b_${tag}`), 'B bank line fixture must exist');
    await withBrowserRole(db, ownerA, `ownerA_${tag}@sec2b.test`, async probe => {
      for (const table of ['payments', 'bankLines']) {
        assert.equal(await probe.countIn(table, wsB), 0, `RLS leaked Tenant B rows from public.${table}`);
        assert.ok(await probe.countIn(table, wsA) >= 1, `A should see its own rows in public.${table}`);
        await probe.expectRlsInsert(table, `s2b_forged_${tag}`, { id: `s2b_forged_${tag}`, workspaceId: wsB, name: 'Intruder' });
      }
    });
  });
});
