import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Compass, Plus } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { recentWorkspaceIds, rememberWorkspace, switcherRows } from '../../lib/workspaceSwitcher';
import { cn } from '../../lib/utils';
import { shouldShowChoice } from '../../lib/singleChoice';

import { BRAND_NAME } from '../../config/brand';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';
import { stateWord } from '../../lib/stateWord';
/**
 * The workspace switcher (K-34) in the sidebar: a button with the open workspace's name; it opens a
 * list to type in (filters by name, Hebrew too), the most recently opened first, each with your
 * role; arrows move, Enter opens, Escape closes. Opening one remembers it as recent.
 */
export default function WorkspaceSwitcher({ onSelect, onNewWorkspace, compact = false }: { onSelect: (id: string) => void; onNewWorkspace?: () => void; compact?: boolean }) {
  const t = useArea(layoutWords);
  const workspaces = useAuthStore(s => s.workspaces);
  const currentId = useAuthStore(s => s.currentWorkspaceId);
  const uid = useAuthStore(s => s.user?.uid || '');
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const rows = useMemo(() => (open ? switcherRows(workspaces, { uid, query, recent: recentWorkspaceIds(), currentId }) : []), [open, workspaces, uid, query, currentId]);
  const current = workspaces.find(w => w.id === currentId);
  // EASY-5: hide a choice when there is only one workspace. No dropdown, no switcher list.
  const showChoice = shouldShowChoice(workspaces);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const choose = (id: string) => {
    rememberWorkspace(id);
    setOpen(false);
    setQuery('');
    onSelect(id);
    triggerRef.current?.focus();
  };
  useEffect(() => {
    if (!open || !rows[active]) return;
    document.getElementById(`ws-opt-${rows[active].id}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, rows]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(i => Math.min(i + 1, rows.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter' && rows[active]) { e.preventDefault(); choose(rows[active].id); }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); triggerRef.current?.focus(); }
  };

  if (!showChoice) {
    if (compact) return (
      <div className="min-w-0" aria-label={t('workspaceSwitcher.currentWorkspace')}>
        <span className="inline-flex min-h-9 max-w-full items-center rounded-lg border border-[var(--line)] bg-[var(--panel)] px-2.5 text-sm font-semibold text-[var(--text)]">
          <span className="truncate"><bdi>{current?.name || `${BRAND_NAME}`}</bdi></span>
        </span>
      </div>
    );
    return <div className="w-full space-y-1">
      <div className="w-full min-h-11 flex items-center gap-3 rounded-lg" aria-label={t('workspaceSwitcher.currentWorkspace')}>
        <span className="w-8 h-8 rounded-lg bg-[var(--brass-soft)] border border-[var(--brass-line)] flex items-center justify-center text-[var(--brass-text)] shrink-0 shadow-sm">
          <Compass aria-hidden="true" size={18} />
        </span>
        <span className="flex-1 overflow-hidden">
          <span className="block text-sm font-bold text-[var(--text)] tracking-tight leading-none truncate"><bdi>{current?.name || `${BRAND_NAME}`}</bdi></span>
        </span>
      </div>
      {onNewWorkspace && (
        <button type="button" onClick={onNewWorkspace}
          className="w-full min-h-11 flex items-center gap-2 rounded-lg px-2 text-xs text-[var(--muted)] hover:bg-[var(--elevated)] hover:text-[var(--text)]">
          <Plus aria-hidden="true" size={14} /> {t('workspaceSwitcher.newWorkspace')}
        </button>
      )}
    </div>;
  }
  return (
    <div ref={rootRef} className="w-full relative">
      <button ref={triggerRef} type="button" aria-haspopup="listbox" aria-expanded={open} aria-controls="workspace-switcher-list" onClick={() => { setOpen(o => !o); setActive(0); }}
        className={compact
          ? "inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--panel)] px-2.5 text-sm font-semibold text-[var(--text)]"
          : "w-full min-h-11 flex items-center gap-3 text-start rounded-lg"}>
        {compact ? (
          <>
            <span className="truncate"><bdi>{current?.name || `${BRAND_NAME}`}</bdi></span>
            <ChevronDown aria-hidden="true" size={14} className="shrink-0 text-[var(--faint)]" />
          </>
        ) : (
          <>
            <span className="w-8 h-8 rounded-lg bg-[var(--brass-soft)] border border-[var(--brass-line)] flex items-center justify-center text-[var(--brass-text)] shrink-0 shadow-sm">
              <Compass aria-hidden="true" size={18} />
            </span>
            <span className="flex-1 overflow-hidden">
              <span className="flex items-center justify-between">
                <span className="text-sm font-bold text-[var(--text)] tracking-tight leading-none truncate"><bdi>{current?.name || `${BRAND_NAME}`}</bdi></span>
                <ChevronDown aria-hidden="true" size={14} className="text-[var(--faint)]" />
              </span>
              <span className="block text-xs font-mono text-[var(--faint)] mt-1 truncate uppercase tracking-wider">{t('workspaceSwitcher.workspace')}<span className="sr-only">{t('workspaceSwitcher.switch')}</span></span>
            </span>
          </>
        )}
      </button>
      {open && (
        <div className="absolute top-full start-0 mt-1 w-72 max-w-[90vw] bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-xl z-50 p-2 space-y-1">
          <input ref={el => el?.focus()} aria-label={t('workspaceSwitcher.findWorkspace')} value={query} placeholder={t('workspaceSwitcher.typeName')}
            onChange={e => { setQuery(e.target.value); setActive(0); }} onKeyDown={onKey}
            aria-controls="workspace-switcher-list" aria-activedescendant={rows[active] ? `ws-opt-${rows[active].id}` : undefined}
            className="input-field w-full" />
          <ul id="workspace-switcher-list" role="listbox" tabIndex={0} onKeyDown={onKey} aria-label={t('workspaceSwitcher.workspaces')} className="max-h-72 overflow-y-auto">
            {rows.map((w, i) => (
              <li key={w.id} id={`ws-opt-${w.id}`} role="option" aria-selected={i === active}
                onMouseDown={e => { e.preventDefault(); choose(w.id); }} onMouseEnter={() => setActive(i)}
                className={cn('option-state min-h-11 flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border border-transparent text-sm cursor-pointer')}>
                <bdi className="truncate">{w.name}</bdi>
                <span className="shrink-0 text-xs text-[var(--muted)]">{w.current && <span className="me-1 font-semibold text-[var(--brass-text)]">{t('workspaceSwitcher.current')}</span>}{stateWord(w.role)}{w.currency ? ` · ${w.currency}` : ''}</span>
              </li>
            ))}
            {rows.length === 0 && <li className="px-2 py-1.5 text-xs text-[var(--muted)]">{t('workspaceSwitcher.noWorkspaceHasName')}</li>}
          </ul>
          {onNewWorkspace && (
            <button type="button" onClick={() => { setOpen(false); onNewWorkspace(); }}
              className="w-full min-h-11 flex items-center gap-2 px-2 py-1.5 text-sm text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg">
              <Plus aria-hidden="true" size={14} /> {t('workspaceSwitcher.newWorkspace')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
