/**
 * #1133 (S-5): through the command door, a retried request with no Idempotency-Key applied a second time for
 * `payment.creditrefund`, `payment.apply`, `asset.costaddition` and `inventory.adjust` (probe of 3 Dec,
 * scripts/audit/s5-command-door-probe.ts). Each now opts in to the implicit, content-derived key (ID-01), as
 * `journal.create` did for #1123: the same request twice applies once and the second answer is the first one
 * replayed; a different request still applies. Worked by hand, on a real database:
 *  - refund 3,000 of a 10,000 credit, twice → refunded 3,000, 7,000 left, one entry; then 1,000 → 4,000 / 6,000;
 *  - apply 3,000 of a 10,000 payment to the invoice, twice → unapplied 7,000, invoice paid 3,000; then 1,000 → 6,000 / 4,000;
 *  - add 50,000 to an asset costing 1,000,000, twice → 1,050,000 with one addition; then 20,000 → 1,070,000, two;
 *  - +5 units to 10 on hand, twice → 15 and one entry; then +2 → 17.
 * After the replay window (10 minutes) the same content is a new event and applies again (Codex on #1151: the
 * payment service kept its own log under the implicit id and replayed it forever, so a second identical
 * installment silently applied nothing): the keys are aged by 11 minutes and each request is sent once more.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { callApi, closeServer, listenOnRandomPort, restoreEnv, signTestJwt, useLiveApiEnv } from './helpers/liveApiServer';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('#1133: a headerless retry through the command door applies once', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_s51133_${tag}`;
  const uid = crypto.randomUUID();
  const email = `owner.s51133.${tag}@example.test`;
  const acc = (name: string) => `acc_s51133_${name}_${tag}`;
  const [cash, rev, ar, inv, adj] = ['cash', 'rev', 'ar', 'inv', 'adj'].map(acc);
  const customer = `cust_s51133_${tag}`;
  const asset = `asset_s51133_${tag}`;
  const item = `item_s51133_${tag}`;
  let prevEnv: Record<string, string | undefined>;
  let server: Server;
  let base = '';
  let token = '';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the test reaches the pg pool behind the store
  let db: any;
  let invoiceId = '';
  let creditId = '';
  let paymentId = '';

  const entries = async () => (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.length;
  const read = async (coll: string, id: string) => ((await db.collection(coll).doc(id).get()).data() || {}) as Record<string, unknown>;
  const command = async (name: string, input: Record<string, unknown>, headers: Record<string, string> = {}) => {
    const res = await callApi(base, 'POST', `/api/v1/commands/${name}`, { token, body: { workspaceId: ws, input }, headers, alwaysJson: true });
    return { status: res.status, body: res.json as Record<string, unknown> };
  };
  const made = async (name: string, input: Record<string, unknown>) => {
    const res = await command(name, input, { 'Idempotency-Key': `s51133-fixture-${name}-${tag}` });
    assert.ok(res.status < 300, `fixture ${name}: ${res.status} ${JSON.stringify(res.body).slice(0, 300)}`);
    const result = (res.body.result || res.body.data || res.body) as Record<string, unknown>;
    return String(result.id || result.paymentId || result.documentId || (result.invoice as { id?: string } | undefined)?.id || (result.creditNote as { id?: string } | undefined)?.id || '');
  };
  /** Sends the same request twice with no key: both answer 200, the second as a replay; returns the new entries. */
  const twice = async (name: string, input: Record<string, unknown>) => {
    const before = await entries();
    const first = await command(name, input);
    const second = await command(name, input);
    assert.equal(first.status, 200, `${name} first: ${JSON.stringify(first.body).slice(0, 300)}`);
    assert.equal(second.status, 200, `${name} retry: ${JSON.stringify(second.body).slice(0, 300)}`);
    assert.equal(second.body.replayed, true, `${name}: the retry is the first answer replayed`);
    return await entries() - before;
  };
  /** Ages this workspace's implicit keys past the 10-minute replay window, as if the request came 11 minutes later. */
  const elevenMinutesLater = async () => {
    const then = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    const keys = await db.collection('idempotencyKeys').where('workspaceId', '==', ws).get();
    for (const doc of keys.docs) {
      if (String(doc.id).includes('implicit_')) await doc.ref.set({ createdAt: then, updatedAt: then }, { merge: true });
    }
  };
  /** The same request sent once more after the window: a new event, applied, not a replay. */
  const later = async (name: string, input: Record<string, unknown>) => {
    await elevenMinutesLater();
    const before = await entries();
    const res = await command(name, input);
    assert.equal(res.status, 200, `${name} later: ${JSON.stringify(res.body).slice(0, 300)}`);
    assert.notEqual(res.body.replayed, true, `${name}: after the window it is a new event, not a replay`);
    return await entries() - before;
  };

  before(async () => {
    prevEnv = useLiveApiEnv('s5-1133', { RATE_LIMIT_HIGH: '1' });
    const [{ getDb }, { createApp }] = await Promise.all([import('../server/db/firestore'), import('../../server')]);
    db = getDb();
    const now = new Date().toISOString();
    await db.pool.query(`insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, now(), '{}'::jsonb)`, [uid, email]);
    await db.collection('workspaces').doc(ws).set({ id: ws, name: '#1133', uid, members: [uid], roles: { [uid]: 'owner' }, currency: 'USD', plan: 'pro', bypassBilling: true, computeCreditBalance: 10000, createdAt: now });
    for (const a of [
      { id: cash, name: 'Cash', type: 'asset', category: 'Cash', code: '1010' },
      { id: ar, name: 'Accounts Receivable', type: 'asset', category: 'Accounts Receivable', code: '1100' },
      { id: inv, name: 'Inventory', type: 'asset', category: 'Inventory', code: '1200' },
      { id: rev, name: 'Sales', type: 'revenue', code: '4000' },
      { id: adj, name: 'Inventory Adjustments', type: 'expense', code: '5100' },
    ]) await db.collection('chartAccounts').doc(a.id).set({ ...a, workspaceId: ws, createdAt: now });
    await db.collection('customers').doc(customer).set({ workspaceId: ws, name: 'Retry Customer', createdAt: now });
    await db.collection('assets').doc(asset).set({ workspaceId: ws, name: 'Retry Van', status: 'active', purchasePriceCents: 1000000, purchaseDate: '2026-01-15', usefulLifeYears: 5, createdAt: now });
    await db.collection('inventory').doc(item).set({ workspaceId: ws, name: 'Retry Widget', sku: `W-${tag}`, quantityAtHand: 10, unitCostCents: 500, itemType: 'inventory', createdAt: now });
    token = await signTestJwt({ uid, email, aal: 'aal2', userMetadata: { email_verified: true } });
    ({ server, base } = await listenOnRandomPort(await createApp()));
    invoiceId = await made('invoice.create', { invoice: { customerId: customer, number: `R-${tag}`, date: '2026-11-01', dueDate: '2026-12-01', status: 'sent', amountCents: 10000, lineItems: [{ description: 'Work', quantity: 1, unitPriceCents: 10000, amountCents: 10000, accountId: rev }] } });
    creditId = await made('creditnote.create', { creditNote: { customerId: customer, number: `RC-${tag}`, date: '2026-11-02', amountCents: 10000, status: 'open', lines: [{ description: 'Credit', amountCents: 10000, accountId: rev }] } });
    paymentId = await made('payment.receive', { amountCents: 10000, paymentDate: '2026-11-03', cashAccountId: cash, customerId: customer, allocations: [] });
  });

  after(async () => {
    await closeServer(server);
    for (const table of ['transactions', 'payments', 'invoices', '"creditNotes"', 'customers', 'assets', 'inventory', '"stockMovements"', '"auditLogs"', '"idempotencyKeys"', '"chartAccounts"', '"numberingSeries"', '"outboxEvents"']) {
      await db.pool.query(`delete from public.${table} where workspace_id = $1`, [ws]).catch(() => undefined);
    }
    await db.pool.query('delete from public.workspaces where id = $1', [ws]);
    await db.pool.query('delete from auth.users where id = $1::uuid', [uid]);
    restoreEnv(prevEnv);
  });

  it('payment.creditrefund: 3,000 sent twice is refunded once; a 1,000 refund after it still applies', async () => {
    assert.equal(await twice('payment.creditrefund', { kind: 'customer', creditId, amountCents: 3000, cashAccountId: cash, date: '2026-11-10' }), 1);
    let credit = await read('creditNotes', creditId);
    assert.equal(Number(credit.refundedCents), 3000);
    assert.equal(Number(credit.remainingCents), 7000);
    assert.equal(await twice('payment.creditrefund', { kind: 'customer', creditId, amountCents: 1000, cashAccountId: cash, date: '2026-11-10' }), 1);
    credit = await read('creditNotes', creditId);
    assert.deepEqual([Number(credit.refundedCents), Number(credit.remainingCents)], [4000, 6000]);
    assert.equal(await later('payment.creditrefund', { kind: 'customer', creditId, amountCents: 1000, cashAccountId: cash, date: '2026-11-10' }), 1);
    credit = await read('creditNotes', creditId);
    assert.deepEqual([Number(credit.refundedCents), Number(credit.remainingCents)], [5000, 5000], 'the second 1,000 refund 11 minutes later applies');
  });

  it('payment.apply: 3,000 sent twice is applied once; a 1,000 application after it still applies', async () => {
    const apply = (amountCents: number) => ({ paymentId, allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents }], date: '2026-11-10' });
    await twice('payment.apply', apply(3000));
    assert.equal(Number((await read('payments', paymentId)).unappliedCents), 7000);
    assert.equal(Number((await read('invoices', invoiceId)).amountPaidCents), 3000);
    await twice('payment.apply', apply(1000));
    assert.equal(Number((await read('payments', paymentId)).unappliedCents), 6000);
    assert.equal(Number((await read('invoices', invoiceId)).amountPaidCents), 4000);
    await later('payment.apply', apply(1000));
    assert.equal(Number((await read('payments', paymentId)).unappliedCents), 5000, 'the second 1,000 installment 11 minutes later applies');
    assert.equal(Number((await read('invoices', invoiceId)).amountPaidCents), 5000);
  });

  it('BUG-31: payment.creditapply: 2,000 of the credit sent twice is applied once; the same 2,000 later still applies', async () => {
    const state = async () => [Number((await read('creditNotes', creditId)).remainingCents), Number((await read('invoices', invoiceId)).amountPaidCents)];
    const apply = { kind: 'customer', creditId, documentId: invoiceId, amountCents: 2000, date: '2026-11-10' };
    const [credit, paid] = await state();
    await twice('payment.creditapply', apply);
    assert.deepEqual(await state(), [credit - 2000, paid + 2000]);
    await later('payment.creditapply', apply);
    assert.deepEqual(await state(), [credit - 4000, paid + 4000]);
  });

  it('asset.costaddition: 50,000 sent twice is added once; a 20,000 addition after it still applies', async () => {
    await twice('asset.costaddition', { assetId: asset, date: '2026-11-10', amountCents: 50000, note: 'retry' });
    let row = await read('assets', asset);
    assert.equal(Number(row.purchasePriceCents), 1050000);
    assert.equal((row.costAdditions as unknown[]).length, 1);
    await twice('asset.costaddition', { assetId: asset, date: '2026-11-10', amountCents: 20000, note: 'second' });
    row = await read('assets', asset);
    assert.equal(Number(row.purchasePriceCents), 1070000);
    assert.equal((row.costAdditions as unknown[]).length, 2);
    await later('asset.costaddition', { assetId: asset, date: '2026-11-10', amountCents: 20000, note: 'second' });
    row = await read('assets', asset);
    assert.equal(Number(row.purchasePriceCents), 1090000, 'the same 20,000 addition 11 minutes later applies');
    assert.equal((row.costAdditions as unknown[]).length, 3);
  });

  it('inventory.adjust: +5 sent twice moves stock once with one entry; +2 after it still applies', async () => {
    const adjust = (quantityChange: number) => ({ itemId: item, quantityChange, unitCostCents: 500, inventoryAccountId: inv, offsetAccountId: adj, type: 'purchase', date: '2026-11-10' });
    assert.equal(await twice('inventory.adjust', adjust(5)), 1);
    assert.equal(Number((await read('inventory', item)).quantityAtHand), 15);
    assert.equal(await twice('inventory.adjust', adjust(2)), 1);
    assert.equal(Number((await read('inventory', item)).quantityAtHand), 17);
    assert.equal(await later('inventory.adjust', adjust(2)), 1);
    assert.equal(Number((await read('inventory', item)).quantityAtHand), 19, 'the same +2 eleven minutes later applies');
  });
});
