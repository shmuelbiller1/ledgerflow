import { clearFirstWeekDismissed } from './firstWeekChecklist';

/**
 * EASY-4: ask the dashboard to reopen its setup checklist. The dismissal flags are cleared before
 * navigation, so a dashboard mounted later reads "not dismissed"; the event covers a dashboard that
 * is already on screen.
 */
export const SETUP_REOPEN_EVENT = 'ledgerflow:setup-reopen';

export function requestSetupReopen(uid: string | null | undefined, workspaceId: string | null | undefined): void {
  try {
    if (workspaceId) localStorage.removeItem(`lf_checklist_dismissed_${workspaceId}`);
  } catch { /* storage unavailable: the component listener still resets the mounted dashboard */ }
  clearFirstWeekDismissed(uid, workspaceId);
  if (typeof window !== 'undefined') window.dispatchEvent(new window.Event(SETUP_REOPEN_EVENT));
}
