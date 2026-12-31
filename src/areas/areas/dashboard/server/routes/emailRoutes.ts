import express from 'express';
import crypto from 'crypto';
import { nonempty, trimmedNonempty, id200, z } from '../../lib/validation';
import { LANGUAGES } from '../../locales/config';
import { getDb } from '../db/firestore';
import { getTrustedAppUrl } from '../utils/urlHelper';
import { notify } from '../services/notificationService';
import { EmailSendError, reconcileDunning, customerEmailLog, emailInvoice, emailLog, emailStatements, logEmailEvent, recordInvoiceEmailState } from '../services/documentEmailService';
import { redactForLogs } from '../../lib/logRedaction';

/**
 * Emails to customers, mounted at /api/v1/workspaces/:workspaceId/emails (workspaceRoutes.ts,
 * members; sending checks the writer role in documentEmailService.ts).
 */
export const emailRouter = express.Router({ mergeParams: true });

type AuthedRequest = express.Request & { user: { uid: string; email?: string } };

const sendSchema = z.object({
  template: z.enum(['invoice', 'reminder', 'dunning']).default('invoice'),
  language: z.enum(LANGUAGES).optional(),
  to: z.string().email().max(200).optional(),
  subject: z.string().max(200).optional(),
  body: z.string().max(5000).optional(),
  reconciliation: z.object({ claimId: nonempty.max(100), sent: z.boolean(), evidence: trimmedNonempty.max(1000) }).strict().optional(),
}).strict();

emailRouter.post('/invoices/:invoiceId', async (req, res) => {
  const { workspaceId, invoiceId } = req.params as Record<string, string>;
  try {
    const { reconciliation, ...body } = sendSchema.parse(req.body);
    if (reconciliation) {
      const actor = (req as unknown as AuthedRequest).user;
      await reconcileDunning(getDb(), workspaceId, actor.uid, reconciliation.claimId, reconciliation.sent, reconciliation.evidence, invoiceId, actor.email || '');
      return res.json({ status: 'success' });
    }
    const result = await emailInvoice(getDb(), { workspaceId, invoiceId, uid: (req as unknown as AuthedRequest).user.uid, baseUrl: getTrustedAppUrl(req), ...body });
    res.json({ status: 'success', ...result });
  } catch (err) {
    if (err instanceof z.ZodError) return res.status(400).json({ status: 'error', message: 'Invalid request', details: err.issues });
    if (err instanceof EmailSendError) return res.status(err.status).json({ status: 'error', message: err.message });
    console.error('[The email could not be sent]', redactForLogs(err instanceof Error ? err.message : String(err)));
    res.status(500).json({ status: 'error', message: 'The email could not be sent' });
  }
});

// BE-07: statements to many customers at once (all active ones when no ids are given)
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
// ISS-141: an optional period, like the statement screen's (opening balance, then that period)
// C-78: and optionally one entity label, as the statement screen's picker (statementByEntity.ts)
const statementsSchema = z.object({ customerIds: z.array(id200).max(1000).optional(), startDate: isoDate.optional(), endDate: isoDate.optional(), entity: z.string().trim().min(1).max(200).optional() }).strict();

emailRouter.post('/statements', async (req, res) => {
  const { workspaceId } = req.params as Record<string, string>;
  try {
    const body = statementsSchema.parse(req.body);
    const result = await emailStatements(getDb(), { workspaceId, uid: (req as unknown as AuthedRequest).user.uid, ...body });
    res.json({ status: 'success', ...result });
  } catch (err) {
    if (err instanceof z.ZodError) return res.status(400).json({ status: 'error', message: 'Invalid request', details: err.issues });
    if (err instanceof EmailSendError) return res.status(err.status).json({ status: 'error', message: err.message });
    console.error('[The statements could not be sent]', redactForLogs(err instanceof Error ? err.message : String(err)));
    res.status(500).json({ status: 'error', message: 'The statements could not be sent' });
  }
});

const logQuerySchema = z.object({
  scope: z.enum(['document', 'customer']).default('document'),
});

emailRouter.get('/log/:documentId', async (req, res) => {
  const { workspaceId, documentId } = req.params as Record<string, string>;
  try {
    const { scope } = logQuerySchema.parse(req.query);
    const events = scope === 'customer'
      ? await customerEmailLog(getDb(), workspaceId, documentId)
      : await emailLog(getDb(), workspaceId, documentId);
    res.json({ status: 'success', events });
  } catch (err) {
    if (err instanceof z.ZodError) return res.status(400).json({ status: 'error', message: 'Invalid request', details: err.issues });
    console.error('[The send log could not be loaded]', redactForLogs(err instanceof Error ? err.message : String(err)));
    res.status(500).json({ status: 'error', message: 'The send log could not be loaded' });
  }
});

/**
 * Delivery reports from the email provider (BL-01): bounces and spam complaints are logged, and
 * that address is then skipped (suppression list). Public URL, protected by a shared secret in the
 * `X-Email-Webhook-Secret` request header only (EMAIL_WEBHOOK_SECRET); a token in the query string is
 * ignored. The provider sends that header on its delivery-report webhook POST (configure a custom
 * webhook header with the secret; if the provider cannot set one, a proxy in front adds it).
 * Never log the secret value. Understands Resend, Postmark and SendGrid report formats.
 */
