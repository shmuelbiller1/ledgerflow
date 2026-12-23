import { Pin, PinOff } from 'lucide-react';
import { toast } from 'sonner';
import { useUIStore } from '../../stores/useUIStore';
import { pageLabel } from '../../config/pageLabels';
import { currentPage, MAX_PINNED, pageKey } from '../../lib/pinnedPages';
import { isMacPlatform, shortcutLabel } from '../../config/shortcuts';
import { cn } from '../../lib/utils';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';

/** Pin or unpin the page being shown (header). Alt+P does the same. */
export function PinPageButton() {
  const t = useArea(layoutWords);
  const activeTab = useUIStore(s => s.activeTab);
  const activeReportTab = useUIStore(s => s.activeReportTab);
  const activeSettingsTab = useUIStore(s => s.activeSettingsTab);
  const page = currentPage({ activeTab, activeReportTab, activeSettingsTab });
  const pinned = useUIStore(s => s.pinnedPages);
  const toggle = useUIStore(s => s.togglePinnedPage);
  const isPinned = pinned.some(p => pageKey(p) === pageKey(page));
  const mac = isMacPlatform();
  const onClick = () => {
    if (!isPinned && pinned.length >= MAX_PINNED) {
      toast.info(t('pinnedPagesBar.upPagesCanBePinned', { maxPinned: MAX_PINNED }));
      return;
    }
    toggle(page);
  };
  return (
    <button type="button" onClick={onClick} aria-pressed={isPinned}
      aria-label={isPinned ? t('pinnedPagesBar.unpinPage') : t('pinnedPagesBar.pinPage')}
      title={isPinned ? t('pinnedPagesBar.unpinPage2', { shortcutLabel: shortcutLabel('alt+p', mac) }) : t('pinnedPagesBar.pinPage2', { shortcutLabel: shortcutLabel('alt+p', mac) })}
      className={cn('option-state btn-quiet btn-icon', isPinned ? '' : 'text-[var(--muted)]')}>
      {isPinned ? <PinOff aria-hidden="true" size={17} /> : <Pin aria-hidden="true" size={17} />}
    </button>
  );
}

/**
 * The pinned pages, under the header on every page (I-21): one click, or Alt+1 … Alt+9, away.
 * Nothing is shown until a page is pinned.
 */
export default function PinnedPagesBar() {
  const t = useArea(layoutWords);
  const pinned = useUIStore(s => s.pinnedPages);
  const here = useUIStore(s => pageKey(currentPage(s)));
  const goToPage = useUIStore(s => s.goToPage);
  const toggle = useUIStore(s => s.togglePinnedPage);
  const language = useUIStore(s => s.language) || 'en';
  const mac = isMacPlatform();
  if (pinned.length === 0) return null;
  return (
    <nav aria-label={t('pinnedPagesBar.pinnedPages')} className="flex items-center gap-1.5 px-4 sm:px-6 py-1.5 border-b border-[var(--line)] bg-[var(--surface)] overflow-x-auto">
      <Pin aria-hidden="true" size={12} className="text-[var(--brass-text)] shrink-0" />
      {pinned.map((page, i) => {
        const label = pageLabel(page, language);
        const active = pageKey(page) === here;
        return (
          <span key={pageKey(page)} className="group inline-flex items-center text-xs shrink-0">
            <button type="button" onClick={() => goToPage(page)} aria-current={active ? 'page' : undefined}
              title={`${label} (${shortcutLabel(`alt+${i + 1}`, mac)})`} className={cn('option-state min-h-11 px-2 py-1 flex items-center gap-1.5 rounded-lg border border-transparent', active ? '' : 'text-[var(--muted)] hover:text-[var(--text)]')}>
              <kbd className="font-mono text-xs text-[var(--faint)]">{i + 1}</kbd>
              <span className="whitespace-nowrap">{label}</span>
            </button>
            <button type="button" onClick={() => toggle(page)} aria-label={t('pinnedPagesBar.unpin', { label })} className="btn-quiet btn-icon">
              <PinOff aria-hidden="true" size={14} />
            </button>
          </span>
        );
      })}
    </nav>
  );
}
