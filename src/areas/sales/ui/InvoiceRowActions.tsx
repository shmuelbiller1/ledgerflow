import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ban, Copy, DollarSign, Download, Eye, Mail, MoreHorizontal, Pencil, Trash2, Undo2 } from 'lucide-react';
import { cn } from '../../../lib/utils';

export interface InvoiceMenuAction {
  key: string;
  label: string;
  icon?: React.ReactNode;
  onSelect: () => void;
  danger?: boolean;
  ariaLabel?: string;
}

export interface InvoiceRowActionVariants {
  icon: string;
  primary: string;
  danger: string;
  menuDanger: string;
  menuTonal: string;
}

const defaultVariants: InvoiceRowActionVariants = {
  icon: 'btn-quiet btn-icon min-h-11 min-w-11 lg:min-h-0 lg:min-w-0 inline-block bg-[var(--surface)] border-[var(--line)] p-2.5 rounded-lg text-base font-normal text-[var(--muted)] hover:text-[var(--brass-text)]',
  primary: 'btn-primary btn-icon min-h-11 min-w-11 lg:min-h-0 lg:min-w-0 inline-block border-0 p-2.5 rounded-lg text-base font-normal shadow-sm',
  danger: 'btn-danger btn-icon min-h-11 min-w-11 lg:min-h-0 lg:min-w-0 inline-block bg-[var(--neg)]/10 border-[var(--neg)]/30 p-2.5 rounded-lg text-base font-normal',
  menuDanger: 'btn-danger border-0 bg-transparent text-[var(--neg)]',
  menuTonal: 'btn-tonal border-0 bg-transparent font-normal text-[var(--text)] shadow-none',
};

