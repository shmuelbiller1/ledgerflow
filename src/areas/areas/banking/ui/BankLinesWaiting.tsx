import React from 'react';
import { ArrowRight } from 'lucide-react';
import { useBankLinesWaiting } from './useBankLinesWaiting';
import { useUIStore } from '../../../stores/useUIStore';
import { bankingWords } from '../../../locales/areas/banking';
import { reportWords } from '../../../locales/areas/report-words';
import { useArea } from '../../../locales/useArea';

/** "3 bank lines to review", leading to the page where they are matched; nothing when none wait. */
export default function BankLinesWaiting() {
  const t = useArea(reportWords);
  const words = useArea(bankingWords);
  const pending = useBankLinesWaiting();
  if (!pending) return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl border border-[var(--warn-line)] bg-[var(--warn-soft)]">
      <p className="text-sm text-[var(--text)]">{words('bankLinesWaiting.notMatchedYet')}</p>
      <button type="button" className="btn-primary min-h-11 inline-flex items-center gap-2" onClick={() => useUIStore.getState().setActiveTab('reconciliation')}>
        {pending === 1 ? t('needsAttention.1BankLineReview') : t('needsAttention.bankLinesReview', { pending })}
        <ArrowRight aria-hidden="true" size={16} className="rtl:rotate-180" />
      </button>
    </div>
  );
}
