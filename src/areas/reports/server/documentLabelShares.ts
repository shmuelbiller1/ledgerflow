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
import { shareOverLines } from '../../../kernel/templates/TransactionTemplates';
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

/** A part of a document, as a line the label filter can read. */
interface Part { line: TransactionLine; entry?: Transaction }
const whole = (cents: number) => ({ amountCents: cents, baseAmountCents: cents, exchangeRate: 1 });
const asLine = (cents: number, dimensions?: Record<string, string>): Part => ({ line: { accountId: '', ...whole(cents), ...(dimensions ? { dimensions } : {}) } as TransactionLine });
const centsOf = (part: Part) => part.line.baseAmountCents ?? part.line.amountCents;
const sum = (parts: readonly Part[]) => parts.reduce((total, part) => total + centsOf(part), 0);

/** Reads the entries once; then answers for each document what part of an amount of it meets the filter, undefined when none does. */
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

  const partsOf = (kind: LabelledDocuments, document: Document, totalBaseCents: number): Part[] => {
    const { type, sign, lines } = KINDS[kind];
    // the reversals are given too: they say which of its entries no longer stands
    const own = liveDocumentPostings(about.get(`${kind}/${document.id}`) ?? [], entry => entry.metadata?.type === type || Boolean(entry.metadata?.isReversal));
    const control = postedControl(own, chart, document)?.id;
    const held = own.flatMap(entry => (entry.lines ?? []).filter(line => line.accountId === control || (retained !== undefined && line.accountId === retained))
      .map((line): Part => ({ line: { ...line, ...whole(sign * lineAmount(line, entry, books.currency)) }, entry })));
    return held.length > 0 && sum(held) === totalBaseCents ? held
      : documentLabelWeights(document as unknown as Record<string, unknown>, lines, totalBaseCents).map(({ cents, dimensions }) => asLine(cents, dimensions));
  };
  const met = (parts: readonly Part[]): number | undefined => {
    const matched = parts.flatMap(({ line, entry }) => matchingParts(line, entry, labels));
    return matched.length ? matched.reduce((total, line) => total + (line.baseAmountCents ?? line.amountCents), 0) : undefined;
  };

  return {
    /** Of the whole document. */
    ofTotal(kind: LabelledDocuments, document: Document, totalBaseCents: number): number | undefined {
      if (totalBaseCents !== 0) return met(partsOf(kind, document, totalBaseCents));
      // a document of nothing has no amount to share, but its lines still say where it belongs: it is counted there
      const field = KINDS[kind].lines === 'invoice' ? 'items' : 'splits';
      const rows = (document as { items?: object[]; splits?: object[] })[field] ?? [];
      const each = documentLabelWeights({ [field]: rows.map(row => ({ ...row, amountCents: 1 })) }, KINDS[kind].lines, rows.length || 1);
      return met(each.map(({ dimensions }) => asLine(1, dimensions))) === undefined ? undefined : 0;
    },
    /**
     * Of what is still open. `taken`: what each settlement says it took, label by label. When that explains all that is
     * settled, the rest is exact; otherwise (settled before settlements said so) what is open is shared as the document was.
     */
    ofOpen(kind: LabelledDocuments, document: Document, totalBaseCents: number, openBaseCents: number, taken: ReadonlyArray<{ base: number; dimensions?: Record<string, string> }>): number | undefined {
      const parts = partsOf(kind, document, totalBaseCents);
      if (taken.reduce((total, part) => total + part.base, 0) === totalBaseCents - openBaseCents) {
        const settled = met(taken.map(part => asLine(part.base, part.dimensions)));
        const own = met(parts);
        return own === undefined && settled === undefined ? undefined : (own ?? 0) - (settled ?? 0);
      }
      const side = openBaseCents < 0 ? -1 : 1;
      const shares = shareOverLines(Math.abs(openBaseCents), parts.map(centsOf));
      return met(parts.map(({ line, entry }, i) => ({ line: { ...line, ...whole(side * shares[i]) }, entry })));
    },
  };
}
