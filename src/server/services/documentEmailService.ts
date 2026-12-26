import { workspaceIn } from '../db/oneSaving';
import { requestPayloadHash } from '../utils/idempotency';
import { guardEffect } from './sandboxEffects';
import { takeCopyMark } from './copyMarkService';
import type { TaxProfiles } from '../../lib/tax/profile';
import crypto from 'crypto';
import type { DocumentData, Firestore } from '../db/firestore';
import { calculateAmountDue } from '../../lib/documentMath';
import { askableCents, openDueDay } from '../../areas/sales/domain/heldBack';
import { dayNumber } from '../../lib/fiscalCalendar';
import { workspaceRole } from '../../lib/periodLock';
import { formatMoney as formatCurrency } from '../../lib/moneyFormat';
import { formatTzDate } from '../../lib/calendarDate';
import { renderEmail, resolveTemplate } from '../../lib/emailTemplates';
import type { EmailTemplateKey, EmailTemplates, TemplateValues } from '../../lib/emailTemplates';
import {
  dunningLetter,
  invoiceDunningLog,
  mergeDunningLogs,
  nextDunningStep,
  resolveWorkspaceDunningSchedule,
  type DunningLanguage,
  type DunningLogEntry,
} from '../../lib/dunningLetters';
import { isMailConfigured, sendMail } from './mailer';
import { notify } from './notificationService';
import { contactAddress, documentCompany, generateDocumentPdf, labelBranding } from './pdfService';
import { contactTerms, documentLanguage } from '../../lib/documentLanguage';
import { loadStatement, StatementEntityError, StatementScopeError } from './statementService';
import { isArchivedParty } from '../../lib/contacts';
import { againstPreference, sendsByEmail } from '../../lib/delivery';
import { approvalDecision, approvalStatus, holdsSending, isApproverRole } from '../../lib/invoiceApproval';
import { mayApprove, TWO_PERSON_REFUSAL, twoPersonOn } from '../../lib/twoPersonRule';
import { approvesInPlace, workspaceToday } from '../../lib/approvalDelegation';
import { isEmailShape, trimEndChar } from '../../lib/textShape';
import { ensurePayCode } from './publicLinkCodes';
import { assertEmailAllowance, PlanLimitError } from './planLimitEnforcement';

/**
 * The book's currency, or '' when the workspace never set one. An email states an amount, so a
 * document that names no currency of its own must be shown in the book's; there is no dollar
 * default (#1081: a $ sign on a shekel book's invoice is a lie the customer acts on).
 */
function bookCurrencyOf(workspace: DocumentData): string {
  return typeof workspace.currency === 'string' ? workspace.currency : '';
}

/**
 * The currency an emailed document's amounts are shown in: the document's own, else the book's. A mail
 * that states an amount cannot be sent without one — `formatCurrency('')` still prints a dollar sign,
 * which would be a lie on a book in any other money (AI #1 audit, #1287).
 */
function emailCurrency(documentCurrency: unknown, workspace: DocumentData): string {
  const own = typeof documentCurrency === 'string' ? documentCurrency.trim().toUpperCase() : '';
  const code = /^[A-Z]{3}$/.test(own) ? own : bookCurrencyOf(workspace);
  if (!code) throw new EmailSendError(409, 'Set the workspace currency before this document is emailed: its amounts are kept in it');
  return code;
}

/**
 * Emailing an invoice or a payment reminder to the customer (S-01, BE-01, BL-03, BL-05, K-08).
 * - owner/accountant/bookkeeper; the invoice must be issued (a draft isn't in the books yet);
 * - addresses that bounced or complained are skipped (suppression list, BL-03);
 * - text from the workspace's templates (or the defaults), HTML + plain text, PDF attached;
 * - every attempt is logged in emailEvents (send log per document, BL-05), and the provider's
 *   bounce/complaint reports are added to the same log (emailWebhookRoutes.ts);
 * - a contact who asked for paper instead of email (Y-27) is still emailed when a person presses
 *   Email, but the log says so (againstPreference) — only sends that happen by themselves skip them.
 *   A scheduled send (input.system) is never against their wish: the job doesn't email them at all.
 * - an invoice over the workspace's approval limit (BE-04, src/lib/invoiceApproval.ts) waits for a
 *   signature from an owner or an accountant, and for those two sending one *is* the signature: the
 *   invoice is approved as it goes out. The daily reminder job asks nobody to wait — an invoice still
 *   held back is filtered out before a reminder is considered (reminderService.ts).
 */

export class EmailSendError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'EmailSendError';
  }
}

const WRITER_ROLES = ['owner', 'accountant', 'bookkeeper'];
const NOT_ISSUED = new Set(['draft', 'void', 'cancelled', 'rejected']);

