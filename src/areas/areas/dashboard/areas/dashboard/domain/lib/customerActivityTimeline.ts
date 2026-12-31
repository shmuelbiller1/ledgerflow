import { calculateAmountDue } from './documentMath';
import { invoiceDunningLog } from './dunningLetters';
import type { Customer, Invoice, Payment } from '../types';

export type CustomerActivityKind = 'invoice' | 'payment' | 'email' | 'note';

export interface CustomerEmailEventInput {
  id?: string;
  documentId?: string | null;
  documentType?: string | null;
  invoiceNumber?: string | null;
  dunningStep?: number | null;
  event: string;
  recipient?: string | null;
  subject?: string | null;
  template?: string | null;
  error?: string | null;
  timestamp: string;
}

export interface CustomerActivityItem {
  id: string;
  kind: CustomerActivityKind;
  /** ISO date or timestamp (`YYYY-MM-DD` or full ISO-8601) used for display and chronological sort. */
  at: string;
  /** Normalized sort key (`YYYY-MM-DDTHH:mm:ss.sssZ` shape) so date-only and full timestamps order deterministically. */
  sortKey: string;
  // Invoice / Payment money fields (always accompanied by explicit currency)
  amountCents?: number;
  openCents?: number;
  currency?: string;
  status?: string;
  invoiceNumber?: string;
  dueDate?: string;
  paymentMethod?: string;
  paymentReference?: string;
  // Email fields
  emailEvent?: string;
  emailTemplate?: string | null;
  emailSubject?: string | null;
  emailRecipient?: string | null;
  emailError?: string | null;
  dunningStep?: number | null;
  // Note fields
  noteText?: string;
  noteAuthor?: string;
}

function normalizeSortKey(raw: string | undefined | null): { at: string; sortKey: string } | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return { at: trimmed, sortKey: `${trimmed}T00:00:00.000Z` };
  }
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) {
    return { at: trimmed, sortKey: new Date(parsed).toISOString() };
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    const day = trimmed.slice(0, 10);
    return { at: day, sortKey: `${day}T00:00:00.000Z` };
  }
  return null;
}

export interface BuildCustomerActivityTimelineInput {
  customer: Customer;
  invoices: Invoice[];
  payments: Payment[];
  emailEvents?: CustomerEmailEventInput[];
  baseCurrency: string;
}

/**
 * A-180: Unified chronological customer activity timeline combining invoices, received payments,
 * sent/delivered/bounced emails (server `emailEvents` + per-invoice metadata fallbacks), and `noteLog` entries.
 */
