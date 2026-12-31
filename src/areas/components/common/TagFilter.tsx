import React from 'react';
import { Tag } from 'lucide-react';
import { commonWords } from '../../locales/areas/common';
import { useArea } from '../../locales/useArea';

/** Filter a contact list by one of its tags (Y-24); nothing shows when no contact has tags. */
export default function TagFilter({ tags, value, onChange, label }: { tags: string[]; value: string | null; onChange: (tag: string | null) => void; label: string }) {
  const words = useArea(commonWords);
  if (tags.length === 0) return null;
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-2 px-4 pt-4">
      <Tag aria-hidden="true" className="w-4 h-4 text-[var(--muted)]" />
      <button type="button" aria-pressed={value === null} onClick={() => onChange(null)} className={`option-state min-h-11 px-3 py-1 rounded-full text-xs font-semibold border ${value === null ? '' : 'border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]'}`}>{words('tagFilter.all')}</button>
      {tags.map(t => (
        <button key={t} type="button" aria-pressed={value === t} onClick={() => onChange(value === t ? null : t)} className={`option-state min-h-11 px-3 py-1 rounded-full text-xs font-semibold border ${value === t ? '' : 'border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]'}`}>{t}</button>
      ))}
    </div>
  );
}
