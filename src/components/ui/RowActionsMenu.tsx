import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal } from 'lucide-react';

export interface RowActionItem {
  key: string;
  label: string;
  icon?: React.ReactNode;
  onSelect: () => void;
  danger?: boolean;
  primary?: boolean;
  disabled?: boolean;
}

/**
 * Responsive row actions: one compact button that opens a fixed-position menu, so a long list of
 * icon buttons never pushes the last action out of a table cell. The menu is portalled to the body
 * so a scrolling table wrapper cannot clip it.
 */
export default function RowActionsMenu({ label, actions, buttonClassName = '' }: {
  label: string;
  actions: RowActionItem[];
  buttonClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, right: 0, maxHeight: 320 });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const place = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const gap = 4;
    const top = rect.bottom + gap;
    setPosition({
      top,
      right: Math.max(8, window.innerWidth - rect.right),
      maxHeight: Math.max(120, Math.min(window.innerHeight - top - 8, window.innerWidth < 640 ? 320 : 420)),
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    place();
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (menuRef.current?.contains(target) || buttonRef.current?.contains(target))) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const onReposition = () => place();
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [open]);

  if (actions.length === 0) return null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(value => !value)}
        className={`btn-quiet btn-icon min-h-11 min-w-11 items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--brass-text)] ${buttonClassName}`}
      >
        <MoreHorizontal aria-hidden="true" size={17} />
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          tabIndex={-1}
          style={{ top: position.top, right: position.right, maxHeight: position.maxHeight }}
          className="fixed z-[180] w-72 max-w-[calc(100vw-16px)] overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-1.5 text-sm text-[var(--text)] shadow-xl"
          onKeyDown={event => {
            const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') || []);
            const at = items.indexOf(document.activeElement as HTMLButtonElement);
            if (event.key === 'ArrowDown') { event.preventDefault(); items[(at + 1) % items.length]?.focus(); }
            if (event.key === 'ArrowUp') { event.preventDefault(); items[(at - 1 + items.length) % items.length]?.focus(); }
            if (event.key === 'Home') { event.preventDefault(); items[0]?.focus(); }
            if (event.key === 'End') { event.preventDefault(); items[items.length - 1]?.focus(); }
          }}
        >
          {actions.map(action => (
            <button
              key={action.key}
              type="button"
              role="menuitem"
              disabled={action.disabled}
              onClick={() => { setOpen(false); action.onSelect(); }}
              className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors hover:bg-[var(--elevated)] disabled:opacity-50 ${action.danger ? 'text-[var(--neg)]' : action.primary ? 'text-[var(--brass-text)]' : 'text-[var(--text)]'}`}
            >
              {action.icon && <span aria-hidden="true" className="inline-flex shrink-0">{action.icon}</span>}
              <span className="min-w-0 break-words">{action.label}</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
