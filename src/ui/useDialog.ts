import { useEffect, useLayoutEffect, useId, useRef, useSyncExternalStore } from 'react';
import { startupWords } from '../locales/areas/startup';
import { useArea } from '../locales/useArea';

/** Safe confirmation modal helper; fails closed in sandboxed iframes where window.confirm throws. */
function safeConfirm(message: string): boolean {
  try {
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      return window.confirm(message);
    }
    return false;
  } catch (error) {
    console.warn('[SANDBOX CAUGHT] window.confirm execution prevented by environment. Refusing destructive action for safety.', error);
    return false;
  }
}

const FOCUSABLE = 'summary:not([tabindex="-1"]), a[href]:not([tabindex="-1"]), button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([type="hidden"]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])';
const FIELD = 'input:not([disabled]):not([type="hidden"]):not([type="file"]), select:not([disabled]), textarea:not([disabled])';

function visible(el: HTMLElement): boolean {
  return el.getClientRects().length > 0;
}

/**
 * The open dialogs, last one topmost. Escape is handled on the dialog node itself (below), which
 * needs the event to bubble through it — true while focus is inside the dialog. Focus can drift
 * out without the reader doing anything: the control that held focus unmounts or disables (a Save
 * button after its save lands), and the browser drops focus to the body. A modal must still answer
 * Escape then, so each open dialog also listens at the document in the capture phase and closes
 * only when it is the topmost one and the event did not start inside it (an Escape that starts
 * inside keeps the existing path, where a field that handles Escape itself still wins). This is
 * the mechanism behind the load-only Escape flake of issue #146.
 */
interface OpenDialog { node: HTMLElement; seq: number }
const openDialogs: OpenDialog[] = [];
let dialogSeq = 0;
const modalListeners = new Set<() => void>();
const notifyModals = () => modalListeners.forEach(listener => listener());
/** A companion can stay mounted but hide while any modal owns the page. */
export function useModalDialogOpen() {
  return useSyncExternalStore(
    listener => { modalListeners.add(listener); return () => { modalListeners.delete(listener); }; },
    () => openDialogs.length > 0,
    () => false,
  );
}

/**
 * The topmost open dialog: the one with no other open dialog inside it, and among separate ones
 * (portals, siblings) the one that opened last. DOM depth decides first because a nested dialog's
 * effect runs before its parent's, so registration order alone would name the parent topmost.
 */
function topmostDialog(): OpenDialog | undefined {
  let top: OpenDialog | undefined;
  for (const entry of openDialogs) {
    if (openDialogs.some((other) => other !== entry && entry.node.contains(other.node))) continue;
    if (!top || entry.seq > top.seq) top = entry;
  }
  return top;
}

/**
 * What a dialog needs to be usable with a keyboard and a screen reader (E-08…E-20): it is announced
 * as a dialog with its title, focus moves into it (the first field, else the first control), Tab
 * stays inside, Escape closes it, and focus goes back where it was when it closes.
 *
 *   const { dialogProps, titleId } = useDialog(onClose, isOpen);
 *   <div {...dialogProps} className="…"> <h2 id={titleId}>New invoice</h2> …
 *
 * `onClose` may ask first (unsaved changes); it is called as it is at the time of the key press.
 */
