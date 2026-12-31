/**
 * One slim top bar for the trial first page: the books name once, then Search, Help and Menu.
 * No duplicate workspace bars, no New button and no Help bar of its own.
 */
import { Compass, HelpCircle, Menu, Search } from 'lucide-react';
import { BRAND_NAME } from '../../../config/brand';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useUIStore } from '../../../stores/useUIStore';
import WorkspaceSwitcher from '../../../components/layout/WorkspaceSwitcher';
import { firstPageWords } from '../../../locales/areas/first-page';
import { useArea } from '../../../locales/useArea';
import type { AppTab } from '../../../types';

export default function FirstPageHeader({ onMenu, onHelp }: { onMenu: () => void; onHelp?: () => void }) {
  const t = useArea(firstPageWords);
  const selectWorkspace = useAuthStore(s => s.setCurrentWorkspaceId);
  const setCommandPaletteOpen = useUIStore(s => s.setCommandPaletteOpen);
  const setActiveTab = useUIStore(s => s.setActiveTab);
  const quiet = 'btn-quiet inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg px-2 text-sm';

  return (
    <header data-testid="first-page-header" className="h-14 shrink-0 border-b border-[var(--line)] bg-[var(--surface)] px-3 text-[var(--text)] sm:px-5">
      <div className="mx-auto flex h-full max-w-[1100px] items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--brass-line)] bg-[var(--brass-soft)] text-[var(--brass-text)] shadow-sm" aria-hidden="true">
            <Compass size={17} />
          </span>
          <span className="hidden text-sm font-bold tracking-tight md:inline">{BRAND_NAME}</span>
          <div className="min-w-0 max-w-[150px] sm:max-w-[240px]">
            <WorkspaceSwitcher compact onSelect={selectWorkspace} />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
          <button type="button" onClick={() => setCommandPaletteOpen(true)} className={quiet} aria-label={t('search')} title={t('search')}>
            <Search aria-hidden="true" size={18} />
            <span className="hidden sm:inline">{t('search')}</span>
          </button>
          <button type="button" onClick={() => { onHelp?.(); setActiveTab('help' as AppTab); }} className={quiet} aria-label={t('help')} title={t('help')}>
            <HelpCircle aria-hidden="true" size={18} />
            <span className="hidden sm:inline">{t('help')}</span>
          </button>
          <button type="button" onClick={onMenu} className={quiet} aria-label={t('menu')} title={t('menu')}>
            <Menu aria-hidden="true" size={18} />
            <span className="hidden sm:inline">{t('menu')}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
