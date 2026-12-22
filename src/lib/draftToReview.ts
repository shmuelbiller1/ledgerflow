/**
 * Which assistant draft the review page should open (#1470 B02), and how many are waiting.
 * Flo, a notice and the side panel all ask here, so the page opens the draft that was meant. The request is
 * kept per person and workspace: after another account signs in on the same tab it is never used.
 */
export interface OpenDraft { id: string; createdAt: string; expiresAt: string; pendingSteps: number }

type Hear = (key: string, drafts?: readonly OpenDraft[]) => void;
/** Told of a request (no drafts) and of a list just read (with them). */
const listeners = new Set<Hear>();
const tell: Hear = (key, drafts) => { for (const hear of [...listeners]) hear(key, drafts); };
const listenWith = (hear: Hear) => { listeners.add(hear); return () => { listeners.delete(hear); }; };
const keyOf = (workspaceId: string, uid: string) => `lf_assistant_review_${workspaceId}_${uid}`;

/** False when this browser cannot keep the choice (storage switched off): the caller says so. */
export function requestDraft(workspaceId: string, uid: string, sandboxId: string): boolean {
  try { sessionStorage.setItem(keyOf(workspaceId, uid), sandboxId); } catch { return false; }
  tell(keyOf(workspaceId, uid));
  return true;
}

/** The requested draft, once: '' when there is none. Throws when storage is switched off. */
export function takeRequestedDraft(workspaceId: string, uid: string): string {
  const key = keyOf(workspaceId, uid);
  const id = sessionStorage.getItem(key) || '';
  sessionStorage.removeItem(key);
  return id;
}

/** The review page may already be open when a notice is pressed. */
export const onDraftRequested = (listen: () => void): (() => void) =>
  listenWith((_key, drafts) => { if (!drafts) listen(); });

/** A screen that has just read the open drafts shares the list, so the side panel's count needs no second read. */
export function shareOpenDrafts(workspaceId: string, uid: string, drafts: readonly OpenDraft[]): void {
  tell(keyOf(workspaceId, uid), drafts);
}

export const onOpenDrafts = (workspaceId: string, uid: string, listen: (drafts: readonly OpenDraft[]) => void): (() => void) =>
  listenWith((key, drafts) => { if (drafts && key === keyOf(workspaceId, uid)) listen(drafts); });
