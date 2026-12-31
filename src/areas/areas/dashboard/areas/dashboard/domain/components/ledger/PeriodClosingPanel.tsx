import { monthTitle } from '../../lib/monthTitle';
import React, { useEffect, useState } from 'react';
import { FileCheck2, Printer } from 'lucide-react';
import { GroupedRowTable } from '../ui/RowTable';
import type { RowGroup } from '../../lib/tableBands';
import { formatCurrency, formatDate } from '../../lib/utils';
import type { ClosingLine, PeriodClosing } from '../../server/services/periodClosingService';
import { printElementById } from '../../lib/printRoot';
import { runCommand } from '../../lib/runCommand';
import { closeWords } from '../../locales/areas/close';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

/**
 * EG-3 (docs/design/EG-3-period-closing.md): the period-closing documents the server wrote when each year was closed,
 * read-only and printable. Every version is kept: a reopened year's document shows as superseded, and closing again
 * wrote the next version. No closing entry is posted (CA-07): the transfer to retained earnings is figures only.
 */
type Closing = PeriodClosing & { id: string };

export default function PeriodClosingPanel({ workspaceId, currency, onOpenMonth }: { workspaceId: string; currency?: string; onOpenMonth?: (month: string) => void }) {
  const t = useArea(closeWords);
  const [closings, setClosings] = useState<Closing[] | null>(null);
  const [chosen, setChosen] = useState('');
  const [error, setError] = useState('');
  const money = (cents: number) => formatCurrency(cents, currency || openBooksCurrency());

  useEffect(() => {
    if (!workspaceId) return;
    let alive = true;
    void (async () => {
      try {
        const data = await runCommand<{ closings?: Closing[] }>({
          path: `/api/v1/transactions/period-closings?workspaceId=${encodeURIComponent(workspaceId)}`,
        }) ?? {};
        if (!alive) return;
        setClosings(Array.isArray(data.closings) ? data.closings : []);
        setError('');
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => { alive = false; };
  }, [workspaceId]);

  if (error) return <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>;
  if (!closings || closings.length === 0) return null;
  const doc = closings.find(c => c.id === chosen) || closings[0];
  const month = doc.yearEnd.slice(0, 7);

  const group = (title: string, g: { total: number; accounts: ClosingLine[] }): RowGroup | null => g.accounts.length === 0 && g.total === 0 ? null : {
    key: title,
    rows: [
      { cells: [{ scope: 'rowgroup', colSpan: 2, className: "text-left pt-2 text-xs font-semibold text-[var(--muted)]", content: title }] },
      ...g.accounts.map(a => ({ key: a.accountId, cells: [
        { scope: 'row', className: "text-left font-normal py-0.5", content: <>{a.code ? `${a.code} · ` : ''}{a.name}</> },
        { className: "text-right tabular-nums", content: money(a.cents) },
      ] })),
      { className: "border-t border-[var(--line)]", cells: [
        { scope: 'row', className: "text-left py-0.5", content: t('periodClosingPanel.total', { title: title.toLowerCase() }) },
        { className: "text-right tabular-nums font-semibold", content: money(g.total) },
      ] },
    ],
  };

  // H-7/AI #10: the closing document is the print root (it had none, so Print produced the whole
  // application shell). The picker and the navigation link stay off the paper.
  return <section id="period-closing-sheet" data-print-root className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-4 print:border-0" aria-labelledby="period-closing">
    <div className="flex items-start justify-between gap-3 flex-wrap">
      <div>
        <h2 id="period-closing" className="text-lg font-medium text-[var(--text)] flex items-center gap-2"><FileCheck2 className="w-5 h-5" aria-hidden="true" /> {t('periodClosingPanel.periodClosingDocument')}</h2>
        <p className="text-sm text-[var(--muted)] mt-1">{t('periodClosingPanel.writtenServerWhenYearWas')}</p>
      </div>
      <div data-print-hide className="flex items-end gap-2 print:hidden">
        <label className="text-xs font-semibold text-[var(--muted)]">{t('periodClosingPanel.document')}
          <select value={doc.id} onChange={e => setChosen(e.target.value)} className="input-field block mt-1 px-2 py-1.5 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]">
            {closings.map(c => <option key={c.id} value={c.id}>{c.yearEnd} {c.status === 'superseded' ? t('periodClosingPanel.versionSuperseded', { version: c.version }) : t('periodClosingPanel.version', { version: c.version })}</option>)}
          </select>
        </label>
        <button type="button" onClick={() => printElementById('period-closing-sheet')} className="px-3 py-2 rounded-lg border border-[var(--line)] text-sm text-[var(--text)] inline-flex items-center gap-2">
          <Printer className="w-4 h-4" aria-hidden="true" /> {t('periodClosingPanel.print')}
        </button>
      </div>
    </div>

    <p className="text-sm text-[var(--text)]">
      {doc.status === 'superseded' && doc.supersededAt ? fillNodes(t('periodClosingPanel.yearVersionClosedLockedThrough'), { yearStart: formatDate(doc.yearStart), yearEnd: formatDate(doc.yearEnd), version: doc.version, value: <b>{doc.status === 'superseded' ? t('periodClosingPanel.superseded') : t('periodClosingPanel.current')}</b>, closedBy: doc.closedBy, closedAt: formatDate(doc.closedAt.slice(0, 10)), lockDate: formatDate(doc.lockDate), supersededAt: formatDate(doc.supersededAt.slice(0, 10)), supersededBy: doc.supersededBy || t('periodClosingPanel.server'), value2: doc.supersededReason ? `: ${doc.supersededReason}` : '' }) : fillNodes(t('periodClosingPanel.yearVersionClosedLockedThrough2'), { yearStart: formatDate(doc.yearStart), yearEnd: formatDate(doc.yearEnd), version: doc.version, value: <b>{doc.status === 'superseded' ? t('periodClosingPanel.superseded') : t('periodClosingPanel.current')}</b>, closedBy: doc.closedBy, closedAt: formatDate(doc.closedAt.slice(0, 10)), lockDate: formatDate(doc.lockDate) })}
    </p>

    <GroupedRowTable
        label={t('periodClosingPanel.profitLoss')}
        caption={<>{t('periodClosingPanel.profitLoss2', { yearStart: formatDate(doc.yearStart), yearEnd: formatDate(doc.yearEnd) })}</>}
        captionClassName="text-left font-semibold text-[var(--text)] pb-1"
        tableClassName="w-full text-sm"
        groups={[group(t('timeMachine.income'), doc.profitAndLoss.income), group(t('periodClosingPanel.costGoods'), doc.profitAndLoss.cogs), group(t('periodClosingPanel.expenses'), doc.profitAndLoss.expense), { key: 'net', rows: [{ className: "border-t-2 border-[var(--line)]", cells: [
          { scope: 'row', className: "text-left py-1", content: <>{doc.profitAndLoss.netIncome >= 0 ? t('periodClosingPanel.netProfit') : t('periodClosingPanel.netLoss')}</> },
          { className: "text-right tabular-nums font-semibold", content: money(doc.profitAndLoss.netIncome) },
        ] }] }]}
      />

    <GroupedRowTable
        label={t('periodClosingPanel.transferRetainedEarnings')}
        caption={t('periodClosingPanel.transferRetainedEarningsFiguresOnly')}
        captionClassName="text-left font-semibold text-[var(--text)] pb-1"
        tableClassName="w-full text-sm"
        groups={[{ rows: [
          { key: 'before', cells: [{ scope: 'row', className: "text-left font-normal", content: t('periodClosingPanel.retainedEarningsBeforeYear') }, { className: "text-right tabular-nums", content: money(doc.retainedEarnings.before) }] },
          { key: 'transfer', cells: [{ scope: 'row', className: "text-left font-normal", content: t('periodClosingPanel.yearsNetProfit') }, { className: "text-right tabular-nums", content: money(doc.retainedEarnings.transfer) }] },
          { key: 'after', className: "border-t border-[var(--line)]", cells: [{ scope: 'row', className: "text-left", content: <>{t('periodClosingPanel.retainedEarnings', { yearEnd: formatDate(doc.yearEnd) })}</> }, { className: "text-right tabular-nums font-semibold", content: money(doc.retainedEarnings.after) }] },
        ] }]}
      />

    <GroupedRowTable
        label={t('periodClosingPanel.balanceSheetTotals')}
        caption={<>{t('periodClosingPanel.balanceSheet', { yearEnd: formatDate(doc.yearEnd) })}</>}
        captionClassName="text-left font-semibold text-[var(--text)] pb-1"
        tableClassName="w-full text-sm"
        groups={[{ rows: [
          { key: 'totalAssets', cells: [{ scope: 'row', className: "text-left font-normal", content: t('periodClosingPanel.totalAssets') }, { className: "text-right tabular-nums", content: money(doc.balanceSheet.totalAssets) }] },
          { key: 'totalLiabilities', cells: [{ scope: 'row', className: "text-left font-normal", content: t('periodClosingPanel.totalLiabilities') }, { className: "text-right tabular-nums", content: money(doc.balanceSheet.totalLiabilities) }] },
          { key: 'totalEquity', cells: [{ scope: 'row', className: "text-left font-normal", content: t('periodClosingPanel.equityAccounts') }, { className: "text-right tabular-nums", content: money(doc.balanceSheet.totalEquity) }] },
          { key: 'retainedEarnings', cells: [{ scope: 'row', className: "text-left font-normal", content: t('periodClosingPanel.retainedEarnings2') }, { className: "text-right tabular-nums", content: money(doc.balanceSheet.retainedEarnings) }] },
          { key: 'claims', className: "border-t border-[var(--line)]", cells: [{ scope: 'row', className: "text-left", content: t('periodClosingPanel.liabilitiesEquity') }, { className: "text-right tabular-nums font-semibold", content: money(doc.balanceSheet.totalClaims) }] },
        ] }]}
      />
    <p className="text-sm text-[var(--text)]">{doc.balanceSheet.isBalanced ? t('periodClosingPanel.balanceSheetBalances') : t('periodClosingPanel.balanceSheetDoesNotBalance')}</p>

    <p className="text-xs text-[var(--muted)] break-all">
      {t('periodClosingPanel.agreesBalanceSnapshotEntriesChecksum', { id: doc.snapshot.id, entryCount: doc.snapshot.entryCount, checksum: doc.snapshot.checksum.slice(0, 16) })}
    </p>
    <p data-print-hide className="text-sm print:hidden">
      <button type="button" onClick={() => onOpenMonth?.(month)} className="text-xs font-semibold text-[var(--brass-text)] link-affordance">
        {t('periodClosingPanel.openCloseChecklistClosePackage', { month: monthTitle(month) })}
      </button>
      <span className="text-xs text-[var(--muted)]"> ({doc.links.closePackage.file})</span>
    </p>
  </section>;
}
