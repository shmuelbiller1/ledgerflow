import { requestPayloadHash } from '../utils/idempotency';
import { guardEffect } from './sandboxEffects';
import { takeCopyMark } from './copyMarkService';
import type { TaxProfiles } from '../../lib/tax/profile';
import crypto from 'crypto';
import type { DocumentData, Firestore } from '../db/firestore';
import { calculateAmountDue } from '../../lib/documentMath';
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
import { contactAddress, generateDocumentPdf, labelBranding } from './pdfService';
import { contactTerms, documentLanguage } from '../../lib/documentLanguage';
import { loadStatement, StatementEntityError, StatementScopeError } from './statementService';
import { isArchivedParty } from '../../lib/contacts';
import { againstPreference, sendsByEmail } from '../../lib/delivery';
import { approvalDecision, approvalStatus, holdsSending, isApproverRole } from '../../lib/invoiceApproval';
import { mayApprove, TWO_PERSON_REFUSAL, twoPersonOn } from '../../lib/twoPersonRule';
import { approvesInPlace, workspaceToday } from '../../lib/approvalDelegation';
import { isEmailShape, trimEndChar } from '../../lib/textShape';

function bookCurrencyOf(workspace: DocumentData): string {
  return typeof workspace.currency === 'string' ? workspace.currency : '';
}

function emailCurrency(documentCurrency: unknown, workspace: DocumentData): string {
  const own = typeof documentCurrency === 'string' ? documentCurrency.trim().toUpperCase() : '';
  const code = /^[A-Z]{3}$/.test(own) ? own : bookCurrencyOf(workspace);
  if (!code) throw new EmailSendError(409, 'Set the workspace currency before this document is emailed: its amounts are kept in it');
  return code;
}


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

