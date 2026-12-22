import { minorToMajor } from './currencyMinorUnits';
import { formatCurrency, parseAmountToCents } from './moneyFormat';
import { toBaseCents } from '../server/reports/partyReports';

export interface InvoiceApprovalSettings {
  enabled: boolean;
  thresholdCents: number;
  poEnabled?: boolean;
  poThresholdCents?: number;
  billThresholdCents?: number;
}

export interface PoApprovalSettings {
  enabled: boolean;
  thresholdCents: number;
}

export function normalizePoApproval(input: unknown): PoApprovalSettings {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<InvoiceApprovalSettings>;
  const cents = Number(raw.poThresholdCents);
  const thresholdCents = Number.isFinite(cents) && cents > 0 ? Math.round(cents) : 0;
  return { enabled: Boolean(raw.poEnabled) && thresholdCents > 0, thresholdCents };
}

export const APPROVER_ROLES = ['owner', 'accountant'] as const;
export type ApprovalRole = (typeof APPROVER_ROLES)[number];

export type ApprovalState = 'awaiting' | 'approved' | 'rejected';

export interface InvoiceApprovalRecord {
  state: ApprovalState;
  thresholdCents: number;
  requestedAt?: string;
  requestedBy?: string;
  decidedAt?: string;
  decidedBy?: string;
  note?: string;
}

export interface ApprovalDoc {
  amountCents?: number;
  exchangeRate?: number;
  status?: string;
  approval?: InvoiceApprovalRecord | null;
  metadata?: object | null;
}

export type ApprovalStatus = 'off' | 'not_needed' | ApprovalState;

const NOT_SENT = new Set(['draft', 'void', 'cancelled']);

export const MAX_APPROVAL_NOTE = 500;

export const approvalLimitUnits = (cents: number, currency?: string): string => (cents > 0 ? String(minorToMajor(Math.round(cents), currency)) : '');

export function parseApprovalLimit(text: unknown, currency?: string): number {
  const cleaned = String(text ?? '').replace(/[^0-9.,-]/g, '').replace(/,/g, '');
  const units = Number.parseFloat(cleaned);
  return Number.isFinite(units) && units > 0 ? parseAmountToCents(String(units), { currency }) : 0;
}

export function normalizeInvoiceApproval(input: unknown): InvoiceApprovalSettings {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<InvoiceApprovalSettings>;
  const cents = Number(raw.thresholdCents);
  const thresholdCents = Number.isFinite(cents) && cents > 0 ? Math.round(cents) : 0;
  const po = normalizePoApproval(raw);
  return {
    enabled: Boolean(raw.enabled) && thresholdCents > 0,
    thresholdCents,
    ...(po.enabled || po.thresholdCents > 0 ? { poEnabled: po.enabled, poThresholdCents: po.thresholdCents } : {}),
    ...(Number(raw.billThresholdCents) > 0 ? { billThresholdCents: Math.round(Number(raw.billThresholdCents)) } : {}),
  };
}

export const isApproverRole = (role: string | null | undefined): boolean =>
  (APPROVER_ROLES as readonly string[]).includes(String(role));

export function invoiceTotalInWorkspaceCurrency(doc: ApprovalDoc, baseCurrency: string): number {
  return toBaseCents(doc.amountCents || 0, doc.exchangeRate, (doc as ApprovalDoc & { currency?: string }).currency, baseCurrency);
}

export function needsApproval(doc: ApprovalDoc, settings: unknown, baseCurrency: string): boolean {
  const { enabled, thresholdCents } = normalizeInvoiceApproval(settings);
  if (!enabled || NOT_SENT.has(String(doc.status))) return false;
  return invoiceTotalInWorkspaceCurrency(doc, baseCurrency) > thresholdCents;
}

export function hasAlreadyGoneOut(doc: ApprovalDoc): boolean {
  const meta = (doc.metadata || {}) as { lastSentAt?: unknown; sendCount?: unknown };
  return String(doc.status) === 'sent' || Boolean(meta.lastSentAt) || (Number(meta.sendCount) || 0) > 0;
}

