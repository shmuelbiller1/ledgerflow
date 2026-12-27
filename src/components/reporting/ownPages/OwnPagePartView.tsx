import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useUIStore } from '../../../stores/useUIStore';
import { runCommand } from '../../../lib/runCommand';
import { formatDate, workspaceToday } from '../../../lib/utils';
import { brickProblem, checkBrick, compareOutputs, OWN_PAGE_REPORTS, partRequests, type OwnPagePart } from '../../../lib/ownPages';
import { filterOfText, labelFilterScreenWords } from '../../../lib/labelFilterRows';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { localized } from '../../../locales/config';
import type { ReportColumnSpec, ReportDrilldownTarget, ReportOutput } from '../../../server/reports/registry';
import { RegisteredReportView } from '../RegisteredReportView';
import { reportingWords } from '../../../locales/areas/reporting';
import { ownPagesWords } from '../../../locales/areas/own-pages';
import { useArea } from '../../../locales/useArea';

const columnName = (c: ReportColumnSpec) => localized({ en: c.header, he: c.headerHe ?? c.header, es: c.headerEs ?? c.header }, uiLanguageNow());

/** One report of a page: read from the server with the reader's own rights, beside itself then when that is asked for. */
export function OwnPagePartView({ part, workspaceId, onDrilldown }: { part: OwnPagePart; workspaceId: string; onDrilldown?: (target: ReportDrilldownTarget) => void }) {
  const t = useArea(reportingWords);
  const page = useArea(ownPagesWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const openReport = useUIStore(s => s.setActiveReportTab);
  const { now, earlier, period, comparePeriod } = partRequests(part, workspaceId, workspaceToday(), workspace?.fiscalYearStartMonth || 1);
  const checked = checkBrick({ id: 'r1', kind: 'report', report: part.report, period: part.period, compare: part.compare, labels: part.labels, ...(part.basis ? { basis: part.basis } : {}), ...(part.account ? { account: part.account } : {}), ...(part.vendor ? { vendor: part.vendor } : {}) });
  const problem = checked ? brickProblem(checked) : { reason: 'unknown-report' as const };
  const blocked = problem !== null;
  const problemText = problem ? ({
    'unknown-report': page('whyUnknown'), 'compare-not-supported': page('whyCompare'), 'labels-not-supported': page('whyLabels'),
    'basis-not-supported': page('whyBasis'), 'account-not-supported': page('whyAccount'), 'account-unknown': page('whyAccount'),
    'vendor-not-supported': page('whyVendor'), 'vendor-unknown': page('whyVendor'),
  })[problem.reason] : '';
  const [round, setRound] = useState(0);
  const key = `${now}|${earlier}|${round}`;
  const [result, setResult] = useState<{ key: string; now?: ReportOutput; earlier?: ReportOutput | null; error?: string } | null>(null);
  useEffect(() => {
    if (blocked) return;
    let live = true;
    Promise.all([runCommand<ReportOutput>({ path: now }), earlier ? runCommand<ReportOutput>({ path: earlier }) : null])
      .then(([current, before]) => { if (live) setResult({ key, now: current, earlier: before }); })
      .catch((err: unknown) => { if (live) setResult({ key, error: err instanceof Error ? err.message : reportingWords.t('registeredReportExplorer.reportCouldNotBeLoaded') }); });
    return () => { live = false; };
  }, [key, now, earlier, blocked]);
  const shown = result?.key === key ? result : null; // never the figures of another period or label
  const combined = !shown?.now ? null : !shown.earlier ? shown.now : compareOutputs(shown.now, shown.earlier, {
    before: column => t('ownPages.before', { column }), change: column => t('ownPages.change', { column }),
  }, columnName);
  // a brick that promises one figure shows only that row: the report's own row, never the whole report again
  const rowId = part.account ? `acc:${part.account}` : part.vendor ? `party:${part.vendor}` : null;
  const output = combined && rowId ? {
    ...combined,
    rows: combined.rows.filter(row => row.id === rowId),
    totals: undefined,
  } : combined;
  const filter = filterOfText(part.labels);
  if (problem) return (
    <div className="space-y-1 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-sm" data-testid="own-page-part">
      <p className="font-semibold">{page('notPossible')}</p>
      <p className="text-[var(--muted)]">{problemText}</p>
    </div>
  );
  const { dates, tab } = OWN_PAGE_REPORTS[part.report];
  const inWords = (p: { startDate: string; endDate: string }) => (dates === 'as-of'
    ? t('ownPages.onDay', { date: formatDate(p.endDate) })
    : t('ownPages.fromTo', { start: formatDate(p.startDate), end: formatDate(p.endDate) }));
  return (
    <div className="space-y-1" data-testid="own-page-part">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
        <p>
          {comparePeriod ? t('ownPages.comparedWith', { period: inWords(period), before: inWords(comparePeriod) }) : inWords(period)}
          {part.labels && <> · <bdi>{filter ? labelFilterScreenWords(filter, workspace?.dimensions) : part.labels}</bdi></>}
        </p>
        {tab && <button type="button" data-print-hide onClick={() => openReport(tab)} className="inline-flex min-h-11 items-center gap-1 underline">
          {t('ownPages.openReport')}<ArrowRight aria-hidden="true" size={14} className="rtl:rotate-180" />
        </button>}
      </div>
      <RegisteredReportView output={output} loading={!shown} errorMessage={shown?.error} locale={uiLanguageNow()} onRefresh={() => setRound(n => n + 1)} {...(onDrilldown ? { onDrilldown } : {})} />
    </div>
  );
}
