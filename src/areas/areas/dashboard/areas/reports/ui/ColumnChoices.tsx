import type { FilterChoice } from '../domain/entryLabels';

/** The values to tick in a column's filter; `search` leaves the ones whose name has that text. */
export function ColumnChoices({ id, choices, chosen, search = '', nameless, label, onToggle }: {
  id: string; choices: readonly FilterChoice[] | undefined; chosen: readonly string[] | undefined; search?: string;
  /** what the entries without a value are called */
  nameless: string; label: (title: string) => string; onToggle: (value: string) => void;
}) {
  const named = (choices || []).map(({ value, title }) => ({ value, title: title || nameless }));
  return (
    <div role="region" aria-label={label('').replace(/[:：]\s*$/, '')} tabIndex={0} className="max-h-64 overflow-y-auto space-y-1 custom-scrollbar">{/* NOSONAR: S6845 — focusable scrollable choice list */}
      {named.filter(({ title }) => title.toLowerCase().includes(search.toLowerCase())).map(({ value, title }) => (
        <label htmlFor={`${id}-${encodeURIComponent(value)}`} key={value} className="flex min-h-11 items-center gap-3 p-2 hover:bg-[var(--ink)] rounded-lg cursor-pointer transition-colors">
          <input id={`${id}-${encodeURIComponent(value)}`} aria-label={label(title)} type="checkbox" checked={Boolean(chosen?.includes(value))} onChange={() => onToggle(value)}
            className="w-4 h-4 rounded border-[var(--line)] text-[var(--brass-text)]" />
          <span className="text-sm text-[var(--text)] truncate">{title}</span>
        </label>
      ))}
    </div>
  );
}
