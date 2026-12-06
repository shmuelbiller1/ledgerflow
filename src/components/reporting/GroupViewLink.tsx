import { FolderTree } from 'lucide-react';
import { useUIStore } from '../../stores/useUIStore';
import { useReportText } from './useReportText';

/**
 * Z-20: from a statement, the same period across a group of books (Reports → Group Summary, account by
 * account). Group Summary reads each company under the person's own access and says what it left out.
 * It is accrual only and has no label filter, so the link names each of those changes before it opens
 * (Codex on #1199): from a cash-basis statement, and from a P&L narrowed to one label.
 */
export function GroupViewLink({ startDate, endDate, basis = 'accrual', labelFiltered = false }: {
  startDate: string; endDate: string; basis?: 'accrual' | 'cash'; labelFiltered?: boolean;
}) {
  const reportText = useReportText();
  const changes: Array<{ short: string; why: string }> = [];
  if (basis === 'cash') changes.push({
    short: reportText('r.group-note-accrual-basis', 'accrual basis'),
    why: reportText('r.group-summary-is-accrual-only', 'Group Summary shows accrual figures only: invoices and bills count when issued, not when paid.'),
  });
  if (labelFiltered) changes.push({
    short: reportText('r.group-note-all-labels', 'all labels'),
    why: reportText('r.group-summary-has-no-label-filter', 'Group Summary has no label filter: every company is shown whole, not only the label chosen here.'),
  });
  const base = reportText('r.across-a-group-of-books', 'Across a group of books');
  return (
    <button
      type="button"
      title={changes.length ? changes.map(c => c.why).join(' ') : undefined}
      onClick={() => useUIStore.getState().openGroupSummary({ startDate, endDate })}
      className="inline-flex items-center gap-1.5 min-h-11 sm:min-h-0 text-xs font-semibold text-[var(--muted)] hover:text-[var(--text)] underline-offset-2 hover:underline"
    >
      <FolderTree aria-hidden="true" size={14} />
      {changes.length ? `${base} (${changes.map(c => c.short).join(', ')})` : base}
    </button>
  );
}
