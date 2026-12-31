import React from 'react';
import { AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react';
import { describeProvenance, type ReportProvenance } from '../../lib/reportProvenance';
import { useAuthStore } from '../../stores/useAuthStore';
import { useReportText } from './useReportText';

interface Props {
  provenance: ReportProvenance | null;
  /** asks the server again; offered as "Load the full server report" when the figures are not the server's */
  onRefresh?: () => void;
  busy?: boolean;
  id?: string;
}

/**
 * AUD-10: one line on every report screen saying where its figures come from (reportProvenance.ts):
 * a quiet "Complete" note, or an amber note for capped, partial or cached figures.
 */
export function ReportProvenanceNote({ provenance, onRefresh, busy = false, id }: Props) {
  const reportText = useReportText();
  const guest = useAuthStore(s => s.isGuest && !s.user);
  if (!provenance) return null;
  const words = describeProvenance(provenance);
  const fromBrowser = provenance.source === 'browser';
  return (
    <div id={id} role="note" aria-label={reportText('r.where-these-figures-come-from', 'Where these figures come from')} data-provenance={words.complete ? 'complete' : 'incomplete'}
      className={words.complete
        ? 'px-3 py-1.5 bg-[var(--pos)]/10 border border-[var(--pos)]/30/20 text-[var(--pos)] dark:text-[var(--pos)] rounded-lg flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 sm:gap-3 text-xs font-semibold'
        : 'p-3 bg-[var(--warn)]/10 border border-[var(--warn-line)]/30 text-[var(--warn)] dark:text-[var(--warn)] rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 sm:gap-3 text-xs sm:text-sm font-medium'}>
      <p className="flex items-center gap-2 min-w-0">
        {words.complete
          ? <CheckCircle2 aria-hidden="true" className="w-3.5 h-3.5 shrink-0" />
          : <AlertCircle aria-hidden="true" className="w-4 h-4 text-[var(--warn)] dark:text-[var(--warn)] shrink-0" />}
        <span><strong>{words.headline}</strong> — {words.detail}</span>
      </p>
      {onRefresh && !(guest && fromBrowser) && (
        <button type="button" onClick={onRefresh} disabled={busy} aria-busy={busy || undefined}
          className="min-h-11 px-3 rounded border border-current text-xs font-semibold flex items-center gap-1.5 shrink-0 disabled:opacity-60">
          {busy ? <RefreshCw aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : null}
          <span>{busy ? reportText('r.loading', 'Loading…') : fromBrowser ? reportText('r.load-the-full-server-report', 'Load the full server report') : reportText('r.refresh', 'Refresh')}</span>
        </button>
      )}
    </div>
  );
}