export async function isSuppressed(db: Firestore, address: string): Promise<boolean> {
  const snap = await db.collection('emailEvents')
    .where('recipient', '==', address.trim().toLowerCase())
    .where('event', 'in', ['bounced', 'complaint'])
    .limit(1)
    .get();
  return !snap.empty;
}

export async function logEmailEvent(db: Firestore, event: DocumentData, id = db.collection('emailEvents').doc().id) {
  const ref = db.collection('emailEvents').doc(id);
  await ref.set({ id: ref.id, ...event, recipient: String(event.recipient || '').toLowerCase(), timestamp: new Date().toISOString() });
  return ref.id;
}

export interface EmailInvoiceInput {
  workspaceId: string;
  uid: string;
  invoiceId: string;
  template: Extract<EmailTemplateKey, 'invoice' | 'reminder'> | 'dunning';
  baseUrl: string;
  language?: DunningLanguage;
  to?: string;
  subject?: string;
  body?: string;
  /** Scheduled reminders: no role check (the workspace's own schedule). */
  system?: boolean;
}

export async function emailInvoice(db: Firestore, input: EmailInvoiceInput) {
  guardEffect({ kind: 'email', action: 'invoice', target: input.invoiceId }, db);
  const workspace = (await db.collection('workspaces').doc(input.workspaceId).get()).data();
  if (!workspace) throw new EmailSendError(404, 'Workspace not found');
  if (!input.system && !WRITER_ROLES.includes(workspaceRole(workspace, input.uid))) throw new EmailSendError(403, 'Viewers cannot send emails');

  const invoiceRef = db.collection('invoices').doc(input.invoiceId);
  const invoice = (await invoiceRef.get()).data();
  if (!invoice || invoice.workspaceId !== input.workspaceId) throw new EmailSendError(404, 'Invoice not found');
  if (NOT_ISSUED.has(String(invoice.status))) {
    throw new EmailSendError(409, invoice.status === 'draft' ? 'Save the invoice as final (not a draft) before sending it' : `The invoice is ${invoice.status}`);
  }

  const customer = invoice.customerId ? (await db.collection('customers').doc(String(invoice.customerId)).get()).data() : undefined;
  const to = String(input.to || customer?.email || '').trim().toLowerCase();
  if (!isEmailShape(to)) throw new EmailSendError(400, 'The customer has no valid email address');
  if (await isSuppressed(db, to)) throw new EmailSendError(409, `${to} bounced or reported an earlier email as spam; update the customer's email address`);
  if (!isMailConfigured()) throw new EmailSendError(503, 'Email sending is not set up yet (add an email provider key in the settings)');
  await ensureEmailAllowance(db, input.workspaceId, workspace);

  // BE-04: over the approval limit, a person who cannot sign gets refused; a person who can signs.
  const settings = workspace.invoiceApproval;
  const baseCurrency = bookCurrencyOf(workspace);
  // the limit is in the book's money: without one, the comparison cannot be made here
  if (!baseCurrency) throw new EmailSendError(409, 'Set the workspace currency before this invoice is emailed (the approval limit is kept in it)');
  const held = holdsSending(invoice, settings, baseCurrency);
  let now = new Date().toISOString();
  const approver = isApproverRole(workspaceRole(workspace, input.uid))
    || Boolean(approvesInPlace(workspace, input.uid, workspaceToday(workspace, now)));
  // The job's earlier selection can be stale. A scheduled send is never an
  // approval, so the shared send boundary must still refuse a held invoice.
  if (held && input.system) throw new EmailSendError(409, 'This invoice must be approved before a scheduled email is sent');
  if (held && !input.system) {
    if (!approver) {
      throw new EmailSendError(409, approvalStatus(invoice, settings, baseCurrency) === 'rejected'
        ? 'An owner or an accountant sent this invoice back — fix what they wrote before it goes to the customer'
        : 'This invoice is over the approval limit: an owner or an accountant must approve it first (Settings → Emails & Reminders)');
    }
    // PR-044: emailing a held invoice must obey the same two-person rule as saving it. The preparer (or
    // the sole approver) cannot sign off by email; only someone allowed to approve may, and a delegate
    // approving in place counts the same way serverApproval treats it.
    const preparedBy = (invoice.approval as { requestedBy?: string } | undefined)?.requestedBy || (invoice.uid as string | undefined);
    if (twoPersonOn(workspace) && !mayApprove(true, input.uid, preparedBy)) {
      throw new EmailSendError(409, TWO_PERSON_REFUSAL);
    }
  }

  // kept before the email is written, so the link in it works whoever else asks for this invoice's code meanwhile
  const token = await ensurePayCode(db, input.invoiceId, input.workspaceId);

  const currency = emailCurrency(invoice.currency, workspace);
  const today = formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');
  // a reminder asks for what is due by now; what the customer holds back until the work is done waits for its own day
  const chasing = input.template === 'reminder' || input.template === 'dunning';
  const due = typeof invoice.dueDate === 'string' ? openDueDay(invoice) : '';
  const outstandingCents = (chasing && askableCents(invoice, today)) || calculateAmountDue(invoice);
  const daysOverdue = due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? Math.max(0, dayNumber(today) - dayNumber(due)) : 0;
  // CC-01: the link carries this email's own row in the send log, so opening it says who opened the invoice. A payment
  // letter's row is named after its step, which is what keeps a step from being sent twice.
  let eventId = db.collection('emailEvents').doc().id;
  const linkOf = () => `${trimEndChar(input.baseUrl, '/')}/i/${token}?e=${eventId}`;
  const docLang = documentLanguage(labelBranding({ ...invoice, id: input.invoiceId }, workspace), customer);
  const effectiveLanguage = input.language ?? docLang;

  let dunningStep: 1 | 2 | 3 | undefined;
  let existingDunningLog: DunningLogEntry[] = [];
  let message: ReturnType<typeof renderEmail>;
  let letterLang: DunningLanguage | undefined;

  if (input.template === 'dunning') {
    if (!(askableCents(invoice, today) > 0) || !(daysOverdue > 0)) {
      throw new EmailSendError(409, 'This invoice is not overdue with an open balance');
    }
    const schedule = resolveWorkspaceDunningSchedule(workspace);
    const eventSnap = await db.collection('emailEvents')
      .where('workspaceId', '==', input.workspaceId)
      .where('invoiceId', '==', input.invoiceId)
      .get();
    existingDunningLog = mergeDunningLogs(
      input.invoiceId,
      invoiceDunningLog({ ...invoice, id: input.invoiceId }),
      eventSnap.docs.map(d => d.data() as Record<string, unknown>),
    );
    const dueStep = nextDunningStep(existingDunningLog, input.invoiceId, daysOverdue, schedule);
    if (!dueStep) {
      throw new EmailSendError(409, 'No new dunning step is due for this invoice; each step is sent only once');
    }
    dunningStep = dueStep;
    eventId = `dunning-${crypto.createHash('sha256').update(JSON.stringify([input.workspaceId, input.invoiceId, dunningStep])).digest('hex')}`;
    letterLang = effectiveLanguage;
    const letter = dunningLetter({
      invoiceNumber: String(invoice.number || input.invoiceId),
      customerName: String(invoice.customerName || customer?.name || ''),
      companyName: documentCompany(invoice, workspace),
      dueDate: due,
      outstandingCents,
      currency,
      daysOverdue,
      step: dueStep,
      language: letterLang,
    });
    message = renderEmail(
      { subject: input.subject?.trim() || letter.subject, body: input.body?.trim() || letter.body },
      { link: linkOf() },
      { language: letter.language },
    );
  } else {
    const values: TemplateValues = {
      company: documentCompany(invoice, workspace),
      customer: String(invoice.customerName || customer?.name || ''),
      number: String(invoice.number || input.invoiceId),
      amount: formatCurrency(Number(invoice.amountCents) || 0, currency),
      amount_due: formatCurrency(outstandingCents, currency),
      due_date: due || String(invoice.dueDate || '').slice(0, 10),
      days_overdue: String(daysOverdue),
      link: linkOf(),
    };
    const template = resolveTemplate(input.template, workspace.emailTemplates as EmailTemplates | undefined, effectiveLanguage);
    message = renderEmail({ subject: input.subject?.trim() || template.subject, body: input.body?.trim() || template.body }, values, { language: effectiveLanguage });
  }


  const paper = againstPreference(customer);
  const logBase = {
    workspaceId: input.workspaceId,
    documentType: 'invoice',
    documentId: input.invoiceId,
    invoiceId: input.invoiceId,
    ...(invoice.customerId ? { customerId: String(invoice.customerId) } : {}),
    template: input.template,
    ...(dunningStep ? { dunningStep, language: letterLang } : {}),
    subject: message.subject,
    recipient: to,
    sentBy: input.system ? 'schedule' : input.uid,
    ...(paper ? { againstPreference: paper } : {}),
  };
  // Claim the workspace/invoice/step before the external effect. A pending/ambiguous claim is
  // never automatically expired: Postmark/SendGrid cannot guarantee an idempotent retry.
  const claimRef = dunningStep ? db.collection('emailEvents').doc(eventId) : undefined;
  const providerKey = claimRef ? await db.runTransaction(async tx => {
    const claim = (await tx.get(claimRef)).data();
    const fresh = (await tx.get(invoiceRef)).data();
    if (!fresh || requestPayloadHash(fresh) !== requestPayloadHash(invoice)) throw new EmailSendError(409, 'The invoice is no longer eligible for dunning.');
    if (claim && claim.event !== 'retry-authorized') throw new EmailSendError(409, 'Dunning delivery is already claimed. If its outcome is pending, check the provider and reconcile the send log before retrying.');
    const attempt = Number(claim?.attempt || 0) + 1;
    tx.set(claimRef, { id: claimRef.id, ...logBase, event: 'pending', attempt, timestamp: new Date().toISOString() });
    return `${claimRef.id}-${attempt}`;
  }) : undefined;
  // Claim/hash refusals must precede PDF issuance: takeCopyMark persists the
  // original mark and would otherwise mutate the snapshot we just checked.
  let attachments;
  try {
    const copyMark = await takeCopyMark(db, 'invoice', input.invoiceId, workspace as { taxProfiles?: TaxProfiles });
    const pdf = await generateDocumentPdf('invoice', { ...invoice, id: input.invoiceId }, workspace, { paymentUrl: linkOf(), language: effectiveLanguage, terms: contactTerms(customer), ...contactAddress(customer), ...(copyMark ? { copyMark } : {}) });
    attachments = [{ filename: `invoice_${String(invoice.number || input.invoiceId)}.pdf`, content: pdf, contentType: 'application/pdf' }];
  } catch {
    attachments = undefined;
  }

  let result;
  try {
    result = await sendMail({ to, subject: message.subject, html: message.html, text: message.text, attachments, ...(providerKey ? { idempotencyKey: providerKey } : {}) });
  } catch (err) {
    if (claimRef) await claimRef.update({ event: 'ambiguous', error: 'Provider outcome unknown; verify delivery before authorizing a retry.' }).catch(() => undefined);
    else await logEmailEvent(db, { ...logBase, event: 'failed', error: err instanceof Error ? err.message.slice(0, 300) : String(err) });
    throw new EmailSendError(502, `The email could not be sent: ${err instanceof Error ? err.message : String(err)}`);
  }
  const delivery = { event: 'sent', provider: result.provider, messageId: result.messageId || null };
  if (claimRef) await claimRef.update(delivery);
  else await logEmailEvent(db, { ...logBase, ...delivery }, eventId);

  now = new Date().toISOString();
  const metadata: Record<string, unknown> = {
    ...(invoice.metadata || {}),
    lastSentAt: now,
    sentTo: to,
    sendCount: (Number(invoice.metadata?.sendCount) || 0) + 1,
  };
  if (input.template === 'reminder') {
    metadata.lastReminderAt = now;
    metadata.remindersSent = (Number(invoice.metadata?.remindersSent) || 0) + 1;
  }
  let nextDunningLog: DunningLogEntry[] | undefined;
  if (input.template === 'dunning' && dunningStep) {
    nextDunningLog = [
      ...existingDunningLog,
      {
        invoiceId: input.invoiceId,
        step: dunningStep,
        sentAt: now,
        channel: 'email',
        recipient: to,
        language: letterLang,
        messageId: result.messageId || null,
      },
    ];
    metadata.dunningLog = nextDunningLog;
    metadata.lastDunningAt = now;
    metadata.lastDunningStep = dunningStep;
  }
  await invoiceRef.update({
    // pending/approved → sent (all are issued, already in the books); other statuses stay
    ...(invoice.status === 'pending' || invoice.status === 'approved' ? { status: 'sent' } : {}),
    // an approver (or a delegate approving in place) sending a held invoice signs it off on the spot (BE-04),
    // but only when the two-person rule permits it (PR-044)
    ...(held && approver && !input.system
      ? { approval: approvalDecision(settings, 'approved', { uid: input.uid, now }) }
      : {}),
    metadata,
    updatedAt: now,
  });
  if (input.template === 'invoice') {
    await notify(db, {
      workspaceId: input.workspaceId, workspace, kind: 'invoice.sent',
      title: `Invoice ${String(invoice.number || input.invoiceId)} emailed`,
      message: `Sent to ${to} (${String(invoice.customerName || customer?.name || '') || 'customer'}, ${formatCurrency(outstandingCents, currency)} due).`,
      eventKey: `invoice.sent:${input.invoiceId}:${now}`, recordId: input.invoiceId,
      actorUid: input.system ? undefined : input.uid,
    });
  }
  return {
    to,
    subject: message.subject,
    provider: result.provider,
    messageId: result.messageId || null,
    invoiceUrl: linkOf(),
    ...(dunningStep ? { dunningStep, dunningLog: nextDunningLog } : {}),
  };
}

