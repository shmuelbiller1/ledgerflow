import { toast } from 'sonner';
import { safeConfirm } from './utils';

import { BRAND_NAME } from '../config/brand';
import { startupWords } from '../locales/areas/startup';
export type RegisterSWFn = (options?: {
  immediate?: boolean;
  onNeedReload?: () => void;
  onNeedRefresh?: () => void;
  onOfflineReady?: () => void;
  onRegistered?: (registration: ServiceWorkerRegistration | undefined) => void;
  onRegisterError?: (error: unknown) => void;
}) => (reloadPage?: boolean) => Promise<void>;

export interface PWAUpdateState {
  updateAvailable: boolean;
  offlineReady: boolean;
  updating: boolean;
}

type UnsavedWorkGuard = () => boolean;
type PWAUpdateListener = (state: PWAUpdateState) => void;

const unsavedGuards = new Set<UnsavedWorkGuard>();
const listeners = new Set<PWAUpdateListener>();
const dirtyInputRefs = new Set<WeakRef<Element>>();
const elementWeakRefs = new WeakMap<Element, WeakRef<Element>>();
const instrumentedDocs = new WeakSet<Document>();

let state: PWAUpdateState = {
  updateAvailable: false,
  offlineReady: false,
  updating: false,
};

let applyServiceWorkerUpdate: ((reloadPage?: boolean) => Promise<void>) | null = null;
let reloadActivePage: () => void = () => {
  if (typeof window !== 'undefined') {
    window.location.reload();
  }
};
let approvedReloadInThisTab = false;
let deferredControllerReload = false;

/** Prunes garbage-collected or disconnected form controls from the tracked WeakRef set. */
function pruneDirtyInputRefs(): void {
  for (const ref of [...dirtyInputRefs]) {
    const el = ref.deref();
    if (!el || !el.isConnected) {
      dirtyInputRefs.delete(ref);
    }
  }
}

/** Weakly records a form control as having unsaved edits without pinning detached DOM nodes. */
function trackDirtyElement(el: Element): void {
  let ref = elementWeakRefs.get(el);
  if (!ref) {
    ref = new WeakRef(el);
    elementWeakRefs.set(el, ref);
  }
  dirtyInputRefs.add(ref);
}

/** Checks whether an event target is an editable user form control eligible for dirty tracking. */
function isTrackableFormControl(target: EventTarget | null): target is HTMLElement & {
  type?: string;
  readOnly?: boolean;
  disabled?: boolean;
} {
  if (!target || typeof target !== 'object' || !('tagName' in target)) return false;
  const el = target as HTMLElement & { type?: string; readOnly?: boolean; disabled?: boolean };
  if (el.disabled || el.readOnly || el.hasAttribute?.('data-pwa-ignore-dirty')) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag === 'input') {
    const type = (el.type || 'text').toLowerCase();
    return type !== 'search' && type !== 'hidden' && type !== 'button' && type !== 'submit' && type !== 'reset';
  }
  return Boolean(el.isContentEditable);
}

/** Clears dirty tracking strictly for controls contained within the saved panel `container`. */
export function clearDirtyTracking(container: ParentNode | null): void {
  pruneDirtyInputRefs();
  if (!container || !('contains' in container)) return;
  for (const ref of [...dirtyInputRefs]) {
    const el = ref.deref();
    if (!el || !el.isConnected || (container as Node).contains(el)) {
      dirtyInputRefs.delete(ref);
    }
  }
}

/** Attaches focus-independent input/change/reset listeners to detect unsaved page form edits. */
export function attachDirtyTracking(doc: Document | null = typeof document !== 'undefined' ? document : null): void {
  if (!doc || instrumentedDocs.has(doc)) return;
  instrumentedDocs.add(doc);

  const markDirty = (event: Event) => {
    pruneDirtyInputRefs();
    if (isTrackableFormControl(event.target)) {
      trackDirtyElement(event.target);
    }
  };
  const clearFormOnReset = (event: Event) => {
    pruneDirtyInputRefs();
    const form = event.target;
    if (form && typeof form === 'object' && 'contains' in form) {
      for (const ref of [...dirtyInputRefs]) {
        const el = ref.deref();
        if (el && (form as Node).contains(el)) {
          dirtyInputRefs.delete(ref);
        }
      }
    }
  };

  doc.addEventListener('input', markDirty, true);
  doc.addEventListener('change', markDirty, true);
  doc.addEventListener('reset', clearFormOnReset, true);
}

/** Updates internal PWA state and notifies subscribed listeners. */
function emitState(next: Partial<PWAUpdateState>) {
  state = { ...state, ...next };
  for (const listener of listeners) {
    listener(state);
  }
}

