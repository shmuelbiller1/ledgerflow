/**
 * What an email about an invoice says, and whether this person may send it. Shared by the sending itself
 * (documentEmailService.ts) and by a draft that a person approves first (invoiceEmail.ts), so what is approved is what goes out.
 */
import { formatTzDate } from '../../../lib/calendarDate';
import { documentLanguage } from '../../../lib/documentLanguage';
import { calculateAmountDue } from '../../../lib/documentMath';
import { renderEmail, resolveTemplate, type EmailTemplates } from '../../../lib/emailTemplates';
import { dayNumber } from '../../../lib/fiscalCalendar';
import { approvalStatus, holdsSending, isApproverRole } from '../../../lib/invoiceApproval';
import { approvesInPlace, workspaceToday } from '../../../lib/approvalDelegation';
import { formatMoney as formatCurrency } from '../../../lib/moneyFormat';
import { workspaceRole } from '../../../lib/periodLock';
import { mayApprove, TWO_PERSON_REFUSAL, twoPersonOn } from '../../../lib/twoPersonRule';
import type { DocumentData } from '../../../server/db/firestore';
import { requestPayloadHash } from '../../../server/utils/idempotency';
import { documentCompany, labelBranding } from '../../../server/services/pdfService';
import type { Language } from '../../../locales/config';
import { askableCents, openDueDay } from '../domain/heldBack';

export class EmailSendError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'EmailSendError';
  }
}

/** Stands for the customer's own link in what a person reads and approves. */
export const APPROVED_LINK = '[link to the invoice]';
export const CHANGED_SINCE = 'The invoice, the customer or the words changed after you approved this email, so it was not sent. Write it again.';

/** Notes the program keeps on an invoice while it is sent, opened by the customer or signed off. They change nothing it says. */
const KEPT_NOTES = new Set(['metadata', 'updatedAt', 'paymentToken', 'originalIssuedAt', 'viewedAt', 'lastViewedAt', 'viewCount', 'approval', 'status']);

/**
 * The invoice as the person knew it when they approved. A field nobody listed above counts as a change: an email refused
 * in vain is told and written again, one with another invoice cannot be taken back.
 */
export function approvedInvoice(invoice: DocumentData): string {
  const status = String(invoice.status);
  const approval = invoice.approval as { state?: string } | null | undefined;
  return requestPayloadHash({
    ...Object.fromEntries(Object.entries(invoice).filter(([field]) => !KEPT_NOTES.has(field))),
    // sending turns an issued invoice to `sent` and signs one off; sent back by a colleague is something else
    status: status === 'pending' || status === 'approved' ? 'sent' : status,
    sentBack: approval?.state === 'rejected' ? approval : null,
    heldBackDue: (invoice.metadata as { retainageDueDate?: unknown } | undefined)?.retainageDueDate ?? null,
  });
}

export const NOT_ISSUED = new Set(['draft', 'void', 'cancelled', 'rejected']);

/**
 * The book's currency, or '' when the workspace never set one. An email states an amount, so a
 * document that names no currency of its own must be shown in the book's; there is no dollar
 * default (#1081: a $ sign on a shekel book's invoice is a lie the customer acts on).
 */
export function bookCurrencyOf(workspace: DocumentData): string {
  return typeof workspace.currency === 'string' ? workspace.currency : '';
}

/**
 * The currency an emailed document's amounts are shown in: the document's own, else the book's. A mail
 * that states an amount cannot be sent without one — `formatCurrency('')` still prints a dollar sign,
 * which would be a lie on a book in any other money (AI #1 audit, #1287).
 */
export function emailCurrency(documentCurrency: unknown, workspace: DocumentData): string {
  const own = typeof documentCurrency === 'string' ? documentCurrency.trim().toUpperCase() : '';
  const code = /^[A-Z]{3}$/.test(own) ? own : bookCurrencyOf(workspace);
  if (!code) throw new EmailSendError(409, 'Set the workspace currency before this document is emailed: its amounts are kept in it');
  return code;
}

