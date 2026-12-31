/**
 * Which assistant draft the review page should open (#1470 B02), and how many are waiting.
 * Flo, a notice and the side panel all ask here, so the page opens the draft that was meant. The request is
 * kept per person and workspace: after another account signs in on the same tab it is never used. It lives in
 * memory only, so it works when the browser's storage is switched off, and a reload simply forgets it.
 */
export interface OpenDraft { id: string; createdAt: string; expiresAt: string; pendingSteps: number; /** the connected app whose running draft it is */ app?: string }

type Hear = (key: string, drafts?: readonly OpenDraft[]) => void;
/** Told of a request (no drafts) and of a list just read (with them). */
const listeners = new Set<Hear>();
const tell: Hear = (key, drafts) => { for (const hear of [...listeners]) hear(key, drafts); };
const listenWith = (hear: Hear) => { listeners.add(hear); return () => { listeners.delete(hear); }; };
const keyOf = (workspaceId: string, uid: string) => `${workspaceId}_${uid}`;
const requests = new Map<string, string>();
/** The list last read, for a screen that opens after the side panel has read it. */
const latest = new Map<string, readonly OpenDraft[]>();

export function requestDraft(workspaceId: string, uid: string, sandboxId: string): void {
  requests.set(keyOf(workspaceId, uid), sandboxId);
  tell(keyOf(workspaceId, uid));
}

/** The requested draft, once: '' when there is none. */
export function takeRequestedDraft(workspaceId: string, uid: string): string {
  const key = keyOf(workspaceId, uid);
  const id = requests.get(key) ?? '';
  requests.delete(key);
  return id;
}

/** The review page may already be open when a notice is pressed. */
export const onDraftRequested = (listen: () => void): (() => void) =>
  listenWith((_key, drafts) => { if (!drafts) listen(); });

/** A screen that has just read the open drafts shares the list, so the side panel's count needs no second read. */
export function shareOpenDrafts(workspaceId: string, uid: string, drafts: readonly OpenDraft[]): void {
  latest.set(keyOf(workspaceId, uid), drafts);
  tell(keyOf(workspaceId, uid), drafts);
}

/** The open drafts now, when some screen has read them, and every time one reads them again. */
export function onOpenDrafts(workspaceId: string, uid: string, listen: (drafts: readonly OpenDraft[]) => void): () => void {
  const mine = keyOf(workspaceId, uid);
  const known = latest.get(mine);
  if (known) listen(known);
  return listenWith((key, drafts) => { if (drafts && key === mine) listen(drafts); });
}
