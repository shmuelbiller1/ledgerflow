import { savedFiltersRows, savedFiltersWords } from '../../locales/both/saved-filters';
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bookmark, Plus, Trash2 } from 'lucide-react';
import { useListSavedFilters } from '../../hooks/useListSavedFilters';
import { useUIStore } from '../../stores/useUIStore';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { cn } from '../../lib/utils';
import { uiWords } from '../../locales/areas/ui';
import { useArea } from '../../locales/useArea';
import { localized } from '../../locales/config';

interface ListSavedFiltersMenuProps {
  /** Which list's filters these are: `invoices`, `bills`, `payments`, … (part of the storage key). */
  listId: string;
  /** The list's live filter fields; empty values are dropped when the person saves. */
  current: Record<string, string>;
  /** Restore a saved payload onto the list (fields absent from the payload reset to their default). */
  onApply: (payload: Record<string, string>) => void;
  className?: string;
}

const TEXT = {
  trigger: [savedFiltersRows['listSavedFiltersMenu.trigger'].en, savedFiltersRows['listSavedFiltersMenu.trigger'].he],
  noFilters: [savedFiltersRows['listSavedFiltersMenu.noFilters'].en, savedFiltersRows['listSavedFiltersMenu.noFilters'].he],
  name: [savedFiltersRows['listSavedFiltersMenu.name'].en, savedFiltersRows['listSavedFiltersMenu.name'].he],
  placeholder: [savedFiltersRows['listSavedFiltersMenu.placeholder'].en, savedFiltersRows['listSavedFiltersMenu.placeholder'].he],
  save: [savedFiltersRows['listSavedFiltersMenu.save'].en, savedFiltersRows['listSavedFiltersMenu.save'].he],
  saved: [savedFiltersRows['listSavedFiltersMenu.saved'].en, savedFiltersRows['listSavedFiltersMenu.saved'].he],
  'empty-name': [savedFiltersRows['listSavedFiltersMenu.empty-name'].en, savedFiltersRows['listSavedFiltersMenu.empty-name'].he],
  empty: [savedFiltersRows['listSavedFiltersMenu.empty'].en, savedFiltersRows['listSavedFiltersMenu.empty'].he],
  duplicate: [savedFiltersRows['listSavedFiltersMenu.duplicate'].en, savedFiltersRows['listSavedFiltersMenu.duplicate'].he],
  full: [savedFiltersRows['listSavedFiltersMenu.full'].en, savedFiltersRows['listSavedFiltersMenu.full'].he],
  storage: [savedFiltersRows['listSavedFiltersMenu.storage'].en, savedFiltersRows['listSavedFiltersMenu.storage'].he],
};

const PANEL_WIDTH = 288;

/** Per-user list filters (C-66); bilingual EN/He (C-69); useDialog portal — the list card clips overflow. */
export default function ListSavedFiltersMenu({ listId, current, onApply, className }: ListSavedFiltersMenuProps) {
  const words = useArea(uiWords);
  const { filters, save, remove } = useListSavedFilters(listId);
  const language = useUIStore(s => s.language);
  const t = (k: keyof typeof TEXT) => localized({ en: TEXT[k][0], he: TEXT[k][1] }, language);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [status, setStatus] = useState('');
  const [panelPos, setPanelPos] = useState<{ top: number; left: number } | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setName('');
    setStatus('');
  }, []);
  const requestClose = useGuardedClose(Boolean(name.trim()), words('listSavedFiltersMenu.savedFilter'), close, open);
  const { dialogProps, titleId } = useDialog(requestClose, open);
  const panelId = `${titleId}-panel`;

  const measure = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPanelPos({
      top: Math.min(rect.bottom + 4, window.innerHeight - 80),
      left: Math.max(8, Math.min(rect.left, window.innerWidth - PANEL_WIDTH - 8)),
    });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, measure]);

  const handleSave = () => {
    const result = save(name, current);
    if (result.ok) {
      setName('');
      setStatus(t('saved'));
      return;
    }
    setStatus(t(result.reason as keyof typeof TEXT) || t('empty-name'));
    if (result.reason === 'empty-name') nameRef.current?.focus();
  };

  const handleApply = (payload: Record<string, string>) => {
    onApply(payload);
    close();
  };

  return (
    <div className={cn('relative shrink-0', className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={panelId}
        onClick={() => (open ? requestClose() : setOpen(true))}
        className="min-h-11 px-3 py-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-xs font-semibold text-[var(--text)] hover:bg-[var(--elevated)] inline-flex items-center gap-2"
      >
        <Bookmark aria-hidden="true" size={14} className="text-[var(--muted)]" />
        {t('trigger')} ({filters.length})
      </button>

      {open && createPortal(
        <div
          {...dialogProps}
          id={panelId}
          className="fixed z-50 w-72 rounded-xl border border-[var(--line)] bg-[var(--surface)] shadow-lg p-2 space-y-2 overflow-y-auto"
          style={{
            top: panelPos?.top ?? -9999,
            left: panelPos?.left ?? -9999,
            maxHeight: 'calc(100vh - 1rem)',
          }}
        >
          <h2 id={titleId} className="text-xs font-semibold text-[var(--text)] px-1 py-1">{t('trigger')}</h2>
          {filters.length === 0 && (
            <p className="text-xs text-[var(--muted)] px-1 py-1">{t('noFilters')}</p>
          )}
          {filters.map(filter => (
            <div key={filter.name} className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => handleApply(filter.payload)}
                className="flex-1 min-h-11 px-2 py-2 text-start text-xs font-medium text-[var(--text)] rounded-lg border border-[var(--line)] hover:bg-[var(--elevated)] truncate"
                title={filter.name}
              >
                {filter.name}
              </button>
              <button
                type="button"
                aria-label={`${savedFiltersWords.t('listSavedFiltersMenu.deleteSavedFilter', undefined, language)} ${filter.name}`}
                onClick={() => { if (!remove(filter.name)) setStatus(t('storage')); }}
                className="min-h-11 w-11 shrink-0 inline-flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--neg)]"
              >
                <Trash2 aria-hidden="true" size={14} />
              </button>
            </div>
          ))}

          <div className="border-t border-[var(--line)] pt-2 space-y-2">
            <input
              ref={nameRef}
              type="text"
              aria-label={t('name')}
              placeholder={t('placeholder')}
              value={name}
              maxLength={60}
              onChange={event => setName(event.target.value)}
              onKeyDown={event => { if (event.key === 'Enter') handleSave(); }}
              className="input-field w-full min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-xs text-[var(--text)]"
            />
            <button
              type="button"
              onClick={handleSave}
              className="min-h-11 w-full px-3 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-xs font-semibold text-[var(--text)] hover:bg-[var(--elevated)] inline-flex items-center justify-center gap-2"
            >
              <Plus aria-hidden="true" size={14} />
              {t('save')}
            </button>
            <p role="status" className="text-xs text-[var(--muted)] min-h-4">{status}</p>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
