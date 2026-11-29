// P-04-7: journal.batchupdate may replace an entry's `metadata` (BATCH_FIELDS), and the "belongs to a source
// document" guard reads the stored metadata. Clearing metadata detaches an invoice's accrual from the invoice;
// the invoice's next edit no longer finds (and reverses) it, so AR and revenue are counted twice.
import crypto from 'crypto';
import { Firestore } from '../../../src/server/db/pgFirestore';
import { commitPreparedDocumentPost, prepareDocumentPost } from '../../../src/server/services/documentPostService';
import { batchWrites } from '../../../src/server/services/ledgerBatchUpdate';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:55439/lf_review';
const db = new Firestore({ connectionString: process.env.DATABASE_URL, max: 4 });
const tag = crypto.randomBytes(3).toString('hex'), ws = `ws_p047_${tag}`, owner = `u_${tag}`, book = `b_${tag}`, id = (k: string) => `${ws}_${k}`;
await db.collection('workspaces').doc(ws).set({ uid: owner, name: 'P047', currency: 'USD', timezone: 'UTC', plan: 'business', members: [owner, book], roles: { [owner]: 'owner', [book]: 'bookkeeper' },
  defaultAccountMappings: { ar: id('ar'), ap: id('ap'), cash: id('cash'), revenue: id('rev'), expense: id('exp') } });
for (const [k, code, name, type, category] of [['cash','1000','Checking','asset','Cash'],['ar','1100','Accounts Receivable','asset','Receivables'],['ap','2000','Accounts Payable','liability','Payables'],['taxpay','2200','Sales Tax Payable','liability','Taxes'],['rev','4000','Sales','revenue','Revenue'],['exp','5000','Expense','expense','Operating']])
  await db.collection('chartAccounts').doc(id(k)).set({ id: id(k), workspaceId: ws, code, name, type, category });
const bookkeeper = { uid: book, email: 'b@test.local' };
const inv = id('inv1');
const invoice = { number: 'INV-1', customerId: 'c1', customerName: 'Acme', date: '2026-10-05', status: 'sent', currency: 'USD', exchangeRate: 1, amountCents: 100_000 };
await commitPreparedDocumentPost(db, bookkeeper, await prepareDocumentPost(db, bookkeeper, { collection: 'invoices', docId: inv, workspaceId: ws, action: 'create', data: invoice }));
const arBalance = async () => (await db.pool.query(`select coalesce(sum((l->>'amountCents')::bigint),0) s from public.transactions t, jsonb_array_elements(t.data->'lines') l where t.workspace_id=$1 and l->>'accountId'=$2 and coalesce(t.data->>'status','') not in ('void','draft')`, [ws, id('ar')])).rows[0].s;
const accrual = (await db.pool.query(`select id, data->'metadata' m from public.transactions where workspace_id=$1 and data->'metadata'->>'invoiceId'=$2`, [ws, inv])).rows[0];
console.log('1. invoice 1,000.00 posted; AR =', await arBalance(), '| accrual', accrual.id, 'metadata.type =', accrual.m.type);
try { await batchWrites(db, { workspaceId: ws, uid: book }, [{ id: accrual.id, data: { lines: [] } }]); } catch (e) { console.log('2. batch edit of its lines:      REFUSED →', (e as Error).message.slice(0, 90)); }
try { const r = await batchWrites(db, { workspaceId: ws, uid: book }, [{ id: accrual.id, data: { metadata: { note: 'tidy' } } }]); console.log('3. batch replace of its metadata: ACCEPTED →', JSON.stringify(r)); } catch (e) { console.log('3. batch replace of its metadata: REFUSED →', (e as Error).message.slice(0, 90)); }
try {
  await commitPreparedDocumentPost(db, bookkeeper, await prepareDocumentPost(db, bookkeeper, { collection: 'invoices', docId: inv, workspaceId: ws, action: 'update', data: { description: 'PO 778' , amountCents: 100_000 } }));
  console.log('4. ordinary edit of the invoice (same 1,000.00): ACCEPTED; AR now =', await arBalance());
} catch (e) { console.log('4. edit refused →', (e as Error).message.slice(0, 120)); }
const rows = (await db.pool.query(`select data->'metadata'->>'type' t, data->'metadata'->>'invoiceId' i, data->>'totalAmountCents' a, coalesce(data->'metadata'->>'isReversal','') r from public.transactions where workspace_id=$1 order by created_at`, [ws])).rows;
console.log('   entries:', JSON.stringify(rows));
for (const t of ['transactions', 'invoices', 'chartAccounts', 'auditLogs', 'idempotencyKeys', 'customers', 'workspaces'])
  await db.pool.query(`delete from public."${t}" where workspace_id = $1 or id = $1`, [ws]).catch(() => undefined);
await db.terminate();
