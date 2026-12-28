import { useEffect, useMemo, useState } from 'react';
import { runCommand } from '../../../lib/runCommand';
import { formatDate, workspaceToday } from '../../../lib/utils';
import { accountFamily, entriesRequests, type OwnPagePart } from '../../../lib/ownPages';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import type { ReportColumnSpec, ReportOutput, ReportRow } from '../../../server/reports/registry';
import { RegisteredReportView } from '../../../components/reporting/RegisteredReportView';
import { useArea } from '../../../locales/useArea';
import { ownPagesWords } from '../../../locales/areas/own-pages';

/**
 * The entries behind a figure of a kept page: the existing general-ledger report for that account and the accounts
 * under it, with the brick's own dates, basis and labels, read with the person's rights. With a comparison the earlier
 * period is shown too, in its own column. A refusal (a role without that report, say) is shown, not hidden.
 */
export function OwnPageEntriesPanel({ part, accountId, workspaceId, fiscalStart, onClose }: {
  part: OwnPagePart;
  accountId: string;
  workspaceId: string;
  fiscalStart?: number;
  onClose: () => void;
}) {
  const page = useArea(ownPagesWords);
  const accounts = useLedgerStore(s => s.accounts);
  const requests = useMemo(() => {
    const family = accountFamily(accounts, accountId);
    return entriesRequests(part, family, workspaceId, workspaceToday(), fiscalStart || 1);
  }, [part, accountId, accounts, workspaceId, fiscalStart]);
  const [round, setRound] = useState(0);
  const key = `${requests.map(request => request.path).join('|')}|${round}`;
  const [result, setResult] = useState<{ key: string; output?: ReportOutput; error?: string } | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all(requests.map(request => runCommand<ReportOutput>({ path: request.path })))
      .then(outputs => {
        if (!live) return;
        if (!outputs.length) { setResult({ key, output: undefined }); return; }
        const compare = requests.some(request => request.which === 'earlier');
        const periodColumn: ReportColumnSpec = { id: 'entryPeriod', header: page('entriesPeriod'), headerHe: page('entriesPeriod'), headerEs: page('entriesPeriod'), kind: 'text' };
        const columns: ReportColumnSpec[] = [
          ...outputs[0].columns,
          ...(compare && !outputs[0].columns.some(column => column.id === 'entryPeriod') ? [periodColumn] : []),
        ];
        const rows: ReportRow[] = outputs.flatMap((output, index) => {
          const request = requests[index];
          return output.rows.map(row => ({
            ...row,
            id: `${request.which}:${request.accountId}:${row.id}`,
            ...(compare ? { cells: { ...row.cells, entryPeriod: request.which === 'earlier' ? page('entriesEarlier') : page('entriesNow') } } : {}),
          }));
        });
        const first = outputs[0];
        const output: ReportOutput = {
          ...first,
          columns,
          rows,
          ...(outputs.length === 1 && !compare ? { totals: first.totals } : { totals: undefined }),
          ...(compare ? { scope: { ...first.scope, basis: part.basis === 'cash' ? 'cash' : first.scope.basis } } : {}),
        };
        setResult({ key, output });
      })
      .catch((error: unknown) => {
        if (live) setResult({ key, error: error instanceof Error ? error.message : page('entriesFailed') });
      });
    return () => { live = false; };
  }, [requests, key, part.basis, page]);
  const shown = result?.key === key ? result : null;
  const requestKey = (request: (typeof requests)[number]) => [request.which, request.period.startDate ?? '', request.period.endDate].join(':');
  const cutoffs = Array.from(new Map(requests.map(request => [requestKey(request), request])).values());
  return (
    <section aria-label={page('entries')} data-testid="own-page-entries" className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <div>
          <p className="font-semibold">{page('entries')}</p>
          <ul className="text-xs text-[var(--muted)]" data-testid="own-page-entries-cutoff">
            {cutoffs.map(request => (
              <li key={requestKey(request)}>
                {request.which === 'earlier' ? page('entriesEarlier') : page('entriesNow')}
                {': '}
                {request.period.startDate
                  ? page('entriesFromTo', { start: formatDate(request.period.startDate), end: formatDate(request.period.endDate) })
                  : page('entriesThrough', { date: formatDate(request.period.endDate) })}
              </li>
            ))}
          </ul>
        </div>
        <button type="button" onClick={onClose} className="min-h-11 underline">{page('closeEntries')}</button>
      </div>
      <RegisteredReportView output={shown?.output ?? null} loading={!shown} errorMessage={shown?.error} locale={uiLanguageNow()} onRefresh={() => setRound(n => n + 1)} />
    </section>
  );
}
