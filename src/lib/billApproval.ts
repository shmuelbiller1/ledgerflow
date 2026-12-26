import { toBaseCents } from '../server/reports/partyReports';
import { workspaceRole } from './periodLock';
import { approvesInPlace, workspaceToday } from './approvalDelegation';

/**
 * Bill approval (G-19, #893). A bill over the workspace's limit is held as 'pending' until an owner or
 * an accountant (or someone approving in their place) decides it. Owner decisions (docs/FOR_YOU.md):
 * - owners and accountants approve;
 * - the approver must be someone other than whoever entered the bill, unless the workspace has only
 *   one person who can approve; then they may approve their own bill and the record says so;
 * - the limit is set per workspace (Settings), starting at the old fixed $5,000;
 * - a bill in another currency is measured in the book's currency, at the bill's own rate.
 *
 * The limit is kept beside the invoice and purchase-order limits in `workspace.invoiceApproval`
 * (`billThresholdCents`), so the settings save needs no new field.
 */
export const DEFAULT_BILL_LIMIT_CENTS = 500000;

export interface BillApprovalRecord {
  state: 'awaiting' | 'approved' | 'rejected';
  thresholdCents: number;
  requestedBy?: string;
  requestedAt?: string;
  decidedBy?: string;
  decidedAt?: string;
  /** the only approver in the workspace approved a bill they entered themselves */
  selfApproved?: boolean;
}

/** Statuses that mean the bill was approved and is owed (or paid): reaching one is an approval. */
export const BILL_WAS_APPROVED: ReadonlySet<string> = new Set(['approved', 'unpaid', 'partially_paid', 'paid', 'overdue']);

export function billLimitCents(invoiceApproval: unknown): number {
  const raw = (invoiceApproval && typeof invoiceApproval === 'object' ? invoiceApproval : {}) as { billThresholdCents?: unknown };
  const cents = Number(raw.billThresholdCents);
  return Number.isFinite(cents) && cents > 0 ? Math.round(cents) : DEFAULT_BILL_LIMIT_CENTS;
}

/** An approved expense claim that goes up waits for a new approval, unless the owner turned that off (Settings; owner, 25 Dec). */
export const raisedClaimsWait = (invoiceApproval: unknown): boolean =>
  (invoiceApproval as { raisedClaimsWait?: unknown } | null | undefined)?.raisedClaimsWait !== false;

/** The amount above which this bill needs a decision: none is free for a claim that was approved before, unless the owner turned that off. */
export function billLimitFor(bill: { metadata?: unknown } | null | undefined, invoiceApproval: unknown): number {
  const claim = (bill?.metadata as { expenseClaim?: { state?: unknown } } | null | undefined)?.expenseClaim;
  return claim?.state === 'approved' && raisedClaimsWait(invoiceApproval) ? 0 : billLimitCents(invoiceApproval);
}

/**
 * P-3: a bill held for approval — saved as 'pending' and over the workspace's limit in book currency (the
 * same test the server applies in billApprovalGuard). Exactly at the limit is not held. Used by the screens
 * to show and filter held bills; it decides nothing: the server still refuses a payment against one.
 */
export function billHeldForApproval(bill: { status?: unknown; amountCents?: unknown; splits?: unknown; exchangeRate?: unknown; currency?: unknown; metadata?: unknown }, bookCurrency: string, invoiceApproval: unknown): boolean {
  return bill.status === 'pending' && billBookCents(bill, bookCurrency) > billLimitFor(bill, invoiceApproval);
}

/** The bill's total in the book's currency, at the rate the bill carries. */
export function billBookCents(bill: { amountCents?: unknown; splits?: unknown; exchangeRate?: unknown; currency?: unknown }, bookCurrency: string): number {
  const splits = Array.isArray(bill.splits) ? bill.splits as Array<{ amountCents?: unknown }> : [];
  const amount = bill.amountCents !== undefined && bill.amountCents !== null
    ? Number(bill.amountCents) || 0
    : splits.reduce((sum, line) => sum + (Number(line?.amountCents) || 0), 0);
  return toBaseCents(amount, typeof bill.exchangeRate === 'number' ? bill.exchangeRate : undefined, typeof bill.currency === 'string' ? bill.currency : null, bookCurrency);
}

/**
 * P-1/P-2: whether the screen offers this person the decision on a held bill — owners, accountants and
 * whoever approves in their place today (BG-07). "Today" is the workspace's day in its own time zone —
 * `workspaceToday`, the day the server checks a delegation against — not the browser's: someone in New York
 * approving for a business in Israel keeps or loses the right at the same moment the server does. Nobody
 * signed in (demo, guest) is left to the server, as the bill dialog does. The server decides for real
 * (billApprovalGuard); this only hides buttons.
 */
export function mayDecideHeldBills(workspace: { uid?: string; roles?: unknown; approvalDelegates?: unknown; timezone?: unknown } | null | undefined, uid: string | null | undefined, nowIso: string, guest = false): boolean {
  if (!uid || guest) return true;
  return ['owner', 'accountant'].includes(workspaceRole(workspace as Parameters<typeof workspaceRole>[0], uid))
    || Boolean(approvesInPlace(workspace, uid, workspaceToday(workspace, nowIso)));
}

export interface BillApprovalInboxRow {
  id: string;
  number: string;
  vendorName: string;
  amountCents: number;
  currency: string;
  requestedBy?: string;
  requestedAt?: string;
}

/**
 * P-2: the bills waiting for an approval decision — held (pending, over the limit) and not already decided
 * on the server's record (`metadata.approval.state` is 'awaiting', or missing on a bill held before the
 * server kept records) — oldest request first, the bill's own date standing in for a missing request time.
 */
export function billApprovalInbox(
  bills: ReadonlyArray<{ id: string; number?: string; vendorName?: string; status?: unknown; amountCents?: number; splits?: unknown; exchangeRate?: unknown; currency?: string; date?: string; createdAt?: string; metadata?: unknown }>,
  bookCurrency: string,
  invoiceApproval: unknown,
): BillApprovalInboxRow[] {
  const rows: Array<BillApprovalInboxRow & { since: string }> = [];
  for (const bill of bills || []) {
    if (!bill || !billHeldForApproval(bill, bookCurrency, invoiceApproval)) continue;
    const record = (bill.metadata as { approval?: BillApprovalRecord } | undefined)?.approval;
    if (record && record.state !== 'awaiting') continue;
    rows.push({
      id: bill.id,
      number: bill.number || '',
      vendorName: bill.vendorName || '',
      amountCents: Number(bill.amountCents) || 0,
      currency: bill.currency || bookCurrency,
      requestedBy: record?.requestedBy,
      requestedAt: record?.requestedAt,
      since: String(record?.requestedAt || bill.createdAt || bill.date || ''),
    });
  }
  rows.sort((a, b) => a.since.localeCompare(b.since) || a.number.localeCompare(b.number) || a.id.localeCompare(b.id));
  return rows.map(({ since: _since, ...row }) => row);
}