export function useDialog<T extends HTMLElement = HTMLDivElement>(onClose: () => void, open = true, options?: { modal?: boolean }) {
  // A non-modal companion can stay open while the person works in the page. It still shares
  // focus entry/return and Escape handling, but must not trap Tab or claim the page is inert.
  const modal = options?.modal !== false;
  const ref = useRef<T>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  const previousFocus = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  // Bind keyboard/focus ownership before paint. An async preview can commit outside a click;
  // passive effects leave a visible dialog briefly unable to answer Escape (A-183 CI).
  useLayoutEffect(() => {
    const node = ref.current;
    if (!open || !node) return;
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // A scrolling panel with its own buttons or fields is no first or last stop: Tab reaches those, and
    // they scroll it (also while a save has them switched off). A panel of text alone stays a stop, or the keyboard could not scroll it.
    const scrollsItsControls = (el: HTMLElement) => el.matches('[role="region"]') && el.querySelector('button, input, select, textarea, a[href]') !== null;
    const focusables = () => Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => visible(el) && !scrollsItsControls(el));

    if (!node.contains(document.activeElement)) {
      const field = Array.from(node.querySelectorAll<HTMLElement>(FIELD)).find(visible);
      (field || focusables()[0] || node).focus();
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation(); // an inner dialog closes alone
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab' || !modal) return;
      const items = focusables();
      if (items.length === 0) {
        e.preventDefault();
        node.focus(); // a click beside a switched-off button leaves the focus on the panel around it
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === node)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    node.addEventListener('keydown', onKeyDown);

    // Escape with focus outside the dialog (drifted focus, see the note above): the node's own
    // listener never sees that event, so the topmost open dialog answers it here instead.
    const entry: OpenDialog = { node, seq: ++dialogSeq };
    if (modal) { openDialogs.push(entry); notifyModals(); }
    else node.dataset.nonModalDialog = '';
    const onDocumentKeyDown = (e: KeyboardEvent) => {
      if (!modal || e.defaultPrevented) return;
      if (topmostDialog() !== entry) return;
      if (e.target instanceof Element && e.target.closest('[data-non-modal-dialog]')) return;
      if (e.key === 'Tab') {
        // A disabled action (busy save) drops focus to the body. Pull Tab back into the modal so
        // focus cannot escape to the page behind it while the dialog is still open.
        const active = document.activeElement;
        if (active instanceof Node && node.contains(active) && active !== node) return;
        const items = focusables();
        e.preventDefault();
        if (items.length === 0) { node.focus(); return; }
        (e.shiftKey ? items[items.length - 1] : items[0]).focus();
        return;
      }
      if (e.key !== 'Escape') return;
      if (e.target instanceof Node && node.contains(e.target)) return;
      e.stopPropagation();
      closeRef.current();
    };
    document.addEventListener('keydown', onDocumentKeyDown, true);

    return () => {
      node.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keydown', onDocumentKeyDown, true);
      const at = openDialogs.indexOf(entry);
      if (at >= 0) { openDialogs.splice(at, 1); notifyModals(); }
      if (!modal) delete node.dataset.nonModalDialog;
    };
  }, [open, modal]);

  // Restore after React's mutation-phase selection restoration. Layout cleanup runs before
  // that restoration, which can otherwise refocus an exiting AnimatePresence dialog.
  useEffect(() => {
    const node = ref.current;
    if (!open || !node) return;
    const previous = previousFocus.current;
    return () => {
      if (!modal || !previous?.isConnected) return;
      const active = document.activeElement;
      const other = active instanceof Element ? active.closest('[role="dialog"], [role="alertdialog"]') : null;
      // another dialog took the focus and the trigger is not inside it: leave it there
      if (other && other !== node && !other.contains(previous)) return;
      previous.focus();
    };
  }, [open, modal]);

  return {
    titleId,
    dialogProps: { ref, role: 'dialog' as const, ...(modal ? { 'aria-modal': true as const } : {}), 'aria-labelledby': titleId, tabIndex: -1 },
  };
}

const leaveGuards = new Set<{ message: string }>();

/** Ask before switching tabs when any active form has unsaved changes. */
export function confirmUnsavedLeave(): boolean {
  for (const guard of leaveGuards) {
    if (!safeConfirm(guard.message)) return false;
  }
  return true;
}

/**
 * F-9 / P2-63: while a form has unsaved changes, leaving the page asks first (`beforeunload`),
 * switching views asks `safeConfirm`, and closing the dialog asks `safeConfirm` so the person can keep editing.
 */
export function useUnsavedChangesGuard(
  dirty: boolean,
  message = startupWords.t('useDialog.youHaveUnsavedChangesLeave'),
  active = true,
): void {
  useEffect(() => {
    if (!dirty || !active) return;
    const guard = { message };
    leaveGuards.add(guard);
    if (typeof window === 'undefined') {
      return () => { leaveGuards.delete(guard); };
    }
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = message;
    };
    window.addEventListener('beforeunload', handler);
    return () => {
      leaveGuards.delete(guard);
      window.removeEventListener('beforeunload', handler);
    };
  }, [dirty, message, active]);
}

export function useGuardedClose(dirty: boolean, what: string, onClose: () => void, active = true): () => void {
  const t = useArea(startupWords);
  useUnsavedChangesGuard(dirty, undefined, active);
  return () => {
    if (!dirty || safeConfirm(t('useDialog.discardYourChanges', { what }))) onClose();
  };
}
