import { useCallback, useMemo, useState } from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import {
  ownPagesKey, pageIdFor, parseRecipeStore, recipeFromOwnPage, recipeToOwnPage, serializeRecipeStore, withRecipe,
  type OwnPage,
} from '../lib/ownPages';

const read = (key: string): string | null => {
  try { return typeof localStorage === 'undefined' ? null : localStorage.getItem(key); } catch { return null; }
};

/**
 * The person's own pages in these books. The browser keeps them; layoutSync.ts copies them to the person's profile.
 * A page made by a newer version is kept byte for byte and shown for reading only.
 */
export function useOwnPages(): {
  pages: OwnPage[];
  newer: string[];
  save: (page: OwnPage, replaces?: string) => boolean;
  remove: (name: string) => boolean;
  scope: string;
} {
  const uid = useAuthStore(s => s.user?.uid ?? 'guest');
  const workspaceId = useAuthStore(s => s.currentWorkspaceId ?? 'none');
  const key = ownPagesKey(uid, workspaceId);
  const [revision, setRevision] = useState(0);
  const store = useMemo(() => { void revision; return parseRecipeStore(read(key)); }, [key, revision]);
  const pages = useMemo(() => store.recipes.map(recipeToOwnPage), [store]);
  const newer = useMemo(() => store.newer.map(n => n.name), [store]);
  const write = useCallback((text: string): boolean => {
    try { localStorage.setItem(key, text); } catch { return false; }
    setRevision(n => n + 1);
    return true;
  }, [key]);
  /** false: the browser refused it or the page does not pass the checks, so nothing was kept */
  const save = useCallback((page: OwnPage, replaces?: string): boolean => {
    const current = parseRecipeStore(read(key));
    const old = current.recipes.find(r => r.name === replaces || r.name === page.name);
    const recipe = recipeFromOwnPage(page, old ? old.id : pageIdFor(page.name.trim()));
    const result = withRecipe(read(key), recipe, replaces);
    return 'text' in result ? write(result.text) : false;
  }, [key, write]);
  const remove = useCallback((name: string): boolean => {
    const current = parseRecipeStore(read(key));
    if (!current.recipes.some(r => r.name === name)) return false;
    return write(serializeRecipeStore({ recipes: current.recipes.filter(r => r.name !== name), newer: current.newer }));
  }, [key, write]);
  return { pages, newer, save, remove, scope: key };
}
