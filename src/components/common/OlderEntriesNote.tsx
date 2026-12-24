import type { OlderEntriesRead } from '../../hooks/useOlderEntries';
import { commonWords } from '../../locales/areas/common';
import { useArea } from '../../locales/useArea';

/** Says that the older entries of a screen are still on their way, or did not come, with "Try again"; nothing when all are there. */
export function OlderEntriesNote({ read, className = '' }: { read: Pick<OlderEntriesRead, 'state' | 'reload'>; className?: string }) {
  const t = useArea(commonWords);
  if (read.state === 'complete') return null;
  return (
    <p role="status" className={`flex flex-wrap items-center gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3 text-sm text-[var(--text)] ${className}`}>
      {t(read.state === 'waiting' ? 'olderEntriesNote.waiting' : 'olderEntriesNote.missing')}
      {read.state === 'partial' && (
        <button type="button" onClick={read.reload} className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-xs font-bold hover:bg-[var(--panel)]">{t('olderEntriesNote.tryAgain')}</button>
      )}
    </p>
  );
}