/** Returns a shallow snapshot of the current PWA service-worker update state. */
export function getPWAUpdateState(): PWAUpdateState {
  return { ...state };
}

/** Subscribes to PWA service-worker update state transitions; returns an unsubscribe callback. */
export function subscribePWAUpdate(listener: PWAUpdateListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Registers a callback that returns `true` while a component holds unsaved draft work. */
export function registerUnsavedWorkGuard(guard: UnsavedWorkGuard): () => void {
  unsavedGuards.add(guard);
  return () => {
    unsavedGuards.delete(guard);
  };
}

/**
 * Detects whether the current browser tab has open modal editors, explicit dirty markers,
 * or active editable form fields so a service-worker update never discards in-progress work.
 */
export function hasUnsavedDocumentWork(doc: Document | null = typeof document !== 'undefined' ? document : null): boolean {
  for (const guard of unsavedGuards) {
    try {
      if (guard()) return true;
    } catch {
      // Ignore faulty guard and continue checking DOM state.
    }
  }
  if (!doc) return false;

  if (doc.querySelector('[data-unsaved-changes="true"]')) {
    return true;
  }

  pruneDirtyInputRefs();
  for (const ref of dirtyInputRefs) {
    const el = ref.deref();
    if (el && el.isConnected && el.ownerDocument === doc) {
      return true;
    }
  }

  // Open modal dialogs containing editable controls (journal entry, invoice, reconciliation, settings forms)
  const openModal = doc.querySelector('[aria-modal="true"]');
  if (openModal && openModal.querySelector('input:not([type="hidden"]):not([type="search"]):not([readonly]), textarea:not([readonly]), select:not([disabled]), [contenteditable="true"]')) {
    return true;
  }

  // Active focused input/textarea with non-empty user content inside a form
  const active = doc.activeElement as (HTMLElement & { value?: string; readOnly?: boolean; type?: string }) | null;
  if (active && active !== doc.body) {
    const tag = active.tagName.toLowerCase();
    if ((tag === 'textarea' || (tag === 'input' && active.type !== 'search' && active.type !== 'checkbox' && active.type !== 'radio')) && !active.readOnly) {
      if (typeof active.value === 'string' && active.value.trim().length > 0) {
        return true;
      }
    }
    if (active.isContentEditable) {
      return true;
    }
  }

  return false;
}

/**
 * Applies a waiting service worker update only on explicit user action, confirming first
 * if open dialogs or form fields indicate unsaved financial edits.
 */
export async function requestSafePWAUpdate(options?: {
  confirmFn?: (message: string) => boolean;
  doc?: Document | null;
}): Promise<boolean> {
  if ((!applyServiceWorkerUpdate && !deferredControllerReload) || !state.updateAvailable || state.updating) {
    return false;
  }
  const confirmFn = options?.confirmFn ?? safeConfirm;
  const doc = options?.doc === undefined ? (typeof document !== 'undefined' ? document : null) : options.doc;

  if (hasUnsavedDocumentWork(doc)) {
    const proceed = confirmFn(startupWords.t('pwaUpdateManager.youHaveOpenEditorUnsaved', { product: BRAND_NAME }));
    if (!proceed) {
      return false;
    }
  }

  if (deferredControllerReload) {
    deferredControllerReload = false;
    approvedReloadInThisTab = false;
    emitState({ updateAvailable: false, updating: false });
    reloadActivePage();
    return true;
  }

  if (!applyServiceWorkerUpdate) {
    return false;
  }

  approvedReloadInThisTab = true;
  emitState({ updating: true });
  try {
    await applyServiceWorkerUpdate(true);
    emitState({ updateAvailable: false, updating: false });
    return true;
  } catch {
    approvedReloadInThisTab = false;
    emitState({ updating: false });
    return false;
  }
}

/**
 * Registers the PWA service worker in safe prompt mode. A new version never reloads a page someone is using: each tab
 * keeps the files of its own version (`versionFiles.ts`) and goes on working until the page is loaded again, the person
 * presses "Update now", or the tab has been out of sight for a long time with nothing unsaved in it.
 */
export function initPWAUpdateManager(
  registerFn: RegisterSWFn,
  options?: {
    notify?: (onAccept: () => void) => void;
    reload?: () => void;
    doc?: Document | null;
    /** Is the page already the newest version? Then the waiting service worker takes over without a word. */
    isNewest?: () => Promise<boolean>;
  }
): () => Promise<boolean> {
  const targetDoc = options?.doc === undefined ? (typeof document !== 'undefined' ? document : null) : options.doc;
  attachDirtyTracking(targetDoc);
  reloadActivePage =
    options?.reload ??
    (() => {
      if (typeof window !== 'undefined') {
        window.location.reload();
      }
    });

  const notify = options?.notify ?? ((onAccept: () => void) => {
    toast.info(startupWords.t('pwaUpdateManager.newVersionReady', { product: BRAND_NAME }), {
      id: 'ledgerflow-pwa-update',
      duration: 20_000,
      closeButton: true,
      description: startupWords.t('pwaUpdateManager.saveAnyOpenWorkThen'),
      action: {
        label: startupWords.t('pwaUpdateManager.updateNow'),
        onClick: (event) => {
          event.preventDefault();
          onAccept();
        },
      },
    });
  });

  const showUpdatePrompt = () => {
    notify(() => {
      void requestSafePWAUpdate({ doc: targetDoc }).then((applied) => {
        if (!applied && state.updateAvailable) {
          showUpdatePrompt();
        }
      });
    });
  };

  /** Runs `older` at once when nothing can say whether the page is the newest version. */
  const whenOlder = (older: () => void, newest?: () => void): Promise<void> | void => {
    if (!options?.isNewest) return older();
    return options.isNewest().catch(() => false).then(yes => { if (yes) newest?.(); else older(); });
  };

  const updateSW = registerFn({
    immediate: true,
    onNeedReload() {
      if (approvedReloadInThisTab) {
        approvedReloadInThisTab = false;
        deferredControllerReload = false;
        reloadActivePage();
        return;
      }
      // another tab took the new version; this one was perhaps never asked, so it only hears that there is one
      void whenOlder(() => {
        deferredControllerReload = true;
        emitState({ updateAvailable: true, updating: false });
        showUpdatePrompt();
      });
    },
    onNeedRefresh() {
      // the page was loaded after the deploy and is already the new version: nothing to ask, nothing to reload
      void whenOlder(() => {
        emitState({ updateAvailable: true });
        showUpdatePrompt();
      }, () => { void updateSW(false).catch(() => { /* the next page load tries again */ }); });
    },
    onOfflineReady() {
      emitState({ offlineReady: true });
    },
    onRegistered(registration) {
      watchForNewVersions(registration, targetDoc);
    },
  });

  applyServiceWorkerUpdate = updateSW;
  updateWhileAway(targetDoc);
  return () => requestSafePWAUpdate({ doc: targetDoc });
}

/** After this long out of sight, a tab with nothing unsaved loads the new version, so nobody has to wait for it. */
export const AWAY_MS = 30 * 60_000;

function updateWhileAway(doc: Document | null): void {
  let away: ReturnType<typeof setTimeout> | undefined;
  doc?.addEventListener('visibilitychange', () => {
    clearTimeout(away);
    if (doc.visibilityState !== 'hidden') return;
    away = setTimeout(() => {
      if (doc.visibilityState === 'hidden' && state.updateAvailable && !hasUnsavedDocumentWork(doc)) void requestSafePWAUpdate({ doc });
    }, AWAY_MS);
  });
}

/** How often an open tab asks the server whether a new version was deployed. */
export const UPDATE_CHECK_INTERVAL_MS = 30 * 60_000;

/**
 * Asks for a new version every 30 minutes and whenever the tab comes back into view, so the
 * "new version" notice appears soon after a deploy, before the old tab asks for a screen file the
 * server no longer has. Only checks; applying the update still waits for the person.
 */
export function watchForNewVersions(
  registration: { update: () => Promise<unknown> } | undefined,
  doc: Document | null = typeof document !== 'undefined' ? document : null,
  every: (fn: () => void, ms: number) => unknown = (fn, ms) => setInterval(fn, ms),
): void {
  if (!registration) return;
  const check = () => {
    if (doc?.visibilityState === 'hidden') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    void Promise.resolve().then(() => registration.update()).catch(() => { /* offline or server busy: next check */ });
  };
  every(check, UPDATE_CHECK_INTERVAL_MS);
  doc?.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'visible') check(); });
}

/** Resets module-level PWA update state and registered guards between unit tests. */
export function resetPWAUpdateManagerForTests(): void {
  unsavedGuards.clear();
  listeners.clear();
  dirtyInputRefs.clear();
  state = {
    updateAvailable: false,
    offlineReady: false,
    updating: false,
  };
  applyServiceWorkerUpdate = null;
  approvedReloadInThisTab = false;
  deferredControllerReload = false;
  reloadActivePage = () => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };
}
