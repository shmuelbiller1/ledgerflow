/**
 * SEC-11 (owner, 3 Dec): prove a restore. Books are made through the real command door (an invoice, a credit
 * note, a payment applied and part refunded, a journal, a fixed-asset cost addition, a stock purchase) plus the
 * reference records a company keeps (vendors, projects, budgets, tax rates, employees, recurring rules, templates,
 * loans). The owner takes the app's own backup (GET …/export), the workspace is then wiped to nothing — every row
 * of every table that carries its id, and the workspace row itself — and made again as a fresh, empty workspace
 * with the same owner. The backup file, byte for byte as downloaded, is restored through the owner's door
 * (workspace.restorebackup, two-step session). Then:
 *  - a second backup equals the first in every collection, record for record and field for field;
 *  - the balances report (every account, as of the year end) is identical, in the books' currency (LF_TEST_CURRENCY:
 *    USD, JPY or KWD — amounts are whole minor units, so equal means equal to the last unit of that currency);
 *  - the trial balance from the ledger projection (`transaction_lines`) is identical and sums to zero;
 *  - the closed-through date comes back.
 * Worked figures (minor units of the books' currency): invoice 10,000; credit 2,000; payment 10,000 of which 6,000
 * applied to the invoice and 1,000 of the credit refunded; journal 2,500 rent; asset cost 1,000,000 + 50,000;
 * 5 units at 500 into stock (2,500). Cash = 10,000 − 1,000 − 2,500 = 6,500.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { callApi, closeServer, listenOnRandomPort, restoreEnv, signTestJwt, useLiveApiEnv } from './helpers/liveApiServer';
import { TEST_CURRENCY } from './helpers/testCurrency';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('SEC-11: a backup restored into a fresh workspace gives the same books', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_sec11_${tag}`;
  const uid = crypto.randomUUID();
  const email = `owner.sec11.${tag}@example.test`;
  const acc = (name: string) => `acc_sec11_${name}_${tag}`;
  const [cash, rev, ar, inv, adj, rent, fixed] = ['cash', 'rev', 'ar', 'inv', 'adj', 'rent', 'fixed'].map(acc);
  const customer = `cust_sec11_${tag}`;
  const asset = `asset_sec11_${tag}`;
  const item = `item_sec11_${tag}`;
  const workspaceRow = { id: ws, name: 'SEC-11 books', uid, members: [uid], roles: { [uid]: 'owner' }, currency: TEST_CURRENCY, plan: 'pro', bypassBilling: true, computeCreditBalance: 10000 };
  let prevEnv: Record<string, string | undefined>;
  let server: Server;
  let base = '';
  let token = '';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the test reaches the pg pool behind the store
  let db: any;
  let restoreTables: Array<{ key: string; coll: string }> = [];
  let firstFile = '';
  let first: Record<string, unknown> = {};
  let balancesBefore: unknown;
  let trialBefore: Array<{ account_id: string; total: string }> = [];

  const command = async (name: string, input: Record<string, unknown>, key = `sec11-${name}-${crypto.randomUUID()}`) => {
    const res = await callApi(base, 'POST', `/api/v1/commands/${name}`, { token, body: { workspaceId: ws, input }, headers: { 'Idempotency-Key': key }, alwaysJson: true });
    assert.ok(res.status < 300, `${name}: ${res.status} ${JSON.stringify(res.json).slice(0, 400)}`);
    const body = res.json as Record<string, unknown>;
    return (body.result || body.data || body) as Record<string, unknown>;
  };
  const idOf = (r: Record<string, unknown>) => String(r.id || r.paymentId || r.documentId || (r.invoice as { id?: string } | undefined)?.id || (r.creditNote as { id?: string } | undefined)?.id || (r.transaction as { id?: string } | undefined)?.id || '');
  /** The backup file exactly as the owner's browser downloads it. */
  const download = async () => {
    const res = await fetch(`${base}/api/v1/workspaces/${ws}/export?format=json`, { headers: { Authorization: `Bearer ${token}`, 'X-LedgerFlow-Request': '1' } });
    const text = await res.text();
    assert.equal(res.status, 200, `export: ${res.status} ${text.slice(0, 300)}`);
    assert.match(String(res.headers.get('content-disposition')), /attachment; filename=".*backup.*\.json"/);
    return text;
  };
  const balances = async () => {
    const res = await callApi(base, 'GET', `/api/v1/balances?workspaceId=${ws}&asOf=2026-12-31`, { token });
    assert.equal(res.status, 200, `balances: ${JSON.stringify(res.json).slice(0, 300)}`);
    const { accounts, retainedEarnings } = res.json as Record<string, unknown>;
    return { accounts, retainedEarnings };
  };
  const trialBalance = async () => (await db.pool.query(
    'select account_id, sum(base_amount_cents)::text as total from public.transaction_lines where workspace_id = $1 group by account_id order by account_id', [ws])).rows;
  const byId = (rows: unknown) => [...(rows as Array<{ id: string }>)].sort((a, b) => a.id.localeCompare(b.id));

  before(async () => {
    prevEnv = useLiveApiEnv('sec-11', { RATE_LIMIT_HIGH: '1' });
    const [{ getDb }, { createApp }, { RESTORE_COLLECTIONS }] = await Promise.all([
      import('../server/db/firestore'), import('../../server'), import('../server/services/workspaceRestoreService')]);
    restoreTables = RESTORE_COLLECTIONS.filter(t => t.key !== 'recurring');
    db = getDb();
    const now = new Date().toISOString();
    await db.pool.query(`insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, now(), '{}'::jsonb)`, [uid, email]);
    await db.collection('workspaces').doc(ws).set({ ...workspaceRow, createdAt: now });
    const set = (coll: string, id: string, data: Record<string, unknown>) => db.collection(coll).doc(id).set({ ...data, workspaceId: ws, createdAt: now });
    for (const a of [
      { id: cash, name: 'Cash', type: 'asset', category: 'Cash', code: '1010' },
      { id: ar, name: 'Accounts Receivable', type: 'asset', category: 'Accounts Receivable', code: '1100' },
      { id: inv, name: 'Inventory', type: 'asset', category: 'Inventory', code: '1200' },
      { id: fixed, name: 'Vehicles', type: 'asset', category: 'Fixed Assets', code: '1500' },
      { id: rev, name: 'Sales', type: 'revenue', code: '4000' },
      { id: adj, name: 'Inventory Adjustments', type: 'expense', code: '5100' },
      { id: rent, name: 'Rent', type: 'expense', code: '6100' },
    ]) await set('chartAccounts', a.id, a);
    await set('customers', customer, { name: 'Restore Customer', email: `customer.${tag}@example.test` });
    await set('assets', asset, { name: 'Restore Van', status: 'active', purchasePriceCents: 1000000, purchaseDate: '2026-01-15', usefulLifeYears: 5, assetAccountId: fixed });
    await set('inventory', item, { name: 'Restore Widget', sku: `W-${tag}`, quantityAtHand: 0, unitCostCents: 500, itemType: 'inventory' });
    // the reference records a company keeps (each one a collection the backup must carry)
    await set('vendors', `vend_sec11_${tag}`, { name: 'Landlord' });
    await set('projects', `proj_sec11_${tag}`, { name: 'Fit-out', status: 'active' });
    await set('budgets', `budget_sec11_${tag}`, { name: '2026', year: 2026, lines: [{ accountId: rent, amountCents: 30000 }] });
    await set('taxRates', `tax_sec11_${tag}`, { name: 'Standard', rate: 17 });
    await set('employees', `emp_sec11_${tag}`, { name: 'Dana Clerk', status: 'active' });
    await set('recurring', `rec_sec11_${tag}`, { name: 'Monthly rent', frequency: 'monthly', nextDate: '2027-01-01' });
    await set('customTemplates', `tpl_sec11_${tag}`, { name: 'Plain invoice', kind: 'invoice' });
    await set('loans', `loan_sec11_${tag}`, { name: 'Van loan', principalCents: 400000 });
    token = await signTestJwt({ uid, email, aal: 'aal2', userMetadata: { email_verified: true } });
    ({ server, base } = await listenOnRandomPort(await createApp()));

    // the money, through the command door
    const invRes = await command('invoice.create', { invoice: { customerId: customer, number: `S-${tag}`, date: '2026-10-01', dueDate: '2026-11-01', status: 'sent', amountCents: 10000, lineItems: [{ description: 'Work', quantity: 1, unitPriceCents: 10000, amountCents: 10000, accountId: rev }] } });
    const invoiceId = idOf(invRes);
    const creditId = idOf(await command('creditnote.create', { creditNote: { customerId: customer, number: `SC-${tag}`, date: '2026-10-02', amountCents: 2000, status: 'open', lines: [{ description: 'Credit', amountCents: 2000, accountId: rev }] } }));
    const paymentId = idOf(await command('payment.receive', { amountCents: 10000, paymentDate: '2026-10-03', cashAccountId: cash, customerId: customer, allocations: [] }));
    await command('payment.apply', { paymentId, allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents: 6000 }], date: '2026-10-04' });
    await command('payment.creditrefund', { kind: 'customer', creditId, amountCents: 1000, cashAccountId: cash, date: '2026-10-05' });
    await command('journal.create', { transaction: { workspaceId: ws, date: '2026-10-06', description: 'October rent', lines: [{ accountId: rent, amountCents: 2500 }, { accountId: cash, amountCents: -2500 }] } });
    await command('asset.costaddition', { assetId: asset, date: '2026-10-07', amountCents: 50000, note: 'roof rack' });
    await command('inventory.adjust', { itemId: item, quantityChange: 5, unitCostCents: 500, inventoryAccountId: inv, offsetAccountId: adj, type: 'purchase', date: '2026-10-08' });
    // October is closed: the restore must bring the close back and still be allowed (the file is server-signed)
    await db.collection('workspaces').doc(ws).set({ lockDate: '2026-10-31' }, { merge: true });

    balancesBefore = await balances();
    trialBefore = await trialBalance();
    firstFile = await download();
    first = JSON.parse(firstFile);
  });

  after(async () => {
    if (server) await closeServer(server);
    const { rows } = await db.pool.query(`select table_name from information_schema.columns where table_schema = 'public' and column_name = 'workspace_id' and table_name not like 'lf\\_%'`);
    for (const { table_name } of rows) await db.pool.query(`delete from public."${table_name}" where workspace_id = $1`, [ws]).catch(() => undefined);
    await db.pool.query('delete from public.workspaces where id = $1', [ws]).catch(() => undefined);
    await db.pool.query('delete from auth.users where id = $1::uuid', [uid]);
    restoreEnv(prevEnv);
  });

  it('the books before the backup are the worked figures', () => {
    const tb = Object.fromEntries(trialBefore.map(r => [r.account_id, Number(r.total)]));
    assert.equal(tb[cash], 6500, 'cash: 10,000 received − 1,000 refunded − 2,500 rent');
    assert.equal(tb[rent], 2500);
    assert.equal(tb[inv], 2500, '5 units at 500');
    assert.equal(trialBefore.reduce((s, r) => s + Number(r.total), 0), 0, 'debits equal credits');
    for (const { key } of restoreTables.filter(t => ['accounts', 'transactions', 'invoices', 'payments', 'creditNotes', 'assets', 'inventory', 'stockMoves', 'paymentAllocations', 'vendors', 'projects', 'budgets', 'taxRates', 'employees', 'recurringRules', 'customTemplates', 'loans'].includes(t.key))) {
      assert.ok((first[key] as unknown[]).length > 0, `the backup carries ${key}`);
    }
    assert.equal((first.metadata as Record<string, unknown>).currency, TEST_CURRENCY);
  });

  it('wiped to nothing, made again, and restored from the file: every collection, balance and the close are the same', async () => {
    // 1. the workspace is gone: every table that carries its id, and the workspace row
    const { rows } = await db.pool.query(`select table_name from information_schema.columns where table_schema = 'public' and column_name = 'workspace_id' and table_name not like 'lf\\_%'`);
    const refused: string[] = [];
    for (const { table_name } of rows) {
      await db.pool.query(`delete from public."${table_name}" where workspace_id = $1`, [ws]).catch(() => refused.push(table_name));
    }
    // only the append-only audit trail may refuse a delete (it is never restored and never replaced)
    assert.deepEqual(refused.filter(t => t !== 'auditLogs'), [], 'every other table was emptied');
    await db.pool.query('delete from public.workspaces where id = $1', [ws]);
    // a delete a trigger silently cancels answers no error, so count what is left in every table (this found the
    // fixed-asset guard returning NULL on a server delete: 20261203050000_asset_guard_server_delete.sql)
    const left: string[] = [];
    for (const { table_name } of rows) {
      if (table_name === 'auditLogs') continue;
      const { rows: [{ n }] } = await db.pool.query(`select count(*)::int as n from public."${table_name}" where workspace_id = $1`, [ws]);
      if (n > 0) left.push(`${table_name}: ${n}`);
    }
    assert.deepEqual(left, [], 'nothing of the workspace is left before the restore');
    assert.deepEqual(await trialBalance(), [], 'no ledger lines before the restore');

    // 2. a fresh, empty workspace for the same owner
    await db.collection('workspaces').doc(ws).set({ ...workspaceRow, createdAt: new Date().toISOString() });

    // 3. the downloaded file, unchanged, through the owner's restore door
    await command('workspace.restorebackup', { backup: JSON.parse(firstFile) });

    // 4. a second backup is the first, collection by collection, record by record
    const second = JSON.parse(await download());
    for (const { key } of restoreTables) {
      assert.deepEqual(byId(second[key]), byId(first[key]), `${key} is restored exactly`);
    }
    assert.deepEqual(second.metadata.counts, (first.metadata as Record<string, unknown>).counts, 'the same number of records in every collection');
    assert.equal(second.workspace.lockDate, '2026-10-31', 'the close comes back');
    assert.equal(second.workspace.currency, TEST_CURRENCY);

    // 5. every balance, and the trial balance from the ledger projection, to the last unit of the books' currency
    assert.deepEqual(await balances(), balancesBefore, 'the balances report is identical');
    const trialAfter = await trialBalance();
    assert.deepEqual(trialAfter, trialBefore, 'the trial balance is identical');
    assert.equal(trialAfter.reduce((s: number, r: { total: string }) => s + Number(r.total), 0), 0);
  });

  it('restored again over records made after the backup: they are removed and the books are the backup again', async () => {
    // a day of work after the backup: a new asset (bought), a new customer and a sale to them
    const now = new Date().toISOString();
    await db.collection('assets').doc(`asset_sec11_later_${tag}`).set({ workspaceId: ws, name: 'Later laptop', status: 'active', purchasePriceCents: 120000, purchaseDate: '2026-11-20', usefulLifeYears: 3, createdAt: now });
    await db.collection('customers').doc(`cust_sec11_later_${tag}`).set({ workspaceId: ws, name: 'Later Customer', createdAt: now });
    await command('invoice.create', { invoice: { customerId: `cust_sec11_later_${tag}`, number: `L-${tag}`, date: '2026-11-21', dueDate: '2026-12-21', status: 'sent', amountCents: 7000, lineItems: [{ description: 'Later work', quantity: 1, unitPriceCents: 7000, amountCents: 7000, accountId: rev }] } });
    assert.notDeepEqual(await trialBalance(), trialBefore, 'the later sale changed the books');

    await command('workspace.restorebackup', { backup: JSON.parse(firstFile) });

    const again = JSON.parse(await download());
    for (const { key } of restoreTables) {
      assert.deepEqual(byId(again[key]), byId(first[key]), `${key} is the backup's again (nothing made later survives)`);
    }
    assert.equal((await db.collection('assets').doc(`asset_sec11_later_${tag}`).get()).exists, false, 'the asset bought after the backup is gone');
    assert.deepEqual(await balances(), balancesBefore);
    assert.deepEqual(await trialBalance(), trialBefore);
  });
});
