// P-06-1: an approval delegation outlives the delegator's role. approvesInPlace() matches only `to` and `until`;
// workspace.removemember / workspace.updaterole never touch approvalDelegates (max 92 days).
// Real guards: serverBillApproval (billApprovalGuard.ts) and serverApproval (invoiceApprovalGuard.ts).
import { serverBillApproval } from '../../../src/server/services/billApprovalGuard';
import { serverApproval } from '../../../src/server/services/invoiceApprovalGuard';
const now = '2026-11-23T15:00:00.000Z';
const delegation = { from: 'acct_A', to: 'book_B', until: '2027-01-31' };
const base = { currency: 'USD', timezone: 'UTC', invoiceApproval: { enabled: true, thresholdCents: 100000, billThresholdCents: 100000 }, approvalDelegates: [delegation] };
const before = { ...base, uid: 'owner_O', members: ['owner_O', 'acct_A', 'book_B', 'book_C'], roles: { owner_O: 'owner', acct_A: 'accountant', book_B: 'bookkeeper', book_C: 'bookkeeper' } };
const afterRemoval = { ...base, uid: 'owner_O', members: ['owner_O', 'book_B', 'book_C'], roles: { owner_O: 'owner', book_B: 'bookkeeper', book_C: 'bookkeeper' } };
const afterDemotion = { ...before, roles: { ...before.roles, acct_A: 'viewer' } };
const heldBill = { workspaceId: 'w', status: 'pending', currency: 'USD', exchangeRate: 1, amountCents: 500000, uid: 'book_C', metadata: { approval: { state: 'awaiting', thresholdCents: 100000, requestedBy: 'book_C', requestedAt: now } } };
const decide = (label: string, ws: object, who: string) => {
  try { const r = serverBillApproval(heldBill, { status: 'approved' }, ws, who, now) as { metadata?: { approval?: { state: string; decidedBy: string } } }; console.log(`${label}: bill 5,000.00 (limit 1,000.00) -> ${r.metadata?.approval?.state} by ${r.metadata?.approval?.decidedBy}`); }
  catch (e) { console.log(`${label}: refused: ${(e as Error).message}`); }
};
decide('control: bookkeeper C (no delegation) approves', afterRemoval, 'book_C');
decide('delegate B, accountant A still in the workspace', before, 'book_B');
decide('delegate B, A REMOVED from the workspace', afterRemoval, 'book_B');
decide('delegate B, A DEMOTED to viewer', afterDemotion, 'book_B');
const awaitingInvoice = { workspaceId: 'w', status: 'awaiting_approval', amountCents: 500000, uid: 'book_C', approval: { state: 'awaiting', thresholdCents: 100000, requestedBy: 'book_C', requestedAt: now } };
try { const r = serverApproval(awaitingInvoice, { approval: { state: 'approved', thresholdCents: 100000 } }, afterRemoval, 'book_B', now); console.log(`invoice 5,000.00, A removed: delegate B -> ${r.approval?.state} by ${(r.approval as { decidedBy?: string })?.decidedBy}`); }
catch (e) { console.log(`invoice, A removed: refused: ${(e as Error).message}`); }