/** An owner verifies the provider outcome; an ambiguous claim is never blindly resent. */
export async function reconcileDunning(db: Firestore, workspaceId: string, uid: string, claimId: string, sent: boolean, evidence: string, invoiceId?: string) {
  if (!claimId.startsWith('dunning-') || !evidence.trim() || evidence.length > 1000) throw new EmailSendError(400, 'Record the provider evidence before reconciling.');
  await db.runTransaction(async tx => {
    const ws = await workspaceIn(db, tx, workspaceId);
    if (!ws || workspaceRole(ws, uid) !== 'owner') throw new EmailSendError(403, 'Only an owner can reconcile an ambiguous delivery.');
    const ref = db.collection('emailEvents').doc(claimId);
    const row = (await tx.get(ref)).data();
    if (!row || row.workspaceId !== workspaceId || (invoiceId && row.invoiceId !== invoiceId) || !['pending', 'ambiguous'].includes(String(row.event))) throw new EmailSendError(409, 'This delivery is not awaiting reconciliation.');
    // Never release an actively running request. A crashed request remains safely blocked for review.
    const age = Date.now() - Date.parse(String(row.timestamp));
    if (!Number.isFinite(age) || age < 15 * 60_000) throw new EmailSendError(409, 'Wait 15 minutes for the active delivery to finish before reconciling.');
    tx.update(ref, { event: sent ? 'sent' : 'retry-authorized', reconciledBy: uid, evidence: evidence.trim(), reconciledAt: new Date().toISOString() });
  });
}

