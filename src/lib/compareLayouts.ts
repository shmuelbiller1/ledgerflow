/**
 * EU-E8: saved layouts for Compare (the pivot). A layout is the view, rows, columns, grouping and period a person
 * named; kept in this browser per person and workspace (the scope is `layoutScope(uid, workspaceId)`). Storage that refuses keeps nothing — Compare works as before.
 */
export interface CompareLayout { name: string; pivotMode: 'flat' | 'matrix'; rowDim: string; colDim: string; groupBy: string; period: string }

/** one person's layouts in one workspace: two people sharing a browser never overwrite each other's */
export const layoutScope = (uid: string, workspaceId: string) => `${uid}:${workspaceId}`;
export const layoutsKey = (scope: string) => `lf_compare_layouts:${scope}`;
export const MAX_LAYOUTS = 20;
export const isFull = (layouts: readonly unknown[]): boolean => layouts.length >= MAX_LAYOUTS;

export function readLayouts(workspaceId: string): CompareLayout[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(layoutsKey(workspaceId)) || '[]');
    return Array.isArray(parsed) ? parsed.filter(l => l && typeof l.name === 'string').slice(0, 5 * MAX_LAYOUTS) : []; // two browsers that were joined (layoutPreferences.ts) may hold more
  } catch {
    return [];
  }
}

/** Saves (or replaces, by name, any case) a layout; returns the list now kept, or null when storage refused or there is no room for another. */
export function saveLayout(workspaceId: string, layout: CompareLayout): CompareLayout[] | null {
  const name = layout.name.trim();
  if (!name) return null;
  const all = readLayouts(workspaceId);
  const rest = all.filter(l => l.name.toLowerCase() !== name.toLowerCase());
  // a new one never pushes out one that was saved before
  if (rest.length === all.length && isFull(all)) return null;
  const next = [{ ...layout, name }, ...rest];
  try { localStorage.setItem(layoutsKey(workspaceId), JSON.stringify(next)); return next; } catch { return null; }
}

export function deleteLayout(workspaceId: string, name: string): CompareLayout[] | null {
  const next = readLayouts(workspaceId).filter(l => l.name !== name);
  try { localStorage.setItem(layoutsKey(workspaceId), JSON.stringify(next)); return next; } catch { return null; }
}
