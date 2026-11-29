// P-06-7: with the two-person rule on, an accountant's own over-limit invoice is stored "awaiting" (serverApproval,
// invoiceApprovalGuard.ts) and approving it themselves is refused (TWO_PERSON_REFUSAL). The Email button
// (POST /api/v1/workspaces/:id/invoices/:invoiceId/email -> emailInvoice, documentEmailService.ts:99-111/150-153)
// lets any owner/accountant send a held invoice and writes approval: approved, decidedBy = the sender. No mayApprove.
// Run: env NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic npx tsx audit/production-review/probes/p06-email-two-person.ts
import crypto from 'crypto';
import { Firestore } from '../../../src/server/db/pgFirestore';
import { serverApproval } from '../../../src/server/services/invoiceApprovalGuard';
import { emailInvoice } from '../../../src/server/services/documentEmailService';
import { setMailTransportForTests } from '../../../src/server/services/mailer';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:55439/lf_review';
const db = new Firestore({ connectionString: process.env.DATABASE_URL, max: 4 });
const tag = crypto.randomBytes(3).toString('hex'), ws = `ws_p067_${tag}`, owner = `u_o_${tag}`, acct = `u_a_${tag}`, inv = `${ws}_inv1`;
const workspace = { uid: owner, name: 'P067', currency: 'USD', timezone: 'UTC', plan: 'business', members: [owner, acct], roles: { [owner]: 'owner', [acct]: 'accountant' },
  twoPersonRule: true, invoiceApproval: { enabled: true, thresholdCents: 100_000 } };
await db.collection('workspaces').doc(ws).set(workspace);
await db.collection('customers').doc(`${ws}_c1`).set({ workspaceId: ws, name: 'Big Customer', email: `p067-${tag}@example.com` });
const now = new Date().toISOString();
const draft = { workspaceId: ws, uid: acct, number: 'INV-1', customerId: `${ws}_c1`, customerName: 'Big Customer', date: '2026-11-20', dueDate: '2026-12-20', currency: 'USD', amountCents: 500_000, status: 'pending', items: [{ description: 'Work', quantity: 1, amountCents: 500_000 }] };
const stamp = serverApproval(undefined, draft, workspace, acct, now);
console.log('accountant issues a 5,000.00 invoice (limit 1,000.00) -> approval stored:', JSON.stringify(stamp.approval));
await db.collection('invoices').doc(inv).set({ ...draft, ...stamp, createdAt: now });
try { serverApproval({ ...draft, ...stamp }, { approval: { ...stamp.approval, state: 'approved', decidedAt: now } }, workspace, acct, now); console.log('accountant approves own invoice: ACCEPTED'); }
catch (e) { console.log('accountant approves own invoice via save: REFUSED ->', (e as Error).message); }
const sent: string[] = [];
setMailTransportForTests(async m => { sent.push(`${m.to} "${m.subject}" attachments=${(m.attachments || []).length}`); return { provider: 'test', messageId: 'm1' } as never; });
try {
  const r = await emailInvoice(db, { workspaceId: ws, uid: acct, invoiceId: inv, template: 'invoice', baseUrl: 'https://app.example' });
  console.log('accountant clicks Email: SENT to', r.to);
} catch (e) { console.log('accountant clicks Email: REFUSED ->', (e as Error).message); }
console.log('mail transport saw:', sent);
const after = (await db.collection('invoices').doc(inv).get()).data()!;
console.log('invoice after: status', after.status, '| approval', JSON.stringify({ state: after.approval?.state, decidedBy: after.approval?.decidedBy === acct ? 'the accountant (preparer)' : after.approval?.decidedBy, requestedBy: after.approval?.requestedBy === acct ? 'the accountant' : after.approval?.requestedBy }));
for (const t of ['invoices', 'customers', 'emailEvents', 'notifications', 'auditLogs', 'documents', 'workspaces']) await db.pool.query(`delete from public."${t}" where workspace_id = $1`, [ws]).catch(() => {});
await db.pool.end?.();
