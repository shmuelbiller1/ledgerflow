import { useCallback, useState } from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import { forgetKeptLists, keptLists } from '../lib/keptLists';

useAuthStore.subscribe((state, before) => { if (state.user?.uid !== before.user?.uid) forgetKeptLists(); });

/**
 * What a person typed or chose to narrow a list (EASY-6): still there when they come back from another page.
 * Kept per person and set of books and only until the page is loaded again, so nobody opens the books the next day
 * to a list with entries missing. The box or button that narrows the list shows it, so nothing is hidden silently.
 */
export function useKeptState(id: string, initial: string): [string, (next: string) => void];
export function useKeptState<T extends string | null>(id: string, initial: T): [T, (next: T) => void];
export function useKeptState<T extends string | null>(id: string, initial: T): [T, (next: T) => void] {
  const uid = useAuthStore(state => state.user?.uid);
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const key = JSON.stringify([uid || 'guest', workspaceId || 'none', id]);
  const read = () => ({ key, value: (keptLists.has(key) ? keptLists.get(key) : initial) as T });
  const [held, setHeld] = useState(read);
  let shown = held;
  if (held.key !== key) { // another person or other books: their own words, never the ones typed before
    shown = read();
    setHeld(shown);
  }
  const change = useCallback((next: T) => {
    if (next === initial) keptLists.delete(key); else keptLists.set(key, next);
    setHeld({ key, value: next });
  }, [key, initial]);
  return [shown.value, change];
}
