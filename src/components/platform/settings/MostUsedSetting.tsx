import { useEffect, useState } from 'react';
import { cn } from '../../../lib/utils';
import { useAuthStore } from '../../../stores/useAuthStore';
import { featureSearch } from '../../../locales/areas/featureSearch';
import { useArea } from '../../../locales/useArea';
import { loadMostUsed, MOST_USED_EVENT, setMostUsedEnabled, type MostUsedState } from '../../../lib/mostUsedPages';

/** Settings → Appearance: the switch that turns the "Most used" list in the side menu on or off. */
export default function MostUsedSetting() {
  const t = useArea(featureSearch);
  const uid = useAuthStore(s => s.user?.uid || 'guest');
  const workspaceId = useAuthStore(s => s.currentWorkspaceId || 'none');
  const [state, setState] = useState<MostUsedState>(() => loadMostUsed(uid, workspaceId));

  useEffect(() => {
    const reload = () => setState(loadMostUsed(uid, workspaceId));
    reload();
    window.addEventListener(MOST_USED_EVENT, reload);
    window.addEventListener('storage', reload);
    return () => { window.removeEventListener(MOST_USED_EVENT, reload); window.removeEventListener('storage', reload); };
  }, [uid, workspaceId]);

  const toggle = () => {
    setMostUsedEnabled(uid, workspaceId, !state.enabled);
    setState(loadMostUsed(uid, workspaceId));
  };

  return (
    <div className="p-5 bg-[var(--panel)] border border-[var(--line)] rounded-xl flex items-center justify-between gap-4">
      <div>
        <h3 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider">{t('mostUsed.title')}</h3>
        <p className="text-xs text-[var(--muted)] mt-0.5">{t('mostUsedSetting.showYourMostVisitedPages')}</p>
      </div>
      {/* ui-control-exception: switch track keeps its own on/off geometry, not an option-state button */}
      <button
        type="button"
        role="switch"
        aria-checked={state.enabled}
        aria-label={t('mostUsed.title')}
        onClick={toggle}
        className={cn(
          "w-12 h-6 rounded-full transition-colors relative cursor-pointer p-0.5 shrink-0",
          state.enabled ? "bg-[var(--brass)]" : "bg-[var(--surface)] border border-[var(--line)]"
        )}
      >
        <div className={cn(
          "w-5 h-5 rounded-full transition-transform",
          state.enabled ? "bg-[var(--on-brass)] translate-x-6 rtl:-translate-x-6" : "bg-[var(--muted)] translate-x-0"
        )} />
      </button>
    </div>
  );
}