/** Shared monthly email allowance gate; refusals are HTTP 402 before any provider call. */
async function ensureEmailAllowance(db: Firestore, workspaceId: string, workspace: DocumentData): Promise<void> {
  try {
    await assertEmailAllowance(db, workspaceId, workspace);
  } catch (err) {
    if (err instanceof PlanLimitError) throw new EmailSendError(err.status, err.message);
    throw err;
  }
}

/**
 * Thank-you email after a payment (BE-02): when the workspace turned it on (Settings → Emails &
 * Reminders), the customer gets the "Payment received (thank you)" template for each invoice the
 * payment settled part of. Best effort: never throws, so a payment is never held up by an email;
 * every send or failure is in the invoice's send log. Returns what happened per invoice.
 */
export async function thankForPayment(
  db: Firestore,
  input: { id?: string; workspaceId: string; allocations: Array<{ documentId: string; documentType: string; amountCents: number }> },
): Promise<Array<{ invoiceId: string; result: string }>> {
  guardEffect({ kind: 'email', action: 'payment-receipt' }, db);
  const out: Array<{ invoiceId: string; result: string }> = [];
  const invoices = (input.allocations || []).filter(a => a.documentType === 'invoice' && a.amountCents > 0);
  if (invoices.length === 0) return out;
  const workspace = (await db.collection('workspaces').doc(input.workspaceId).get()).data();
  if (!workspace?.reminderSettings?.thankYou) return invoices.map(a => ({ invoiceId: a.documentId, result: 'off' }));
  const paymentId = typeof input.id === 'string' && input.id ? input.id : undefined;
  for (const allocation of invoices) {
    let result: string;
    try {
      result = await sendReceipt(db, workspace, input.workspaceId, allocation.documentId, allocation.amountCents, paymentId);
    } catch (err) {
      result = 'failed';
      await logEmailEvent(db, {
        workspaceId: input.workspaceId,
        documentType: 'invoice',
        documentId: allocation.documentId,
        invoiceId: allocation.documentId,
        ...(paymentId ? { paymentId } : {}),
        template: 'receipt',
        event: 'failed',
        error: err instanceof Error ? err.message.slice(0, 300) : String(err),
        sentBy: 'payment',
      }).catch(() => undefined);
    }
    out.push({ invoiceId: allocation.documentId, result });
  }
  return out;
}

