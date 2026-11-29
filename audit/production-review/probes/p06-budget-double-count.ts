// P-06-5 (clearance): does budgetWarningsFor count a re-posted bill twice on update? No: the update's reversal
// is part of the entries checked, so only the net change is added. The last line shows the guard is active.
// Run: env NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx audit/production-review/probes/p06-budget-double-count.ts
import crypto from 'crypto';
import { Firestore } from '../../../src/server/db/pgFirestore';
import { commitPreparedDocumentPost, prepareDocumentPost } from '../../../src/server/services/documentPostService';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:55439/lf_review';
const db = new Firestore({ connectionString: process.env.DATABASE_URL, max: 4 });
const tag = crypto.randomBytes(3).toString('hex'), ws = `ws_p065_${tag}`, owner = `u_${tag}`, id = (k: string) => `${ws}_${k}`;
const user = { uid: owner, email: 'o@test.local' };
await db.collection('workspaces').doc(ws).set({ uid: owner, name: 'P065', currency: 'USD', timezone: 'UTC', plan: 'business', members: [owner], roles: { [owner]: 'owner' },
  budgetControl: 'block', defaultAccountMappings: { ar: id('ar'), ap: id('ap'), cash: id('cash'), revenue: id('rev'), expense: id('sup') } });
for (const [k, code, name, type, category] of [['cash', '1000', 'Checking', 'asset', 'Cash'], ['ar', '1100', 'Accounts Receivable', 'asset', 'Receivables'],
  ['ap', '2000', 'Accounts Payable', 'liability', 'Payables'], ['rev', '4000', 'Sales', 'income', 'Income'], ['sup', '6000', 'Supplies', 'expense', 'Expense']] as const)
  await db.collection('chartAccounts').doc(id(k)).set({ id: id(k), workspaceId: ws, code, name, type, category });
await db.collection('vendors').doc(id('v1')).set({ workspaceId: ws, name: 'Paper Co' });
// a monthly budget of 1,000.00 on Supplies
await db.collection('budgets').doc(id('b1')).set({ workspaceId: ws, name: 'Supplies', targetType: 'account', targetId: id('sup'), period: 'monthly', amountCents: 100_000,
  startDate: '2026-01-01', createdAt: '2026-01-01T00:00:00Z' });
const bill = id('bill1');
const data = { vendorId: id('v1'), vendorName: 'Paper Co', number: 'B-1', date: '2026-11-05', dueDate: '2026-12-05', status: 'unpaid', currency: 'USD', exchangeRate: 1, amountCents: 80_000 };
const tryIt = async (label: string, action: 'create' | 'update', body: Record<string, unknown>) => {
  try {
    const prep = await prepareDocumentPost(db, user, { collection: 'bills', docId: bill, workspaceId: ws, action, data: body });
    await commitPreparedDocumentPost(db, user, prep);
    const posted = await db.pool.query(`select coalesce(sum((l->>'amountCents')::bigint),0) s from public.transactions t, jsonb_array_elements(t.data->'lines') l where t.workspace_id=$1 and l->>'accountId'=$2 and coalesce(t.data->>'status','') not in ('void','draft')`, [ws, id('sup')]);
    console.log(`${label.padEnd(44)} ACCEPTED (Supplies posted now ${posted.rows[0].s})`);
  } catch (e) {
    const err = e as { status?: number; body?: Record<string, unknown>; message: string; warnings?: Array<{ message: string }> };
    console.log(`${label.padEnd(44)} REFUSED ${err.status ?? ''} ${String(err.body?.error || err.warnings?.[0]?.message || err.message).slice(0, 230)}`);
  }
};
await tryIt('create bill 800.00 (budget 1,000.00)', 'create', data);
await tryIt('update: same bill, only the tags change', 'update', { tags: ['office'] });
await tryIt('update: same bill, amount unchanged, note', 'update', { metadata: { note: 'checked' } });
await tryIt('update: amount 800.00 -> 900.00 (still < 1,000)', 'update', { amountCents: 90_000 });
await tryIt('control: update amount 900.00 -> 700.00', 'update', { amountCents: 70_000 });
const bill2 = id('bill2');
try { const prep = await prepareDocumentPost(db, user, { collection: 'bills', docId: bill2, workspaceId: ws, action: 'create', data: { ...data, number: 'B-2', amountCents: 40_000 } }); await commitPreparedDocumentPost(db, user, prep); console.log('control: second bill 400.00 (700+400 > 1,000)  ACCEPTED'); }
catch (e) { const err = e as { status?: number; body?: Record<string, unknown>; message: string }; console.log(`control: second bill 400.00 (700+400 > 1,000)  REFUSED ${err.status ?? ''} ${String(err.body?.error || err.message).slice(0, 200)}`); }
for (const t of ['transactions', 'bills', 'vendors', 'budgets', 'chartAccounts', 'auditLogs', 'idempotencyKeys', 'workspaces', 'paymentAllocations'])
  await db.pool.query(`delete from public."${t}" where workspace_id = $1`, [ws]).catch(() => {});
process.exit(0);
