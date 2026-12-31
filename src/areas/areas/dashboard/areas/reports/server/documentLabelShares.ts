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
import { labelKey, shareOverLines } from '../../../kernel/templates/TransactionTemplates';
import type { Settled } from './settledLabels';
import { baseOf, takeParts, takeRecorded, type OpenPart } from '../../../lib/openParts';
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
/** The line of a document's own entry that holds its tax, as `TransactionTemplates` and the posting of credits write it. */
const TAX_LINE = /^(?:Sales tax collected on Invoice|Input tax (?:recoverable on|—) Bill|Sales tax reversed by the credit|Input tax reversed by the credit)\b/;
interface Document { id: string; amountCents?: number; retainageCents?: number }

/** A part of a document, as a line the label filter can read. */
interface Part { line: TransactionLine; entry?: Transaction }
const whole = (cents: number) => ({ amountCents: cents, baseAmountCents: cents, exchangeRate: 1 });
const asLine = (cents: number, dimensions?: Record<string, string>): Part => ({ line: { accountId: '', ...whole(cents), ...(dimensions ? { dimensions } : {}) } as TransactionLine });
const centsOf = (part: Part) => part.line.baseAmountCents ?? part.line.amountCents;
const withCents = ({ line, entry }: Part, cents: number): Part => ({ line: { ...line, ...whole(cents) }, ...(entry ? { entry } : {}) });
/** A part while settlements come off it: `openParts.ts` copies what it does not know, so the line it came from stays with it. */
type Held = OpenPart & { from: Part };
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

  // the reversals are given too: they say which of its entries no longer stands
  const ownEntries = (kind: LabelledDocuments, document: Document) =>
    liveDocumentPostings(about.get(`${kind}/${document.id}`) ?? [], entry => entry.metadata?.type === KINDS[kind].type || Boolean(entry.metadata?.isReversal));
  const partsOf = (kind: LabelledDocuments, document: Document, totalBaseCents: number): Part[] => {
    const { sign, lines } = KINDS[kind], own = ownEntries(kind, document);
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
     * Of its tax and of the amount the tax is on. The tax: as the document's own entry put it on the tax account under each
     * label. The amount: shared over the lines that are taxed (`taxedLines`; all of them where it does not say which), or, for a
     * credit without lines, as its entry took it back. A tax line may carry other labels than the rest, so each is asked by itself.
     */
    ofTax(kind: LabelledDocuments, document: Document, base: { totalCents: number; taxableCents: number; taxCents: number }, taxedLines: readonly object[] | null): { taxableCents: number; taxCents: number } | undefined {
      const { sign, lines } = KINDS[kind];
      const byLines = (cents: number, own: object = document) => documentLabelWeights(own as Record<string, unknown>, lines, cents).map(share => asLine(share.cents, share.dimensions));
      const posted = ownEntries(kind, document).flatMap(entry => (entry.lines ?? []).filter(line => TAX_LINE.test(line.description ?? ''))
        .map((line): Part => ({ line: { ...line, ...whole(-sign * lineAmount(line, entry, books.currency)) }, entry })));
      const all = partsOf(kind, document, base.totalCents);
      // A credit with no lines of its own (a vendor credit taken against a bill) and no separate tax
      // line on its entry — its tax stayed in the cost it took back — has nothing to share its tax
      // over but its own entry: the payable lines carry the credited bill's labels, so the tax is
      // shared over those parts instead of landing on Unassigned while the bill's tax stays labelled.
      const ownRows = (document as { items?: object[]; splits?: object[] })[lines === 'invoice' ? 'items' : 'splits'];
      const tax = posted.length > 0 && sum(posted) === base.taxCents ? posted
        : Array.isArray(ownRows) && ownRows.length > 0 ? byLines(base.taxCents)
        : shareOverLines(base.taxCents, all.map(centsOf)).map((cents, n) => withCents(all[n], cents));
      const amount = taxedLines?.length ? byLines(base.taxableCents, { ...document, [lines === 'invoice' ? 'items' : 'splits']: taxedLines })
        : shareOverLines(base.taxableCents, all.map(centsOf)).map((cents, n) => withCents(all[n], cents));
      const [taxableCents, taxCents] = [met(amount), met(tax)];
      return taxableCents === undefined && taxCents === undefined && met(all) === undefined ? undefined : { taxableCents: taxableCents ?? 0, taxCents: taxCents ?? 0 };
    },
    /**
     * Of what is still open, for each amount of `due` (what falls due together; they add up to what is open). The settlements
     * come off in their turn, as a payment works it out (`documentOpen`): first what was typed on the document itself, over
     * all its parts; then each row under the labels it says, or over what is left where it says none (a credit's refunds before its uses, `creditOpen`). The parts are the same
     * whichever label is asked for, so all labels add up to the whole, in every amount of `due`.
     */
    ofOpen(kind: LabelledDocuments, document: Document, totalBaseCents: number, due: readonly number[], settled: readonly Settled[]): number[] | undefined {
      const all = partsOf(kind, document, totalBaseCents), open = due.reduce((total, cents) => total + cents, 0);
      let left: Held[] = all.map(part => ({ cents: centsOf(part), base: centsOf(part), ...(part.line.accountId ? { accountId: part.line.accountId } : {}), ...(labelKey(part.line.dimensions) ? { dimensions: part.line.dimensions as Record<string, string> } : {}), ...(retained !== undefined && part.line.accountId === retained ? { kept: true } : {}), from: part }));
      const take = (cents: number, prefer?: Settled['prefer']) => { const most = Math.min(cents, baseOf(left)); if (most > 0) left = takeParts(left, most, most, prefer).left as Held[]; };
      take(totalBaseCents - open - settled.reduce((total, row) => total + row.base, 0));
      for (const row of settled) {
        if (row.parts) left = takeRecorded(left, row.parts.map(part => ({ ...part, cents: part.base }))) as Held[];
        else take(row.base, row.prefer);
      }
      let parts: Part[] = left.map(({ from, base }) => withCents(from, base));
      // settled for more than it was, or for less than was said: the difference belongs to the document as a whole
      const rest = open - sum(parts);
      if (rest !== 0) parts = [...parts, ...shareOverLines(Math.abs(rest), all.map(centsOf)).map((cents, i) => withCents(all[i], Math.sign(rest) * cents))];
      if (met(parts) === undefined) return undefined;
      let remaining = parts;
      return due.map((cents, i) => {
        const here = i === due.length - 1 ? remaining : shareOverLines(cents, remaining.map(centsOf)).map((share, n) => withCents(remaining[n], share));
        remaining = remaining.map((part, n) => withCents(part, centsOf(part) - centsOf(here[n])));
        return met(here) ?? 0;
      });
    },
  };
}