async function sendReceipt(
  db: Firestore,
  workspace: DocumentData,
  workspaceId: string,
  invoiceId: string,
  amountCents: number,
  paymentId?: string,
): Promise<string> {
  const invoice = (await db.collection('invoices').doc(invoiceId).get()).data();
  if (!invoice || invoice.workspaceId !== workspaceId) return 'no invoice';
  const customer = invoice.customerId ? (await db.collection('customers').doc(String(invoice.customerId)).get()).data() : undefined;
  const to = String(customer?.email || '').trim().toLowerCase();
  if (!isEmailShape(to)) return 'no email';
  if (await isSuppressed(db, to)) return 'suppressed';
  if (!isMailConfigured()) return 'mail not set up';
  if (paymentId) {
    const prior = await db.collection('emailEvents')
      .where('workspaceId', '==', workspaceId)
      .where('documentId', '==', invoiceId)
      .limit(100)
      .get();
    if (prior.docs.some(d => {
      const e = d.data();
      return e.template === 'receipt' && e.event === 'sent' && e.paymentId === paymentId;
    })) {
      return 'already sent';
    }
  }
  const currency = emailCurrency(invoice.currency, workspace);
  const values: TemplateValues = {
    company: documentCompany(invoice, workspace),
    customer: String(invoice.customerName || customer?.name || ''),
    number: String(invoice.number || invoiceId),
    amount: formatCurrency(amountCents, currency),
    amount_due: formatCurrency(calculateAmountDue(invoice), currency),
  };
  const receiptLanguage = documentLanguage(labelBranding({ ...invoice, id: invoiceId }, workspace), customer);
  const message = renderEmail(resolveTemplate('receipt', workspace.emailTemplates as EmailTemplates | undefined, receiptLanguage), values, { language: receiptLanguage });
  await ensureEmailAllowance(db, workspaceId, workspace);
  const sent = await sendMail({ to, subject: message.subject, html: message.html, text: message.text });
  await logEmailEvent(db, {
    workspaceId,
    documentType: 'invoice',
    documentId: invoiceId,
    invoiceId,
    ...(invoice.customerId ? { customerId: String(invoice.customerId) } : {}),
    ...(paymentId ? { paymentId } : {}),
    template: 'receipt',
    subject: message.subject,
    recipient: to,
    sentBy: 'payment',
    event: 'sent',
    provider: sent.provider,
    messageId: sent.messageId || null,
  });
  return 'sent';
}

