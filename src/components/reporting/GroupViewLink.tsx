import { FolderTree } from 'lucide-react';
import { useUIStore } from '../../stores/useUIStore';
import { useReportText } from './useReportText';

/**
 * Z-20: from a statement, the same period across a group of books (Reports → Group Summary, account by
 * account). Group Summary reads each company under the person's own access and says what it left out.
 */
export function GroupViewLink({ startDate, endDate }: { startDate: string; endDate: string }) {
  const reportText = useReportText();
  return (
    <button
      type="button"
      onClick={() => useUIStore.getState().openGroupSummary({ startDate, endDate })}
      className="inline-flex items-center gap-1.5 min-h-11 sm:min-h-0 text-xs font-semibold text-[var(--muted)] hover:text-[var(--text)] underline-offset-2 hover:underline"
    >
      <FolderTree aria-hidden="true" size={14} />
      {reportText('r.across-a-group-of-books', 'Across a group of books')}
    </button>
  );
}
