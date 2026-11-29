// P-04-5: every protection in assertDocumentMutationAllowed and the A8-007 existing-date lock check is keyed
// to action === 'update' / action !== 'create'. A 'create' that names the id of an existing document merges
// into it ({...existing, ...data}) and skips them. Same fixture as src/tests/agent8-2026-11-16-p0-audit.test.ts.
import crypto from 'crypto';
import { Firestore } from '../../../src/server/db/pgFirestore';
import { commitPreparedDocumentPost, prepareDocumentPost } from '../../../src/server/services/documentPostService';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:55439/lf_review';
const db = new Firestore({ connectionString: process.env.DATABASE_URL, max: 4 });
const tag = crypto.randomBytes(3).toString('hex'), ws = `ws_p045_${tag}`, owner = `u_${tag}`, id = (k: string) => `${ws}_${k}`;
const user = { uid: owner, email: 'o@test.local' };
await db.collection('workspaces').doc(ws).set({ uid: owner, name: 'P045', currency: 'USD', timezone: 'UTC', plan: 'business', members: [owner], roles: { [owner]: 'owner' },
  defaultAccountMappings: { ar: id('ar'), ap: id('ap'), cash: id('cash'), revenue: id('rev'), expense: id('exp') } });
for (const [k, code, name, type, category] of [['cash','1000','Checking','asset','Cash'],['ar','1100','Accounts Receivable','asset','Receivables'],['ap','2000','Accounts Payable','liability','Payables'],['taxpay','2200','Sales Tax Payable','liability','Taxes'],['rev','4000','Sales','revenue','Revenue'],['exp','5000','Expense','expense','Operating']])
  await db.collection('chartAccounts').doc(id(k)).set({ id: id(k), workspaceId: ws, code, name, type, category });
const tryIt = async (label: string, action: 'create' | 'update', collection: 'invoices' | 'creditNotes', docId: string, data: Record<string, unknown>) => {
  try {
    const prep = await prepareDocumentPost(db, user, { collection, docId, workspaceId: ws, action, data });
    await commitPreparedDocumentPost(db, user, prep);
    const saved = (await db.collection(collection).doc(docId).get()).data()!;
    console.log(`${label.padEnd(44)} ACCEPTED → status=${saved.status} amountCents=${saved.amountCents} amountPaidCents=${saved.amountPaidCents ?? '-'} remainingCents=${saved.remainingCents ?? '-'} settledByRecordsCents=${saved.settledByRecordsCents ?? '-'}`);
  } catch (e) { console.log(`${label.padEnd(44)} REFUSED  → ${(e as { status?: number }).status} ${String((e as { body?: { error?: string } }).body?.error || (e as Error).message).slice(0, 110)}`); }
};
// 1) a settled invoice (payments recorded against it)
const inv = id('inv_settled');
const settledInvoice = { workspaceId: ws, number: 'INV-1', customerId: 'c1', customerName: 'Acme', date: '2026-06-10', status: 'paid', currency: 'USD', exchangeRate: 1, amountCents: 30_000, amountPaidCents: 30_000, settledByRecordsCents: 30_000 };
await db.collection('invoices').doc(inv).set(settledInvoice);
await tryIt('invoice settled: update → draft, paid 0', 'update', 'invoices', inv, { status: 'draft', amountPaidCents: 0 });
await tryIt('invoice settled: update amount 100', 'update', 'invoices', inv, { amountCents: 100 });
await tryIt('invoice settled: CREATE same id amount 100', 'create', 'invoices', inv, { ...settledInvoice, amountCents: 100, workspaceId: undefined });
// 2) an applied credit note (fully used)
const cn = id('cn_applied');
const appliedCredit = { workspaceId: ws, number: 'CN-1', customerId: 'c1', customerName: 'Acme', date: '2026-06-10', status: 'applied', currency: 'USD', exchangeRate: 1, amountCents: 10_000, remainingCents: 0, appliedTo: [{ invoiceId: 'x', amountCents: 10_000 }] };
await db.collection('creditNotes').doc(cn).set(appliedCredit);
await tryIt('credit applied: update amount 25000', 'update', 'creditNotes', cn, { amountCents: 25_000 });
await tryIt('credit applied: CREATE same id amount 25000', 'create', 'creditNotes', cn, { ...appliedCredit, amountCents: 25_000, remainingCents: 25_000, workspaceId: undefined });
// 3) an invoice posted in June, then June hard-closed (lockDate 2026-06-30): move it to July
const locked = id('inv_locked');
const june = { number: 'INV-2', customerId: 'c1', customerName: 'Acme', date: '2026-06-15', status: 'sent', currency: 'USD', exchangeRate: 1, amountCents: 50_000 };
await tryIt('locked: first post in June (open)', 'create', 'invoices', locked, june);
await db.collection('workspaces').doc(ws).update({ lockDate: '2026-06-30' });
await tryIt('locked: update date → 2026-07-02', 'update', 'invoices', locked, { date: '2026-07-02' });
await tryIt('locked: CREATE same id date 2026-07-02', 'create', 'invoices', locked, { ...june, date: '2026-07-02' });
const posted = (await db.pool.query(`select data->>'date' d, data->'metadata'->>'isReversal' r, data->>'totalAmountCents' t from public.transactions where workspace_id = $1 and data->'metadata'->>'invoiceId' = $2 order by created_at`, [ws, locked])).rows;
console.log('  entries for the locked invoice:', JSON.stringify(posted));
for (const t of ['transactions', 'invoices', 'creditNotes', 'chartAccounts', 'auditLogs', 'idempotencyKeys', 'workspaces'])
  await db.pool.query(`delete from public."${t}" where workspace_id = $1 or id = $1`, [ws]).catch(() => undefined);
await db.terminate();