/** Primary row buttons stay in the row; the rest live in a fixed menu so a long status never cuts them off. */
export function InvoiceRowActions({ moreLabel, edit, pay, writeOff, actions, variants = defaultVariants }: {
  moreLabel: string;
  edit?: { label: string; title: string; onSelect: () => void };
  pay?: { label: string; title: string; onSelect: () => void };
  writeOff?: { label: string; onSelect: () => void };
  actions: InvoiceMenuAction[];
  variants?: InvoiceRowActionVariants;
}) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (menuRef.current?.contains(target) || triggerRef.current?.contains(target))) return;
      close(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close(true);
    };
    const onDismiss = (event: Event) => {
      // Scrolling the menu itself must not close it; only movement of the page behind it should.
      if (event.type === 'scroll' && event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      close(false);
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('scroll', onDismiss, true);
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('scroll', onDismiss, true);
    };
  }, [open, close]);
  const toggle = () => {
    if (open) { close(true); return; }
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = 240;
    const margin = 8;
    const estimatedHeight = actions.length * 44 + 16;
    // Room between the trigger and the viewport edge (including the 4px gap and margin).
    const below = Math.max(0, window.innerHeight - rect.bottom - 4 - margin);
    const above = Math.max(0, rect.top - 4 - margin);
    // Open down when it fits there; otherwise open on the side with the most room and stay inside it.
    const openingUp = estimatedHeight > below && above > below;
    const available = openingUp ? above : below;
    const maxHeight = Math.max(0, Math.min(available, Math.round(window.innerHeight * 0.7), 420));
    setPlace({
      left: Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin)),
      ...(openingUp ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
      maxHeight,
    });
    setOpen(true);
  };
  const onMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
    if (!items.length) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : event.key === 'ArrowDown' ? (at < 0 ? 0 : (at + 1) % items.length) : (at <= 0 ? items.length - 1 : at - 1);
    items[next].focus();
  };
  const run = (action: () => void) => { setOpen(false); triggerRef.current?.focus(); action(); };
  const actionFor = (key: string) => actions.find(action => action.key === key);
  const deposit = actionFor('deposit');
  const spread = actionFor('spread');
  const reverseWriteOff = actionFor('reverseWriteOff');
  const email = actionFor('email');
  const preview = actionFor('preview');
  const download = actionFor('download');
  const duplicate = actionFor('duplicate');
  const voidInvoice = actionFor('void');
  return (
    <div className="relative flex items-center justify-end gap-1.5 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100 transition-opacity">
      {/* Desktop rows kept the old action cell's width and height; an invisible copy keeps that footprint
          in every language and font while the visible controls below stay compact. */}
      <div aria-hidden="true" className="hidden lg:flex items-center justify-end gap-1.5 invisible">
        {edit && <span className={variants.icon}><Pencil aria-hidden="true" size={15} /></span>}
        {pay && <span className={variants.primary}><DollarSign aria-hidden="true" size={15} /></span>}
        {deposit && <span className="btn-tonal min-h-0 min-w-0 inline-block border-[var(--pos)]/30 bg-transparent px-3 py-2 rounded-lg text-xs font-semibold text-[var(--pos)] whitespace-normal hover:bg-[var(--pos)]/10">{deposit.label}</span>}
        {spread && <span className="btn-quiet min-h-0 min-w-0 inline-block border-0 px-3 py-2 rounded-lg text-xs font-normal text-[var(--brass-text)] whitespace-normal link-affordance">{spread.label}</span>}
        {reverseWriteOff && <span className="btn-tonal btn-icon min-h-0 min-w-0 inline-block bg-[var(--surface)] border-[var(--line)] p-2.5 rounded-lg text-base font-normal text-[var(--brass-text)]">{reverseWriteOff.icon ?? <Undo2 aria-hidden="true" size={15} />}</span>}
        {writeOff && <span className={variants.danger}><Ban aria-hidden="true" size={15} /></span>}
        {email && <span className={variants.icon}>{email.icon ?? <Mail aria-hidden="true" size={15} />}</span>}
        {preview && <span className={variants.icon}>{preview.icon ?? <Eye aria-hidden="true" size={15} />}</span>}
        {download && <span className={variants.icon}>{download.icon ?? <Download aria-hidden="true" size={15} />}</span>}
        {duplicate && <span className={variants.icon}>{duplicate.icon ?? <Copy aria-hidden="true" size={15} />}</span>}
        {voidInvoice && <span className="btn-danger btn-icon min-h-0 min-w-0 inline-block bg-[var(--surface)] border-[var(--line)] p-2.5 rounded-xl text-base font-normal text-[var(--muted)] hover:border-[var(--line)] hover:text-[var(--neg)]">{voidInvoice.icon ?? <Trash2 aria-hidden="true" size={15} />}</span>}
      </div>
      <div className="flex items-center justify-end gap-1.5 lg:absolute lg:end-0 lg:top-1/2 lg:-translate-y-1/2">
        {edit && (
          <button type="button" onClick={edit.onSelect} className={variants.icon} title={edit.title} aria-label={edit.label}>
            <Pencil aria-hidden="true" size={15} />
          </button>
        )}
        {pay && (
          <button type="button" onClick={pay.onSelect} className={variants.primary} title={pay.title} aria-label={pay.label}>
            <DollarSign aria-hidden="true" size={15} />
          </button>
        )}
        {writeOff && (
          <button type="button" onClick={writeOff.onSelect} className={variants.danger} title={writeOff.label} aria-label={writeOff.label}>
            <Ban aria-hidden="true" size={15} />
          </button>
        )}
        <button ref={triggerRef} type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-controls={menuId} aria-label={moreLabel} title={moreLabel} className={variants.icon}>
          <MoreHorizontal aria-hidden="true" size={15} />
        </button>
      </div>
      {open && place && createPortal(
        <div ref={menuRef} id={menuId} role="menu" aria-label={moreLabel} tabIndex={-1} onKeyDown={onMenuKeyDown}
          style={{ position: 'fixed', left: place.left, top: place.top, bottom: place.bottom, width: 240, maxHeight: place.maxHeight }}
          className="z-[150] overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-1.5 shadow-xl">
          {actions.map(action => (
            <button key={action.key} type="button" role="menuitem" aria-label={action.ariaLabel} onClick={() => run(action.onSelect)}
              className={cn('flex min-h-11 w-full items-center justify-start gap-2 rounded-lg px-3 py-2 text-start text-sm hover:bg-[var(--ink)]', action.danger ? variants.menuDanger : variants.menuTonal)}>
              {action.icon}{action.label}
            </button>
          ))}
        </div>, document.body)}
    </div>
  );
}
