import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { projectResults, type ProjectOpening, type ProjectResult } from '../lib/projectResults';
import { runCommand } from '../lib/runCommand';
import { workspaceScope } from '../lib/serverAction';
import { openingCutoff, openingDayFingerprint } from '../lib/serverBalances';
import type { Project } from '../types';

export interface ProjectResultsRead {
  results: Record<string, ProjectResult>;
  /** 'complete': every entry counts; 'waiting' and 'partial': only the loaded ones do (still asking, or the server did not answer) */
  state: 'complete' | 'waiting' | 'partial';
  retry: () => void;
}

/**
 * What each project earned and cost since the first entry. The browser loads only the newest entries of big books, so there
 * the older ones come as the server's sums by project through the oldest loaded day, and the loaded entries after it are added.
 */
export function useProjectResults(projects: readonly Project[]): ProjectResultsRead {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const homeCurrency = useAuthStore(s => s.getCurrentWorkspace()?.currency);
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const older = useLedgerStore(s => Boolean(s.truncatedCollections?.transactions) || Boolean(s.entriesClosedThrough));
  const asOf = useMemo(() => (older ? openingCutoff(transactions || []) : ''), [older, transactions]);
  const cutoffDay = useMemo(() => (asOf ? openingDayFingerprint(transactions || [], asOf) : ''), [transactions, asOf]);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(n => n + 1), []);
  const key = workspaceId && asOf ? `${workspaceId}|${asOf}|${attempt}|${cutoffDay}` : '';
  const [answer, setAnswer] = useState<{ key: string; opening: ProjectOpening | null } | null>(null);

  useEffect(() => {
    if (!key) return;
    const scope = workspaceScope(() => useAuthStore.getState().currentWorkspaceId);
    const controller = new AbortController();
    const publish = (opening: ProjectOpening | null) => { if (!controller.signal.aborted && scope.isCurrent()) setAnswer({ key, opening }); };
    runCommand<{ byLabel?: Record<string, ProjectOpening['byProject']> }>({ path: `/api/v1/balances?${new URLSearchParams({ workspaceId, asOf, byLabel: '1' })}`, signal: controller.signal })
      // no project named in those entries is an answer too; no `byLabel` at all is not
      .then(body => publish(body?.byLabel ? { asOf, byProject: body.byLabel.project || {} } : null))
      .catch(() => publish(null));
    return () => controller.abort();
  }, [key, workspaceId, asOf]);

  const current = key && answer?.key === key ? answer : null;
  const opening = current?.opening ?? null;
  const results = useMemo(() => projectResults(projects, transactions || [], accounts || [], dimensionNodes || [], homeCurrency, opening), [projects, transactions, accounts, dimensionNodes, homeCurrency, opening]);
  return { results, state: !older || opening ? 'complete' : key && !current ? 'waiting' : 'partial', retry };
}
