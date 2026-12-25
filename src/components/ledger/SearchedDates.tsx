import type { FilterCriteria } from '../../model/ledger';
import { formatDate } from '../../lib/utils';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';

/** The list opens on this year. Whoever searches is told so, and can search every date with one press. */
export function SearchedDates({ searching, criteria, onChange }: { searching: boolean; criteria: FilterCriteria | null; onChange: (criteria: FilterCriteria) => void }) {
  const words = useArea(ledgerWords);
  if (!searching || !criteria?.startDate || !criteria.endDate) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-3 px-4 text-sm text-[var(--muted)]">
      <span>{words('searchedDates.onlyBetween', { from: formatDate(criteria.startDate), to: formatDate(criteria.endDate) })}</span>
      <button type="button" className="min-h-11 font-semibold text-[var(--brass-text)] hover:underline"
        onClick={() => onChange({ ...criteria, startDate: undefined, endDate: undefined })}>{words('searchedDates.allDates')}</button>
    </p>
  );
}
