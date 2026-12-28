import { useCallback, useEffect, useState } from 'react';
import { runServerSearch, type ServerSearchAnswer } from './searchHelpers';

/** Fetch server-side record results after a short pause; browser results are already on screen. */
export function useServerSearch(isOpen: boolean, workspaceId: string | undefined, query: string): {
  serverAnswer: ServerSearchAnswer | null;
  serverLoading: boolean;
  serverError: boolean;
  retry: () => void;
} {
  const [serverAnswer, setServerAnswer] = useState<ServerSearchAnswer | null>(null);
  const [serverLoading, setServerLoading] = useState(false);
  const [serverError, setServerError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  useEffect(() => {
    const ready = isOpen && Boolean(workspaceId) && query.trim().length >= 2;
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (!active) return;
      setServerAnswer(null);
      setServerError(false);
      if (!ready || !workspaceId) {
        setServerLoading(false);
        return;
      }
      setServerLoading(true);
      void runServerSearch(workspaceId, query, controller.signal)
        .then(answer => { if (active) { setServerAnswer(answer); setServerError(false); setServerLoading(false); } })
        .catch(() => { if (active) { setServerAnswer(null); setServerError(true); setServerLoading(false); } });
    }, ready ? 140 : 0);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [isOpen, workspaceId, query, attempt]);
  return { serverAnswer, serverLoading, serverError, retry };
}
