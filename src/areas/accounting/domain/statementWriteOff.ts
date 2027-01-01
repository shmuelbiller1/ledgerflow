import { writtenOffBaseCents } from '../../../lib/documentMath';

/** A document's written-off amount in the books' currency, without assuming a default currency. */
export interface StatementWriteOffDoc {
  writtenOffCents?: number;
  writtenOffBaseCents?: number;
  writtenOffAt?: string;
  exchangeRate?: number;
  currency?: string | null;
}

export function statementWriteOffBaseCents(
  doc: StatementWriteOffDoc,
  homeCurrency: string | undefined,
  statementCurrency: string | undefined,
): number {
  if (!doc.writtenOffCents) return 0;
  const base = homeCurrency || statementCurrency
    || (typeof doc.currency === 'string' && doc.currency.trim() ? doc.currency.trim().toUpperCase() : undefined);
  if (!base) return 0;
  return writtenOffBaseCents(doc, base);
}

export interface StatementInvoice extends StatementWriteOffDoc {
  id?: string;
  number?: string;
  customerId?: string;
  status?: string;
  date?: string;
}

export interface StatementJournalRow {
  id: string;
  date: string;
  reference: string;
  amountCents: number;
}

export interface StatementJournalInput {
  id?: string;
  customerId?: string;
  date?: string;
  reference?: string;
  amountCents: number;
}

/** Customer write-offs dated when posted, in the statement currency. */
export function statementWriteOffs(
  invoices: readonly StatementInvoice[],
  contactId: string,
  issuedStatuses: ReadonlySet<string>,
  homeCurrency: string | undefined,
  statementCurrency: string | undefined,
  end: string,
  fromHome: (cents: number) => number,
): Array<{ invoiceId: string; number: string; date: string; amountCents: number }> {
  return invoices
    .filter(inv => inv.customerId === contactId && issuedStatuses.has(String(inv.status)) && (!inv.date || inv.date <= end))
    .flatMap(inv => {
      const baseWritten = statementWriteOffBaseCents(inv, homeCurrency, statementCurrency);
      const day = String(inv.writtenOffAt || inv.date || '').slice(0, 10);
      if (baseWritten <= 0 || !day) return [];
      return [{ invoiceId: String(inv.id || ''), number: inv.number || String(inv.id || ''), date: day, amountCents: fromHome(baseWritten) }];
    });
}

/** Hand-made customer journal lines on Accounts Receivable, in the statement currency. */
export function statementJournalRows(
  journals: ReadonlyArray<StatementJournalInput> | undefined,
  contactId: string,
  fromHome: (cents: number) => number,
): StatementJournalRow[] {
  return (journals || []).filter(j => j.customerId === contactId).flatMap(j => {
    const date = String(j.date || '').slice(0, 10);
    const amountCents = fromHome(Number(j.amountCents) || 0);
    if (!date || amountCents === 0) return [];
    const id = String(j.id || '');
    return [{ id, date, reference: j.reference || id, amountCents }];
  });
}
