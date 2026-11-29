// P-06-4: contact merge re-points payments.contactId but not payments.customerId (nor paymentAllocations.partyId).
// applyUnappliedPayment matches on payment.customerId, so the merged-away customer's unapplied deposit can no
// longer be applied to any invoice: they now all belong to the kept customer, and the old customer no longer exists.
// Run: env NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx audit/production-review/probes/p06-merge-strands-deposit.ts
import crypto from 'crypto';
import { Firestore } from '../../../src/server/db/pgFirestore';
import { createPaymentAtomic, applyUnappliedPayment } from '../../../src/server/services/paymentService';
import { mergeContacts } from '../../../src/server/services/contactMergeService';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:55439/lf_review';
const db = new Firestore({ connectionString: process.env.DATABASE_URL, max: 4 });
const tag = crypto.randomBytes(3).toString('hex'), ws = `ws_p064_${tag}`, owner = `u_${tag}`, id = (k: string) => `${ws}_${k}`;
await db.collection('workspaces').doc(ws).set({ uid: owner, name: 'P064', currency: 'USD', timezone: 'UTC', plan: 'business', members: [owner], roles: { [owner]: 'owner' },
  defaultAccountMappings: { ar: id('ar'), cash: id('cash'), revenue: id('rev') } });
for (const [k, code, name, type, category] of [['cash', '1000', 'Checking', 'asset', 'Cash'], ['ar', '1100', 'Accounts Receivable', 'asset', 'Receivables'],
  ['dep', '2150', 'Customer Deposits', 'liability', 'Current Liabilities'], ['rev', '4000', 'Sales', 'income', 'Income']] as const)
  await db.collection('chartAccounts').doc(id(k)).set({ id: id(k), workspaceId: ws, code, name, type, category, ...(k === 'dep' ? { role: 'customer_deposits', subtype: 'customer_deposits' } : {}) });
await db.collection('customers').doc(id('acme')).set({ workspaceId: ws, name: 'Acme Ltd', email: 'ap@acme.test' });
await db.collection('customers').doc(id('acme2')).set({ workspaceId: ws, name: 'Acme Ltd.', email: 'ap@acme.test' });
const step = async (label: string, fn: () => Promise<unknown>) => {
  try { const r = await fn(); console.log(`${label.padEnd(52)} OK  ${JSON.stringify(r).slice(0, 160)}`); return r; }
  catch (e) { console.log(`${label.padEnd(52)} REFUSED ${(e as { status?: number }).status ?? ''} ${(e as Error).message.slice(0, 160)}`); return null; }
};
// 1) the duplicate "Acme Ltd." pays a 500.00 deposit with no invoice yet
const pay = await step('deposit 500.00 from duplicate "Acme Ltd."', () => createPaymentAtomic(db, { workspaceId: ws, uid: owner, paymentDate: '2026-11-05', amountCents: 50_000,
  paymentMethod: 'bank_transfer', customerId: id('acme2'), entityName: 'Acme Ltd.', cashAccountId: id('cash'), allocations: [] } as never)) as { paymentId?: string } | null;
const paymentId = pay?.paymentId as string;
// 2) merge the duplicate into "Acme Ltd"
await step('merge "Acme Ltd." into "Acme Ltd"', () => mergeContacts(db, { workspaceId: ws, uid: owner, side: 'customer', keepId: id('acme'), mergeId: id('acme2') }));
const p = (await db.collection('payments').doc(paymentId).get()).data()!;
console.log(`payment after merge: contactId=${String(p.contactId).replace(`${ws}_`, '')} customerId=${String(p.customerId).replace(`${ws}_`, '')} unappliedCents=${p.unappliedCents}`);
const dupExists = (await db.collection('customers').doc(id('acme2')).get()).exists;
console.log('duplicate customer still exists:', dupExists);
const alloc = await db.pool.query(`select data->>'partyId' p from public."paymentAllocations" where workspace_id=$1`, [ws]).catch(() => ({ rows: [] as Array<{ p: string }> }));
console.log('paymentAllocations partyIds:', JSON.stringify(alloc.rows.map(r => String(r.p).replace(`${ws}_`, ''))));
// 3) an invoice to the kept customer; apply the deposit to it
await db.collection('invoices').doc(id('inv1')).set({ workspaceId: ws, number: 'INV-1', customerId: id('acme'), customerName: 'Acme Ltd', date: '2026-11-10', dueDate: '2026-12-10',
  status: 'sent', currency: 'USD', exchangeRate: 1, amountCents: 50_000, totalCents: 50_000, amountPaidCents: 0, items: [{ description: 'Work', quantity: 1, unitPriceCents: 50_000, amountCents: 50_000 }] });
await step('apply the deposit to INV-1 (Acme Ltd)', () => applyUnappliedPayment(db, { workspaceId: ws, uid: owner, paymentId, date: '2026-11-12',
  allocations: [{ documentId: id('inv1'), documentType: 'invoice', amountCents: 50_000 }] }));
for (const t of ['transactions', 'payments', 'paymentAllocations', 'allocationOperations', 'invoices', 'customers', 'chartAccounts', 'auditLogs', 'idempotencyKeys', 'workspaces'])
  await db.pool.query(`delete from public."${t}" where workspace_id = $1`, [ws]).catch(() => {});
process.exit(0);
