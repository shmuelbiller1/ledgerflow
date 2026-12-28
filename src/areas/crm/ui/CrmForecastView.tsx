import { useMemo, useState } from 'react';
import { formatMoney } from '../../../lib/moneyFormat';
import { RowTable } from '../../../components/ui/RowTable';
import { downloadCsv } from '../../../lib/csvExport';
import { crmWords } from '../../../locales/areas/crm';
import { useArea } from '../../../locales/useArea';
import { companyScopeFor } from '../domain/companyScope';
import { forecastRows, type ForecastRate } from '../domain/forecast';
import type { CrmStage, Deal } from '../model';
import { monthOffset, stageTitle } from './crmUi';

/**
 * Expected money by month, stage and currency (docs/design/CRM.md §4–5). Each currency stays
 * separate by default; conversion happens only with a rate the person types. Every figure says Expected.
 */
export default function CrmForecastView({ deals, stages, workspace }: { deals: Deal[]; stages: CrmStage[]; workspace: Record<string, unknown> | undefined }) {
  const t = useArea(crmWords);
  const [from, setFrom] = useState(monthOffset(0));
  const [to, setTo] = useState(monthOffset(3));
  const [targetCurrency, setTargetCurrency] = useState('');
  const [rateFrom, setRateFrom] = useState('');
  const [rateTo, setRateTo] = useState('');
  const [rate, setRate] = useState('');

  const rows = useMemo(() => {
    const target = targetCurrency.trim().toUpperCase();
    const rateValue = Number(rate);
    const rates: ForecastRate[] = target && Number.isFinite(rateValue) && rateValue > 0 && rateFrom.trim()
      ? [{ from: rateFrom.trim().toUpperCase(), to: rateTo.trim().toUpperCase() || target, rate: rateValue }] : [];
    return forecastRows({
      deals, stages, scope: companyScopeFor(workspace, 'person'), months: { from, to },
      ...(target ? { conversion: { targetCurrency: target, rates } } : {}),
    });
  }, [deals, stages, workspace, from, to, targetCurrency, rateFrom, rateTo, rate]);

  const expectedLabel = (cents: number, currency: string) => `${t('expected')} ${formatMoney(cents, currency)}`;
  const exportCsv = () => {
    const headers = [t('fromMonth'), t('stage'), t('currency'), t('amount'), t('rate'), t('targetCurrency')];
    const body = rows.map(row => [
      row.month === 'no-date' ? t('noDate') : row.month,
      stageTitle(stages.find(stage => stage.id === row.stageId) || { id: row.stageId }, t as never),
      row.currency,
      `${t('expected')} ${formatMoney(row.expectedCents, row.currency)}`,
      row.converted ? String(row.converted.rate) : row.missingRate ? t('missingRate') : '',
      row.converted ? `${t('expected')} ${formatMoney(row.converted.amountCents, row.converted.currency)}` : '',
    ]);
    if (typeof window === 'undefined') return;
    downloadCsv('crm-forecast.csv', headers, body);
  };

  return (
    <div className="space-y-3 text-sm">
      <h2 className="text-lg font-semibold text-[var(--text)]">{t('forecastTitle')}</h2>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('fromMonth')}<input className="input-field text-sm" type="month" value={from} onChange={event => setFrom(event.target.value)} /></label>
        <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('toMonth')}<input className="input-field text-sm" type="month" value={to} onChange={event => setTo(event.target.value)} /></label>
        <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('targetCurrency')}<input className="input-field text-sm" maxLength={3} value={targetCurrency} onChange={event => setTargetCurrency(event.target.value.toUpperCase())} /></label>
        <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('rateFrom')}<input className="input-field text-sm" maxLength={3} value={rateFrom} onChange={event => setRateFrom(event.target.value.toUpperCase())} /></label>
        <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('rateTo')}<input className="input-field text-sm" maxLength={3} value={rateTo} onChange={event => setRateTo(event.target.value.toUpperCase())} /></label>
        <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('rate')}<input className="input-field text-sm" type="number" min="0" step="any" value={rate} onChange={event => setRate(event.target.value)} /></label>
        <button type="button" onClick={exportCsv} className="min-h-11 px-3 rounded-lg border border-[var(--line)]">{t('exportCsv')}</button>
      </div>
      <p className="text-xs text-[var(--muted)]">{t('conversionHint')}</p>
      {rows.length === 0 ? <p className="text-[var(--muted)]">{t('emptyDeals')}</p> : (
        <div className="overflow-x-auto rounded-xl border border-[var(--line)]">
          <RowTable
            rows={rows}
            rowKey={row => `${row.month}|${row.stageId}|${row.currency}`}
            rowHeaderColumn={false}
            caption={t('forecastTitle')}
            captionClassName="sr-only"
            tableClassName="w-full text-sm text-start"
            headRowClassName=""
            headerRowClassName="bg-[var(--surface)] text-xs text-[var(--muted)]"
            bodyClassName="divide-y divide-[var(--line)]"
            columns={[
              { header: t('fromMonth'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => row.month === 'no-date' ? t('noDate') : row.month },
              { header: t('stage'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => stageTitle(stages.find(stage => stage.id === row.stageId) || { id: row.stageId }, t as never) },
              { header: t('currency'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => row.currency },
              { header: t('amount'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => expectedLabel(row.expectedCents, row.currency) },
              { header: t('rate'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => row.converted ? String(row.converted.rate) : row.missingRate ? t('missingRate') : '' },
              { header: t('targetCurrency'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => row.converted ? expectedLabel(row.converted.amountCents, row.converted.currency) : '' },
            ]}
          />
        </div>
      )}
    </div>
  );
}