/** BE-04: over the approval limit, a person who cannot sign gets refused; a person who can signs by sending it. */
export function signatureForSending(workspace: DocumentData, invoice: DocumentData, uid: string, system?: boolean) {
  const settings = workspace.invoiceApproval;
  const baseCurrency = bookCurrencyOf(workspace);
  // the limit is in the book's money: without one, the comparison cannot be made here
  if (!baseCurrency) throw new EmailSendError(409, 'Set the workspace currency before this invoice is emailed (the approval limit is kept in it)');
  const held = holdsSending(invoice, settings, baseCurrency), now = new Date().toISOString();
  const approver = isApproverRole(workspaceRole(workspace, uid)) || Boolean(approvesInPlace(workspace, uid, workspaceToday(workspace, now)));
  // The job's earlier selection can be stale. A scheduled send is never an
  // approval, so the shared send boundary must still refuse a held invoice.
  if (held && system) throw new EmailSendError(409, 'This invoice must be approved before a scheduled email is sent');
  if (held && !system) {
    if (!approver) {
      throw new EmailSendError(409, approvalStatus(invoice, settings, baseCurrency) === 'rejected'
        ? 'An owner or an accountant sent this invoice back — fix what they wrote before it goes to the customer'
        : 'This invoice is over the approval limit: an owner or an accountant must approve it first (Settings → Emails & Reminders)');
    }
    // PR-044: emailing a held invoice must obey the same two-person rule as saving it. The preparer (or
    // the sole approver) cannot sign off by email; only someone allowed to approve may, and a delegate
    // approving in place counts the same way serverApproval treats it.
    const preparedBy = (invoice.approval as { requestedBy?: string } | undefined)?.requestedBy || (invoice.uid as string | undefined);
    if (twoPersonOn(workspace) && !mayApprove(true, uid, preparedBy)) throw new EmailSendError(409, TWO_PERSON_REFUSAL);
  }
  return { settings, held, approver };
}

export const todayOf = (workspace: DocumentData) => formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');

/** What the email is about. A reminder asks for what is due by now; what the customer holds back until the work is done waits for its own day. */
export function invoiceEmailFacts(workspace: DocumentData, invoice: DocumentData, chasing: boolean) {
  const today = todayOf(workspace);
  const due = typeof invoice.dueDate === 'string' ? openDueDay(invoice) : '';
  return {
    today, due, currency: emailCurrency(invoice.currency, workspace),
    outstandingCents: (chasing && askableCents(invoice, today)) || calculateAmountDue(invoice as never),
    daysOverdue: due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? Math.max(0, dayNumber(today) - dayNumber(due)) : 0,
  };
}

export interface InvoiceEmailTextInput {
  workspace: DocumentData; invoice: DocumentData; invoiceId: string; customer: DocumentData | undefined;
  template: 'invoice' | 'reminder'; subject?: string; body?: string; language?: Language; link: string;
}

/** The email as the customer reads it, from the text given, else the workspace's own template. */
export function invoiceEmailText({ workspace, invoice, invoiceId, customer, template, subject, body, language, link }: InvoiceEmailTextInput) {
  const facts = invoiceEmailFacts(workspace, invoice, template === 'reminder');
  const spoken = language ?? documentLanguage(labelBranding({ ...invoice, id: invoiceId }, workspace), customer);
  const own = resolveTemplate(template, workspace.emailTemplates as EmailTemplates | undefined, spoken);
  const words = { subject: subject?.trim() || own.subject, body: body?.trim() || own.body };
  const message = renderEmail(words, {
    company: documentCompany(invoice, workspace),
    customer: String(invoice.customerName || customer?.name || ''),
    number: String(invoice.number || invoiceId),
    amount: formatCurrency(Number(invoice.amountCents) || 0, facts.currency),
    amount_due: formatCurrency(facts.outstandingCents, facts.currency),
    due_date: facts.due || String(invoice.dueDate || '').slice(0, 10),
    days_overdue: String(facts.daysOverdue),
    link,
  }, { language: spoken });
  return { message, facts, words };
}