export async function logEmailEvent(db: Firestore, event: DocumentData) {
  const ref = db.collection('emailEvents').doc();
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

  const settings = workspace.invoiceApproval;
  const baseCurrency = bookCurrencyOf(workspace);
  if (!baseCurrency) throw new EmailSendError(409, 'Set the workspace currency before this invoice is emailed (the approval limit is kept in it)');
  const held = holdsSending(invoice, settings, baseCurrency);
  let now = new Date().toISOString();
  const approver = isApproverRole(workspaceRole(workspace, input.uid))
    || Boolean(approvesInPlace(workspace, input.uid, workspaceToday(workspace, now)));
  if (held && input.system) throw new EmailSendError(409, 'This invoice must be approved before a scheduled email is sent');
  if (held && !input.system) {
    if (!approver) {
      throw new EmailSendError(409, approvalStatus(invoice, settings, baseCurrency) === 'rejected'
        ? 'An owner or an accountant sent this invoice back — fix what they wrote before it goes to the customer'
        : 'This invoice is over the approval limit: an owner or an accountant must approve it first (Settings → Emails & Reminders)');
    }
    const preparedBy = (invoice.approval as { requestedBy?: string } | undefined)?.requestedBy || (invoice.uid as string | undefined);
    if (twoPersonOn(workspace) && !mayApprove(true, input.uid, preparedBy)) {
      throw new EmailSendError(409, TWO_PERSON_REFUSAL);
    }
  }

  let token = typeof invoice.paymentToken === 'string' ? invoice.paymentToken : '';
  if (!token) token = `pay_${crypto.randomBytes(32).toString('hex')}`;

  const currency = emailCurrency(invoice.currency, workspace);
  const today = formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');
  const due = typeof invoice.dueDate === 'string' ? invoice.dueDate.slice(0, 10) : '';
  const outstandingCents = calculateAmountDue(invoice);
  const daysOverdue = due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? Math.max(0, dayNumber(today) - dayNumber(due)) : 0;
  const link = `${trimEndChar(input.baseUrl, '/')}/i/${token}`;
  const docLang = documentLanguage(labelBranding({ ...invoice, id: input.invoiceId }, workspace), customer);

  let dunningStep: 1 | 2 | 3 | undefined;
  let existingDunningLog: DunningLogEntry[] = [];
  let message: ReturnType<typeof renderEmail>;
  let letterLang: DunningLanguage | undefined;

  if (input.template === 'dunning') {
    if (!(outstandingCents > 0) || !(daysOverdue > 0)) {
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
    letterLang = input.language || (docLang === 'he' ? 'he' : 'en');
    const letter = dunningLetter({
      invoiceNumber: String(invoice.number || input.invoiceId),
      customerName: String(invoice.customerName || customer?.name || ''),
      companyName: String(workspace.name || ''),
      dueDate: due,
      outstandingCents,
      currency,
      daysOverdue,
      step: dueStep,
      language: letterLang,
    });
    message = renderEmail(
      { subject: input.subject?.trim() || letter.subject, body: input.body?.trim() || letter.body },
      { link },
      { language: letter.language },
    );
  } else {
    const values: TemplateValues = {
      company: String(workspace.name || ''),
      customer: String(invoice.customerName || customer?.name || ''),
      number: String(invoice.number || input.invoiceId),
      amount: formatCurrency(Number(invoice.amountCents) || 0, currency),
      amount_due: formatCurrency(outstandingCents, currency),
      due_date: due,
      days_overdue: String(daysOverdue),
      link,
    };
    const template = resolveTemplate(input.template, workspace.emailTemplates as EmailTemplates | undefined);
    message = renderEmail({ subject: input.subject?.trim() || template.subject, body: input.body?.trim() || template.body }, values);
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
  const claimRef = dunningStep ? db.collection('emailEvents').doc(`dunning-${crypto.createHash('sha256').update(JSON.stringify([input.workspaceId, input.invoiceId, dunningStep])).digest('hex')}`) : undefined;
  const providerKey = claimRef ? await db.runTransaction(async tx => {
    const claim = (await tx.get(claimRef)).data();
    const fresh = (await tx.get(invoiceRef)).data();
    if (!fresh || requestPayloadHash(fresh) !== requestPayloadHash(invoice)) throw new EmailSendError(409, 'The invoice is no longer eligible for dunning.');
    if (claim && claim.event !== 'retry-authorized') throw new EmailSendError(409, 'Dunning delivery is already claimed. If its outcome is pending, check the provider and reconcile the send log before retrying.');
    const attempt = Number(claim?.attempt || 0) + 1;
    tx.set(claimRef, { id: claimRef.id, ...logBase, event: 'pending', attempt, timestamp: new Date().toISOString() });
    return `${claimRef.id}-${attempt}`;
  }) : undefined;
  let attachments;
  try {
    const copyMark = await takeCopyMark(db, 'invoice', input.invoiceId, workspace as { taxProfiles?: TaxProfiles });
    const pdf = await generateDocumentPdf('invoice', { ...invoice, id: input.invoiceId }, workspace, { paymentUrl: link, language: letterLang || docLang, terms: contactTerms(customer), ...contactAddress(customer), ...(copyMark ? { copyMark } : {}) });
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
  else await logEmailEvent(db, { ...logBase, ...delivery });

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
    paymentToken: token,
    ...(invoice.status === 'pending' || invoice.status === 'approved' ? { status: 'sent' } : {}),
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
    invoiceUrl: link,
    ...(dunningStep ? { dunningStep, dunningLog: nextDunningLog } : {}),
  };
}

export async function reconcileDunning(db: Firestore, workspaceId: string, uid: string, claimId: string, sent: boolean, evidence: string, invoiceId?: string) {
  if (!claimId.startsWith('dunning-') || !evidence.trim() || evidence.length > 1000) throw new EmailSendError(400, 'Record the provider evidence before reconciling.');
  await db.runTransaction(async tx => {
    const ws = (await tx.get(db.collection('workspaces').doc(workspaceId))).data();
    if (!ws || workspaceRole(ws, uid) !== 'owner') throw new EmailSendError(403, 'Only an owner can reconcile an ambiguous delivery.');
    const ref = db.collection('emailEvents').doc(claimId);
    const row = (await tx.get(ref)).data();
    if (!row || row.workspaceId !== workspaceId || (invoiceId && row.invoiceId !== invoiceId) || !['pending', 'ambiguous'].includes(String(row.event))) throw new EmailSendError(409, 'This delivery is not awaiting reconciliation.');
    const age = Date.now() - Date.parse(String(row.timestamp));
    if (!Number.isFinite(age) || age < 15 * 60_000) throw new EmailSendError(409, 'Wait 15 minutes for the active delivery to finish before reconciling.');
    tx.update(ref, { event: sent ? 'sent' : 'retry-authorized', reconciledBy: uid, evidence: evidence.trim(), reconciledAt: new Date().toISOString() });
  });
}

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
    company: String(workspace.name || ''),
    customer: String(invoice.customerName || customer?.name || ''),
    number: String(invoice.number || invoiceId),
    amount: formatCurrency(amountCents, currency),
    amount_due: formatCurrency(calculateAmountDue(invoice), currency),
  };
  const message = renderEmail(resolveTemplate('receipt', workspace.emailTemplates as EmailTemplates | undefined), values);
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

export async function emailLog(db: Firestore, workspaceId: string, documentId: string) {
  const snap = await db.collection('emailEvents').where('workspaceId', '==', workspaceId).where('documentId', '==', documentId).limit(200).get();
  return snap.docs
    .map(d => d.data())
    .map(e => ({ id: e.id || null, event: e.event, recipient: e.recipient, subject: e.subject || null, template: e.template || null, provider: e.provider || null, error: e.error || null, againstPreference: e.againstPreference || null, timestamp: e.timestamp }))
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

export async function emailStatements(db: Firestore, input: { workspaceId: string; uid: string; customerIds?: string[]; system?: boolean; startDate?: string; endDate?: string; entity?: string }): Promise<StatementBatchResult> {
  guardEffect({ kind: 'email', action: 'statement' }, db);
  const workspace = (await db.collection('workspaces').doc(input.workspaceId).get()).data();
  if (!workspace) throw new EmailSendError(404, 'Workspace not found');
  if (!input.system && !WRITER_ROLES.includes(workspaceRole(workspace, input.uid))) throw new EmailSendError(403, 'Viewers cannot send emails');
  if (!isMailConfigured()) throw new EmailSendError(503, 'Email sending is not set up yet (add an email provider key in the settings)');

  const ids = input.customerIds?.length
    ? input.customerIds
    : (await db.collection('customers').where('workspaceId', '==', input.workspaceId).get()).docs
      // archived customers, those who asked for no statements (Y-28) and those who get paper (Y-27)
      // are left out unless chosen by hand
      .filter(d => !isArchivedParty(d.data() as { status?: string }) && !d.data().noStatements && sendsByEmail(d.data())).map(d => d.id);
  const result: StatementBatchResult = { sent: [], skipped: [], failed: [] };
  const template = resolveTemplate('statement', workspace.emailTemplates as EmailTemplates | undefined);
  for (const id of ids) {
    const statement = await loadStatement(db, input.workspaceId, id, { startDate: input.startDate, endDate: input.endDate, entity: input.entity }).catch(err => {
      if (err instanceof StatementEntityError) return 'no-entity' as const;
      if (err instanceof StatementScopeError) throw new EmailSendError(400, err.message);
      throw err;
    });
    if (statement === 'no-entity') { result.skipped.push({ id, name: id, reason: 'no documents for this entity' }); continue; }
    if (!statement || statement.contactType !== 'customer') { result.skipped.push({ id, name: id, reason: 'not a customer here' }); continue; }
    const name = String(statement.contact.name || id);
    const to = String(statement.contact.email || '').trim().toLowerCase();
    const currency = emailCurrency(statement.statement.currency, workspace);
    if (statement.endingBalanceCents <= 0) { result.skipped.push({ id, name, reason: 'nothing is open' }); continue; }
    if (statement.entity && statement.entity.accountBalanceCents < statement.endingBalanceCents) {
      result.skipped.push({ id, name, reason: `the whole account owes ${formatCurrency(statement.entity.accountBalanceCents, currency)}, less than this entity statement's ${formatCurrency(statement.endingBalanceCents, currency)}` });
      continue;
    }
    if (!isEmailShape(to)) { result.skipped.push({ id, name, reason: 'no email address' }); continue; }
    if (await isSuppressed(db, to)) { result.skipped.push({ id, name, reason: `${to} bounced or reported spam` }); continue; }
    const balance = formatCurrency(statement.endingBalanceCents, currency);
    const message = renderEmail(template, { company: String(workspace.name || ''), customer: name, amount: balance, amount_due: balance, number: statement.pdf.number });
    const paper = againstPreference(statement.contact);
    const logBase = { workspaceId: input.workspaceId, documentType: 'statement', documentId: id, customerId: id, template: 'statement', subject: message.subject, recipient: to, sentBy: input.system ? 'schedule' : input.uid, ...(paper ? { againstPreference: paper } : {}),
      period: { startDate: statement.scope.startDate, endDate: statement.scope.endDate }, ...(statement.entity ? { entity: statement.entity.label } : {}) };
    try {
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
    company: String(workspace.name || ''),
    vendor: String(vendor.name || payment.contactName || ''),
    customer: String(vendor.name || payment.contactName || ''),
    amount: formatCurrency(Number(payment.amountCents) || 0, currency),
    payment_date: String(payment.date || payment.paymentDate || '').slice(0, 10),
    paid_bills: labels.join(', ') || 'your invoice',
  };
  const message = renderEmail(resolveTemplate('remittance', workspace.emailTemplates as EmailTemplates | undefined), values);
  const paper = againstPreference(vendor);
  const logBase = { workspaceId: payment.workspaceId, documentType: 'payment', documentId: payment.id || '', template: 'remittance', subject: message.subject, recipient: to, sentBy: 'payment', ...(paper ? { againstPreference: paper } : {}) };
  try {
    const sent = await sendMail({ to, subject: message.subject, html: message.html, text: message.text });
    await logEmailEvent(db, { ...logBase, event: 'sent', provider: sent.provider, messageId: sent.messageId || null });
    return 'sent';
  } catch (err) {
    await logEmailEvent(db, { ...logBase, event: 'failed', error: err instanceof Error ? err.message.slice(0, 300) : String(err) }).catch(() => undefined);
    return 'failed';
  }
}
