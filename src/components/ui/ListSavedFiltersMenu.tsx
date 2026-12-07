import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bookmark, Plus, Trash2 } from 'lucide-react';
import { useListSavedFilters } from '../../hooks/useListSavedFilters';
import { useDialog } from '../../hooks/useDialog';
import { cn } from '../../lib/utils';

interface ListSavedFiltersMenuProps {
  /** Which list's filters these are: `invoices`, `bills`, `payments`, … (part of the storage key). */
  listId: string;
  /** The list's live filter fields; empty values are dropped when the person saves. */
  current: Record<string, string>;
  /** Restore a saved payload onto the list (fields absent from the payload reset to their default). */
  onApply: (payload: Record<string, string>) => void;
  className?: string;
}

const FAILURE_MESSAGE: Record<string, string> = {
  'empty-name': 'Type a name to save these filters.',
  empty: 'Set at least one filter before saving.',
  duplicate: 'That name is already used on this list.',
  full: 'This list keeps 20 saved filters — delete one first.',
  storage: "Couldn't save — this browser's storage is full or blocked.",
};

const PANEL_WIDTH = 288; // w-72

/**
 * C-66: name the list's current filters and reuse them later, per user and workspace.
 * The panel is a useDialog portaled to the body: the list card clips overflow, so an anchored
 * panel would lose its lower controls when few rows match. Title, initial focus, Tab trap,
 * Escape from anywhere inside and focus return to the trigger all come from the shared hook.
 */
export default function ListSavedFiltersMenu({ listId, current, onApply, className }: ListSavedFiltersMenuProps) {
  const { filters, save, remove } = useListSavedFilters(listId);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [status, setStatus] = useState('');
  const [panelPos, setPanelPos] = useState<{ top: number; left: number } | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setStatus('');
  }, []);
  const { dialogProps, titleId } = useDialog(close, open);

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
      setStatus('Saved.');
      return;
    }
    setStatus(FAILURE_MESSAGE[result.reason] || FAILURE_MESSAGE['empty-name']);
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
        onClick={() => (open ? close() : setOpen(true))}
        className="min-h-11 px-3 py-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] text-xs font-semibold text-[var(--text)] hover:bg-[var(--elevated)] inline-flex items-center gap-2"
      >
        <Bookmark aria-hidden="true" size={14} className="text-[var(--muted)]" />
        Saved filters ({filters.length})
      </button>

      {open && createPortal(
        <div
          {...dialogProps}
          className="fixed z-50 w-72 rounded-xl border border-[var(--line)] bg-[var(--surface)] shadow-lg p-2 space-y-2 overflow-y-auto"
          style={{
            top: panelPos?.top ?? -9999,
            left: panelPos?.left ?? -9999,
            maxHeight: 'calc(100vh - 1rem)',
          }}
        >
          <h2 id={titleId} className="text-xs font-semibold text-[var(--text)] px-1 py-1">Saved filters</h2>
          {filters.length === 0 && (
            <p className="text-xs text-[var(--muted)] px-1 py-1">No saved filters on this list yet.</p>
          )}
          {filters.map(filter => (
            <div key={filter.name} className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => handleApply(filter.payload)}
                className="flex-1 min-h-11 px-2 py-2 text-left text-xs font-medium text-[var(--text)] rounded-lg border border-[var(--line)] hover:bg-[var(--elevated)] truncate"
                title={filter.name}
              >
                {filter.name}
              </button>
              <button
                type="button"
                aria-label={`Delete saved filter ${filter.name}`}
                onClick={() => { if (!remove(filter.name)) setStatus(FAILURE_MESSAGE.storage); }}
                className="min-h-11 w-11 shrink-0 inline-flex items-center justify-center rounded-lg text-[var(--muted)] hover:text-red-600"
              >
                <Trash2 aria-hidden="true" size={14} />
              </button>
            </div>
          ))}

          <div className="border-t border-[var(--line)] pt-2 space-y-2">
            <input
              ref={nameRef}
              type="text"
              aria-label="Name these filters"
              placeholder="e.g. Unpaid this quarter"
              value={name}
              maxLength={60}
              onChange={event => setName(event.target.value)}
              onKeyDown={event => { if (event.key === 'Enter') handleSave(); }}
              className="w-full min-h-11 px-3 rounded-xl border border-[var(--line)] bg-[var(--panel)] text-xs text-[var(--text)]"
            />
            <button
              type="button"
              onClick={handleSave}
              className="min-h-11 w-full px-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] text-xs font-semibold text-[var(--text)] hover:bg-[var(--elevated)] inline-flex items-center justify-center gap-2"
            >
              <Plus aria-hidden="true" size={14} />
              Save current
            </button>
            <p role="status" className="text-xs text-[var(--muted)] min-h-4">{status}</p>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
