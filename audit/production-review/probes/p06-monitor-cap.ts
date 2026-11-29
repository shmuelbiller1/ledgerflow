// P-06-8: the daily book-alert job (bookAlertService.ts:130-132) reads at most 20,000 transactions, unordered, and
// computes "cash on hand" from them. The weekly ledger-health job (ledgerHealthService.ts:6,32-45) does the same for the
// reconciliation-drift check. In books with more entries the figures come from an arbitrary subset.
// Seeds 20,050 posted entries of +1.00 cash each (true cash 20,050.00), threshold 20,025.00. Live lf_review.
// Run: env NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx audit/production-review/probes/p06-monitor-cap.ts
import crypto from 'crypto';
import { Firestore } from '../../../src/server/db/pgFirestore';
import { checkBookAlerts } from '../../../src/server/services/bookAlertService';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:55439/lf_review';
const db = new Firestore({ connectionString: process.env.DATABASE_URL, max: 4 });
const tag = crypto.randomBytes(3).toString('hex'), ws = `ws_p068_${tag}`, owner = `u_${tag}`;
await db.collection('workspaces').doc(ws).set({ uid: owner, name: 'P068', currency: 'USD', timezone: 'UTC', plan: 'business', members: [owner], roles: { [owner]: 'owner' },
  alerts: { cashLowCents: 2_002_500, closeReminderDay: null, budgetAlerts: false } });
await db.collection('chartAccounts').doc(`${ws}_cash`).set({ workspaceId: ws, code: '1000', name: 'Checking', type: 'asset', category: 'Cash', currency: 'USD', isBank: true });
await db.collection('chartAccounts').doc(`${ws}_rev`).set({ workspaceId: ws, code: '4000', name: 'Sales', type: 'income', category: 'Income', currency: 'USD' });
const N = 20_050;
await db.pool.query(`insert into public.transactions (id, data)
  select $1 || '_t' || g, jsonb_build_object('workspaceId', $1::text, 'uid', $2::text, 'date', '2026-10-01', 'status', 'posted', 'currency', 'USD', 'description', 'sale ' || g,
    'totalAmountCents', 100, 'lines', jsonb_build_array(jsonb_build_object('accountId', $1 || '_cash', 'amountCents', 100), jsonb_build_object('accountId', $1 || '_rev', 'amountCents', -100)))
  from generate_series(1, ${N}) g`, [ws, owner]);
const truth = await db.pool.query(`select count(*)::int n, sum((l->>'amountCents')::bigint)::bigint s from public.transactions t, jsonb_array_elements(t.data->'lines') l where t.workspace_id=$1 and l->>'accountId'=$2`, [ws, `${ws}_cash`]);
console.log(`seeded: ${truth.rows[0].n} entries, true cash balance ${truth.rows[0].s} cents; alert threshold 2002500 cents (cash is ABOVE it)`);
const told = await checkBookAlerts(db, ws, new Date('2026-11-20T12:00:00Z'));
const notes = await db.pool.query(`select data->>'title' t, data->>'message' m from public.notifications where workspace_id=$1`, [ws]);
console.log('checkBookAlerts notified:', told, notes.rows.map(r => `${r.t} | ${r.m}`));
for (const t of ['transactions', 'chartAccounts', 'notifications', 'auditLogs', 'workspaces']) await db.pool.query(`delete from public."${t}" where workspace_id = $1`, [ws]).catch(() => {});
await db.pool.end?.();
