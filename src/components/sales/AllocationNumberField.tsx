import React, { useId } from 'react';
import { allocationNumberProblem, allocationOpenQuestion, allocationThresholdCents, assessAllocationNumber } from '../../areas/tax/domain/tax/ilAllocation';
import { formatCurrency } from '../../lib/utils';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';

/**
 * On an Israeli invoice (PLAN IL-6): when it needs an allocation number (a business buyer, above the
 * threshold before VAT), the field for it, typed from the Tax Authority's service until LedgerFlow
 * fetches it itself. Saved in the invoice's metadata and printed on the PDF.
 */
export default function AllocationNumberField({ customer, date, netCents, taxCents, currency, exchangeRate, value, onChange }: {
  customer?: { metadata?: unknown } | null;
  date: string;
  netCents: number;
  taxCents: number;
  currency: string;
  exchangeRate?: number;
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useArea(salesWords);
  const id = useId();
  const buyerVatNumber = (customer?.metadata as { vatNumber?: string } | undefined)?.vatNumber;
  const assessment = assessAllocationNumber({ date, netCents, taxCents, currency, exchangeRate, buyerVatNumber });
  if (assessment.status === 'not-required' && !value) return null;
  const problem = value ? allocationNumberProblem(value) : null;
  const open = allocationOpenQuestion(assessment);
  return (
    <div className="space-y-1 text-xs">
      <label htmlFor={id} className="font-semibold text-[var(--text)]">{t('allocationNumberField.allocationNumber')}</label>
      <input id={id} type="text" inputMode="numeric" maxLength={9} value={value} onChange={e => onChange(e.target.value.replace(/\D/g, ''))}
        className="input-field w-40 ms-2 px-2 py-1 bg-[var(--surface)] border border-[var(--line)] rounded-md font-mono" />
      <p role="status" className={problem ? 'text-[var(--warn)]' : 'text-[var(--muted)]'}>
        {problem || open || t('allocationNumberField.neededBusinessBuyerMoreThan', { amount: formatCurrency(allocationThresholdCents(date) || 0, 'ILS') })}
      </p>
    </div>
  );
}
