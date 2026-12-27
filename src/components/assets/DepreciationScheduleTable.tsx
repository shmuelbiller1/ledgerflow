import React, { useMemo } from 'react';
import { Download } from 'lucide-react';
import { depreciationSchedule, scheduleByYear } from '../../areas/assets/domain/depreciationEngine';
import { downloadCsv } from '../../lib/csvExport';
import { formatCurrency, formatDecimal } from '../../lib/utils';
import { monthTitle } from '../../lib/monthTitle';
import type { FixedAsset } from '../../types';
import { RowTable } from '../ui/RowTable';
import { assetsWords } from '../../locales/areas/assets';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

/**
 * An asset's depreciation schedule (X-02): by year on screen (depreciation, accumulated and book
 * value at the year end, and whether the month-end run already posted it), month by month in the
 * CSV. Worked out by the same engine the month-end run posts from.
 */
export default function DepreciationScheduleTable({ asset, currency }: { asset: FixedAsset; currency?: string }) {
  const t = useArea(assetsWords);
  const months = useMemo(() => depreciationSchedule(asset), [asset]);
  const years = useMemo(() => scheduleByYear(months), [months]);
  // MU-01: the CSV writes the books' currency's own decimals (whole yen, three-decimal dinars)
  const cents = (c: number) => formatDecimal(c, currency || openBooksCurrency());
  const download = () => downloadCsv(`depreciation-${asset.name.replace(/[^\w-]+/g, '-').toLowerCase()}.csv`,
    ['Month', 'Depreciation', 'Accumulated', 'Book value', 'Posted'],
    months.map(m => [m.month, cents(m.amountCents), cents(m.accumulatedCents), cents(m.bookValueCents), m.posted ? 'yes' : 'no']));

  if (months.length === 0) return <p className="text-xs text-[var(--muted)]">{t('depreciationScheduleTable.noSchedulePurchaseDateMissing')}</p>;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
<<<<<<< HEAD
        <p className="text-xs text-[var(--muted)]">{t('depreciationScheduleTable.monthsFromMonthEndRun', { count: months.length, month: monthTitle(months[0].month), month2: monthTitle(months[months.length - 1].month) })}</p>
        <button type="button" onClick={download} className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--brass-text)] hover:underline">
=======
        <p className="text-xs text-[var(--muted)]">{t('depreciationScheduleTable.monthsFromMonthEndRun', { count: months.length, month: months[0].month, month2: months[months.length - 1].month })}</p>
        <button type="button" onClick={download} className="btn-quiet gap-1 px-2 text-xs font-semibold text-[var(--brass-text)] hover:text-[var(--brass-text)] hover:underline">
>>>>>>> origin/ai3/p19-payroll-items-assets-projects
          <Download className="w-3.5 h-3.5" aria-hidden="true" /> {t('depreciationScheduleTable.monthlyScheduleCsv')}
        </button>
      </div>
      <RowTable
        caption={(<>{t('depreciationScheduleTable.depreciationScheduleYear', { name: asset.name })}</>)}
        rows={years}
        rowKey={y => y.year}
        columns={[
          { header: t('depreciationScheduleTable.year'), className: "py-1 text-left font-semibold", headClassName: "py-1 text-left", cell: (y) => (<>{y.year}{y.months < 12 ? ` ${t('depreciationScheduleTable.mo', { months: y.months })}` : ''}</>) },
          { header: t('depreciationScheduleTable.depreciation'), align: 'right', className: "py-1 font-mono", headClassName: "py-1", cell: (y) => formatCurrency(y.amountCents, currency) },
          { header: t('depreciationScheduleTable.accumulated'), align: 'right', className: "py-1 font-mono", headClassName: "py-1", cell: (y) => formatCurrency(y.accumulatedCents, currency) },
          { header: t('depreciationScheduleTable.bookValue'), align: 'right', className: "py-1 font-mono", headClassName: "py-1", cell: (y) => formatCurrency(y.bookValueCents, currency) },
          { header: t('depreciationScheduleTable.posted'), className: "py-1 pl-3 text-[var(--muted)]", headClassName: "py-1 text-left pl-3", cell: (y) => y.posted ? 'yes' : t('depreciationScheduleTable.notYet') },
        ]}
      />
    </div>
  );
}
