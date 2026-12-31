import React from 'react';
import type { PlanPeriod } from '../../../lib/plans';
import { commercialWords } from '../../../locales/areas/commercial';
import { useArea } from '../../../locales/useArea';

const PERIODS: PlanPeriod[] = ['month', 'year'];

/** Pay by the month or by the year: one choice above the plan cards, on the pricing page and in Settings. */
export const PlanPeriodChoice: React.FC<{ value: PlanPeriod; onChange: (period: PlanPeriod) => void }> = ({ value, onChange }) => {
  const t = useArea(commercialWords);
  return (
    <div role="group" aria-label={t('planPeriod.howPay')} className="flex flex-wrap items-center justify-center gap-2">
      {PERIODS.map(period => (
        <button
          key={period}
          type="button"
          aria-pressed={value === period}
          onClick={() => onChange(period)}
          className="option-state min-h-11 px-4 py-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]"
        >
          {period === 'year' ? t('planPeriod.yearly') : t('planPeriod.monthly')}
        </button>
      ))}
    </div>
  );
};
