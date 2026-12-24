import { clearFirstWeekDismissed } from './firstWeekChecklist';
import { reopenStartHere } from './startHereDismissal';

/**
 * EASY-4: ask the dashboard to reopen its setup checklist. The dismissal flags are cleared before
 * navigation, so a dashboard mounted later reads "not dismissed"; the event covers a dashboard that
 * is already on screen.
 */
export const SETUP_REOPEN_EVENT = 'ledgerflow:setup-reopen';

/** the books whose list was asked for by hand, until it is hidden again or the page is loaded anew */
let askedFor: string | null = null;
const booksKey = (uid: string | null | undefined, workspaceId: string | null | undefined) => `${uid || ''}:${workspaceId || ''}`;

/** SF-08: a list asked for by hand is shown when it is finished too: a step marked "Not needed" can be wanted later. */
export const setupAskedFor = (uid: string | null | undefined, workspaceId: string | null | undefined): boolean => askedFor === booksKey(uid, workspaceId);
export const forgetSetupAskedFor = (): void => { askedFor = null; };

export function requestSetupReopen(uid: string | null | undefined, workspaceId: string | null | undefined): void {
  askedFor = booksKey(uid, workspaceId);
  reopenStartHere(uid, workspaceId);
  clearFirstWeekDismissed(uid, workspaceId);
  if (typeof window !== 'undefined') window.dispatchEvent(new window.Event(SETUP_REOPEN_EVENT));
}
