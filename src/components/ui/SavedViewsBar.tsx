import React, { useId, useMemo, useState } from 'react';
import { useSavedViewsStore, type SavedView } from '../../stores/useSavedViewsStore';
import { useSavedViewMetrics } from '../../hooks/useSavedViewMetrics';
import { formatCurrency, cn } from '../../lib/utils';
import { 
  Wallet, TrendingUp, TrendingDown, Tag, Clock, ShieldAlert, 
  Building, FolderKanban, DollarSign, Sparkles, Filter, Plus, Star, SlidersHorizontal, ChevronDown, ChevronUp
} from 'lucide-react';
import { screenLazy as lazy } from '../../lib/screenLazy';
import { LazyOverlayBoundary } from './LazyOverlayBoundary';
import { focusOnMount } from '../../lib/focusOnMount';
import { viewName } from '../../lib/savedViewWords';
import { uiWords } from '../../locales/areas/ui';
import { useArea } from '../../locales/useArea';
import { useLabelCatalog } from '../../hooks/useLabelCatalog';
import { savedLabelsOf } from '../../lib/labelSearch';
import { useBookCurrency } from '../../hooks/useBookCurrency';

const ICON_MAP: Record<string, React.ElementType> = {
  Wallet,
  TrendingUp,
  TrendingDown,
  Tag,
  Clock,
  ShieldAlert,
  Building,
  FolderKanban,
  DollarSign,
  Sparkles,
  Filter
};

interface SavedViewsBarProps {
  currentSearchTerm?: string;
  onOpenAdvancedSearch?: () => void;
  className?: string;
  /** one thin line without a frame, names only (the Journal Entries toolbar) */
  compact?: boolean;
}

// a big window few people open: it loads when it is asked for, not with every screen that has this bar
const SavedViewsManagerModal = lazy(() => import('./SavedViewsManagerModal'));

/** The total and the count under a view's name; only the full bar shows them, so only the full bar counts. */
function ViewFigures({ view }: { view: SavedView }) {
  const currency = useBookCurrency();
  const metrics = useSavedViewMetrics(useMemo(() => [view], [view])).get(view.id);
  if (!metrics) return null;
  return (
    <span className="text-xs font-bold mt-0.5 text-[var(--text-secondary)] tabular-nums">
      {formatCurrency(metrics.totalMoneyCents, currency)}
      <span className="text-xs font-normal text-[var(--muted)] ml-1">
        ({metrics.matchingCount})
      </span>
    </span>
  );
}

