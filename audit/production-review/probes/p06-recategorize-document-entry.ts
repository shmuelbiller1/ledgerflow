// P-06-3: journal.recategorize (POST /api/v1/transactions/recategorize) moves every non-bank line of an entry.
// The client rules engine refuses document-linked, locked, split, taxed and cross-currency entries (rulesEngine.ts:116-131);
// the server (recategorizeService.ts) checks only void/certified, the closed period and the bank line.
// journal.update / delete / reverse refuse a document's own posting with documentEntryRefusal; recategorize does not.
// Run: env NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx audit/production-review/probes/p06-recategorize-document-entry.ts
import crypto from 'crypto';
import { Firestore } from '../../../src/server/db/pgFirestore';
import { recategorize } from '../../../src/server/services/recategorizeService';
import { documentEntryRefusal } from '../../../src/server/services/ledgerEditGuards';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:55439/lf_review';
const db = new Firestore({ connectionString: process.env.DATABASE_URL, max: 4 });
const tag = crypto.randomBytes(3).toString('hex'), ws = `ws_p063_${tag}`, owner = `u_${tag}`, book = `b_${tag}`, id = (k: string) => `${ws}_${k}`;
await db.collection('workspaces').doc(ws).set({ uid: owner, name: 'P063', currency: 'USD', timezone: 'UTC', plan: 'business', members: [owner, book], roles: { [owner]: 'owner', [book]: 'bookkeeper' } });
for (const [k, code, name, type, category, currency] of [
  ['cash', '1000', 'Checking', 'asset', 'Cash', 'USD'], ['ar', '1100', 'Accounts Receivable', 'asset', 'Receivables', 'USD'],
  ['vat', '1300', 'VAT recoverable', 'asset', 'Tax', 'USD'], ['rev', '4000', 'Sales', 'income', 'Income', 'USD'],
  ['exp', '6000', 'Supplies', 'expense', 'Expense', 'USD'], ['eur', '6100', 'Paris office (EUR)', 'expense', 'Expense', 'EUR'],
] as const) await db.collection('chartAccounts').doc(id(k)).set({ id: id(k), workspaceId: ws, code, name, type, category, currency });
const now = new Date().toISOString();
// 0) the invoice's own accrual: AR +300.00 / Sales -300.00 (invoice INV-1, now paid in full)
await db.collection('transactions').doc(id('acc')).set({ workspaceId: ws, uid: owner, date: '2026-11-01', status: 'posted', description: 'INV-1', updatedAt: now,
  metadata: { invoiceId: id('inv1'), type: 'invoice-accrual' }, lines: [{ accountId: id('ar'), amountCents: 30_000 }, { accountId: id('rev'), amountCents: -30_000 }] });
// 1) the payment posting of an invoice: bank +300.00 / AR -300.00
const pay = id('pay'); const payEntry = { workspaceId: ws, uid: owner, date: '2026-11-10', status: 'posted', description: 'Payment INV-1', updatedAt: now,
  metadata: { invoiceId: id('inv1'), type: 'invoice-payment' },
  lines: [{ accountId: id('cash'), amountCents: 30_000 }, { accountId: id('ar'), amountCents: -30_000 }] };
await db.collection('transactions').doc(pay).set(payEntry);
// 2) a taxed purchase: bank -110.00 / supplies +100.00 / VAT recoverable +10.00
const buy = id('buy');
await db.collection('transactions').doc(buy).set({ workspaceId: ws, uid: owner, date: '2026-11-11', status: 'posted', description: 'Paper', updatedAt: now,
  lines: [{ accountId: id('cash'), amountCents: -11_000 }, { accountId: id('exp'), amountCents: 10_000 }, { accountId: id('vat'), amountCents: 1_000, taxAmountCents: 1_000 }] });
console.log('journal.update guard on the payment entry:', documentEntryRefusal(payEntry as never, false));
const show = async (tid: string) => {
  const t = (await db.collection('transactions').doc(tid).get()).data()!;
  return (t.lines as Array<{ accountId: string; amountCents: number }>).map(l => `${l.accountId.replace(`${ws}_`, '')} ${l.amountCents}`).join(', ');
};
for (const [label, change] of [
  ['invoice payment: AR line -> Sales', { id: pay, bankAccountId: id('cash'), toAccountId: id('rev') }],
  ['taxed purchase -> EUR account', { id: buy, bankAccountId: id('cash'), toAccountId: id('eur') }],
] as const) {
  try {
    const r = await recategorize(db, { workspaceId: ws, uid: book, changes: [change] });
    console.log(`${label.padEnd(36)} ACCEPTED (${JSON.stringify(r)}) -> lines: ${await show(change.id)}`);
  } catch (e) { console.log(`${label.padEnd(36)} REFUSED -> ${(e as Error).message}`); }
}
const ar = await db.pool.query(`select coalesce(sum((l->>'amountCents')::bigint),0) s from public.transactions t, jsonb_array_elements(t.data->'lines') l where t.workspace_id=$1 and l->>'accountId'=$2`, [ws, id('ar')]);
const rev = await db.pool.query(`select coalesce(sum((l->>'amountCents')::bigint),0) s from public.transactions t, jsonb_array_elements(t.data->'lines') l where t.workspace_id=$1 and l->>'accountId'=$2`, [ws, id('rev')]);
console.log('after: AR ledger balance', ar.rows[0].s, '(INV-1 is paid, so 0 expected) | Sales', rev.rows[0].s, '(-30000 expected)');
for (const t of ['transactions', 'chartAccounts', 'auditLogs', 'workspaces']) await db.pool.query(`delete from public."${t}" where workspace_id = $1`, [ws]).catch(() => {});
await db.pool.end?.();
process.exit(0);