export const emailWebhookRouter = express.Router();

type Report = { event: 'bounced' | 'complaint' | 'delivered'; recipient: string; messageId?: string };

export function parseProviderReports(payload: unknown): Report[] {
  const out: Report[] = [];
  const add = (event: Report['event'] | null, recipient: unknown, messageId?: unknown) => {
    if (event && typeof recipient === 'string' && recipient.includes('@')) out.push({ event, recipient: recipient.toLowerCase(), messageId: messageId ? String(messageId) : undefined });
  };
  if (Array.isArray(payload)) {
    // SendGrid: [{ event: 'bounce' | 'dropped' | 'spamreport' | 'delivered', email, sg_message_id }]
    for (const raw of payload as unknown[]) {
      if (!raw || typeof raw !== 'object') continue;
      const e = raw as Record<string, unknown>;
      const kind = e.event === 'bounce' || e.event === 'dropped' ? 'bounced' : e.event === 'spamreport' ? 'complaint' : e.event === 'delivered' ? 'delivered' : null;
      add(kind, e.email, String(e.sg_message_id || '').split('.')[0] || undefined);
    }
    return out;
  }
  const p = (payload || {}) as Record<string, unknown>;
  if (typeof p.type === 'string' && p.data && typeof p.data === 'object') {
    // Resend: { type: 'email.bounced' | 'email.complained' | 'email.delivered', data: { to: [..], email_id } }
    const data = p.data as Record<string, unknown>;
    const kind = p.type === 'email.bounced' ? 'bounced' : p.type === 'email.complained' ? 'complaint' : p.type === 'email.delivered' ? 'delivered' : null;
    for (const to of Array.isArray(data.to) ? data.to : [data.to]) add(kind, to, data.email_id);
    return out;
  }
  if (typeof p.RecordType === 'string') {
    // Postmark: { RecordType: 'Bounce' | 'SpamComplaint' | 'Delivery', Email / Recipient, MessageID }
    const kind = p.RecordType === 'Bounce' ? 'bounced' : p.RecordType === 'SpamComplaint' ? 'complaint' : p.RecordType === 'Delivery' ? 'delivered' : null;
    add(kind, p.Email || p.Recipient, p.MessageID);
  }
  return out;
}

function tokenOk(provided: unknown): boolean {
  const secret = process.env.EMAIL_WEBHOOK_SECRET;
  if (!secret || typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

emailWebhookRouter.post('/', async (req, res) => {
  // Header only: URLs with tokens may also be recorded by upstream HTTP proxies.
  if (!tokenOk(req.get('x-email-webhook-secret'))) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
  const db = getDb();
  const reports = parseProviderReports(req.body);
  let recorded = 0;
  for (const r of reports) {
    try {
      // DEF-089 (SEC-9 replay): providers retry delivery reports. A (messageId,event,recipient)
      // triple is recorded once — a retried report answers success without writing a duplicate
      // row. The recipient is part of the key because one provider report can carry several
      // addresses for the same message (Resend `data.to`), and every address must keep its own
      // log row so bounce/complaint suppression stays per-address. Reports without a message id
      // still dedupe on (event,recipient) with a null messageId. The bounced/complaint
      // notification below keeps its own eventKey idempotency on top of this.
      const alreadyLogged = r.messageId
        ? await db.collection('emailEvents')
          .where('messageId', '==', r.messageId).where('event', '==', r.event)
          .where('recipient', '==', r.recipient).limit(1).get()
        : await db.collection('emailEvents')
          .where('messageId', '==', null).where('event', '==', r.event)
          .where('recipient', '==', r.recipient).limit(1).get();
      if (!alreadyLogged.empty) continue;
      // Tie the report to the workspace and document of the email it is about (our send log)
      const sent = r.messageId
        ? (await db.collection('emailEvents').where('messageId', '==', r.messageId).where('event', '==', 'sent').limit(1).get()).docs[0]?.data()
        : undefined;
      await logEmailEvent(db, {
        event: r.event, recipient: r.recipient, messageId: r.messageId || null,
        workspaceId: sent?.workspaceId || null, documentType: sent?.documentType || null, documentId: sent?.documentId || null,
      });
      recorded += 1;
      if (sent?.workspaceId && sent?.documentType === 'invoice' && sent?.documentId) {
        const state = r.event === 'delivered' ? 'arrived' : 'bounced';
        await recordInvoiceEmailState(db, String(sent.workspaceId), String(sent.documentId), state, new Date().toISOString(), r.messageId || null);
      }
      if (sent?.workspaceId && (r.event === 'bounced' || r.event === 'complaint')) {
        await notify(db, {
          workspaceId: String(sent.workspaceId), kind: 'email.bounced',
          title: r.event === 'bounced' ? `Email to ${r.recipient} bounced` : `${r.recipient} marked an email as spam`,
          message: `${String(sent.subject || 'An email')}. That address won't be emailed again until the customer's email is changed.`,
          eventKey: `email.${r.event}:${r.messageId || r.recipient}`, recordId: sent.documentId ? String(sent.documentId) : undefined,
        });
      }
    } catch (err) {
      console.error('[The email delivery report could not be recorded]', redactForLogs(err instanceof Error ? err.message : String(err)));
    }
  }
  res.json({ status: 'success', recorded });
});
