/** Whether the person closed the "What do you want to do?" panel for this person and workspace. */
export const startHereDismissedKey = (uid: string | null | undefined, workspaceId: string | null | undefined) =>
  `ledgerflow:start-here-dismissed:v1:${JSON.stringify([uid || 'guest', workspaceId || 'none'])}`;

export function isStartHereDismissed(uid: string | null | undefined, workspaceId: string | null | undefined): boolean {
  try { return localStorage.getItem(startHereDismissedKey(uid, workspaceId)) === 'true'; } catch { return false; }
}

export function dismissStartHere(uid: string | null | undefined, workspaceId: string | null | undefined): void {
  try { localStorage.setItem(startHereDismissedKey(uid, workspaceId), 'true'); } catch { /* keep closed for this visit */ }
}

/** The setup list is opened again: its first question comes back with it. */
export function reopenStartHere(uid: string | null | undefined, workspaceId: string | null | undefined): void {
  try { localStorage.removeItem(startHereDismissedKey(uid, workspaceId)); } catch { /* the list itself still opens */ }
}
