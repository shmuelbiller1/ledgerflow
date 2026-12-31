import { X } from 'lucide-react';
import { listsWords } from '../../locales/areas/lists';
import { useArea } from '../../locales/useArea';

/** Under "nothing matches" (P2-62): one press takes the typed words away and shows the list again. */
export function ClearSearchButton({ onClear }: { onClear: () => void }) {
  const t = useArea(listsWords);
  return (
    <div className="mt-3 flex justify-center">
      <button type="button" onClick={onClear} className="btn-tonal inline-flex min-h-11 items-center gap-1.5 px-4 text-xs font-bold">
        <X aria-hidden="true" size={14} />{t('list.clearSearch')}
      </button>
    </div>
  );
}
