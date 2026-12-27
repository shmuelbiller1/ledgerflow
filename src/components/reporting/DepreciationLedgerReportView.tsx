import React, { useState } from 'react';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { formatCurrency, getLocalDateISO, formatDate } from '../../lib/utils';
import { useServerDepreciationLedger } from '../../areas/assets/ui/useServerAssetRegister';
import { validCustomReportPeriod } from '../../lib/reportCustomPeriod';
import { RangeReportSourceNote } from './RangeReportSourceNote';
import { RowTable } from '../ui/RowTable';
import { useReportText } from './useReportText';
import { LoadingState } from '../ui/LoadingState';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import ReportEmptyState from './ReportEmptyState';
import { CappedCollectionsNote } from '../common/LoadedEntriesOnlyNote';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

const COLLECTIONS = ['assets', 'transactions'] as const;

const field = 'px-2 py-1.5 border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

/**
 * Asset depreciation ledger (CB-27): for a period, each fixed asset's cost, depreciation before it,
 * in it (from the monthly runs) and at its end, and its book value, with the totals
 * (src/areas/assets/reads/depreciationLedger.ts).
 */
export default function DepreciationLedgerReportView() {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const bookCurrency = useBookCurrency();
  const { loading } = useLedgerCollections('assets', 'transactions');
  const health = useScreenDataHealth(COLLECTIONS);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  const loadedWorkspaceId = useDataNeedsStore(s => s.loadedWorkspaceId);
  const current = isGuest || (!!workspaceId && workspaceId === loadedWorkspaceId);
  const ready = current && health.ready;
  const [from, setFrom] = useState(`${getLocalDateISO().slice(0, 4)}-01-01`);
  const [to, setTo] = useState(getLocalDateISO());
  const valid = validCustomReportPeriod({ startDate: from, endDate: to });
  // L-123 step 4h: with the loaded assets or entries capped, the ledger comes from the server (every asset and run)
  const ledger = useServerDepreciationLedger(from, to, ready && valid);
  const rows = ledger?.rows || [];
  const sum = (k: 'costCents' | 'openingCents' | 'periodCents' | 'soldCents' | 'closingCents' | 'bookValueCents') => rows.reduce((s, r) => s + r[k], 0);
  const partsSold = rows.some(r => r.soldCents); // the column only appears when there is something in it
  // R-11 / #926: the ledger is in the book currency; the amounts follow it instead of a default
  const money = (cents: number) => formatCurrency(cents, bookCurrency);

  return (
    <section aria-labelledby="depreciation-ledger-title" className="space-y-4">
      <h2 id="depreciation-ledger-title" className="text-lg font-bold text-[var(--text)]">{reportText('r.asset-depreciation-ledger', 'Asset depreciation ledger')}</h2>
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1 text-[var(--muted)]">{reportText('r.from', 'From')}<input type="date" value={from} onChange={e => setFrom(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} /></label>
        <label className="flex flex-col gap-1 text-[var(--muted)]">{reportText('r.to', 'To')}<input type="date" value={to} onChange={e => setTo(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} /></label>
      </div>
      {ledger && !ledger.pending && <RangeReportSourceNote source={ledger.source} testId="depreciation-ledger-source" what={reportText('r.these-figures', 'these figures')} />}
      {ready && ledger?.source !== 'server' && <CappedCollectionsNote testId="depreciation-ledger-capped" keys={['assets', 'transactions']} what={reportText('r.this-ledger', 'this ledger')} />}
      {!valid && <p role="alert" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{reportText('r.choose-a-valid-date', 'Choose a valid date.')}</p>}
      {valid && from > to && <p role="status" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{reportText('r.the-period-starts-after-it-ends', 'The period starts after it ends.')}</p>}
      {current && <ScreenDataNotice failedKeys={health.failedKeys} message={health.message} onRetry={health.retry} what={reportText('r.this-ledger', 'this ledger')} />}
      {(!current || (!health.failedKeys.length && (loading || !health.ready || ledger?.pending))) && <LoadingState label={reportText('r.loading', 'Loading…')} rows={3} />}
      {ready && valid && !ledger?.pending && ledger?.source !== 'loaded-incomplete' && rows.length === 0 && <ReportEmptyState
        title={reportText('r.no-fixed-assets-in-this-period', 'No fixed assets in this period.')}
        description={reportText('r.add-a-fixed-asset-in-fixed-assets-and-its-mon', 'Add a fixed asset in Fixed Assets; its monthly depreciation runs then appear here for the period you choose.')}
      />}
      {ready && valid && !ledger?.pending && rows.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3" role="region" tabIndex={0} aria-label={reportText('r.asset-depreciation-ledger', 'Asset depreciation ledger')}>
          <RowTable
            rowClassName="border-b border-[var(--line)]/50"
            caption={(<>{reportText('r.depreciation-posted-by-the-monthly-runs-in-force', 'Depreciation posted by the monthly runs (in force), and what each asset came with before its first run.')}</>)}
            rows={rows}
            rowKey={r => r.assetId}
            captionClassName="text-left text-xs text-[var(--muted)] pb-1"
            tableClassName="w-full text-sm"
            headRowClassName="border-b border-[var(--line)] text-xs text-[var(--muted)]"
            bodyClassName=""
            footer={<tr className="font-semibold">
                <th scope="row" className="text-left py-1 px-2">{reportText('r.total', 'Total')}</th>
                <td className="text-right font-mono py-1 px-2">{money(sum('costCents'))}</td>
                <td className="text-right font-mono py-1 px-2">{money(sum('openingCents'))}</td>
                <td className="text-right font-mono py-1 px-2">{money(sum('periodCents'))}</td>
                {partsSold && <td className="text-right font-mono py-1 px-2">{money(-sum('soldCents'))}</td>}
                <td className="text-right font-mono py-1 px-2">{money(sum('closingCents'))}</td>
                <td className="text-right font-mono py-1 px-2">{money(sum('bookValueCents'))}</td>
              </tr>}
            columns={[
              { header: reportText('r.asset', 'Asset'), className: "text-left font-normal py-1 px-2", headClassName: "text-left font-semibold py-1 px-2", cell: (r) => (<><bdi>{r.name}</bdi>
                    {(r.disposedOn || r.partlyDisposed || r.months.length > 0) && (
                      <span className="block text-xs text-[var(--muted)]">
                        {[r.months.length === 1 ? t('depreciationLedgerReportView.oneMonthRun') : r.months.length ? t('depreciationLedgerReportView.monthsRun', { count: r.months.length }) : '', r.disposedOn ? t('depreciationLedgerReportView.disposedOn', { date: formatDate(r.disposedOn) }) : '', r.partlyDisposed ? t('depreciationLedgerReportView.partlySoldCostWhatLeft') : ''].filter(Boolean).join(' · ')}
                      </span>
                    )}</>) },
              { header: reportText('r.cost', 'Cost'), align: 'right', className: "font-mono py-1 px-2", headClassName: "font-semibold py-1 px-2", cell: (r) => money(r.costCents) },
              { header: reportText('r.depreciation-before', 'Depreciation before'), align: 'right', className: "font-mono py-1 px-2", headClassName: "font-semibold py-1 px-2", cell: (r) => money(r.openingCents) },
              { header: reportText('r.in-the-period', 'In the period'), align: 'right', className: "font-mono py-1 px-2", headClassName: "font-semibold py-1 px-2", cell: (r) => money(r.periodCents) },
              ...(partsSold ? [{ header: t('depreciationLedgerReportView.leftWithThePartsSold'), align: 'right' as const, className: "font-mono py-1 px-2", headClassName: "font-semibold py-1 px-2", cell: (r: (typeof rows)[number]) => money(-r.soldCents) }] : []),
              { header: reportText('r.at-the-end', 'At the end'), align: 'right', className: "font-mono py-1 px-2", headClassName: "font-semibold py-1 px-2", cell: (r) => money(r.closingCents) },
              { header: reportText('r.book-value', 'Book value'), align: 'right', className: "font-mono py-1 px-2", headClassName: "font-semibold py-1 px-2", cell: (r) => money(r.bookValueCents) },
            ]}
          />
        </div>
      )}
    </section>
  );
}
