/**
 * The one central company filter for deals (docs/design/CRM.md §1).
 *
 * A company is a label of the deal, not a customer. Every read, total, search, forecast, export,
 * Flo tool, connected-app read and write asks this module which deals a caller may see, so a
 * later per-person limit changes `companyScopeFor` only. Today people see every company; an
 * assistant sees only the workspace's `assistantWorldScope` company.
 */
import type { Deal } from '../model';

export type CompanyScope = { dimensionId: string; value: string } | null;

/** The workspace's world axis id (`world` when present, else the first axis marked isWorld). */
export function worldAxisId(workspace: Record<string, unknown> | null | undefined): string | null {
  const dims = Array.isArray(workspace?.dimensions) ? workspace.dimensions : [];
  const worlds = dims.filter(item => item && typeof item === 'object' && (item as { isWorld?: unknown }).isWorld === true) as Array<Record<string, unknown>>;
  if (!worlds.length) return null;
  const preferred = worlds.find(item => String(item.id || '') === 'world') || worlds[0];
  const id = String(preferred.id || '').trim();
  return id || null;
}

/**
 * The company scope for a caller. A person gets `null` today: there is no per-person company
 * limit yet. An assistant gets the owner's `assistantWorldScope` on the world axis. The scope
 * fails closed when the value is set but the workspace has no world axis.
 */
export function companyScopeFor(workspace: Record<string, unknown> | null | undefined, caller: 'person' | 'assistant' = 'person'): CompanyScope {
  if (caller !== 'assistant') return null;
  const configured = workspace?.assistantWorldScope;
  if (typeof configured !== 'string' || !configured.trim()) return null;
  const axis = worldAxisId(workspace);
  return { dimensionId: axis ?? 'world', value: configured.trim() };
}

/** True only when the deal carries the scoped company label. A missing label is hidden (fail closed). */
export function dealInScope(deal: Pick<Deal, 'labels'> | null | undefined, scope: CompanyScope): boolean {
  if (!scope) return true;
  const labels = deal && typeof deal.labels === 'object' && deal.labels !== null && !Array.isArray(deal.labels) ? deal.labels : {};
  return labels[scope.dimensionId] === scope.value;
}

/** The deals a caller may see. Remove hidden deals before grouping, counting, summing, sorting or export. */
export function visibleDeals<T extends Pick<Deal, 'labels'>>(deals: readonly T[], scope: CompanyScope): T[] {
  return scope ? deals.filter(deal => dealInScope(deal, scope)) : [...deals];
}
