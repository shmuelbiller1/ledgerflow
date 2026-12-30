import { displayDimensionName, DEFAULT_WORKSPACE_DIMENSIONS, resolveDimensionLabel } from '../../../lib/dimensionUtils';
import { purchases } from '../../../locales/areas/purchases';
import { useArea } from '../../../locales/useArea';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import type { Bill, ChartAccount } from '../../../types';

interface ReviewLine {
  id?: string;
  description?: string;
  amountCents?: number;
  accountId?: string;
  dimensions?: Record<string, string>;
}

interface BillReviewCardProps {
  bill: Partial<Bill>;
  lines: ReviewLine[];
  vendorName: string;
  accounts: readonly Pick<ChartAccount, 'id' | 'name'>[];
  totalCents: number;
  money: (cents: number) => string;
}

/**
 * Step 11: one short card to check before saving a bill — vendor, bill number, bill date, due date,
 * each line with its account, labels and amount, and the total. It shows what will be saved and
 * never saves, approves or pays anything by itself.
 */
export function BillReviewCard({ bill, lines, vendorName, accounts, totalCents, money }: BillReviewCardProps) {
  const t = useArea(purchases);
  const dimensions = useAuthStore(s => s.getCurrentWorkspace()?.dimensions) || DEFAULT_WORKSPACE_DIMENSIONS;
  const nodes = useLedgerStore(s => s.dimensionNodes || []);
  const axes = dimensions.filter(axis => axis.id !== 'category');
  const shownLines = lines.filter(line => (line.description || '').trim() || line.amountCents);
  const labelsOf = (line: ReviewLine) => {
    const account = accounts.find(item => item.id === line.accountId)?.name || line.accountId || '';
    const labels = axes.flatMap(axis => {
      const key = Object.keys(line.dimensions || {}).find(name => name.toLowerCase() === axis.id.toLowerCase());
      const value = key ? line.dimensions?.[key] : '';
      return value ? [`${displayDimensionName(axis)}: ${resolveDimensionLabel(nodes, axis.id, value)}`] : [];
    });
    return [account, ...labels].filter(Boolean);
  };
  return (
    <section data-print-hide aria-label={t('billModal.reviewTitle')} className="rounded-xl border border-[var(--line)] bg-[var(--ink)]/40 p-4 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold text-[var(--text)]">{t('billModal.reviewTitle')}</h3>
        <span className="text-xs text-[var(--muted)]">{t('billModal.reviewNote')}</span>
      </div>
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
        <div className="flex justify-between gap-3"><dt className="text-[var(--muted)]">{t('billModal.reviewVendor')}</dt><dd className="font-semibold text-[var(--text)]">{vendorName || t('billModal.reviewNoVendor')}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-[var(--muted)]">{t('billModal.reviewBillNumber')}</dt><dd className="font-mono text-[var(--text)]">{bill.number || '—'}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-[var(--muted)]">{t('billModal.reviewBillDate')}</dt><dd className="font-mono text-[var(--text)]">{bill.date || '—'}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-[var(--muted)]">{t('billModal.reviewDueDate')}</dt><dd className="font-mono text-[var(--text)]">{bill.dueDate || '—'}</dd></div>
      </dl>
      <div className="space-y-1">
        <h4 className="text-xs font-bold uppercase tracking-widest text-[var(--muted)]">{t('billModal.reviewLines')}</h4>
        {shownLines.length === 0 ? <p className="text-sm text-[var(--muted)]">{t('billModal.reviewNoLines')}</p> : (
          <ul className="space-y-1 text-sm">
            {shownLines.map(line => {
              const labels = labelsOf(line);
              return (
                <li key={line.id || `${line.description || ''}:${line.amountCents || 0}:${labels.join('|')}`} className="flex flex-wrap justify-between gap-x-3 gap-y-0.5">
                  <span className="text-[var(--text)]">
                    {line.description || '—'}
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
        <span className="text-[var(--muted)]">{t('billModal.reviewTotal')}</span>
        <span className="font-mono tabular-nums text-[var(--text)]">{money(totalCents)}</span>
      </div>
    </section>
  );
}
