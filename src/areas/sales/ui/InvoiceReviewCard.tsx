import { labelIn } from '../../../lib/canonicalLineDimensions';
import { displayDimensionName, DEFAULT_WORKSPACE_DIMENSIONS, resolveDimensionLabel } from '../../../lib/dimensionUtils';
import { termOptions } from '../../../lib/paymentTerms';
import { salesWords } from '../../../locales/areas/sales';
import { useArea } from '../../../locales/useArea';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import type { Invoice } from '../../../types';

interface ReviewLine {
  id?: string;
  description?: string;
  quantity?: number;
  amountCents?: number;
  dimensions?: Record<string, string>;
}

interface InvoiceReviewCardProps {
  invoice: Partial<Invoice>;
  lines: ReviewLine[];
  customerName: string;
  totalCents: number;
  paymentTermDays?: number[];
  numberTaken: boolean;
  numberProvisional?: boolean;
  money: (cents: number) => string;
}

/**
 * Step 9: one short card to check before saving — invoice number, date, due date and payment terms
 * in one predictable place, each line with its labels and amount, and the total. It shows what
 * will be saved and never saves, sends or posts anything by itself.
 */
export function InvoiceReviewCard({ invoice, lines, customerName, totalCents, paymentTermDays, numberTaken, numberProvisional = false, money }: InvoiceReviewCardProps) {
  const words = useArea(salesWords);
  const dimensions = useAuthStore(s => s.getCurrentWorkspace()?.dimensions) || DEFAULT_WORKSPACE_DIMENSIONS;
  const nodes = useLedgerStore(s => s.dimensionNodes || []);
  const axes = dimensions.filter(axis => axis.id !== 'category');
  const term = termOptions(paymentTermDays, invoice.paymentTerms).find(option => option.value === (invoice.paymentTerms || 'due_on_receipt'))?.label || invoice.paymentTerms || '';
  const shownLines = lines.filter(line => (line.description || '').trim() || line.amountCents);
  const labelsOf = (line: ReviewLine) => axes.flatMap(axis => {
    const value = labelIn(line.dimensions, axis.id) || '';
    return value ? [`${displayDimensionName(axis)}: ${resolveDimensionLabel(nodes, axis.id, value)}`] : [];
  });
  return (
    <section data-print-hide aria-label={words('invoiceModal.reviewTitle')} className="rounded-xl border border-[var(--line)] bg-[var(--ink)]/40 p-4 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold text-[var(--text)]">{words('invoiceModal.reviewTitle')}</h3>
        <span className="text-xs text-[var(--muted)]">{words('invoiceModal.reviewNote')}</span>
      </div>
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
        <div className="flex justify-between gap-3"><dt className="text-[var(--muted)]">{words('invoiceModal.reviewCustomer')}</dt><dd className="font-semibold text-[var(--text)]">{customerName || words('invoiceModal.reviewNoCustomer')}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-[var(--muted)]">{words('invoiceModal.reviewInvoiceNumber')}</dt><dd className="font-mono text-[var(--text)]">{invoice.number || '—'}{numberProvisional && <span className="ml-1 font-sans text-xs text-[var(--muted)]">({words('invoiceModal.reviewProvisional')})</span>}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-[var(--muted)]">{words('invoiceModal.reviewInvoiceDate')}</dt><dd className="font-mono text-[var(--text)]">{invoice.date || '—'}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-[var(--muted)]">{words('invoiceModal.reviewDueDate')}</dt><dd className="font-mono text-[var(--text)]">{invoice.dueDate || '—'}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-[var(--muted)]">{words('invoiceModal.reviewPaymentTerms')}</dt><dd className="font-semibold text-[var(--text)]">{term || '—'}</dd></div>
      </dl>
      {numberTaken && <p role="status" className="text-xs text-[var(--muted)]">{words('invoiceModal.reviewNumberTaken')}</p>}
      {numberProvisional && <p role="status" className="text-xs text-[var(--muted)]">{words('invoiceModal.reviewProvisionalNote')}</p>}
      <div className="space-y-1">
        <h4 className="text-xs font-bold uppercase tracking-widest text-[var(--muted)]">{words('invoiceModal.reviewLines')}</h4>
        {shownLines.length === 0 ? <p className="text-sm text-[var(--muted)]">{words('invoiceModal.reviewNoLines')}</p> : (
          <ul className="space-y-1 text-sm">
            {shownLines.map(line => {
              const labels = labelsOf(line);
              return (
                <li key={line.id || `${line.description || ''}:${line.quantity || 1}:${line.amountCents || 0}:${labels.join('|')}`} className="flex flex-wrap justify-between gap-x-3 gap-y-0.5">
                  <span className="text-[var(--text)]">
                    {line.description || '—'}
                    {(line.quantity || 1) !== 1 && <span className="text-[var(--muted)]"> × {line.quantity}</span>}
                    {labels.length > 0 && <span className="block text-xs text-[var(--muted)]">{labels.join(' · ')}</span>}
                  </span>
                  <span className="font-mono tabular-nums text-[var(--text)]">{money(line.amountCents || 0)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="flex justify-between gap-3 border-t border-[var(--line)] pt-2 text-sm font-bold">
        <span className="text-[var(--muted)]">{words('invoiceModal.reviewTotal')}</span>
        <span className="font-mono tabular-nums text-[var(--text)]">{money(totalCents)}</span>
      </div>
    </section>
  );
}
