import { currentPage, pageKey, type PinnedPage } from './pinnedPages';

/**
 * Unfinished work (EASY-6): device-local drafts kept apart per person and workspace. One list of
 * unfinished forms and filters, plus the scroll position of each page. Nothing here is sent to the
 * server and nothing is financial.
 */
export type DraftKind = 'feedback' | 'filters' | 'form';

export interface WorkspaceDraft {
  id: string;
  kind: DraftKind;
  /** The screen the draft belongs to, so "Continue" can return there. */
  page: PinnedPage;
  data: unknown;
  updatedAt: number;
}

export const UNFINISHED_EVENT = 'ledgerflow:unfinished-work';
export const unfinishedStorageKey = (uid: string | null | undefined, workspaceId: string | null | undefined) =>
  `ledgerflow:unfinished:v1:${JSON.stringify([uid || 'guest', workspaceId || 'none'])}`;
export const scrollStorageKey = (uid: string | null | undefined, workspaceId: string | null | undefined) =>
  `ledgerflow:scroll:v1:${JSON.stringify([uid || 'guest', workspaceId || 'none'])}`;

export function parseDrafts(raw: string | null): WorkspaceDraft[] {
  try {
    const parsed = JSON.parse(raw || 'null') as { drafts?: unknown } | null;
    if (!parsed || !Array.isArray(parsed.drafts)) return [];
    return parsed.drafts.flatMap(item => {
      if (!item || typeof item !== 'object') return [];
      const draft = item as Partial<WorkspaceDraft>;
      if (typeof draft.id !== 'string' || !draft.id) return [];
      if (draft.kind !== 'feedback' && draft.kind !== 'filters' && draft.kind !== 'form') return [];
      if (!draft.page || typeof draft.page.tab !== 'string' || !draft.page.tab) return [];
      return [{
        id: draft.id,
        kind: draft.kind,
        page: typeof draft.page.sub === 'string' && draft.page.sub ? { tab: draft.page.tab, sub: draft.page.sub } : { tab: draft.page.tab },
        data: draft.data,
        updatedAt: typeof draft.updatedAt === 'number' ? draft.updatedAt : 0,
      }];
    }).slice(0, 40);
  } catch {
    return [];
  }
}

function read(uid: string | null | undefined, workspaceId: string | null | undefined): WorkspaceDraft[] {
  try { return parseDrafts(localStorage.getItem(unfinishedStorageKey(uid, workspaceId))); } catch { return []; }
}

function notify(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new window.Event(UNFINISHED_EVENT));
}

function write(uid: string | null | undefined, workspaceId: string | null | undefined, drafts: WorkspaceDraft[]): void {
  try { localStorage.setItem(unfinishedStorageKey(uid, workspaceId), JSON.stringify({ version: 1, drafts })); } catch { /* keep for this visit */ }
  notify();
}

export function loadDrafts(uid: string | null | undefined, workspaceId: string | null | undefined): WorkspaceDraft[] {
  return read(uid, workspaceId).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function saveDraft(uid: string | null | undefined, workspaceId: string | null | undefined, draft: Omit<WorkspaceDraft, 'updatedAt'>): void {
  const others = read(uid, workspaceId).filter(item => item.id !== draft.id);
  write(uid, workspaceId, [...others, { ...draft, updatedAt: Date.now() }]);
}

export function removeDraft(uid: string | null | undefined, workspaceId: string | null | undefined, id: string): void {
  write(uid, workspaceId, read(uid, workspaceId).filter(item => item.id !== id));
}

export function clearDrafts(uid: string | null | undefined, workspaceId: string | null | undefined): void {
  write(uid, workspaceId, []);
}

export function loadScroll(uid: string | null | undefined, workspaceId: string | null | undefined, page: PinnedPage): number {
  try {
    const all = JSON.parse(localStorage.getItem(scrollStorageKey(uid, workspaceId)) || '{}') as Record<string, unknown>;
    const value = all[pageKey(page)];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

export function saveScroll(uid: string | null | undefined, workspaceId: string | null | undefined, page: PinnedPage, top: number): void {
  try {
    const key = scrollStorageKey(uid, workspaceId);
    const all = JSON.parse(localStorage.getItem(key) || '{}') as Record<string, number>;
    all[pageKey(page)] = Math.max(0, Math.round(top));
    localStorage.setItem(key, JSON.stringify(all));
  } catch { /* scroll restore is a convenience */ }
}

/** The draft a FeedbackWidget or form reads on mount. */
export function draftData<T>(uid: string | null | undefined, workspaceId: string | null | undefined, id: string): T | undefined {
  return read(uid, workspaceId).find(draft => draft.id === id)?.data as T | undefined;
}

export { currentPage };
