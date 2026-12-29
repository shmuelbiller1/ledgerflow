/**
 * Tool `trace-document`: an invoice or bill with its entries, its payments, its credits and what is open.
 *
 * Everything is read from the same records the document screen shows, and the open amount is the
 * books' own `calculateAmountDue` — never a second calculation. The database is asked only for the
 * rows of this document, never for every entry, payment or credit of the books.
 */
import { z } from 'zod';
import type { Firestore } from '../../../server/db/firestore';
import { calculateAmountDue } from '../../../lib/documentMath';
import { heldBackCents, heldBackDay } from '../../sales/public';
import { isPostable } from '../../../lib/txFilters';
import { AgentGrantRefused } from '../../../server/auth/agentGrant';
import type { BooksToolsContext } from './booksTools';
import { appUrl, recordLink, textFor } from './booksTools';

export const traceDocumentInput = z.object({
  type: z.enum(['invoice', 'bill']).describe('The document to trace: an invoice or a bill'),
  id: z.string().min(1).max(200).describe('The document’s id'),
  locale: z.enum(['en', 'he', 'es']).optional()
    .describe('The language for the free-text in the answer; omit for English'),
}).strict();

export type TraceDocumentInput = z.infer<typeof traceDocumentInput>;

export interface TraceDocumentAnswer {
  tool: 'trace-document';
  currency: string;
  kind: 'invoice' | 'bill';
  document: {
    id: string;
    number?: string;
    status: string;
    date: string | null;
    dueDate: string | null;
    amountCents: number;
    amountPaidCents: number;
    openCents: number;
    heldBackCents: number | null;
    heldBackDay: string | null;
    currency?: string;
    exchangeRate?: number;
    taxAmountCents?: number;
    writtenOffCents?: number;
    linkedParty?: string;
  };
  entries: Array<{
    id: string;
    date: string;
    description: string;
    totalAmountCents: number | null;
    currency?: string;
    lines: number;
    link: string;
  }>;
  payments: Array<{
    id: string;
    number?: string;
    date: string;
    amountCents: number;
    currency?: string;
    method: string;
    reference?: string;
    allocations: Array<{ documentId: string; amountCents: number }>;
    link: string;
  }>;
  credits: Array<{
    id: string;
    number?: string;
    date: string;
    status: string;
    amountCents: number;
    currency?: string;
    remainingCents: number;
    refundedCents?: number;
    reason?: string;
    link: string;
  }>;
  links: { document: string; party: string | null };
  note: string;
}

const SIDE = {
  invoice: { collection: 'invoices', credits: 'creditNotes', creditsType: 'creditNote' as const, partyCollection: 'customers', partyType: 'customer' as const, directKey: 'invoiceId', creditKey: 'invoiceId', partyNameKey: 'customerName', partyIdKey: 'customerId' },
  bill: { collection: 'bills', credits: 'vendorCredits', creditsType: 'vendorCredit' as const, partyCollection: 'vendors', partyType: 'vendor' as const, directKey: 'billId', creditKey: 'billId', partyNameKey: 'vendorName', partyIdKey: 'vendorId' },
} as const;

type Row = Record<string, unknown> & { id: string };

