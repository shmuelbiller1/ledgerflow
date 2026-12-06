import { FolderTree } from 'lucide-react';
import { useUIStore } from '../../stores/useUIStore';
import { useReportText } from './useReportText';

/**
 * Z-20: from a statement, the same period across a group of books (Reports → Group Summary, account by
 * account). Group Summary reads each company under the person's own access and says what it left out.
 * It is accrual only, so from a cash-basis statement the link says the basis changes (Codex on #1199).
 */
export function GroupViewLink({ startDate, endDate, basis = 'accrual' }: { startDate: string; endDate: string; basis?: 'accrual' | 'cash' }) {
  const reportText = useReportText();
  const cash = basis === 'cash';
  return (
    <button
      type="button"
      title={cash ? reportText('r.group-summary-is-accrual-only', 'Group Summary shows accrual figures only: invoices and bills count when issued, not when paid.') : undefined}
      onClick={() => useUIStore.getState().openGroupSummary({ startDate, endDate })}
      className="inline-flex items-center gap-1.5 min-h-11 sm:min-h-0 text-xs font-semibold text-[var(--muted)] hover:text-[var(--text)] underline-offset-2 hover:underline"
    >
      <FolderTree aria-hidden="true" size={14} />
      {cash
        ? reportText('r.across-a-group-of-books-accrual', 'Across a group of books (accrual basis)')
        : reportText('r.across-a-group-of-books', 'Across a group of books')}
    </button>
  );
}
