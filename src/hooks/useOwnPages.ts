import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useValuesWithProjects } from '../areas/reports/ui/useLabelValues';
import { reportFilterLabels } from '../lib/dimensionUtils';
import {
  ACCOUNT_ROW_REPORTS, OWN_PAGE_REPORTS, VENDOR_ROW_REPORTS, checkRecipe, legacyOwnPagesKey,
  newPageId, ownPagesKey, parseRecipeStore, recipeToOwnPage, recipeVersionFor, removeRecipe, restoreRecipe, withRecipe,
  type OwnPage, type OwnPageProblem, type OwnPagePart, type PageRecipe, type RecipeBrick, type RecipeContext,
} from '../lib/ownPages';

/** The labels, label values, accounts and vendors of these books, for the checks that save a recipe. A list that has not loaded yet is undefined, never empty. */
function recipeContextFor(workspaceId: string, nodes: ReturnType<typeof useValuesWithProjects>): RecipeContext {
  const auth = useAuthStore.getState();
  const workspace = auth.workspaces.find(w => w.id === workspaceId) as { dimensions?: Array<{ id?: unknown }> } | undefined;
  const needs = useDataNeedsStore.getState();
  const ledger = useLedgerStore.getState();
  const guest = Boolean(auth.isGuest && !auth.user);
  const ready = (key: 'accounts' | 'vendors') => guest || (needs.loadedWorkspaceId === workspaceId && needs.loaded[key] === true);
  const ownDimensions = Array.isArray(workspace?.dimensions)
    ? workspace!.dimensions.filter((d): d is { id: string } => typeof d?.id === 'string' && Boolean(d.id))
    : undefined;
  const dimensions = reportFilterLabels(ownDimensions).map(d => d.id);
  let labelValues: Record<string, string[]> | undefined;
  if (nodes.length) {
    labelValues = {};
    for (const node of nodes) {
      if (!node || typeof node.dimensionId !== 'string' || typeof node.id !== 'string') continue;
      const list = labelValues[node.dimensionId] ?? (labelValues[node.dimensionId] = []);
      if (!list.includes(node.id)) list.push(node.id);
    }
  }
  const freeLabelIds = (dimensions ?? []).includes('project') && !labelValues?.project?.length ? ['project'] : [];
  return {
    ...(dimensions ? { labelIds: dimensions } : {}),
    ...(labelValues ? { labelValues } : {}),
    freeLabelIds,
    accountIds: ready('accounts') ? (ledger.accounts ?? []).map(account => account.id) : undefined,
    vendorIds: ready('vendors') ? (ledger.vendors ?? []).map(vendor => vendor.id) : undefined,
  };
}

export type OwnPagesProblem = OwnPageProblem | 'invalid';
export type OwnPagesResult = { ok: true } | { ok: false; problem: OwnPagesProblem | 'not-stored' };
export type OwnPagesRemoveResult = { ok: true; undo: () => boolean } | { ok: false; problem: OwnPagesProblem | 'not-stored' };

const read = (key: string): string | null => {
  try { return typeof localStorage === 'undefined' ? null : localStorage.getItem(key); } catch { return null; }
};