export function approvalStatus(doc: ApprovalDoc, settings: unknown, baseCurrency: string): ApprovalStatus {
  if (!normalizeInvoiceApproval(settings).enabled) return 'off';
  if (!needsApproval(doc, settings, baseCurrency)) return 'not_needed';
  if (!doc.approval && hasAlreadyGoneOut(doc)) return 'not_needed';
  return doc.approval?.state ?? 'awaiting';
}

export const isIssuedForApproval = (status: string | null | undefined): boolean => !NOT_SENT.has(String(status));

export function holdsSending(doc: ApprovalDoc, settings: unknown, baseCurrency: string): boolean {
  const status = approvalStatus(doc, settings, baseCurrency);
  return status === 'awaiting' || status === 'rejected';
}

export interface ApprovalActor {
  role: string | null | undefined;
  uid?: string | null;
  now?: string;
  twoPerson?: boolean;
}

const stampTime = (now?: string): string => now || new Date().toISOString();

export function approvalForSave(doc: ApprovalDoc, settings: unknown, actor: ApprovalActor, baseCurrency: string): InvoiceApprovalRecord | null {
  if (!needsApproval(doc, settings, baseCurrency)) return null;
  const { thresholdCents } = normalizeInvoiceApproval(settings);
  if (isApproverRole(actor.role) && !actor.twoPerson) {
    return { state: 'approved', thresholdCents, decidedAt: stampTime(actor.now), ...(actor.uid ? { decidedBy: actor.uid } : {}) };
  }
  const previous = doc.approval;
  return {
    state: 'awaiting',
    thresholdCents,
    requestedAt: stampTime(actor.now),
    ...(actor.uid ? { requestedBy: actor.uid } : {}),
    ...(previous?.state === 'rejected' && previous.note ? { note: previous.note } : {}),
  };
}

export function approvalDecision(
  settings: unknown,
  decision: 'approved' | 'rejected',
  actor: { uid?: string | null; now?: string; note?: string },
): InvoiceApprovalRecord {
  const { thresholdCents } = normalizeInvoiceApproval(settings);
  const note = String(actor.note || '').trim().slice(0, MAX_APPROVAL_NOTE);
  return {
    state: decision,
    thresholdCents,
    decidedAt: stampTime(actor.now),
    ...(actor.uid ? { decidedBy: actor.uid } : {}),
    ...(decision === 'rejected' && note ? { note } : {}),
  };
}

export function approvalChip(status: ApprovalStatus): string {
  switch (status) {
    case 'awaiting': return 'Waiting for approval';
    case 'approved': return 'Approved';
    case 'rejected': return 'Sent back';
    default: return '';
  }
}

export function approvalDetail(
  status: ApprovalStatus,
  settings: unknown,
  record?: InvoiceApprovalRecord | null,
  currency?: string,
): string {
  const { thresholdCents } = normalizeInvoiceApproval(settings);
  const limit = formatCurrency(thresholdCents, currency);
  const when = (iso?: string) => (iso ? iso.slice(0, 10) : '');
  const on = record?.decidedAt ? ` on ${when(record.decidedAt)}` : '';
  switch (status) {
    case 'awaiting':
      return record?.note
        ? `Waiting for an owner or an accountant to approve it (the limit is ${limit}). It was sent back once already: ${record.note}`
        : `Waiting for an owner or an accountant to approve it: the invoice is over the ${limit} limit, so it is not emailed yet.`;
    case 'approved':
      return `Approved${record?.decidedBy ? ` by ${record.decidedBy}` : ''}${on}. It goes out as usual, and editing it does not take the approval back — the amount and the state did not change.`;
    case 'rejected':
      return `Sent back${on}${record?.note ? `: ${record.note}` : ''}. It is not emailed and its reminders wait too; saving a fixed invoice asks for approval again.`;
    default:
      return '';
  }
}
