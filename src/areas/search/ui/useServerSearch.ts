import { useCallback, useEffect, useState } from 'react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { runServerSearch, type ServerSearchAnswer } from './searchHelpers';

interface ServerSearchState {
  guest: boolean;
  answer: ServerSearchAnswer | null;
  loading: boolean;
  error: boolean;
}

/** Fetch server-side record results after a short pause; browser results are already on screen. */
export function useServerSearch(isOpen: boolean, workspaceId: string | undefined, query: string): {
  serverAnswer: ServerSearchAnswer | null;
  serverLoading: boolean;
  serverError: boolean;
  retry: () => void;
} {
  const guest = useAuthStore(state => state.isGuest && !state.user);
  const [state, setState] = useState<ServerSearchState>({ guest, answer: null, loading: false, error: false });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => { if (!guest) setAttempt(value => value + 1); }, [guest]);
  useEffect(() => {
    // A guest's books live in the browser: there is no server to ask, so show no waiting or error state.
    if (guest) return undefined;
    const ready = isOpen && Boolean(workspaceId) && query.trim().length >= 2;
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (!active) return;
      setState({ guest: false, answer: null, loading: false, error: false });
      if (!ready || !workspaceId) return;
      setState({ guest: false, answer: null, loading: true, error: false });
      void runServerSearch(workspaceId, query, controller.signal)
        .then(answer => { if (active) setState({ guest: false, answer, loading: false, error: false }); })
        .catch(() => { if (active) setState({ guest: false, answer: null, loading: false, error: true }); });
    }, ready ? 140 : 0);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [guest, isOpen, workspaceId, query, attempt]);
  const current = state.guest === guest ? state : { guest, answer: null, loading: false, error: false };
  return { serverAnswer: current.answer, serverLoading: current.loading, serverError: current.error, retry };
}
