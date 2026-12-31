import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal } from 'lucide-react';

export type RowActionTone = 'quiet' | 'primary' | 'danger' | 'tonal' | 'link';

export interface RowAction {
  key: string;
  /** The accessible name of the action; it stays the same as the old row button. */
  label: string;
  /** Shorter words shown inside the menu when the accessible name is longer. */
  text?: string;
  icon?: React.ReactNode;
  tone?: RowActionTone;
  onSelect: () => void;
}

const TONE: Record<RowActionTone, string> = {
  quiet: 'btn-quiet',
  primary: 'btn-primary',
  danger: 'btn-danger',
  tonal: 'btn-tonal',
  link: 'btn-quiet text-[var(--brass-text)]',
};

const MARGIN = 8;
const MENU_WIDTH = 288;

export interface RowActionsMenuProps {
  triggerLabel: string;
  menuLabel?: string;
  actions: readonly RowAction[];
}

/**
 * One responsive row-actions menu for the document lists. The trigger is a single 44px button;
 * the menu is portalled and clamped to the viewport so it fits on a phone, a tablet and a wide
 * screen. Every old row button keeps its accessible name inside the menu.
 */
export function RowActionsMenu({ triggerLabel, menuLabel, actions }: RowActionsMenuProps) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: MARGIN, left: MARGIN, width: MENU_WIDTH });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(true);
  const menuId = useId();
  const close = useCallback(() => setOpen(false), []);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const width = Math.min(MENU_WIDTH, window.innerWidth - MARGIN * 2);
      const height = Math.min(actions.length * 48 + 16, window.innerHeight - MARGIN * 2);
      const left = Math.max(MARGIN, Math.min(rect.right - width, window.innerWidth - width - MARGIN));
      const below = rect.bottom + 4;
      const top = below + height <= window.innerHeight - MARGIN
        ? below
        : Math.max(MARGIN, rect.top - height - 4);
      setPosition({ top, left, width });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, actions.length]);

  useEffect(() => {
    if (!open) return;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    previousFocus.current = active && active !== document.body ? active : triggerRef.current;
    const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    (first || menuRef.current)?.focus();
    const onDocumentKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      restoreFocus.current = true;
      close();
    };
    document.addEventListener('keydown', onDocumentKey, true);
    return () => {
      document.removeEventListener('keydown', onDocumentKey, true);
      if (restoreFocus.current && previousFocus.current?.isConnected) previousFocus.current.focus();
    };
  }, [open, close]);

  if (!actions.length) return null;

  const moveFocus = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Tab'].includes(event.key)) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    if (!items.length) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'End' ? items.length - 1
      : event.key === 'Home' ? 0
      : event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey) ? (at + 1) % items.length
      : (at - 1 + items.length) % items.length;
    items[next].focus();
  };

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      aria-label={triggerLabel}
      title={triggerLabel}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? menuId : undefined}
      data-row-actions-trigger=""
      onClick={event => {
        event.stopPropagation();
        restoreFocus.current = true;
        setOpen(value => !value);
      }}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown') return;
        event.preventDefault();
        event.stopPropagation();
        restoreFocus.current = true;
        setOpen(true);
      }}
      onMouseDown={event => event.stopPropagation()}
      className="btn-quiet btn-icon min-h-11 min-w-11 shrink-0 bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--muted)] hover:text-[var(--brass-text)]"
    >
      <MoreHorizontal aria-hidden="true" size={18} />
    </button>
  );

  return (
    <>
      {trigger}
      {!open && (
        <span data-row-actions-inline="" className="inline-flex flex-wrap items-center gap-1">
          {actions.map(action => (
            <button
              key={action.key}
              type="button"
              aria-label={action.label}
              title={action.label}
              data-row-action={action.key}
              onClick={event => {
                event.stopPropagation();
                action.onSelect();
              }}
              onMouseDown={event => event.stopPropagation()}
              className={`min-h-11 whitespace-normal text-start px-2 py-1.5 text-sm rounded-lg ${TONE[action.tone || 'quiet']}`}
            >
              {action.icon && <span aria-hidden="true" className="shrink-0">{action.icon}</span>}
              <span className="min-w-0">{action.text || action.label}</span>
            </button>
          ))}
        </span>
      )}
      {open && typeof document !== 'undefined' && createPortal(
        <>
          <div
            aria-hidden="true"
            className="fixed inset-0 z-[650] cursor-default"
            onMouseDown={event => { event.preventDefault(); event.stopPropagation(); }}
            onClick={event => { event.stopPropagation(); restoreFocus.current = true; close(); }}
          />
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label={menuLabel || triggerLabel}
            tabIndex={-1}
            data-row-actions-menu=""
            onKeyDown={moveFocus}
            onClick={event => event.stopPropagation()}
            className="fixed z-[651] overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--panel)] p-1.5 text-[var(--text)] shadow-xl"
            style={{
              top: position.top,
              left: position.left,
              width: position.width,
              maxHeight: 'calc(100dvh - 16px)',
            }}
          >
            {actions.map(action => (
              <button
                key={action.key}
                type="button"
                role="menuitem"
                aria-label={action.label}
                title={action.label}
                data-row-action={action.key}
                onClick={event => {
                  event.stopPropagation();
                  restoreFocus.current = false;
                  triggerRef.current?.focus();
                  close();
                  action.onSelect();
                }}
                className={`w-full min-h-11 justify-start whitespace-normal text-start px-3 py-2 text-sm rounded-lg ${TONE[action.tone || 'quiet']}`}
              >
                {action.icon && <span aria-hidden="true" className="shrink-0">{action.icon}</span>}
                <span className="min-w-0">{action.text || action.label}</span>
              </button>
            ))}
          </div>
        </>,
        document.body,
      )}
    </>
  );
}

export default RowActionsMenu;
