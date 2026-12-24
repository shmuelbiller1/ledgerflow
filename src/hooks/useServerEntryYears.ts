import { useEffect, useState } from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { workspaceScope } from '../lib/serverAction';
import { runCommand } from '../lib/runCommand';
import { actionsWords } from '../locales/areas/actions';

/**
 * L-123 step 5c: every year with an entry, from the server (GET /api/v1/balances/entry-years), asked only when the
 * loaded entries are capped (the years before the oldest loaded day are then missing from the browser). Empty until it
 * answers, when not capped, or when it cannot be reached (`failed`, asked again when the loaded entries change): the
 * caller merges these with the loaded entries' years and says when older years may be missing.
 */
export function useServerEntryYears(): { years: number[]; failed: boolean } {
  const capped = useLedgerStore(s => Boolean(s.truncatedCollections?.transactions));
  // asked again with each entries snapshot (a capped list keeps its length, so the list itself, which every snapshot
  // replaces, is the signal): an imported year is picked up, and a failure waits for the next snapshot, never retrying
  // on its own result (CodeRabbit on #516)
  const transactions = useLedgerStore(s => s.transactions);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const [answer, setAnswer] = useState<{ workspaceId: string; years: number[]; failed: boolean } | null>(null);
  useEffect(() => {
    if (!capped || !workspaceId) return;
    const scope = workspaceScope(() => useAuthStore.getState().currentWorkspaceId);
    let live = true;
    (async () => {
      const body = await runCommand<{ years?: unknown }>({
        path: `/api/v1/balances/entry-years?${new URLSearchParams({ workspaceId })}`,
      }) ?? {};
      if (!Array.isArray(body.years)) throw new Error(actionsWords.t('useServerEntryYears.entryYearsNoYearsAnswer'));
      return body.years.filter((y): y is number => Number.isInteger(y));
    })().then(years => { if (live && scope.isCurrent()) setAnswer({ workspaceId, years, failed: false }); })
      .catch(() => {
        if (!live || !scope.isCurrent()) return;
        setAnswer(a => ({ workspaceId, years: a?.workspaceId === workspaceId ? a.years : [], failed: true }));
      });
    return () => { live = false; };
  }, [capped, workspaceId, transactions]);
  if (!capped || answer?.workspaceId !== workspaceId) return { years: [], failed: false };
  return { years: answer.years, failed: answer.failed };
}