/** The page the editor changed, put onto the old recipe: its id, layer, choices and other bricks stay, only what the person changed moves. */
function mergeOwnPage(page: OwnPage, old: PageRecipe | undefined, id: string): PageRecipe {
  if (!old) {
    const bricks = page.parts.map((p, i): RecipeBrick => ({
      id: `r${i + 1}`, kind: 'report', report: p.report, period: p.period, compare: p.compare, labels: p.labels,
      ...(p.basis === 'cash' && OWN_PAGE_REPORTS[p.report]?.cash ? { basis: 'cash' as const } : {}),
      ...(p.account && ACCOUNT_ROW_REPORTS.includes(p.report) ? { account: p.account } : {}),
      ...(p.vendor && VENDOR_ROW_REPORTS.includes(p.report) ? { vendor: p.vendor } : {}),
    }));
    return {
      version: recipeVersionFor(bricks, []), id, name: page.name.trim(), layer: 'person', choices: [], bricks,
    };
  }
  const oldReports = old.bricks.filter((b): b is RecipeBrick => b.kind === 'report');
  // what the editor showed: a period or comparison set by a choice wins over the brick's own
  const shownBefore = recipeToOwnPage(old).parts;
  const reportKey = (b: { report?: string; period?: OwnPagePart['period']; compare?: string; labels?: string; basis?: string; account?: string; vendor?: string }) =>
    JSON.stringify([b.report ?? '', b.period ?? null, b.compare && b.compare !== 'none' ? b.compare : 'none', b.labels ?? '', b.basis ?? '', b.account ?? '', b.vendor ?? '']);
  // 1. an unchanged report stays the same brick, wherever it now stands
  const used = new Set<number>();
  const matched: (number | undefined)[] = page.parts.map(() => undefined);
  page.parts.forEach((p, i) => {
    const key = reportKey(p);
    const at = shownBefore.findIndex((b, j) => !used.has(j) && reportKey(b) === key);
    if (at >= 0) { used.add(at); matched[i] = at; }
  });
  // 2. what is left takes the place of what is left, in order
  const leftOld = oldReports.map((_, j) => j).filter(j => !used.has(j));
  let nextLeft = 0;
  page.parts.forEach((_, i) => {
    if (matched[i] === undefined && nextLeft < leftOld.length) matched[i] = leftOld[nextLeft++];
  });
  const taken = new Set(old.bricks.map(b => b.id));
  const freshId = () => { let n = old.bricks.length + 1; while (taken.has(`r${n}`)) n += 1; const id = `r${n}`; taken.add(id); return id; };
  const nextReports: RecipeBrick[] = page.parts.map((p, i) => {
    const before = matched[i] === undefined ? undefined : oldReports[matched[i]!];
    const basis = p.basis === 'cash' ? p.basis : before?.basis;
    const account = p.account ?? before?.account;
    const vendor = p.vendor ?? before?.vendor;
    const shown = matched[i] === undefined ? undefined : shownBefore[matched[i]!];
    const samePeriod = shown !== undefined && JSON.stringify(p.period) === JSON.stringify(shown.period);
    const sameCompare = shown?.compare === p.compare;
    // a period or comparison changed here is this report's own from now on: it no longer listens to that choice
    const listensTo = before?.listensTo?.filter(name => {
      const sets = old.choices.find(choice => choice.id === name)?.sets;
      return !(sets === 'period' && !samePeriod) && !(sets === 'compare' && !sameCompare);
    });
    return {
      ...(before?.id ? { id: before.id } : { id: freshId() }),
      kind: 'report', report: p.report, labels: p.labels,
      period: samePeriod && before?.period ? before.period : p.period, compare: sameCompare && before ? before.compare ?? 'none' : p.compare,
      ...(basis && OWN_PAGE_REPORTS[p.report]?.cash ? { basis } : {}),
      ...(account && ACCOUNT_ROW_REPORTS.includes(p.report) ? { account } : {}),
      ...(vendor && VENDOR_ROW_REPORTS.includes(p.report) ? { vendor } : {}),
      ...(listensTo?.length ? { listensTo } : {}),
      ...(before?.dependsOn?.length ? { dependsOn: before.dependsOn } : {}),
    };
  });
  let reportIndex = 0;
  const bricks: RecipeBrick[] = [];
  for (const brick of old.bricks) {
    if (brick.kind !== 'report') { bricks.push(brick); continue; }
    const next = nextReports[reportIndex];
    reportIndex += 1;
    if (next) bricks.push(next);
  }
  bricks.push(...nextReports.slice(reportIndex));
  // a removed report must not stay in another brick's dependsOn, or the whole save is refused
  const kept = new Set(nextReports.map(b => b.id));
  const removed = new Set(oldReports.map(b => b.id).filter(id => !kept.has(id)));
  const cleaned = removed.size ? bricks.map(brick => {
    if (!brick.dependsOn?.some(name => removed.has(name))) return brick;
    const dependsOn = brick.dependsOn.filter(name => !removed.has(name));
    if (dependsOn.length) return { ...brick, dependsOn };
    const without = { ...brick };
    delete without.dependsOn;
    return without;
  }) : bricks;
  const version = recipeVersionFor(cleaned, old.choices);
  return {
    version, id: old.id, name: page.name.trim(), layer: old.layer,
    choices: old.choices, bricks: cleaned,
  };
}

/**
 * The person's own pages in these books. New pages live under their own key, so the live program keeps its old key
 * and its version 1 pages; the old key is read and left untouched. The browser keeps them; layoutSync.ts copies them.
 * A page made by a newer version is kept byte for byte and shown for reading only.
 */
