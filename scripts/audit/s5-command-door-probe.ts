/**
 * S-5 probe (lane B, 2 Dec; extended 3 Dec): does a headerless retry through the command door apply twice?
 * Evidence only, not a test (a test asserting today's double-apply would pin the bug; one asserting the fix would
 * fail until AI #1 decides). Run against a disposable database:
 *   NODE_ENV=test ENCRYPTION_SECRET=… SYSTEM_SALT=… LF_TEST_DATABASE_URL=postgresql://… npx tsx scripts/audit/s5-command-door-probe.ts
 * Prints one line per probe: the two statuses, how many new ledger entries the two identical requests made, and what
 * else they changed (the credit left, the payment's unapplied part, the asset's cost, the stock on hand).
 * The fixtures (invoice, credit note, payment) are made through the same door with their own Idempotency-Key.
 */
import crypto from 'node:crypto';
import { callApi, closeServer, listenOnRandomPort, restoreEnv, signTestJwt, useLiveApiEnv as liveApiEnv } from '../../src/tests/helpers/liveApiServer';

async function main() {
  if (!process.env.LF_TEST_DATABASE_URL) throw new Error('needs LF_TEST_DATABASE_URL (a disposable database)');
  const prevEnv = liveApiEnv('s5-door-probe', { RATE_LIMIT_HIGH: '1' });
  const [{ getDb }, { createApp }] = await Promise.all([import('../../src/server/db/firestore'), import('../../server')]);
  const db = getDb();
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_s5probe_${tag}`;
  const uid = crypto.randomUUID();
  const email = `owner.s5probe.${tag}@example.test`;
  const acc = (name: string) => `acc_s5p_${name}_${tag}`;
  const [cash, rev, ar, inv, adj, depx, accum] = ['cash', 'rev', 'ar', 'inv', 'adj', 'depx', 'accum'].map(acc);
  const customer = `cust_s5p_${tag}`;
  const asset = `asset_s5p_${tag}`;
  const item = `item_s5p_${tag}`;
  const now = new Date().toISOString();
  await db.pool.query(`insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, now(), '{}'::jsonb)`, [uid, email]);
  await db.collection('workspaces').doc(ws).set({ id: ws, name: 'S5 probe', uid, members: [uid], roles: { [uid]: 'owner' }, currency: 'USD', plan: 'pro', bypassBilling: true, computeCreditBalance: 10000, createdAt: now });
  for (const a of [
    { id: cash, name: 'Cash', type: 'asset', category: 'Cash', code: '1010' },
    { id: ar, name: 'Accounts Receivable', type: 'asset', category: 'Accounts Receivable', code: '1100' },
    { id: inv, name: 'Inventory', type: 'asset', category: 'Inventory', code: '1200' },
    { id: rev, name: 'Sales', type: 'revenue', code: '4000' },
    { id: adj, name: 'Inventory Adjustments', type: 'expense', code: '5100' },
    { id: depx, name: 'Depreciation Expense', type: 'expense', code: '6100' },
    { id: accum, name: 'Accumulated Depreciation', type: 'asset', category: 'Fixed Assets', code: '1590' },
  ]) await db.collection('chartAccounts').doc(a.id).set({ ...a, workspaceId: ws, createdAt: now });
  await db.collection('customers').doc(customer).set({ workspaceId: ws, name: 'Probe Customer', createdAt: now });
  await db.collection('assets').doc(asset).set({ workspaceId: ws, name: 'Probe Van', status: 'active', purchasePriceCents: 1000000, purchaseDate: '2026-01-15', usefulLifeYears: 5, createdAt: now });
  await db.collection('inventory').doc(item).set({ workspaceId: ws, name: 'Probe Widget', sku: `W-${tag}`, quantityAtHand: 10, unitCostCents: 500, itemType: 'inventory', createdAt: now });
  const token = await signTestJwt({ uid, email, aal: 'aal2', userMetadata: { email_verified: true } });
  const { server, base } = await listenOnRandomPort(await createApp());
  const count = async () => (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.length;
  const read = async (coll: string, id: string) => (await db.collection(coll).doc(id).get()).data() || {};
  const call = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await callApi(base, 'POST', path, { token, body, headers, alwaysJson: true });
    return { status: res.status, body: res.json };
  };
  const command = (name: string, input: Record<string, unknown>, headers?: Record<string, string>) => call(`/api/v1/commands/${name}`, { workspaceId: ws, input }, headers);
  const made = async (name: string, input: Record<string, unknown>) => {
    const res = await command(name, input, { 'Idempotency-Key': `s5-fixture-${name}-${tag}` });
    if (res.status >= 300) throw new Error(`fixture ${name}: ${res.status} ${JSON.stringify(res.body).slice(0, 400)}`);
    const body = res.body as { result?: Record<string, unknown>; data?: Record<string, unknown> } & Record<string, unknown>;
    const result = (body.result || body.data || body) as Record<string, unknown>;
    return String(result.id || result.paymentId || result.documentId || (result.invoice as { id?: string } | undefined)?.id || (result.creditNote as { id?: string } | undefined)?.id || '');
  };
  const entry = (description: string) => ({ uid, workspaceId: ws, date: '2026-11-20', description, lines: [{ accountId: cash, amountCents: 1234 }, { accountId: rev, amountCents: -1234 }] });
  // the command door's envelope is { workspaceId, input }; the legacy route takes { workspaceId, transaction }
  const legacy = (description: string) => ({ workspaceId: ws, transaction: entry(description) });
  // each row is printed as soon as it is measured, so a later fixture failure keeps the rows already done
  const row = (line: string) => { console.log(line); };
  try {
    const probe = async (label: string, send: () => Promise<{ status: number; body: unknown }>, state?: () => Promise<string>) => {
      const before = await count();
      const was = state ? await state() : '';
      const a = await send();
      const b = await send();
      const why = (r: { status: number; body: unknown }) => r.status >= 300 ? ` (${String((r.body as { message?: string; error?: string })?.message || (r.body as { error?: string })?.error || '').slice(0, 90)})` : '';
      row(`${label}\tstatuses ${a.status}/${b.status}${why(a)}${why(b)}\tnew entries ${await count() - before}${state ? `\t${was} -> ${await state()}` : ''}`);
    };
    // 2 Dec: #1123 (fixed by #1131 — re-checked here)
    await probe('journal.create, no key', () => command('journal.create', { transaction: entry('S5 door headerless') }));
    await probe('journal.create, same Idempotency-Key', () => command('journal.create', { transaction: entry('S5 door keyed') }, { 'Idempotency-Key': `s5-${tag}` }));
    await probe('journal.bulk, no key', () => command('journal.bulk', { workspaceId: ws, transactions: [entry('S5 bulk headerless')] }));
    await probe('POST /api/v1/transactions, no key (ID-01 implicit)', () => call('/api/v1/transactions', legacy('S5 legacy headerless')));

    // 3 Dec: the four money commands not probed on 2 Dec, each a part of what is left so a repeat is allowed by the books
    const invoiceId = await made('invoice.create', { invoice: { customerId: customer, number: `S5-${tag}`, date: '2026-11-01', dueDate: '2026-12-01', status: 'sent', amountCents: 10000, lineItems: [{ description: 'Probe work', quantity: 1, unitPriceCents: 10000, amountCents: 10000, accountId: rev }] } });
    const creditId = await made('creditnote.create', { creditNote: { customerId: customer, number: `CN-${tag}`, date: '2026-11-02', amountCents: 10000, status: 'open', lines: [{ description: 'Probe credit', amountCents: 10000, accountId: rev }] } });
    const paymentId = await made('payment.receive', { amountCents: 10000, paymentDate: '2026-11-03', cashAccountId: cash, customerId: customer, allocations: [] });
    const credit = async () => { const c = await read('creditNotes', creditId); return `credit refunded ${Number(c.refundedCents || 0)}, left ${Number(c.remainingCents ?? c.amountCents ?? 0)} (status ${String(c.status)})`; };
    const payment = async () => { const p = await read('payments', paymentId); const i = await read('invoices', invoiceId); return `payment unapplied ${String(p.unappliedCents ?? '?')}; invoice paid ${String(i.amountPaidCents ?? i.paidCents ?? 0)}`; };
    const cost = async () => { const a = await read('assets', asset); return `asset cost ${String(a.purchasePriceCents)} (${Array.isArray(a.costAdditions) ? a.costAdditions.length : 0} additions)`; };
    const depreciated = async () => { const a = await read('assets', asset); return `accumulated depreciation ${String(a.accumulatedDepreciationCents ?? 0)}`; };
    const stock = async () => { const s = await read('inventory', item); return `on hand ${String(s.quantityAtHand)}`; };
    await probe('payment.creditrefund 3000 of 10000, no key', () => command('payment.creditrefund', { kind: 'customer', creditId, amountCents: 3000, cashAccountId: cash, date: '2026-11-10' }), credit);
    await probe('payment.apply 3000 of 10000, no key', () => command('payment.apply', { paymentId, allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents: 3000 }], date: '2026-11-10' }), payment);
    await probe('asset.costaddition 50000, no key', () => command('asset.costaddition', { assetId: asset, date: '2026-11-10', amountCents: 50000, note: 'probe' }), cost);
    await probe('inventory.adjust +5 @ 500, no key', () => command('inventory.adjust', { itemId: item, quantityChange: 5, unitCostCents: 500, inventoryAccountId: inv, offsetAccountId: adj, type: 'purchase', date: '2026-11-10' }), stock);
    // the same four with one Idempotency-Key per pair: the door replays the first answer
    const key = (name: string) => ({ 'Idempotency-Key': `s5-${name}-${tag}` });
    await probe('payment.creditrefund 1000, same key', () => command('payment.creditrefund', { kind: 'customer', creditId, amountCents: 1000, cashAccountId: cash, date: '2026-11-11' }, key('refund')), credit);
    await probe('payment.apply 1000, same key', () => command('payment.apply', { paymentId, allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents: 1000 }], date: '2026-11-11' }, key('apply')), payment);
    await probe('asset.costaddition 20000, same key', () => command('asset.costaddition', { assetId: asset, date: '2026-11-11', amountCents: 20000 }, key('cost')), cost);
    await probe('inventory.adjust +2, same key', () => command('inventory.adjust', { itemId: item, quantityChange: 2, unitCostCents: 500, inventoryAccountId: inv, offsetAccountId: adj, type: 'purchase', date: '2026-11-11' }, key('stock')), stock);
    await probe('period.depreciation 2026-11, no key', () => command('period.depreciation', { month: '2026-11' }), depreciated);
  } finally {
    await closeServer(server);
    for (const table of ['transactions', 'payments', 'invoices', '"creditNotes"', 'customers', 'assets', 'inventory', '"stockMovements"', '"auditLogs"', '"idempotencyKeys"', '"chartAccounts"', '"numberingSeries"']) {
      await db.pool.query(`delete from public.${table} where workspace_id = $1`, [ws]).catch(() => undefined);
    }
    await db.pool.query('delete from public.workspaces where id = $1', [ws]);
    await db.pool.query('delete from auth.users where id = $1::uuid', [uid]);
    restoreEnv(prevEnv);
  }
  process.exit(0);
}
main().catch(error => { console.error(error); process.exit(1); });