/** The send log of a document (newest first): sends, failures, bounces, complaints. */
export async function emailLog(db: Firestore, workspaceId: string, documentId: string) {
  const snap = await db.collection('emailEvents').where('workspaceId', '==', workspaceId).where('documentId', '==', documentId).limit(200).get();
  return snap.docs
    .map(d => d.data())
    .map(e => ({ id: e.id || null, event: e.event, recipient: e.recipient, subject: e.subject || null, template: e.template || null, provider: e.provider || null, error: e.error || null, againstPreference: e.againstPreference || null, times: Number(e.times) || null, timestamp: e.timestamp }))
    .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
}

export interface CustomerEmailLogEntry {
  id: string;
  documentId: string | null;
  documentType: string | null;
  invoiceNumber: string | null;
  dunningStep: number | null;
  event: string;
  recipient: string;
  subject: string | null;
  template: string | null;
  provider: string | null;
  error: string | null;
  againstPreference: string | null;
  timestamp: string;
}

/**
 * A-180: All email activity for a customer across invoices, payment receipts, reminders,
 * dunning steps, and statements, deduplicated and sorted newest first.
 */
export async function customerEmailLog(db: Firestore, workspaceId: string, customerId: string): Promise<CustomerEmailLogEntry[]> {
  const [byCustomerSnap, byStatementSnap, invoicesSnap] = await Promise.all([
    db.collection('emailEvents').where('workspaceId', '==', workspaceId).where('customerId', '==', customerId).limit(200).get(),
    db.collection('emailEvents').where('workspaceId', '==', workspaceId).where('documentId', '==', customerId).limit(200).get(),
    db.collection('invoices').where('workspaceId', '==', workspaceId).where('customerId', '==', customerId).limit(200).get(),
  ]);

  const invoiceNumById = new Map<string, string>();
  for (const invDoc of invoicesSnap.docs) {
    const inv = invDoc.data();
    invoiceNumById.set(invDoc.id, String(inv.number || invDoc.id));
  }

  const seenIds = new Set<string>();
  const rawDocs: Array<{ docId: string; data: DocumentData }> = [];
  const collect = (docs: Array<{ id: string; data(): DocumentData }>) => {
    for (const d of docs) {
      if (seenIds.has(d.id)) continue;
      seenIds.add(d.id);
      rawDocs.push({ docId: d.id, data: d.data() });
    }
  };
  collect(byCustomerSnap.docs);
  collect(byStatementSnap.docs);

  // Also load historical invoice emailEvents written before customerId was recorded on emailEvents
  const invoiceIds = [...invoiceNumById.keys()];
  if (invoiceIds.length > 0) {
    const perInvoiceSnaps = await Promise.all(
      invoiceIds.slice(0, 50).map(invId =>
        db.collection('emailEvents').where('workspaceId', '==', workspaceId).where('documentId', '==', invId).limit(50).get(),
      ),
    );
    for (const snap of perInvoiceSnaps) collect(snap.docs);
  }

  return rawDocs
    .map(({ docId, data: e }) => {
      const docIdVal = e.documentId ? String(e.documentId) : e.invoiceId ? String(e.invoiceId) : null;
      return {
        id: String(e.id || docId),
        documentId: docIdVal,
        documentType: e.documentType ? String(e.documentType) : null,
        invoiceNumber: docIdVal && invoiceNumById.has(docIdVal) ? invoiceNumById.get(docIdVal)! : null,
        dunningStep: typeof e.dunningStep === 'number' ? e.dunningStep : null,
        event: String(e.event || 'sent'),
        recipient: String(e.recipient || ''),
        subject: e.subject ? String(e.subject) : null,
        template: e.template ? String(e.template) : null,
        provider: e.provider ? String(e.provider) : null,
        error: e.error ? String(e.error) : null,
        againstPreference: e.againstPreference ? String(e.againstPreference) : null,
        timestamp: String(e.timestamp || ''),
      };
    })
    .filter(e => Boolean(e.timestamp))
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp) || a.id.localeCompare(b.id));
}

