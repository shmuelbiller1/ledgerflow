import { pageKey, type PinnedPage } from './pinnedPages';

/**
 * "Most used" (EASY-2): a separate, closed-by-default list counted on this device only, per person
 * and workspace, and never mixed with bookmarks. Nothing reorders itself because of these counts.
 */
export interface MostUsedState {
  enabled: boolean;
  counts: Record<string, number>;
}

export const MOST_USED_EVENT = 'ledgerflow:most-used';
export const mostUsedStorageKey = (uid: string | null | undefined, workspaceId: string | null | undefined) =>
  `ledgerflow:most-used:v1:${JSON.stringify([uid || 'guest', workspaceId || 'none'])}`;

export function parseMostUsed(raw: string | null): MostUsedState {
  try {
    const parsed = JSON.parse(raw || 'null') as { enabled?: unknown; counts?: unknown } | null;
    if (!parsed || typeof parsed !== 'object') return { enabled: false, counts: {} };
    const counts: Record<string, number> = {};
    if (parsed.counts && typeof parsed.counts === 'object') {
      for (const [key, value] of Object.entries(parsed.counts as Record<string, unknown>)) {
        if (typeof key === 'string' && typeof value === 'number' && Number.isFinite(value) && value > 0) {
          counts[key] = Math.min(100000, Math.floor(value));
        }
      }
    }
    return { enabled: parsed.enabled === true, counts };
  } catch {
    return { enabled: false, counts: {} };
  }
}

function read(key: string): MostUsedState {
  try { return parseMostUsed(localStorage.getItem(key)); } catch { return { enabled: false, counts: {} }; }
}

function write(key: string, state: MostUsedState): void {
  try { localStorage.setItem(key, JSON.stringify({ version: 1, enabled: state.enabled, counts: state.counts })); } catch { /* keep the change for this visit */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new window.Event(MOST_USED_EVENT));
}

/** Count one visit for a permitted page. Does nothing while Most used is off. */
export function recordMostUsedPage(uid: string | null | undefined, workspaceId: string | null | undefined, page: PinnedPage): boolean {
  const key = mostUsedStorageKey(uid, workspaceId);
  const state = read(key);
  if (!state.enabled) return false;
  const id = pageKey(page);
  write(key, { ...state, counts: { ...state.counts, [id]: (state.counts[id] || 0) + 1 } });
  return true;
}

export function setMostUsedEnabled(uid: string | null | undefined, workspaceId: string | null | undefined, enabled: boolean): void {
  const key = mostUsedStorageKey(uid, workspaceId);
  const state = read(key);
  write(key, { ...state, enabled });
}

export function loadMostUsed(uid: string | null | undefined, workspaceId: string | null | undefined): MostUsedState {
  return read(mostUsedStorageKey(uid, workspaceId));
}

/** The most used pages that the person may open now, highest count first, then page key. */
export function topMostUsedPages(
  state: MostUsedState,
  allowed: ReadonlyMap<string, PinnedPage>,
  limit = 5,
): Array<{ key: string; page: PinnedPage; count: number }> {
  return Object.entries(state.counts)
    .flatMap(([key, count]) => {
      const page = allowed.get(key);
      return page ? [{ key, page, count }] : [];
    })
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key, 'en'))
    .slice(0, limit);
}
