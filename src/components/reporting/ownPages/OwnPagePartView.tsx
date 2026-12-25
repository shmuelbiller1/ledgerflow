import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useUIStore } from '../../../stores/useUIStore';
import { runCommand } from '../../../lib/runCommand';
import { formatDate, workspaceToday } from '../../../lib/utils';
import { compareOutputs, OWN_PAGE_REPORTS, partRequests, type OwnPagePart } from '../../../lib/ownPages';
import { filterOfText, labelFilterScreenWords } from '../../../lib/labelFilterRows';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { localized } from '../../../locales/config';
import type { ReportColumnSpec, ReportOutput } from '../../../server/reports/registry';
import { RegisteredReportView } from '../RegisteredReportView';
import { reportingWords } from '../../../locales/areas/reporting';
import { useArea } from '../../../locales/useArea';

const columnName = (c: ReportColumnSpec) => localized({ en: c.header, he: c.headerHe ?? c.header, es: c.headerEs ?? c.header }, uiLanguageNow());

/** One report of a page: read from the server with the reader's own rights, beside itself then when that is asked for. */
export function OwnPagePartView({ part, workspaceId }: { part: OwnPagePart; workspaceId: string }) {
  const t = useArea(reportingWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const openReport = useUIStore(s => s.setActiveReportTab);
  const { now, earlier, period, comparePeriod } = partRequests(part, workspaceId, workspaceToday(), workspace?.fiscalYearStartMonth || 1);
  const [round, setRound] = useState(0);
  const key = `${now}|${earlier}|${round}`;
  const [result, setResult] = useState<{ key: string; now?: ReportOutput; earlier?: ReportOutput | null; error?: string } | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all([runCommand<ReportOutput>({ path: now }), earlier ? runCommand<ReportOutput>({ path: earlier }) : null])
      .then(([current, before]) => { if (live) setResult({ key, now: current, earlier: before }); })
      .catch((err: unknown) => { if (live) setResult({ key, error: err instanceof Error ? err.message : reportingWords.t('registeredReportExplorer.reportCouldNotBeLoaded') }); });
    return () => { live = false; };
  }, [key, now, earlier]);
  const shown = result?.key === key ? result : null; // never the figures of another period or label
  const output = !shown?.now ? null : !shown.earlier ? shown.now : compareOutputs(shown.now, shown.earlier, {
    before: column => t('ownPages.before', { column }), change: column => t('ownPages.change', { column }),
  }, columnName);
  const { dates, tab } = OWN_PAGE_REPORTS[part.report];
  const inWords = (p: { startDate: string; endDate: string }) => (dates === 'as-of'
    ? t('ownPages.onDay', { date: formatDate(p.endDate) })
    : t('ownPages.fromTo', { start: formatDate(p.startDate), end: formatDate(p.endDate) }));
  const filter = filterOfText(part.labels);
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
      <RegisteredReportView output={output} loading={!shown} errorMessage={shown?.error} locale={uiLanguageNow()} onRefresh={() => setRound(n => n + 1)} />
    </div>
  );
}
