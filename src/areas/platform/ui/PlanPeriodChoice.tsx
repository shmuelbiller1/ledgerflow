import React, { useId } from 'react';
import type { PlanPeriod } from '../../../lib/plans';
import { commercialWords } from '../../../locales/areas/commercial';
import { useArea } from '../../../locales/useArea';

const PERIODS: PlanPeriod[] = ['month', 'year'];

/** Pay by the month or by the year: one choice above the plan cards, on the pricing page and in Settings. */
export const PlanPeriodChoice: React.FC<{ value: PlanPeriod; onChange: (period: PlanPeriod) => void }> = ({ value, onChange }) => {
  const t = useArea(commercialWords);
  const name = useId();
  return (
    <fieldset className="flex flex-wrap items-center justify-center gap-2">
      <legend className="sr-only">{t('planPeriod.howPay')}</legend>
      {PERIODS.map(period => (
        <label
          key={period}
          className={`min-h-11 inline-flex items-center gap-2 px-4 rounded-full border text-sm font-semibold cursor-pointer text-[var(--text)] focus-within:ring-2 focus-within:ring-[var(--brass)] ${
            value === period ? 'border-[var(--brass)] bg-[var(--brass-soft)]' : 'border-[var(--line)] bg-[var(--panel)]'
          }`}
        >
          <input type="radio" name={name} value={period} checked={value === period} onChange={() => onChange(period)} className="accent-[var(--brass)]" />
          {period === 'year' ? t('planPeriod.yearly') : t('planPeriod.monthly')}
        </label>
      ))}
    </fieldset>
  );
};
