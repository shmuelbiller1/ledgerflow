import { RECORD_TABS } from './recordLinks';

/** Records with a page of their own. A bookmark keeps only what it is and its id: a name stays out of the browser's storage. */
export const BOOKMARK_RECORDS = ['invoice', 'bill', 'customer', 'vendor'] as const;
export interface BookmarkRecord { type: (typeof BOOKMARK_RECORDS)[number]; id: string }
export interface Bookmark { tab: string; sub?: string; action?: string; record?: BookmarkRecord }
export const recordBookmark = (record: BookmarkRecord): Bookmark => ({ tab: RECORD_TABS[record.type], record });
export interface BookmarkRegistry { tabs: readonly string[]; reports: readonly string[]; settings: readonly string[]; actions?: readonly string[] }
export const MAX_BOOKMARKS = 40;
export const bookmarkKey = (page: Bookmark) => JSON.stringify([page.tab, page.sub || '', page.action || '', ...(page.record ? [page.record.type, page.record.id] : [])]);
export const bookmarkStorageKey = (uid: string, workspace: string) => `ledgerflow:bookmarks:v1:${JSON.stringify([uid, workspace])}`;
export function validBookmark(value: unknown, registry: BookmarkRegistry): Bookmark | null {
  if (!value || typeof value !== 'object') return null;
  const page = value as Partial<Bookmark>;
  if (typeof page.tab !== 'string' || !registry.tabs.includes(page.tab)) return null;
  if (page.sub !== undefined) {
    if (typeof page.sub !== 'string') return null;
    const subs = page.tab === 'reports' ? registry.reports : page.tab === 'settings' ? registry.settings : [];
    if (!subs.includes(page.sub)) return null;
  }
  if (page.action !== undefined) {
    if (typeof page.action !== 'string' || !(registry.actions || []).includes(page.action)) return null;
  }
  const record = page.record as Partial<BookmarkRecord> | undefined;
  if (record !== undefined) {
    const type = BOOKMARK_RECORDS.find(known => known === record?.type);
    if (!type || RECORD_TABS[type] !== page.tab || typeof record?.id !== 'string' || !record.id || record.id.length > 200) return null;
    return recordBookmark({ type, id: record.id });
  }
  return { tab: page.tab, ...(page.sub ? { sub: page.sub } : {}), ...(page.action ? { action: page.action } : {}) };
}
export function parseBookmarks(raw: string | null, registry: BookmarkRegistry): Bookmark[] {
  try {
    const data: unknown = JSON.parse(raw || 'null');
    if (!data || typeof data !== 'object' || (data as { version?: unknown }).version !== 1 || !Array.isArray((data as { pages?: unknown }).pages)) return [];
    const found = new Set<string>();
    return ((data as { pages: unknown[] }).pages).flatMap(item => {
      const page = validBookmark(item, registry);
      if (!page || found.has(bookmarkKey(page))) return [];
      found.add(bookmarkKey(page)); return [page];
    }).slice(0, MAX_BOOKMARKS);
  } catch { return []; }
}
export function reorderBookmark(pages: Bookmark[], key: string, delta: -1 | 1): Bookmark[] {
  const index = pages.findIndex(page => bookmarkKey(page) === key), target = index + delta;
  if (index < 0 || target < 0 || target >= pages.length) return pages;
  const next = [...pages]; [next[index], next[target]] = [next[target], next[index]]; return next;
}
