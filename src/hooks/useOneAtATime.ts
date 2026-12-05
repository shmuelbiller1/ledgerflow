import { useCallback, useRef, useState } from 'react';

/**
 * PREV-1 (the ISS-A rule): one press at a time. `run` ignores a call while the previous one is
 * still saving, and `busy` is true meanwhile so its buttons can be disabled. The ref answers at
 * once, before React re-renders with `busy`, so a double click starts one save.
 */
export function useOneAtATime() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (task: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try { await task(); } finally { running.current = false; setBusy(false); }
  }, []);
  return { busy, run };
}