export function buildCustomerActivityTimeline(input: BuildCustomerActivityTimelineInput): CustomerActivityItem[] {
  const { customer, invoices, payments, emailEvents = [], baseCurrency } = input;
  const homeCurrency = baseCurrency.trim().toUpperCase();
  const out: CustomerActivityItem[] = [];

  const customerInvoices = invoices.filter(inv => inv.customerId === customer.id);
  const invNumberById = new Map<string, string>();
  for (const inv of customerInvoices) {
    invNumberById.set(inv.id, inv.number || inv.id);
  }

  // 1. Invoices
  for (const inv of customerInvoices) {
    const ts = normalizeSortKey(inv.date || inv.createdAt);
    if (!ts) continue;
    const invCurrency = (inv.currency || homeCurrency).trim().toUpperCase();
    const isVoidOrCancelled = inv.status === 'void' || inv.status === 'cancelled' || inv.status === 'draft';
    const openCents = isVoidOrCancelled ? 0 : Math.max(0, calculateAmountDue(inv));
    out.push({
      id: `invoice:${inv.id}`,
      kind: 'invoice',
      at: ts.at,
      sortKey: ts.sortKey,
      amountCents: Number(inv.amountCents) || 0,
      openCents,
      currency: invCurrency,
      status: inv.status || 'pending',
      invoiceNumber: inv.number || inv.id,
      dueDate: inv.dueDate ? inv.dueDate.slice(0, 10) : undefined,
    });
  }

  // 2. Payments received from this customer
  for (const pmt of payments) {
    if (pmt.contactId !== customer.id || pmt.direction !== 'received' || pmt.status === 'void') continue;
    const ts = normalizeSortKey(pmt.date || pmt.createdAt);
    if (!ts) continue;
    const pmtCurrency = (pmt.currency || homeCurrency).trim().toUpperCase();
    out.push({
      id: `payment:${pmt.id}`,
      kind: 'payment',
      at: ts.at,
      sortKey: ts.sortKey,
      amountCents: Number(pmt.amountCents) || 0,
      currency: pmtCurrency,
      status: pmt.status || 'posted',
      paymentMethod: pmt.method,
      paymentReference: pmt.reference || undefined,
    });
  }

  // 3. Emails (server emailEvents, plus deduplicated fallback from invoice metadata for offline/guest books)
  const serverInvoiceDunningKeys = new Set<string>();
  const serverInvoiceHasSend = new Set<string>();
  for (let i = 0; i < emailEvents.length; i++) {
    const ev = emailEvents[i];
    const ts = normalizeSortKey(ev.timestamp);
    if (!ts) continue;
    const docId = ev.documentId ? String(ev.documentId) : null;
    if (docId) {
      serverInvoiceHasSend.add(docId);
      if (ev.template === 'dunning' && typeof ev.dunningStep === 'number') {
        serverInvoiceDunningKeys.add(`${docId}:${ev.dunningStep}`);
      }
    }
    const invNum = ev.invoiceNumber || (docId && invNumberById.get(docId)) || null;
    out.push({
      id: `email:${ev.id || `${ts.sortKey}:${i}`}`,
      kind: 'email',
      at: ts.at,
      sortKey: ts.sortKey,
      invoiceNumber: invNum || undefined,
      emailEvent: ev.event || 'sent',
      emailTemplate: ev.template || null,
      emailSubject: ev.subject || null,
      emailRecipient: ev.recipient || null,
      emailError: ev.error || null,
      dunningStep: typeof ev.dunningStep === 'number' ? ev.dunningStep : null,
    });
  }

  for (const inv of customerInvoices) {
    const dunningEntries = invoiceDunningLog(inv);
    for (const entry of dunningEntries) {
      if (serverInvoiceDunningKeys.has(`${inv.id}:${entry.step}`)) continue;
      const ts = normalizeSortKey(entry.sentAt);
      if (!ts) continue;
      out.push({
        id: `email:dunning:${inv.id}:${entry.step}`,
        kind: 'email',
        at: ts.at,
        sortKey: ts.sortKey,
        invoiceNumber: inv.number || inv.id,
        emailEvent: 'sent',
        emailTemplate: 'dunning',
        emailRecipient: entry.recipient || null,
        dunningStep: entry.step,
      });
    }
    const meta = (inv as Invoice & { metadata?: Record<string, unknown> }).metadata;
    if (meta && typeof meta.lastSentAt === 'string' && !serverInvoiceHasSend.has(inv.id) && dunningEntries.length === 0) {
      const ts = normalizeSortKey(meta.lastSentAt);
      if (ts) {
        out.push({
          id: `email:meta:${inv.id}:${ts.sortKey}`,
          kind: 'email',
          at: ts.at,
          sortKey: ts.sortKey,
          invoiceNumber: inv.number || inv.id,
          emailEvent: 'sent',
          emailTemplate: typeof meta.lastReminderAt === 'string' && meta.lastReminderAt === meta.lastSentAt ? 'reminder' : 'invoice',
          emailRecipient: typeof meta.sentTo === 'string' ? meta.sentTo : null,
        });
      }
    }
  }

  // 4. Customer notes (noteLog Y-25, plus legacy customer.notes string if noteLog is empty)
  const noteLog = Array.isArray(customer.noteLog) ? customer.noteLog : [];
  for (const note of noteLog) {
    if (!note || typeof note.text !== 'string' || !note.text.trim()) continue;
    const ts = normalizeSortKey(note.at);
    if (!ts) continue;
    out.push({
      id: `note:${note.id || ts.sortKey}`,
      kind: 'note',
      at: ts.at,
      sortKey: ts.sortKey,
      noteText: note.text.trim(),
      noteAuthor: note.by || undefined,
    });
  }
  if (noteLog.length === 0 && typeof customer.notes === 'string' && customer.notes.trim()) {
    const legacyCreatedAt = (customer as Customer & { createdAt?: string }).createdAt;
    const fallbackTs = normalizeSortKey(legacyCreatedAt) || { at: '1970-01-01', sortKey: '1970-01-01T00:00:00.000Z' };
    out.push({
      id: `note:legacy:${customer.id}`,
      kind: 'note',
      at: fallbackTs.at,
      sortKey: fallbackTs.sortKey,
      noteText: customer.notes.trim(),
    });
  }

  return out.sort((a, b) => b.sortKey.localeCompare(a.sortKey) || a.id.localeCompare(b.id));
}
