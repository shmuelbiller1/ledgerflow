/**
 * The part of an invoice, bill or credit that carries the labels of a filter, in the books' currency. The document's own
 * entry says it: what it put on the receivable (payable) account under each label, tax included. A credit has no lines of
 * its own, so only its entry knows which branches it took back. Where the entry does not add up to the document (an imported
 * balance), the document is shared by its own lines. The parts always add up to the document, so a report asked for every
 * value of a label, and for the lines without one, adds up to the report without a filter.
 */
import { matchingParts, type ResolvedLabelExpression } from '../../../lib/labelExpression';
import { postedControl } from '../../../lib/postedControl';
import { findRetainageReceivable } from '../../../lib/retainageAccount';
import { lineAmount } from '../../../lib/txFilters';
import type { Firestore } from '../../../server/db/firestore';
import { documentLabelWeights } from '../../../server/services/openAmounts';
import { loadWorkspaceCollection } from '../../../server/services/registeredReportCore';
import { liveDocumentPostings } from '../../../services/ledgerPost/postingCore';
import type { ChartAccount, Transaction, TransactionLine } from '../../../types';

const KINDS = {
  invoices: { type: 'invoice-accrual', key: 'invoiceId', sign: 1, lines: 'invoice' },
  creditNotes: { type: 'credit-note-issuance', key: 'creditNoteId', sign: -1, lines: 'invoice' },
  bills: { type: 'bill-accrual', key: 'billId', sign: -1, lines: 'bill' },
  vendorCredits: { type: 'vendor-credit-issuance', key: 'vendorCreditId', sign: 1, lines: 'bill' },
} as const;
export type LabelledDocuments = keyof typeof KINDS;
interface Document { id: string; amountCents?: number; retainageCents?: number }

/** Reads the entries once; then answers for each document what part of its total meets the filter, undefined when none does. */
export async function documentLabelShares(db: Firestore, workspaceId: string, books: { currency: string; mappings?: Record<string, string> }, labels: ResolvedLabelExpression) {
  const [entries, chart] = await Promise.all([loadWorkspaceCollection<Transaction>(db, 'transactions', workspaceId), loadWorkspaceCollection<ChartAccount>(db, 'chartAccounts', workspaceId)]);
  const retained = findRetainageReceivable(chart, books.mappings)?.id;
  const about = new Map<string, Transaction[]>();
  for (const entry of entries) for (const [kind, { key }] of Object.entries(KINDS)) {
    const id = entry.metadata?.[key];
    if (typeof id !== 'string' || !id) continue;
    const known = about.get(`${kind}/${id}`);
    if (known) known.push(entry); else about.set(`${kind}/${id}`, [entry]);
  }
  return (kind: LabelledDocuments, document: Document, totalBaseCents: number): number | undefined => {
    const { type, sign, lines } = KINDS[kind];
    // the reversals are given too: they say which of its entries no longer stands
    const own = liveDocumentPostings(about.get(`${kind}/${document.id}`) ?? [], entry => entry.metadata?.type === type || Boolean(entry.metadata?.isReversal));
    const control = postedControl(own, chart, document)?.id;
    const held = own.flatMap(entry => (entry.lines ?? []).filter(line => line.accountId === control || (retained !== undefined && line.accountId === retained))
      .map(line => ({ line, entry, cents: sign * lineAmount(line, entry, books.currency) })));
    const whole = (cents: number) => ({ amountCents: cents, baseAmountCents: cents, exchangeRate: 1 });
    // a document of nothing has no amount to share, but its lines still say where it belongs: it is counted there
    if (totalBaseCents === 0) {
      const rows = (document as { items?: object[]; splits?: object[] })[lines === 'invoice' ? 'items' : 'splits'] ?? [];
      const each = documentLabelWeights({ [lines === 'invoice' ? 'items' : 'splits']: rows.map(row => ({ ...row, amountCents: 1 })) }, lines, rows.length || 1);
      return each.some(({ dimensions }) => matchingParts({ accountId: '', ...whole(1), ...(dimensions ? { dimensions } : {}) } as TransactionLine, undefined, labels).length > 0) ? 0 : undefined;
    }
    const parts: Array<{ line: TransactionLine; entry?: Transaction }> = held.length > 0 && held.reduce((sum, part) => sum + part.cents, 0) === totalBaseCents
      ? held.map(({ line, entry, cents }) => ({ line: { ...line, ...whole(cents) }, entry }))
      : documentLabelWeights(document as unknown as Record<string, unknown>, lines, totalBaseCents).map(({ cents, dimensions }) => ({ line: { accountId: '', ...whole(cents), ...(dimensions ? { dimensions } : {}) } as TransactionLine }));
    const matched = parts.flatMap(({ line, entry }) => matchingParts(line, entry, labels));
    return matched.length ? matched.reduce((sum, line) => sum + (line.baseAmountCents ?? line.amountCents), 0) : undefined;
  };
}