export function useOwnPages(booksId?: string): {
  pages: OwnPage[];
  /** the same pages as checked recipes, with their choices, ids and what each brick listens to */
  recipes: PageRecipe[];
  newer: string[];
  save: (page: OwnPage, replaces?: string) => OwnPagesResult;
  /** keep a whole checked recipe as it is (e.g. one Flo offered), keeping its id, choices and listensTo */
  saveRecipe: (recipe: unknown, replaces?: string) => OwnPagesResult;
  remove: (name: string) => OwnPagesRemoveResult;
  scope: string;
} {
  const uid = useAuthStore(s => s.user?.uid ?? 'guest');
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId ?? 'none');
  const workspaceId = booksId ?? currentWorkspaceId;
  const projectNodes = useValuesWithProjects(true);
  const key = ownPagesKey(uid, workspaceId);
  const oldKey = legacyOwnPagesKey(uid, workspaceId);
  const [revision, setRevision] = useState(0);
  const ownPagesEvent = 'ledgerflow:own-pages-changed';
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ key?: string }>).detail;
      if (!detail?.key || detail.key === key) setRevision(n => n + 1);
    };
    window.addEventListener(ownPagesEvent, changed);
    return () => window.removeEventListener(ownPagesEvent, changed);
  }, [key]);
  const store = useMemo(() => {
    void revision;
    const current = read(key);
    return parseRecipeStore(current !== null ? current : read(oldKey));
  }, [key, oldKey, revision]);
  const recipes = store.recipes;
  const pages = useMemo(() => recipes.map(recipeToOwnPage), [recipes]);
  const newer = useMemo(() => store.newer.map(n => n.name), [store]);
  const write = useCallback((text: string): boolean => {
    try { localStorage.setItem(key, text); } catch { return false; }
    setRevision(n => n + 1);
    if (typeof window !== 'undefined') window.dispatchEvent(new window.CustomEvent(ownPagesEvent, { detail: { key } }));
    return true;
  }, [key]);
  /** false: the browser refused it or the page does not pass the checks, so nothing was kept */
  const save = useCallback((page: OwnPage, replaces?: string): OwnPagesResult => {
    const currentText = read(key);
    const raw = currentText !== null ? currentText : read(oldKey);
    const current = parseRecipeStore(raw);
    const old = replaces === undefined ? undefined : current.recipes.find(r => r.name === replaces || r.id === replaces);
    if (replaces !== undefined && !old) return { ok: false, problem: 'invalid' };
    const id = old ? old.id : newPageId(current.recipes.map(r => r.id));
    const recipe = mergeOwnPage(page, old, id);
    const result = withRecipe(raw, recipe, old?.id, recipeContextFor(workspaceId, projectNodes));
    if ('problem' in result) return { ok: false, problem: result.problem };
    return write(result.text) ? { ok: true } : { ok: false, problem: 'not-stored' };
  }, [key, oldKey, write, workspaceId, projectNodes]);
  const saveRecipe = useCallback((input: unknown, replaces?: string): OwnPagesResult => {
    const context = recipeContextFor(workspaceId, projectNodes);
    const checked = checkRecipe(input, context);
    if (!checked) return { ok: false, problem: 'invalid' };
    const currentText = read(key);
    const raw = currentText !== null ? currentText : read(oldKey);
    const current = parseRecipeStore(raw);
    const old = replaces === undefined ? undefined : current.recipes.find(r => r.name === replaces || r.id === replaces);
    if (replaces !== undefined && !old) return { ok: false, problem: 'invalid' };
    const taken = current.recipes.map(r => r.id).filter(id => id !== old?.id);
    const id = old ? old.id : taken.includes(checked.id) ? newPageId(taken) : checked.id;
    const recipe: PageRecipe = { ...checked, id, layer: old?.layer ?? 'person' };
    const result = withRecipe(raw, recipe, old?.id, context);
    if ('problem' in result) return { ok: false, problem: result.problem };
    return write(result.text) ? { ok: true } : { ok: false, problem: 'not-stored' };
  }, [key, oldKey, write, workspaceId, projectNodes]);
  const remove = useCallback((name: string): OwnPagesRemoveResult => {
    const currentText = read(key);
    const raw = currentText !== null ? currentText : read(oldKey);
    const current = parseRecipeStore(raw);
    const old = current.recipes.find(r => r.name === name);
    if (!old) return { ok: false, problem: 'invalid' };
    const result = removeRecipe(raw, old.id);
    if ('problem' in result) return { ok: false, problem: result.problem };
    if (!write(result.text)) return { ok: false, problem: 'not-stored' };
    const undo = (): boolean => {
      const latest = read(key);
      const restored = restoreRecipe(latest !== null ? latest : raw, result.recipe, result.index);
      if ('problem' in restored) return false;
      return write(restored.text);
    };
    return { ok: true, undo };
  }, [key, oldKey, write]);
  return { pages, recipes, newer, save, saveRecipe, remove, scope: key };
}
