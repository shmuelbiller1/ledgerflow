import crypto from 'node:crypto';
import { documentCurrency } from '../../lib/bookCurrency';
import type { DocumentData, DocumentReference, Firestore } from '../db/firestore';
import { calculateAmountDue } from '../../lib/documentMath';
import { formatMoney as formatCurrency } from '../../lib/moneyFormat';
import { logger } from '../utils/logger';
import { notify } from './notificationService';

/**
 * "The customer opened the invoice" (S-02). When the invoice's own page (/i/<pay token>) is opened,
 * the invoice keeps when it was first and last seen and how often (at most one count an hour), and
 * the first time the people who keep the books are notified. Never breaks the page: failures are
 * logged and ignored. The app itself never opens this page, so a view is the customer's.
 */
const HOUR_MS = 60 * 60 * 1000;

/**
 * CC-01: the link in an email carries that email's row in the send log, so opening it says who opened the invoice. Kept
 * as one row per person in the same log ("opened", the last time, how many times), at most one count an hour. A link
 * without it, or with one of another invoice, is an opening by nobody in particular. Never breaks the page.
 */
export async function recordOpenedBy(db: Firestore, invoiceId: string, invoice: DocumentData, eventId: unknown, now = new Date()): Promise<'recorded' | 'skipped'> {
  try {
    if (typeof eventId !== 'string' || !/^[\w-]{8,100}$/.test(eventId)) return 'skipped';
    const sent = (await db.collection('emailEvents').doc(eventId).get()).data();
    if (!sent || sent.workspaceId !== invoice.workspaceId || sent.documentId !== invoiceId || sent.event !== 'sent' || !sent.recipient) return 'skipped';
    const id = `opened-${crypto.createHash('sha256').update(JSON.stringify([invoice.workspaceId, invoiceId, sent.recipient])).digest('hex')}`;
    const ref = db.collection('emailEvents').doc(id);
    return await db.runTransaction(async t => {
      const before = (await t.get(ref)).data();
      if (before && now.getTime() - Date.parse(String(before.timestamp)) < HOUR_MS) return 'skipped' as const;
      const at = now.toISOString();
      t.set(ref, {
        id, workspaceId: invoice.workspaceId, documentType: 'invoice', documentId: invoiceId, invoiceId, ...(sent.customerId ? { customerId: sent.customerId } : {}),
        event: 'opened', recipient: sent.recipient, firstAt: before?.firstAt || at, times: (Number(before?.times) || 0) + 1, timestamp: at,
      });
      return 'recorded' as const;
    });
  } catch (err) {
    logger.warn('could not record who opened an invoice', { invoiceId, error: err instanceof Error ? err.message : String(err) });
    return 'skipped';
  }
}

export async function recordInvoiceView(db: Firestore, ref: DocumentReference, invoice: DocumentData, now = new Date()): Promise<'first' | 'again' | 'skipped'> {
  try {
    const first = !invoice.viewedAt;
    const last = typeof invoice.lastViewedAt === 'string' ? Date.parse(invoice.lastViewedAt) : 0;
    if (!first && now.getTime() - last < HOUR_MS) return 'skipped';
    const at = now.toISOString();
    await ref.update({ ...(first ? { viewedAt: at } : {}), lastViewedAt: at, viewCount: (Number(invoice.viewCount) || 0) + 1 });
    if (first && typeof invoice.workspaceId === 'string') {
      const who = String(invoice.customerName || 'The customer');
      const number = String(invoice.number || ref.id);
      const due = calculateAmountDue(invoice as never);
      await notify(db, {
        workspaceId: invoice.workspaceId, kind: 'invoice.viewed', title: `${who} opened invoice ${number}`,
        message: due > 0 ? `${formatCurrency(due, documentCurrency(invoice, null))} is still due${invoice.dueDate ? ` by ${String(invoice.dueDate).slice(0, 10)}` : ''}.` : 'It is paid.',
        eventKey: `invoice-viewed:${ref.id}`, recordId: ref.id,
      });
    }
    return first ? 'first' : 'again';
  } catch (err) {
    logger.warn('could not record an invoice view', { invoiceId: ref.id, error: err instanceof Error ? err.message : String(err) });
    return 'skipped';
  }
}