export default function SavedViewsBar({ currentSearchTerm, className, compact = false }: SavedViewsBarProps) {
  const t = useArea(uiWords);
  const views = useSavedViewsStore(s => s.views);
  const activeViewId = useSavedViewsStore(s => s.activeViewId);
  const setActiveView = useSavedViewsStore(s => s.setActiveView);
  const togglePinView = useSavedViewsStore(s => s.togglePinView);
  const addSavedView = useSavedViewsStore(s => s.addSavedView);

  const labelCatalog = useLabelCatalog();

  const [isManagerOpen, setIsManagerOpen] = useState(false);
  const [isSavePromptOpen, setIsSavePromptOpen] = useState(false);
  const [newViewName, setNewViewName] = useState('');
  const [viewsExpanded, setViewsExpanded] = useState(false);
  const chipsId = useId();

  const displayViews = views.filter(v => v.isPinned || v.isDefault);
  const activeView = views.find(v => v.id === activeViewId);

  const handleQuickSaveCurrent = () => {
    if (!newViewName.trim()) return;
    addSavedView({
      name: newViewName.trim(),
      description: `Custom search view for "${currentSearchTerm || 'filtered view'}"`,
      icon: 'Filter',
      color: '#3b82f6',
      isPinned: true,
      isDefault: false,
      filter: savedLabelsOf(currentSearchTerm || '', labelCatalog)
    });
    setNewViewName('');
    setIsSavePromptOpen(false);
  };

  return (
    <div className={cn(compact ? "w-full" : "w-full bg-[var(--surface-card)] border border-[var(--line)] rounded-xl p-3 shadow-xs transition-all", className)}>
      <div className={cn(compact ? "flex flex-wrap items-center gap-2" : "flex flex-col gap-3 md:flex-row md:items-start md:justify-between")}>
        {!compact && (
          <div className="flex items-center justify-between gap-2 md:hidden">
            <div className="flex min-w-0 items-center gap-1.5 text-xs">
              <Filter aria-hidden="true" size={14} className="shrink-0 text-[var(--muted)]" />
              <span className="shrink-0 font-semibold uppercase tracking-wider text-[var(--muted)]">{t('savedViewsBar.views')}</span>
              <span className="truncate font-medium text-[var(--text)]">
                {activeView ? viewName(activeView) : t('savedViewsBar.saved', { count: displayViews.length })}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setViewsExpanded(open => !open)}
              aria-expanded={viewsExpanded}
              aria-controls={chipsId}
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3 text-xs font-semibold text-[var(--text)] hover:bg-[var(--elevated)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
            >
              {viewsExpanded ? <ChevronUp aria-hidden="true" size={14} /> : <ChevronDown aria-hidden="true" size={14} />}
              {viewsExpanded ? t('savedViewsBar.hideViews') : t('savedViewsBar.showViews', { count: displayViews.length })}
            </button>
          </div>
        )}

        {/* Left: View Chips */}
        <div
          id={`saved-views-chips-${chipsId}`}
          className={cn(
            "min-w-0 items-center gap-2 py-0.5 md:flex-1 md:flex-wrap",
            // on a phone the short bar is one row that scrolls sideways, not a tall column of squeezed names
            compact ? "basis-full overflow-x-auto md:basis-0 md:overflow-visible" : "flex-1 flex-wrap",
            compact || viewsExpanded ? "flex" : "hidden md:flex"
          )}
        >
          <div className="flex min-h-9 items-center gap-1 border-e border-[var(--line)] pe-2 shrink-0">
            <Filter aria-hidden="true" size={14} className="text-[var(--muted)]" />
            <span className="text-xs font-semibold text-[var(--muted)] uppercase tracking-wider">{t('savedViewsBar.views')}</span>
          </div>

          {displayViews.map((view) => {
            const IconComponent = ICON_MAP[view.icon || 'Filter'] || Filter;
            const isActive = activeViewId === view.id;

            return (
              <div key={view.id} className={cn("group relative flex min-w-0 max-w-full items-center gap-1", compact && "max-md:shrink-0")}>
                <button
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setActiveView(isActive ? null : view.id)}
                  className={cn(
                    "option-state flex min-w-0 max-w-full items-center gap-2 rounded-lg border text-start transition-colors duration-150 select-none max-md:shrink-0",
                    compact ? "min-h-9 px-2 py-1" : "min-h-11 px-3 py-1.5",
                    isActive
                      ? "text-[var(--text)]"
                      : "border-transparent text-[var(--muted)] hover:bg-[var(--elevated)] hover:text-[var(--text)]"
                  )}
                >
                  <span
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--on-brass)]"
                    style={{ backgroundColor: view.color || 'var(--brass)' }}
                  >
                    <IconComponent size={14} aria-hidden="true" />
                  </span>

                  <div className="flex min-w-0 flex-col text-start">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5 leading-tight">
                      <span className="break-words" title={viewName(view)}>{viewName(view)}</span>
                      {view.isDefault && !compact && (
                        <span className="text-xs px-1 py-0.2 bg-[var(--brass)]/20 text-[var(--brass-text)] rounded font-semibold uppercase tracking-wider">
                          {t('savedViewsBar.default')}
                        </span>
                      )}
                    </div>

                    {!compact && <ViewFigures view={view} />}
                  </div>
                </button>

                <button aria-label={view.isPinned ? t('savedViewsBar.unpinView') : t('savedViewsBar.pinView')}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePinView(view.id);
                  }}
                  title={view.isPinned ? t('savedViewsBar.unpinView') : t('savedViewsBar.pinView')}
                  className="min-h-11 min-w-11 inline-flex items-center justify-center p-1.5 text-[var(--muted)] hover:text-[var(--warn)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
                >
                  <Star aria-hidden="true" size={12} className={cn(view.isPinned && "border-[var(--warn-line)] text-[var(--warn)] opacity-100")} />
                </button>
              </div>
            );
          })}
        </div>

        {/* Right Action Controls */}
        <div className={cn("flex flex-wrap items-center gap-2", compact ? "shrink-0" : "w-full md:w-auto md:shrink-0 md:justify-end")}>
          {currentSearchTerm && !isSavePromptOpen && (
            <button
              onClick={() => setIsSavePromptOpen(true)}
              className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-[var(--brass)]/10 text-[var(--brass-text)] hover:bg-[var(--brass)]/20 rounded-lg border border-[var(--brass)]/30 transition-all cursor-pointer"
            >
              <Plus aria-hidden="true" size={13} />
              <span>{t('savedViewsBar.saveActiveSearch')}</span>
            </button>
          )}

          {isSavePromptOpen && (
            <div className="flex items-center gap-1.5 bg-[var(--surface-elevated)] p-1 rounded-lg border border-[var(--brass)] shadow-xs animate-in fade-in duration-150">
              <input aria-label={t('savedViewsBar.viewName')}
                type="text"
                placeholder={t('savedViewsBar.viewName2')}
                value={newViewName}
                onChange={(e) => setNewViewName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleQuickSaveCurrent()}
                className="input-field px-2 py-1 text-xs bg-[var(--bg)] border border-[var(--line)] rounded text-[var(--text)] outline-none w-32 focus:border-[var(--focus)]"
                ref={focusOnMount}
              />
              <button
                onClick={handleQuickSaveCurrent}
                className="btn-tonal min-h-11 px-2 text-xs"
               aria-label={t('savedViewsBar.save')}>
                {t('savedViewsBar.save')}
              </button>
              <button
                type="button"
                onClick={() => setIsSavePromptOpen(false)}
                className="px-1.5 py-1 text-xs text-[var(--muted)] hover:text-[var(--text)]"
                aria-label={t('bulkPaymentDialog.cancel')}
              >
                ✕
              </button>
            </div>
          )}

          <button
            onClick={() => setIsManagerOpen(true)}
            className={cn(
              "flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold cursor-pointer",
              compact
                ? "bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:text-[var(--text)] hover:bg-[var(--line)]/50 rounded-lg border border-[var(--line)] transition-all"
                : "btn-tonal w-full md:w-auto"
            )}
          >
            <SlidersHorizontal aria-hidden="true" size={13} />
            <span>{t('savedViewsBar.manageAllViews', { count: views.length })}</span>
          </button>
        </div>
      </div>

      {isManagerOpen && (
        <LazyOverlayBoundary label={t('savedViewsManagerModal.savedViewsDefaultLenses')} onDismiss={() => setIsManagerOpen(false)}>
          <SavedViewsManagerModal isOpen={isManagerOpen} onClose={() => setIsManagerOpen(false)} />
        </LazyOverlayBoundary>
      )}
    </div>
  );
}
