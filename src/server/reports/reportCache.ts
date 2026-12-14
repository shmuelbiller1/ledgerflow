/**
 * The server report cache (moved out of reportRoutes.ts, which re-exports it): a P&L or balance sheet worked out in
 * the last minute, keyed by URL, user and the balance snapshot read, bounded, and evicted on every domain event.
 */
import type express from 'express';
import crypto from 'crypto';
import { requestUser } from '../auth/requestUser';
import { serverProvenance, type ReportProvenance } from '../../lib/reportProvenance';
import { registerReportCacheInvalidator } from '../events/internalSubscribers';

/** a P&L or balance sheet worked out in the last minute, with the moment it was (`at`) */
export const REPORT_CACHE = new Map<string, { data: object; expiry: number; at: number; workspaceId?: string }>();
const CACHE_TTL_MS = 60000; // 60 seconds

/** #1073 §2 (EVT-1): evict cached server reports for a workspace immediately when any domain event commits. */
export function invalidateWorkspaceReportCache(workspaceId: string): number {
  let evicted = 0;
  for (const [key, entry] of REPORT_CACHE) {
    if (entry.workspaceId === workspaceId) {
      REPORT_CACHE.delete(key);
      evicted++;
    }
  }
  return evicted;
}

registerReportCacheInvalidator((workspaceId) => {
  invalidateWorkspaceReportCache(workspaceId);
});

/** AUD-10: every report answer says where it comes from (reportProvenance.ts); a cached one says when */
export function withProvenance<T extends object>(data: T, cachedAt?: number): T & { provenance: ReportProvenance } {
  return { ...data, provenance: serverProvenance(cachedAt) };
}

/**
 * #645: the cache is bounded, like the other in-process caches here (supabaseAuth.ts, cspViolations.ts). When it is
 * full, the entries the TTL has already expired are dropped; if it is still full, it starts again empty. An expired
 * entry is never served either way (the read checks `expiry`).
 */
export const REPORT_CACHE_LIMIT = 500;

export function rememberReport(key: string, data: object, now = Date.now(), workspaceId?: string) {
  if (REPORT_CACHE.size >= REPORT_CACHE_LIMIT) {
    for (const [k, v] of REPORT_CACHE) if (v.expiry <= now) REPORT_CACHE.delete(k);
    if (REPORT_CACHE.size >= REPORT_CACHE_LIMIT) REPORT_CACHE.clear();
  }
  REPORT_CACHE.set(key, { data, expiry: now + CACHE_TTL_MS, at: now, ...(workspaceId ? { workspaceId } : {}) });
}
export const remember = (key: string | null, data: object, workspaceId?: string) => {
  if (key !== null) rememberReport(key, data, Date.now(), workspaceId);
};

/** The number of cached report answers (for the #645 test). */
export function reportCacheSize(): number {
  return REPORT_CACHE.size;
}

/**
 * L-123: `snapshot` is the balance snapshot the report reads (openingKey), so a stale or rebuilt one is never answered
 * from the cache. AUD-10: the cache is by URL, so a new URL (`&_read=…`) always reads fresh — callers rely on that.
 * #645: the key also carries the parsed parameters the report reads (`params`), and `rememberReport` bounds the cache,
 * so a burst of distinct URLs costs at most REPORT_CACHE_LIMIT entries. The user stays in it.
 */
export function getCacheKey(req: express.Request, snapshot = 'none', params: object = {}): string {
  const payload = JSON.stringify({ path: req.path, query: req.query, params, user: requestUser(req)?.uid, snapshot });
  return crypto.createHash('sha256').update(payload).digest('hex');
}
