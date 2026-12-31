import { useAuthStore } from '../../stores/useAuthStore';
import { customFieldValues, storedCustomFields, type CustomFieldDef } from '../../lib/customFields';
import type { OwnColumn } from '../../lib/columnLayout';
import { cn, formatDate } from '../../lib/utils';
import type { Transaction } from '../../types';

/** What an entry holds in one of the owner's own fields, in its column of the journal (OR-3). It is changed by opening the entry. */
export function OwnFieldCell({ field, tx, tight }: { field: OwnColumn; tx: Transaction; tight: boolean }) {
  const def = useAuthStore(state => (state.getCurrentWorkspace()?.customFields as CustomFieldDef[] | undefined)?.find(one => one.entityType === 'journal' && `own:${one.key}` === field.id));
  const value = def && customFieldValues([def], 'journal', storedCustomFields(tx))[0]?.value;
  const text = value === undefined ? '—' : def?.type === 'date' ? formatDate(String(value)) : String(value);
  return (
    <div title={text} className={cn('px-4 h-full flex items-center min-w-0 border-r border-[var(--line)]/50 text-xs text-[var(--text)] group-hover/active:text-[var(--ink)]', tight && 'px-2')}>
      <bdi className="line-clamp-2 break-words min-w-0">{text}</bdi>
    </div>
  );
}
