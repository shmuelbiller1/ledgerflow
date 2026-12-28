import { useEffect, useState } from 'react';
import { runServerSearch, type ServerSearchAnswer } from './searchHelpers';

/** Fetch server-side record results after a short pause; browser results are already on screen. */
export function useServerSearch(isOpen: boolean, workspaceId: string | undefined, query: string): {
  serverAnswer: ServerSearchAnswer | null;
  serverLoading: boolean;
} {
  const [serverAnswer, setServerAnswer] = useState<ServerSearchAnswer | null>(null);
  const [serverLoading, setServerLoading] = useState(false);
  useEffect(() => {
    const ready = isOpen && Boolean(workspaceId) && query.trim().length >= 2;
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (!active) return;
      setServerAnswer(null);
      if (!ready || !workspaceId) {
        setServerLoading(false);
        return;
      }
      setServerLoading(true);
      void runServerSearch(workspaceId, query, controller.signal)
        .then(answer => { if (active) { setServerAnswer(answer); setServerLoading(false); } })
        .catch(() => { if (active) { setServerAnswer(null); setServerLoading(false); } });
    }, ready ? 140 : 0);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [isOpen, workspaceId, query]);
  return { serverAnswer, serverLoading };
}
