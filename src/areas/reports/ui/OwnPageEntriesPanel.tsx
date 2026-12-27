import { useEffect, useState } from 'react';
import { runCommand } from '../../../lib/runCommand';
import { formatDate, workspaceToday } from '../../../lib/utils';
import { entriesRequest, type OwnPagePart } from '../../../lib/ownPages';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import type { ReportOutput } from '../../../server/reports/registry';
import { RegisteredReportView } from '../../../components/reporting/RegisteredReportView';
import { useArea } from '../../../locales/useArea';
import { ownPagesWords } from '../../../locales/areas/own-pages';

/**
 * The entries behind a figure of a kept page: the existing general-ledger report for that account with the brick's
 * own dates and labels, read with the person's rights. A refusal (a role without that report, say) is shown, not hidden.
 */
export function OwnPageEntriesPanel({ part, accountId, workspaceId, fiscalStart, onClose }: {
  part: OwnPagePart;
  accountId: string;
  workspaceId: string;
  fiscalStart?: number;
  onClose: () => void;
}) {
  const page = useArea(ownPagesWords);
  const request = entriesRequest(part, accountId, workspaceId, workspaceToday(), fiscalStart || 1);
  const [round, setRound] = useState(0);
  const key = `${request.path}|${round}`;
  const [result, setResult] = useState<{ key: string; output?: ReportOutput; error?: string } | null>(null);
  useEffect(() => {
    let live = true;
    runCommand<ReportOutput>({ path: request.path })
      .then(output => { if (live) setResult({ key, output }); })
      .catch((error: unknown) => {
        if (live) setResult({ key, error: error instanceof Error ? error.message : page('entriesFailed') });
      });
    return () => { live = false; };
  }, [key, request.path, page]);
  const shown = result?.key === key ? result : null;
  return (
    <section aria-label={page('entries')} data-testid="own-page-entries" className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="font-semibold">{page('entries')} · {formatDate(request.period.startDate)} – {formatDate(request.period.endDate)}</p>
        <button type="button" onClick={onClose} className="min-h-11 underline">{page('closeEntries')}</button>
      </div>
      <RegisteredReportView output={shown?.output ?? null} loading={!shown} errorMessage={shown?.error} locale={uiLanguageNow()} onRefresh={() => setRound(n => n + 1)} />
    </section>
  );
}
