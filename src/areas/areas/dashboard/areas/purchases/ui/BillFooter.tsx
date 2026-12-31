import React from 'react';
import { Save } from 'lucide-react';
import AsyncButton from '../../../components/ui/AsyncButton';
import { formatCurrency } from '../../../lib/utils';
import type { documentTotals } from '../../tax/domain/taxCodes';
import { purchases } from '../../../locales/areas/purchases';
import { useArea } from '../../../locales/useArea';
import type { Bill } from '../../../types';

/** The bottom of the bill window: what the bill comes to, and how it is saved. */
export default function BillFooter({ totals, currency, pricesIncludeTax, mayApprove, approveBlockedByOther = false, busy, onCancel, onSave }: {
  totals: ReturnType<typeof documentTotals>;
  currency: string;
  pricesIncludeTax: boolean;
  mayApprove: boolean;
  /** Step 12: the person entered this bill and another approver must decide it */
  approveBlockedByOther?: boolean;
  busy: boolean;
  onCancel: () => void;
  onSave: (e: React.MouseEvent<HTMLButtonElement>, status: Bill['status']) => Promise<unknown>;
}) {
  const t = useArea(purchases);
  const money = (cents: number) => formatCurrency(cents, currency);
  return (
    <div id="bill-save-footer" className="shrink-0 p-3 md:p-6 border-t border-[var(--line)] bg-[var(--ink)]/50 flex flex-col sm:flex-row items-center justify-between gap-2">
      <div className="flex flex-col w-full sm:w-auto min-w-0">
        <dl className="text-xs text-[var(--muted)] grid grid-cols-[auto_auto] gap-x-4 mb-1 tabular-nums" aria-label={t('billModal.billTotals')}>
          <dt>{t('billModal.lines')}</dt><dd className="text-right font-mono">{money(totals.subtotalCents)}</dd>
          {totals.components.map(c => <React.Fragment key={c.name}><dt>{totals.selfAssessedCents ? t('billModal.reverseChargeYouAccount', { name: c.name, rate: c.rate }) : pricesIncludeTax ? t('billModal.included', { name: c.name, rate: c.rate }) : `${c.name} ${c.rate}%`}</dt><dd className="text-right font-mono">{money(c.taxCents)}</dd></React.Fragment>)}
        </dl>
        <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{t('billModal.totalBillAmount')}</span>
        <span className="text-2xl sm:text-3xl font-black text-[var(--text)] font-mono tabular-nums">
          {money(totals.amountCents)}
        </span>
      </div>
      <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center justify-end gap-2 w-full sm:w-auto">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          aria-busy={false}
          className="btn-tonal min-h-11 px-4 sm:px-6 py-3 font-medium uppercase tracking-wider text-xs disabled:opacity-50"
         aria-label={t('billApproval.cancel')}>
          {t('billApproval.cancel')}
        </button>
        <AsyncButton
          type="button"
          role="button"
          variant="secondary"
          disabled={busy}
          onClick={(e) => onSave(e, 'draft')}
          loadingText={t('billModal.saving')}
          className="btn-tonal min-h-11 px-4 sm:px-6 py-3 font-medium uppercase tracking-wider text-xs"
        >
          {t('billModal.saveDraft')}
        </AsyncButton>
        <AsyncButton
          type="submit"
          role="button"
          variant="primary"
          disabled={busy}
          onClick={(e) => onSave(e, 'pending')}
          loadingText={t('billModal.saving')}
          className="btn-primary min-h-11 px-4 sm:px-6 py-3 font-medium uppercase tracking-wider text-xs shadow-lg"
        >
          <Save size={16} />
          {t('billModal.saveClose')}
        </AsyncButton>
        {mayApprove && !approveBlockedByOther ? (
          <>
            <p className="col-span-2 sm:col-span-1 sm:max-w-[15rem] self-center text-xs text-[var(--muted)]">{t('billModal.approveRecordsOnceNoPayment')}</p>
            <AsyncButton
              type="button"
              role="button"
              variant="ghost"
              disabled={busy}
              onClick={(e) => onSave(e, 'approved')}
              loadingText={t('billModal.approving')}
              className="btn-quiet min-h-11 px-4 sm:px-6 py-3 border border-[var(--pos)]/30 text-[var(--pos)] dark:text-[var(--pos)] hover:bg-[var(--pos)]/10 font-medium uppercase tracking-wider text-xs"
            >
              {t('billModal.approveBill')}
            </AsyncButton>
          </>
        ) : mayApprove ? (
          <p role="status" className="col-span-2 sm:col-span-1 sm:max-w-[16rem] self-center text-xs font-medium text-[var(--muted)]">{t('billModal.someoneElseApprovesBillEntered')}</p>
        ) : (
          <p className="self-center text-xs font-medium text-[var(--muted)]">{t('billModal.ownerAccountantApprovesBill')}</p>
        )}
      </div>
    </div>
  );
}