export interface StatementBatchResult {
  sent: Array<{ id: string; name: string; to: string }>;
  skipped: Array<{ id: string; name: string; reason: string }>;
  failed: Array<{ id: string; name: string; message: string }>;
}

/**
 * Email statements (BE-07): each chosen customer (or every active customer) gets their statement
 * PDF with the "statement" email. Customers with nothing open, without an email address, archived
 * or bounced are skipped with the reason; one failure doesn't stop the rest. Writers only.
 */
export async function emailStatements(db: Firestore, input: { workspaceId: string; uid: string; customerIds?: string[]; system?: boolean; startDate?: string; endDate?: string; /** C-78: one entity label for every statement */ entity?: string }): Promise<StatementBatchResult> {
  guardEffect({ kind: 'email', action: 'statement' }, db);
  const workspace = (await db.collection('workspaces').doc(input.workspaceId).get()).data();
  if (!workspace) throw new EmailSendError(404, 'Workspace not found');
  if (!input.system && !WRITER_ROLES.includes(workspaceRole(workspace, input.uid))) throw new EmailSendError(403, 'Viewers cannot send emails');
  if (!isMailConfigured()) throw new EmailSendError(503, 'Email sending is not set up yet (add an email provider key in the settings)');
  await ensureEmailAllowance(db, input.workspaceId, workspace);

  const ids = input.customerIds?.length
    ? input.customerIds
    : (await db.collection('customers').where('workspaceId', '==', input.workspaceId).get()).docs
      // archived customers, those who asked for no statements (Y-28) and those who get paper (Y-27)
      // are left out unless chosen by hand
      .filter(d => !isArchivedParty(d.data() as { status?: string }) && !d.data().noStatements && sendsByEmail(d.data())).map(d => d.id);
  const result: StatementBatchResult = { sent: [], skipped: [], failed: [] };
  for (const id of ids) {
    // C-78 (⚠️ AI #1 lane, strong review): with an entity, each customer's statement is that entity's, the same as
    // the screen and the PDF; a customer none of whose documents carries it is skipped, not sent an empty statement
    const statement = await loadStatement(db, input.workspaceId, id, { startDate: input.startDate, endDate: input.endDate, entity: input.entity }).catch(err => {
      if (err instanceof StatementEntityError) return 'no-entity' as const;
      if (err instanceof StatementScopeError) throw new EmailSendError(400, err.message);
      throw err;
    });
    if (statement === 'no-entity') { result.skipped.push({ id, name: id, reason: 'no documents for this entity' }); continue; }
    if (!statement || statement.contactType !== 'customer') { result.skipped.push({ id, name: id, reason: 'not a customer here' }); continue; }
    const name = String(statement.contact.name || id);
    const to = String(statement.contact.email || '').trim().toLowerCase();
    // the statement is worked out in the book's currency (#805), so its balance is shown in that currency
    const currency = emailCurrency(statement.statement.currency, workspace);
    if (statement.endingBalanceCents <= 0) { result.skipped.push({ id, name, reason: 'nothing is open' }); continue; }
    // #1293 audit B1: an entity statement leaves out payments and credits that belong to no entity or another one, so
    // its balance can ask for money the customer already paid. Send it only when the whole account owes at least that.
    if (statement.entity && statement.entity.accountBalanceCents < statement.endingBalanceCents) {
      result.skipped.push({ id, name, reason: `the whole account owes ${formatCurrency(statement.entity.accountBalanceCents, currency)}, less than this entity statement's ${formatCurrency(statement.endingBalanceCents, currency)}` });
      continue;
    }
    if (!isEmailShape(to)) { result.skipped.push({ id, name, reason: 'no email address' }); continue; }
    if (await isSuppressed(db, to)) { result.skipped.push({ id, name, reason: `${to} bounced or reported spam` }); continue; }
    const balance = formatCurrency(statement.endingBalanceCents, currency);
    const statementLanguage = documentLanguage(labelBranding(statement.pdf, workspace), statement.contact);
    const template = resolveTemplate('statement', workspace.emailTemplates as EmailTemplates | undefined, statementLanguage);
    const message = renderEmail(template, { company: documentCompany(statement.pdf, workspace), customer: name, amount: balance, amount_due: balance, number: statement.pdf.number }, { language: statementLanguage });
    const paper = againstPreference(statement.contact);
    const logBase = { workspaceId: input.workspaceId, documentType: 'statement', documentId: id, customerId: id, template: 'statement', subject: message.subject, recipient: to, sentBy: input.system ? 'schedule' : input.uid, ...(paper ? { againstPreference: paper } : {}),
      // #1293 audit S2: which statement was sent, so an entity statement and a whole-account one can be told apart
      period: { startDate: statement.scope.startDate, endDate: statement.scope.endDate }, ...(statement.entity ? { entity: statement.entity.label } : {}) };
    try {
      await ensureEmailAllowance(db, input.workspaceId, workspace);
      const pdf = await generateDocumentPdf('statement', statement.pdf, workspace, { language: documentLanguage(labelBranding(statement.pdf, workspace), statement.contact), terms: contactTerms(statement.contact), ...contactAddress(statement.contact) });
      const sent = await sendMail({ to, subject: message.subject, html: message.html, text: message.text, attachments: [{ filename: `statement_${name.replace(/[^\w.-]+/g, '_')}.pdf`, content: pdf, contentType: 'application/pdf' }] });
      await logEmailEvent(db, { ...logBase, event: 'sent', provider: sent.provider, messageId: sent.messageId || null });
      result.sent.push({ id, name, to });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await logEmailEvent(db, { ...logBase, event: 'failed', error: msg.slice(0, 300) });
      result.failed.push({ id, name, message: msg });
    }
  }
  return result;
}

