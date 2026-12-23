import { useEntryOriginText } from '../../hooks/useEntryOriginText';
import { cn } from '../../lib/utils';

/** "How it was entered" (docs/PLAN.md §20): shows only what came in one way, such as from a bank line. */
export function EntryOriginSelect({ value, onChange, className }: { value: string | undefined; onChange: (value: string | undefined) => void; className?: string }) {
  const { label, all, ways } = useEntryOriginText();
  return (
    <select aria-label={label} value={value ?? ''} onChange={e => onChange(e.target.value || undefined)}
      className={cn('input-field min-h-11 md:min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-xs font-semibold text-[var(--text)]', className)}>
      <option value="">{all}</option>
      {ways.map(([way, name]) => <option key={way} value={way}>{name}</option>)}
    </select>
  );
}
