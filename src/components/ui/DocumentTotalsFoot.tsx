import { documentTotals } from '../../lib/documentTotals';
import { formatCurrency } from '../../lib/utils';
import { uiWords } from '../../locales/areas/ui';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

interface DocumentTotalsFootProps {
  docs: Parameters<typeof documentTotals>[0];
  homeCurrency: string;
  /** Number of columns in the table. */
  colSpan: number;
  /** which documents the list holds */
  noun: 'invoice' | 'bill';
}

/** The totals row under an invoice or bill list (I-14); stays visible at the bottom while scrolling. */
export default function DocumentTotalsFoot({ docs, homeCurrency, colSpan, noun: documentKind }: DocumentTotalsFootProps) {
  const words = useArea(uiWords);
  const noun = documentKind === 'invoice' ? words('bulkPaymentDialog.invoice') : words('bulkPaymentDialog.bill');
  const totals = documentTotals(docs, homeCurrency);
  if (totals.length === 0) return null;
  return (
    <tfoot className="sticky bottom-0 z-10 bg-[var(--surface)] border-t-2 border-[var(--line)]">
      {totals.map(t => (
        <tr key={t.currency} aria-label={words('documentTotalsFoot.totals', { currency: t.currency })}>
          <td colSpan={colSpan} className="px-4 md:px-8 py-2 text-xs text-[var(--muted)]">
            <span className="flex flex-wrap justify-end items-baseline gap-x-6 gap-y-1">
              <span>{documentKind === 'invoice' ? t.count === 1 ? totals.length > 1 ? words('documentTotalsFoot.1InvoiceDraftsVoidedNot', { currency: t.currency }) : words('documentTotalsFoot.1InvoiceDraftsVoidedNot2') : totals.length > 1 ? words('documentTotalsFoot.invoicesDraftsVoidedNotCounted', { count: t.count, currency: t.currency }) : words('documentTotalsFoot.invoicesDraftsVoidedNotCounted2', { count: t.count }) : t.count === 1 ? totals.length > 1 ? words('documentTotalsFoot.1BillDraftsVoidedNot', { currency: t.currency }) : words('documentTotalsFoot.1BillDraftsVoidedNot2') : totals.length > 1 ? words('documentTotalsFoot.billsDraftsVoidedNotCounted', { count: t.count, currency: t.currency }) : words('documentTotalsFoot.billsDraftsVoidedNotCounted2', { count: t.count })}</span>
              <span>{fillNodes(words('bulkPaymentDialog.total'), { amount: <strong className="tabular-nums text-sm text-[var(--text)]">{formatCurrency(t.amountCents, t.currency)}</strong> })}</span>
              <span>{fillNodes(words('documentTotalsFoot.stillDue'), { amount: <strong className="tabular-nums text-sm text-[var(--text)]">{formatCurrency(t.dueCents, t.currency)}</strong> })}</span>
            </span>
          </td>
        </tr>
      ))}
    </tfoot>
  );
}