/**
 * Remittance advice (K-25): after paying a vendor, email them what was paid and for which bills,
 * when the person paying asked for it. Best effort: returns what happened, never undoes the payment.
 */
export async function emailRemittance(db: Firestore, payment: DocumentData): Promise<string> {
  guardEffect({ kind: 'email', action: 'remittance', target: typeof payment.id === 'string' ? payment.id : undefined }, db);
  if (payment.direction !== 'made' || !payment.workspaceId || !payment.contactId) return 'not a vendor payment';
  const workspace = (await db.collection('workspaces').doc(String(payment.workspaceId)).get()).data();
  if (!workspace) return 'no workspace';
  const vendor = (await db.collection('vendors').doc(String(payment.contactId)).get()).data();
  if (!vendor || vendor.workspaceId !== payment.workspaceId) return 'no vendor';
  const to = String(vendor.email || '').trim().toLowerCase();
  if (!isEmailShape(to)) return 'no email';
  if (await isSuppressed(db, to)) return 'suppressed';
  if (!isMailConfigured()) return 'mail not set up';
  const paymentId = typeof payment.id === 'string' && payment.id ? payment.id : undefined;
  if (paymentId) {
    const prior = await db.collection('emailEvents')
      .where('workspaceId', '==', payment.workspaceId)
      .where('documentId', '==', paymentId)
      .limit(50)
      .get();
    if (prior.docs.some(d => d.data().template === 'remittance' && d.data().event === 'sent')) {
      return 'sent';
    }
  }
  const allocations = (Array.isArray(payment.allocations) ? payment.allocations : []) as Array<{ documentId: string; documentType: string; amountCents: number }>;
  const labels: string[] = [];
  for (const a of allocations.filter(x => x.documentType === 'bill')) {
    const bill = (await db.collection('bills').doc(a.documentId).get()).data();
    labels.push(`${bill?.number || 'bill'} (${formatCurrency(a.amountCents, String(bill?.currency || bookCurrencyOf(workspace) || payment.currency || ''))})`);
  }
  const currency = emailCurrency(payment.currency, workspace);
  const values: TemplateValues = {
    company: documentCompany(undefined, workspace),
    vendor: String(vendor.name || payment.contactName || ''),
    customer: String(vendor.name || payment.contactName || ''),
    amount: formatCurrency(Number(payment.amountCents) || 0, currency),
    payment_date: String(payment.date || payment.paymentDate || '').slice(0, 10),
    paid_bills: labels.join(', ') || 'your invoice',
  };
  const remittanceLanguage = documentLanguage(labelBranding(payment, workspace), vendor);
  const message = renderEmail(resolveTemplate('remittance', workspace.emailTemplates as EmailTemplates | undefined, remittanceLanguage), values, { language: remittanceLanguage });
  const paper = againstPreference(vendor);
  const logBase = { workspaceId: payment.workspaceId, documentType: 'payment', documentId: payment.id || '', template: 'remittance', subject: message.subject, recipient: to, sentBy: 'payment', ...(paper ? { againstPreference: paper } : {}) };
  try {
    await ensureEmailAllowance(db, String(payment.workspaceId), workspace);
    const sent = await sendMail({ to, subject: message.subject, html: message.html, text: message.text });
    await logEmailEvent(db, { ...logBase, event: 'sent', provider: sent.provider, messageId: sent.messageId || null });
    return 'sent';
  } catch (err) {
    await logEmailEvent(db, { ...logBase, event: 'failed', error: err instanceof Error ? err.message.slice(0, 300) : String(err) }).catch(() => undefined);
    return 'failed';
  }
}
