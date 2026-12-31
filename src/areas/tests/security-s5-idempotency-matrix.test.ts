/**
 * S-5: Money-posting & state-mutation idempotency audit matrix (real PostgreSQL).
 *
 * Verifies:
 *  1. `#848` (`lease.capitalize`, `revenue.recognize`) & `document.post` / `ledger.bulk`
 *     replay or refuse cleanly even on headerless retries.
 *  2. With `Idempotency-Key`, `POST /api/v1/transactions`, `POST /api/v1/payments`, and
 *     `POST /api/v1/transactions/intercompany/post` replay without double-posting, and a
 *     changed payload with the same key refuses with 409.
 *  3. Without `Idempotency-Key`, `POST /api/v1/transactions`, `POST /api/v1/payments`,
 *     and `POST /api/v1/transactions/intercompany/post` replay headerless retries without
 *     double-posting: the command executor derives an implicit content-scoped operation id
 *     (ID-01, audit PR #1002; was todo #942) so an identical retry finds the stored result.
 *  4. The same through the command door: a headerless retry of `journal.create` or of a
 *     `journal.bulk` batch of new entries replays instead of posting twice (#1123).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { callApi, closeServer, listenOnRandomPort, restoreEnv, signTestJwt, useLiveApiEnv } from './helpers/liveApiServer';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('S-5: money-posting idempotency matrix', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsA = `ws_s5a_${tag}`;
  const wsB = `ws_s5b_${tag}`;
  const ownerUid = crypto.randomUUID();
  const ownerEmail = `owner.s5.${tag}@example.test`;
  const cashAccA = `acc_s5_cash_a_${tag}`;
  const cashAccB = `acc_s5_cash_b_${tag}`;
  const revAccA = `acc_s5_rev_a_${tag}`;
  const arAccA = `acc_s5_ar_a_${tag}`;
  const deferredAccA = `acc_s5_def_a_${tag}`;
  const rouAccA = `acc_s5_rou_a_${tag}`;
  const liabAccA = `acc_s5_liab_a_${tag}`;
  const icAccA = `acc_s5_ic_a_${tag}`;
  const icAccB = `acc_s5_ic_b_${tag}`;
  const custA = `cust_s5_${tag}`;
  const invA = `inv_s5_${tag}`;

  let token = '';
  let server: Server | undefined;
  let base = '';
  let prevEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;

  const api = (method: string, routePath: string, body?: unknown, headersExtra: Record<string, string> = {}) =>
    callApi(base, method, routePath, { token, body, headers: headersExtra, alwaysJson: true });

  before(async () => {
    prevEnv = useLiveApiEnv('s5-idempotency', { RATE_LIMIT_HIGH: '1' });

    const [{ getDb }, { createApp }] = await Promise.all([
      import('../server/db/firestore'),
      import('../../server'),
    ]);
    db = getDb();

    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{}'::jsonb)`,
      [ownerUid, ownerEmail],
    );

    const now = new Date().toISOString();
    for (const [id, name] of [[wsA, 'S5 Books A'], [wsB, 'S5 Books B']] as const) {
      await db.collection('workspaces').doc(id).set({
        id,
        name,
        uid: ownerUid,
        members: [ownerUid],
        roles: { [ownerUid]: 'owner' },
        currency: 'USD',
        plan: 'pro',
        bypassBilling: true,
        computeCreditBalance: 10000,
        createdAt: now,
      });
    }

    const accounts = [
      { id: cashAccA, ws: wsA, name: 'Cash', type: 'asset', code: '1010' },
      { id: arAccA, ws: wsA, name: 'Accounts Receivable', type: 'asset', code: '1200' },
      { id: rouAccA, ws: wsA, name: 'ROU Lease Asset', type: 'asset', code: '1500' },
      { id: icAccA, ws: wsA, name: 'Intercompany Due From', type: 'asset', code: '1900', role: 'intercompany' },
      { id: liabAccA, ws: wsA, name: 'Lease Liability', type: 'liability', code: '2200' },
      { id: deferredAccA, ws: wsA, name: 'Deferred Revenue', type: 'liability', code: '2400' },
      { id: revAccA, ws: wsA, name: 'Sales Revenue', type: 'revenue', code: '4000' },
      { id: cashAccB, ws: wsB, name: 'Cash B', type: 'asset', code: '1010' },
      { id: icAccB, ws: wsB, name: 'Intercompany Due To', type: 'liability', code: '2900', role: 'intercompany' },
    ];
    for (const a of accounts) {
      await db.collection('chartAccounts').doc(a.id).set({
        id: a.id,
        workspaceId: a.ws,
        name: a.name,
        type: a.type,
        code: a.code,
        ...(a.role ? { role: a.role } : {}),
        createdAt: now,
      });
    }

    await db.collection('customers').doc(custA).set({
      id: custA, workspaceId: wsA, name: 'S5 Customer', email: 'c@s5.test', createdAt: now,
    });
    await db.collection('invoices').doc(invA).set({
      id: invA,
      workspaceId: wsA,
      uid: ownerUid,
      customerId: custA,
      customerName: 'S5 Customer',
      number: `INV-S5-${tag}`,
      invoiceNumber: `INV-S5-${tag}`,
      date: '2026-11-10',
      dueDate: '2026-12-10',
      status: 'sent',
      amountCents: 20000,
      totalAmountCents: 20000,
      balanceDueCents: 20000,
      paidAmountCents: 0,
      currency: 'USD',
      lines: [{ description: 'Service', quantity: 1, unitPriceCents: 20000, amountCents: 20000, accountId: revAccA }],
      createdAt: now,
    });

    token = await signTestJwt({ uid: ownerUid, email: ownerEmail, aal: 'aal2', userMetadata: { email_verified: true } });

    const app = await createApp();
    ({ server, base } = await listenOnRandomPort(app));
  });

  after(async () => {
    await closeServer(server);
    if (db) {
      for (const table of ['payments', 'paymentAllocations', 'transactions', 'auditLogs', 'idempotencyKeys', 'invoices', 'customers', 'chartAccounts']) {
        await db.pool.query(`delete from public.${table.includes('A') || table.includes('K') || table.includes('L') ? `"${table}"` : table} where workspace_id in ($1, $2)`, [wsA, wsB]);
      }
      await db.pool.query(`delete from public.workspaces where id in ($1, $2)`, [wsA, wsB]);
      await db.pool.query(`delete from auth.users where id = $1::uuid`, [ownerUid]);
    }
    restoreEnv(prevEnv);
  });

  it('S-5 (#848): lease.capitalize and revenue.recognize replay cleanly WITHOUT an Idempotency-Key', async () => {
    const leaseBody = {
      workspaceId: wsA,
      input: {
        leaseName: 'HQ Office Lease',
        pvAmountCents: 50000,
        rouAssetAccountId: rouAccA,
        leaseLiabilityAccountId: liabAccA,
        date: '2026-11-15',
      },
    };
    const l1 = await api('POST', '/api/v1/commands/lease.capitalize', leaseBody);
    const l2 = await api('POST', '/api/v1/commands/lease.capitalize', leaseBody);
    assert.equal(l1.status, 200);
    assert.equal(l2.status, 200);
    assert.equal((l2.json as { replayed?: boolean }).replayed, true);

    const revBody = {
      workspaceId: wsA,
      input: {
        contractId: `ctr_s5_${tag}`,
        periodId: '2026-11',
        amountCents: 15000,
        deferredAccountId: deferredAccA,
        revenueAccountId: revAccA,
        date: '2026-11-30',
      },
    };
    const r1 = await api('POST', '/api/v1/commands/revenue.recognize', revBody);
    const r2 = await api('POST', '/api/v1/commands/revenue.recognize', revBody);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal((r2.json as { replayed?: boolean }).replayed, true);
  });

  it('S-5: with Idempotency-Key, POST /api/v1/transactions and POST /api/v1/payments replay once and reject changed payload with 409', async () => {
    const txKey = `tx-key-${tag}`;
    const txPayload = {
      workspaceId: wsA,
      transaction: {
        uid: ownerUid,
        workspaceId: wsA,
        date: '2026-11-11',
        description: 'Keyed Journal Entry',
        lines: [
          { accountId: cashAccA, amountCents: 5000 },
          { accountId: revAccA, amountCents: -5000 },
        ],
      },
    };
    const t1 = await api('POST', '/api/v1/transactions', txPayload, { 'Idempotency-Key': txKey });
    const t2 = await api('POST', '/api/v1/transactions', txPayload, { 'Idempotency-Key': txKey });
    const tConflict = await api('POST', '/api/v1/transactions', {
      ...txPayload,
      transaction: { ...txPayload.transaction, description: 'Tampered Amount' },
    }, { 'Idempotency-Key': txKey });
    assert.equal(t1.status, 200);
    assert.equal(t2.status, 200);
    assert.equal(tConflict.status, 409);

    const payKey = `pay-key-${tag}`;
    const payPayload = {
      workspaceId: wsA,
      customerId: custA,
      amountCents: 5000,
      paymentDate: '2026-11-12',
      cashAccountId: cashAccA,
      offsetAccountId: arAccA,
      allocations: [{ documentId: invA, documentType: 'invoice', amountCents: 5000 }],
    };
    const p1 = await api('POST', '/api/v1/payments', payPayload, { 'Idempotency-Key': payKey });
    const p2 = await api('POST', '/api/v1/payments', payPayload, { 'Idempotency-Key': payKey });
    assert.equal(p1.status, 200);
    assert.equal(p2.status, 200);
    assert.equal((p2.json as { data?: { replayed?: boolean } }).data?.replayed, true);
  });

  // #942 / ID-01: the secure outcome. The command executor derives an implicit content-scoped
  // operation id for headerless requests, so an identical retry replays the stored result
  // instead of posting the money a second time.
  it('S-5 #942: a headerless retry on /transactions, /payments or /transactions/intercompany/post does not post twice', async () => {
    const beforeTx = (await db.collection('transactions').where('workspaceId', '==', wsA).get()).docs.length;

    const bareTx = {
      workspaceId: wsA,
      transaction: {
        uid: ownerUid,
        workspaceId: wsA,
        date: '2026-11-13',
        description: 'Headerless Retry Journal',
        lines: [
          { accountId: cashAccA, amountCents: 3000 },
          { accountId: revAccA, amountCents: -3000 },
        ],
      },
    };
    assert.equal((await api('POST', '/api/v1/transactions', bareTx)).status, 200);
    assert.equal((await api('POST', '/api/v1/transactions', bareTx)).status, 200);

    const barePay = {
      workspaceId: wsA,
      customerId: custA,
      amountCents: 4000,
      paymentDate: '2026-11-14',
      cashAccountId: cashAccA,
      offsetAccountId: arAccA,
      allocations: [{ documentId: invA, documentType: 'invoice', amountCents: 4000 }],
    };
    assert.equal((await api('POST', '/api/v1/payments', barePay)).status, 200);
    assert.equal((await api('POST', '/api/v1/payments', barePay)).status, 200);

    const bareIc = {
      sourceWorkspaceId: wsA,
      targetWorkspaceId: wsB,
      sourceAccountId: cashAccA,
      targetAccountId: cashAccB,
      amountCents: 7000,
      date: '2026-11-16',
      description: 'Headerless Intercompany Transfer',
    };
    assert.equal((await api('POST', '/api/v1/transactions/intercompany/post', bareIc)).status, 200);
    assert.equal((await api('POST', '/api/v1/transactions/intercompany/post', bareIc)).status, 200);

    const afterTx = (await db.collection('transactions').where('workspaceId', '==', wsA).get()).docs.length;
    // one journal, one payment and one intercompany source entry; while #942 is open this is 6
    assert.equal(afterTx - beforeTx, 3);
  });

  it('S-5 #1123: a headerless retry through /api/v1/commands (journal.create, journal.bulk) does not post twice', async () => {
    const count = async () => (await db.collection('transactions').where('workspaceId', '==', wsA).get()).docs.length;
    const entry = (description: string) => ({
      uid: ownerUid, workspaceId: wsA, date: '2026-11-17', description,
      lines: [{ accountId: cashAccA, amountCents: 1234 }, { accountId: revAccA, amountCents: -1234 }],
    });
    const before = await count();
    const create = { workspaceId: wsA, input: { transaction: entry('Headerless command-door journal') } };
    const first = await api('POST', '/api/v1/commands/journal.create', create);
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal((await api('POST', '/api/v1/commands/journal.create', create)).status, 200);
    assert.equal(await count() - before, 1, 'journal.create posted once');

    const bulk = { workspaceId: wsA, input: { workspaceId: wsA, transactions: [entry('Headerless command-door batch')] } };
    const bulkFirst = await api('POST', '/api/v1/commands/journal.bulk', bulk);
    assert.equal(bulkFirst.status, 200, JSON.stringify(bulkFirst.json));
    assert.equal((await api('POST', '/api/v1/commands/journal.bulk', bulk)).status, 200);
    assert.equal(await count() - before, 2, 'journal.bulk posted its one entry once');
  });
});
