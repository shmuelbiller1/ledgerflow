import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { booksVersion } from '../db/pg/booksVersion';

export const CACHEABLE_TOOLS: ReadonlySet<string> = new Set(['ask_books', 'run_report', 'explain_number', 'search_records']);

export interface ToolCache {
  read(tool: string, args: Record<string, unknown>, run: () => Promise<{ value: unknown; cache?: boolean }>): Promise<{ value: unknown; hit: boolean }>;
}

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort(byCodeUnit).filter(k => (value as Record<string, unknown>)[k] !== undefined)
      .map(k => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export interface CacheScope {
  workspaceId: string;
  sandboxId: string;
  client?: string;
  principalId?: string;
  effectivePolicy?: string;
  sourceScope?: string;
  worldScope?: string;
}
interface Entry {
  workspaceId: string; sandboxId: string; client: string; principalId: string; effectivePolicy: string; sourceScope: string;
  worldScope?: string; value: unknown; expiry: number;
}

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

export function completeScope(scope: CacheScope): (CacheScope & Required<Pick<CacheScope, 'client' | 'principalId' | 'effectivePolicy' | 'sourceScope'>>) | null {
  if (!nonEmpty(scope.workspaceId) || typeof scope.sandboxId !== 'string'
    || !nonEmpty(scope.client) || !nonEmpty(scope.principalId) || !nonEmpty(scope.effectivePolicy) || !nonEmpty(scope.sourceScope)) return null;
  return scope as CacheScope & Required<Pick<CacheScope, 'client' | 'principalId' | 'effectivePolicy' | 'sourceScope'>>;
}

export class ReadCache {
  private readonly entries = new Map<string, Entry>();
  constructor(private readonly limit = 500, private readonly ttlMs = 10 * 60_000) {}

  static key(scope: CacheScope, version: string, tool: string, args: Record<string, unknown>, today: string): string {
    return crypto.createHash('sha256').update(canonicalJson({
      cl: scope.client ?? null, w: scope.workspaceId, s: scope.sandboxId, pr: scope.principalId ?? null,
      pol: scope.effectivePolicy ?? null, ss: scope.sourceScope ?? null, wc: scope.worldScope ?? null,
      v: version, t: tool, q: args, d: today,
    })).digest('hex');
  }

  get(key: string, scope: CacheScope, now = Date.now()): { value: unknown } | undefined {
    const complete = completeScope(scope);
    if (!complete) return undefined;
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiry <= now) {
      this.entries.delete(key);
      return undefined;
    }
    if (entry.workspaceId !== complete.workspaceId || entry.sandboxId !== complete.sandboxId
      || entry.client !== complete.client || entry.principalId !== complete.principalId
      || entry.effectivePolicy !== complete.effectivePolicy || entry.sourceScope !== complete.sourceScope
      || (entry.worldScope ?? undefined) !== (complete.worldScope ?? undefined)) return undefined;
    return { value: structuredClone(entry.value) };
  }

  set(key: string, scope: CacheScope, value: unknown, now = Date.now()): void {
    const complete = completeScope(scope);
    if (!complete) return;
    if (this.entries.size >= this.limit && !this.entries.has(key)) {
      for (const [k, v] of this.entries) if (v.expiry <= now) this.entries.delete(k);
      while (this.entries.size >= this.limit) this.entries.delete(this.entries.keys().next().value as string);
    }
    this.entries.set(key, { ...complete, value: structuredClone(value), expiry: now + this.ttlMs });
  }

  dropWorkspace(workspaceId: string): void {
    for (const [k, v] of this.entries) if (v.workspaceId === workspaceId) this.entries.delete(k);
  }

  get size(): number { return this.entries.size; }
}

export const assistantReadCache = new ReadCache();

export { booksVersion };

export function cacheDay(now: Date, timeZone: unknown): string {
  const utc = now.toISOString().slice(0, 10);
  if (typeof timeZone !== 'string' || !timeZone) return `${utc}|${utc}`;
  try {
    return `${utc}|${new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)}`;
  } catch {
    return `${utc}|${utc}`;
  }
}

export function tablesRead(tool: string, args: Record<string, unknown>): readonly string[] | undefined {
  if (tool !== 'search_records') return undefined;
  const collections = args.collections;
  if (!Array.isArray(collections) || !collections.length || !collections.every(c => typeof c === 'string' && /^[A-Za-z]+$/.test(c))) return undefined;
  return collections as string[];
}

export function sandboxToolCache(pool: Pool, scope: { workspaceId: string; sandboxId: string }, namespace: 'http' | 'turn' | 'turn-private-v1' | 'partner',
  options: {
    cache?: ReadCache; today?: () => string; timeZone?: unknown; worldScope?: string;
    client?: string; principalId?: string; effectivePolicy?: string; sourceScope?: string;
    authorize?: () => Promise<void | boolean> | void | boolean;
  } = {}): ToolCache {
  const cache = options.cache ?? assistantReadCache;
  const today = options.today ?? (() => cacheDay(new Date(), options.timeZone));
  const scoped: CacheScope = {
    ...scope, client: options.client ?? namespace, principalId: options.principalId,
    effectivePolicy: options.effectivePolicy, sourceScope: options.sourceScope,
    ...(options.worldScope ? { worldScope: options.worldScope } : {}),
  };
  return {
    async read(tool, args, run) {
      if (!CACHEABLE_TOOLS.has(tool)) return { value: (await run()).value, hit: false };
      if (!completeScope(scoped)) return { value: (await run()).value, hit: false };
      const key = ReadCache.key(scoped, await booksVersion(pool, scope.workspaceId, scope.sandboxId, tablesRead(tool, args)), `${namespace}:${tool}`, args, today());
      const stored = cache.get(key, scoped);
      if (stored) {
        if (options.authorize && await options.authorize() === false) throw new Error('FORBIDDEN: cached result is no longer authorized');
        return { value: stored.value, hit: true };
      }
      const fresh = await run();
      if (fresh.cache !== false) cache.set(key, scoped, fresh.value);
      return { value: fresh.value, hit: false };
    },
  };
}

export function memoryToolCache(scope: CacheScope, cache = new ReadCache(), version = 'fixture',
  authorize?: () => Promise<void | boolean> | void | boolean): ToolCache {
  return {
    async read(tool, args, run) {
      if (!CACHEABLE_TOOLS.has(tool)) return { value: (await run()).value, hit: false };
      if (!completeScope(scope)) return { value: (await run()).value, hit: false };
      const key = ReadCache.key(scope, version, tool, args, 'fixture');
      const stored = cache.get(key, scope);
      if (stored) {
        if (authorize && await authorize() === false) throw new Error('FORBIDDEN: cached result is no longer authorized');
        return { value: stored.value, hit: true };
      }
      const fresh = await run();
      if (fresh.cache !== false) cache.set(key, scope, fresh.value);
      return { value: fresh.value, hit: false };
    },
  };
}
