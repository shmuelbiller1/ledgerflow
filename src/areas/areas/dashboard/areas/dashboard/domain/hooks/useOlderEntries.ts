import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { withOlderEntries, type OlderEntriesAsk } from '../lib/olderEntries';
import { runCommand } from '../lib/runCommand';
import { identityScope } from '../lib/serverAction';
import { openingCutoff } from '../lib/serverBalances';
import type { Transaction } from '../types';

export interface OlderEntriesRead {
  /** the loaded entries and, once they are here, the older ones asked for */
  entries: Transaction[];
  /** 'complete': none is missing; 'waiting': still asking; 'partial': no answer, or more than one answer holds */
  state: 'complete' | 'waiting' | 'partial';
  /** ask again: after a failure, or after an older entry was changed or added here */
  reload: () => void;
}

/**
 * The entries a screen looks through for one purpose, the older ones that are not loaded in the browser included
 * (src/lib/olderEntries.ts). `ask` null: nothing is asked for now. Asked anew whenever the question or the day changes.
 */
export function useOlderEntries(ask: OlderEntriesAsk | null): OlderEntriesRead {
  const transactions = useLedgerStore(s => s.transactions);
  const partial = useLedgerStore(s => Boolean(s.truncatedCollections?.transactions));
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const uid = useAuthStore(s => s.user?.uid);
  const through = useMemo(() => (partial ? openingCutoff(transactions || []) : ''), [partial, transactions]);
  const kind = ask?.kind ?? '';
  const id = ask && 'id' in ask ? ask.id : '';
  const query = kind && partial && workspaceId && through ? new URLSearchParams({ workspaceId, through, kind, ...(id ? { id } : {}) }).toString() : '';
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt(n => n + 1), []);
  // identity, not the text: coming back to an earlier question waits for a new answer
  const request = useMemo(() => (query ? { query, uid, attempt } : null), [query, uid, attempt]);
  const [answer, setAnswer] = useState<{ request: NonNullable<typeof request>; older: Transaction[] | null; more: boolean } | null>(null);

  useEffect(() => {
    if (!request) return;
    const scope = identityScope(() => useAuthStore.getState().user?.uid, () => useAuthStore.getState().currentWorkspaceId);
    const controller = new AbortController();
    const publish = (older: Transaction[] | null, more = false) => { if (!controller.signal.aborted && scope.isCurrent()) setAnswer({ request, older, more }); };
    runCommand<{ entries?: Transaction[]; more?: boolean }>({ path: `/api/v1/balances/older-entries?${request.query}`, signal: controller.signal })
      .then(body => publish(Array.isArray(body?.entries) ? body.entries : null, body?.more === true))
      .catch(() => publish(null));
    return () => controller.abort();
  }, [request]);

  const current = request && answer?.request === request ? answer : null;
  const older = current?.older;
  const entries = useMemo(() => withOlderEntries(transactions || [], older || []), [transactions, older]);
  let state: OlderEntriesRead['state'] = 'complete';
  if (request && !current) state = 'waiting';
  else if (kind && partial && (!older || current?.more)) state = 'partial';
  return { entries, state, reload };
}