export async function runTraceDocument(db: Firestore, ctx: BooksToolsContext, input: TraceDocumentInput): Promise<TraceDocumentAnswer> {
  const side = SIDE[input.type];
  const docSnap = await db.collection(side.collection).doc(input.id).get();
  const document: Row | null = docSnap.exists ? { ...(docSnap.data() as Record<string, unknown>), id: docSnap.id } : null;
  if (!document || String(document.workspaceId ?? '') !== ctx.workspaceId) {
    throw notFound(input.type, input.id);
  }
  const partyId = String(document[side.partyIdKey] ?? '');
  const partyName = String(document[side.partyNameKey] ?? '') || null;

  // the entries that posted this document, on the same metadata rule the posting side uses
  const entrySnap = await db.collection('transactions')
    .where('workspaceId', '==', ctx.workspaceId)
    .where(`metadata.${side.directKey}`, '==', input.id)
    .get();
  const entries = entrySnap.docs
    .map(doc => ({ ...doc.data(), id: doc.id }) as Row)
    .filter(tx => isPostable(tx as never))
    .sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')));

  // the payments allocated to this document, found through their allocation rows
  const allocationSnap = await db.collection('paymentAllocations')
    .where('workspaceId', '==', ctx.workspaceId)
    .where('documentId', '==', input.id)
    .get();
  const liveAllocations = allocationSnap.docs
    .map(doc => doc.data() as Record<string, unknown>)
    .filter(row => row.kind !== 'reversal' && !row.reversedBy && typeof row.sourceId === 'string' && row.sourceId);
  const paymentIds = [...new Set(liveAllocations
    .filter(row => (row.sourceType === undefined || row.sourceType === 'payment') && row.kind !== 'credit')
    .map(row => String(row.sourceId)))];
  const paymentSnaps = paymentIds.length
    ? await db.getAll(...paymentIds.map(id => db.collection('payments').doc(id)))
    : [];
  const payments = paymentSnaps
    .filter(snap => snap.exists && String((snap.data() as Record<string, unknown> | undefined)?.workspaceId ?? '') === ctx.workspaceId)
    .map(snap => ({ ...(snap.data() as Record<string, unknown>), id: snap.id }) as Row)
    .filter(payment => Array.isArray(payment.allocations)
      && (payment.allocations as Array<{ documentId?: unknown }>).some(allocation => allocation.documentId === input.id))
    .sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')));

  // the credits against this document: its own document link and credits applied to it through allocation rows
  const creditSnap = await db.collection(side.credits)
    .where('workspaceId', '==', ctx.workspaceId)
    .where(side.creditKey, '==', input.id)
    .get();
  const creditsById = new Map<string, Row>();
  for (const doc of creditSnap.docs) {
    const credit = { ...doc.data(), id: doc.id } as Row;
    if (String(credit[side.creditKey] ?? '') === input.id) creditsById.set(credit.id, credit);
  }
  const appliedCreditIds = [...new Set(liveAllocations
    .filter(row => row.kind === 'credit' && (row.sourceType === undefined || row.sourceType === side.creditsType))
    .map(row => String(row.sourceId)))].filter(id => !creditsById.has(id));
  if (appliedCreditIds.length) {
    const creditSnaps = await db.getAll(...appliedCreditIds.map(id => db.collection(side.credits).doc(id)));
    for (const snap of creditSnaps) {
      if (!snap.exists) continue;
      const credit = { ...(snap.data() as Record<string, unknown>), id: snap.id } as Row;
      if (String(credit.workspaceId ?? '') === ctx.workspaceId) creditsById.set(credit.id, credit);
    }
  }
  const credits = [...creditsById.values()].sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')));

  const held = input.type === 'invoice' ? heldBackCents(document as never) : 0;
  const heldDay = input.type === 'invoice' ? heldBackDay(document as never) : '';
  const date = typeof document.date === 'string' ? document.date.slice(0, 10)
    : typeof document.issueDate === 'string' ? document.issueDate.slice(0, 10) : null;
  const app = appUrl();

  return {
    tool: 'trace-document',
    currency: ctx.currency,
    kind: input.type,
    document: {
      id: document.id || input.id,
      ...(document.number ? { number: String(document.number) } : {}),
      status: String(document.status ?? 'unknown'),
      date: date ?? null,
      dueDate: typeof document.dueDate === 'string' && document.dueDate ? document.dueDate.slice(0, 10) : null,
      amountCents: Number(document.amountCents) || 0,
      amountPaidCents: Number(document.amountPaidCents) || 0,
      openCents: calculateAmountDue(document as never),
      heldBackCents: input.type === 'invoice' ? held : null,
      heldBackDay: heldDay || null,
      ...(document.currency ? { currency: String(document.currency) } : {}),
      ...(typeof document.exchangeRate === 'number' ? { exchangeRate: document.exchangeRate } : {}),
      ...(typeof document.taxAmountCents === 'number' ? { taxAmountCents: document.taxAmountCents } : {}),
      ...(typeof document.writtenOffCents === 'number' ? { writtenOffCents: document.writtenOffCents } : {}),
      ...(partyName ? { linkedParty: partyName } : {}),
    },
    entries: entries.map(tx => ({
      id: tx.id,
      date: String(tx.date ?? '').slice(0, 10),
      description: String(tx.description ?? ''),
      totalAmountCents: typeof tx.totalAmountCents === 'number' ? tx.totalAmountCents : null,
      ...(tx.currency ? { currency: String(tx.currency) } : {}),
      lines: Array.isArray(tx.lines) ? tx.lines.length : 0,
      link: recordLink(app, 'transaction', tx.id),
    })),
    payments: payments.map(payment => ({
      id: payment.id,
      ...(payment.number ? { number: String(payment.number) } : {}),
      date: String(payment.date ?? '').slice(0, 10),
      amountCents: Number(payment.amountCents) || 0,
      ...(payment.currency ? { currency: String(payment.currency) } : {}),
      method: String(payment.method ?? ''),
      ...(payment.reference ? { reference: String(payment.reference) } : {}),
      allocations: (payment.allocations as Array<{ documentId?: unknown; amountCents?: unknown }>)
        .filter(a => a.documentId === input.id)
        .map(a => ({ documentId: input.id, amountCents: Number(a.amountCents) || 0 })),
      link: recordLink(app, 'payment', payment.id),
    })),
    credits: credits.map(credit => ({
      id: credit.id,
      ...(credit.number ? { number: String(credit.number) } : {}),
      date: String(credit.date ?? '').slice(0, 10),
      status: String(credit.status ?? 'unknown'),
      amountCents: Number(credit.amountCents) || 0,
      ...(credit.currency ? { currency: String(credit.currency) } : {}),
      remainingCents: Number(credit.remainingCents) || 0,
      ...(typeof credit.refundedCents === 'number' ? { refundedCents: credit.refundedCents } : {}),
      ...(credit.reason ? { reason: String(credit.reason) } : {}),
      link: recordLink(app, side.creditsType, credit.id),
    })),
    links: {
      document: recordLink(app, input.type, input.id),
      party: partyId ? recordLink(app, side.partyType, partyId) : null,
    },
    note: textFor('The entries, payments and credits of this document, exactly as the document screen shows them; nothing is changed.', input.locale ?? 'en'),
  };
}

function notFound(type: string, id: string): Error {
  return new AgentGrantRefused(`No such ${type}: ${id}`, 404, 'NOT_FOUND');
}
