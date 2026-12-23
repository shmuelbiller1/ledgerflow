import { useEffect, useMemo, useState } from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { workspaceScope } from '../lib/serverAction';
import { openingCutoff, openingDayFingerprint, type ServerOpening } from '../lib/serverBalances';
import type { Transaction } from '../types';
import { runCommand } from '../lib/runCommand';
import { actionsWords } from '../locales/areas/actions';

/**
 * L-123 step 3: the server's account balances through the oldest loaded day (src/lib/serverBalances.ts), read again
 * when the workspace, that day, the number of loaded entries, or any entry dated on that day changes (AUP-22: the
 * server's answer holds that day's entries, and entriesAfter leaves them out, so an edit there must re-read it). Null until it arrives, when nothing is
 * loaded, or when the server cannot be reached: the screen then sums the loaded entries alone, as before.
 */
export function useServerOpening(transactions: Transaction[]): ServerOpening | null {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  // L-123 step 4: with no entry after the closed years, the opening is the snapshot's day itself
  const closedThrough = useLedgerStore(s => s.entriesClosedThrough);
  const asOf = useMemo(() => openingCutoff(transactions || []) || closedThrough || '', [transactions, closedThrough]);
  const count = (transactions || []).length;
  const cutoffDay = useMemo(() => openingDayFingerprint(transactions || [], asOf), [transactions, asOf]);
  const key = workspaceId && asOf ? `${workspaceId}|${asOf}|${count}|${cutoffDay}` : '';
  const [answer, setAnswer] = useState<{ key: string; opening: ServerOpening | null } | null>(null);

  useEffect(() => {
    if (!key) return;
    const scope = workspaceScope(() => useAuthStore.getState().currentWorkspaceId);
    let live = true;
    (async () => {
      const query = new URLSearchParams({ workspaceId, asOf }).toString();
      const body = await runCommand<{ accounts?: Record<string, number> }>({
        path: `/api/v1/balances?${query}`,
      }) ?? {};
      if (!body.accounts || typeof body.accounts !== 'object') throw new Error(actionsWords.t('useServerOpening.balancesNoAccountsAnswer'));
      return { workspaceId, asOf, accounts: body.accounts, dayFingerprint: cutoffDay };
    })().then(opening => {
      if (live && scope.isCurrent()) setAnswer({ key, opening });
    }).catch(() => {
      // best-effort: without the server's answer the screen keeps the loaded entries' sums (and says so)
      if (live && scope.isCurrent()) setAnswer({ key, opening: null });
    });
    return () => { live = false; };
  }, [key, workspaceId, asOf, cutoffDay]);

  return answer && answer.key === key ? answer.opening : null;
}

/**
 * L-123 step 3b: mounted once (RootLayout), it keeps useLedgerStore.serverOpening on the server's answer for the
 * loaded entries, so computedAccounts and every screen that reads it show the server's balances.
 */
export function useServerOpeningSync(): void {
  const transactions = useLedgerStore(s => s.transactions);
  const opening = useServerOpening(transactions);
  useEffect(() => { useLedgerStore.getState().setServerOpening(opening); }, [opening]);
}
