import { formatDate } from '../../lib/utils';
import React from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { collectionLabel, collectionList, CORE_KEYS, LEDGER_COLLECTIONS } from '../../lib/ledgerCollections';
import type { LedgerKey } from '../../lib/ledgerCollections';
import { useUIStore } from '../../stores/useUIStore';
import { fullReportsFor } from '../../lib/fullReportFor';
import type { AppTab } from '../../types';
import { fillNodes } from '../../locales/fillNodes';
import { useArea } from '../../locales/useArea';
import { andList } from '../../locales/andList';
import { layoutWords } from '../../locales/areas/layout';
import { screenLocale } from '../../lib/monthTitle';

/**
 * One line above every screen about the workspace's data (I-01, I-02, AA-02): what is still
 * loading, what failed to load (with "Try again"), and which lists are cut at their limit, so a
 * screen's totals or "nothing here" are never taken at face value by mistake.
 */
export default function DataStatusBar() {
  const t = useArea(layoutWords);
  const asked = useDataNeedsStore(s => s.asked);
  const loaded = useDataNeedsStore(s => s.loaded);
  const failed = useDataNeedsStore(s => s.failed);
  const retry = useDataNeedsStore(s => s.retry);
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const closedThrough = useLedgerStore(s => s.entriesClosedThrough);
  const entryCount = useLedgerStore(s => s.transactions.length);
  const signedIn = useAuthStore(s => Boolean(s.user && s.currentWorkspaceId));
  if (!signedIn) return null;

  const wanted = [...new Set<LedgerKey>([...CORE_KEYS, ...asked])];
  const failedKeys = wanted.filter(k => failed[k]);
  const loadingKeys = wanted.filter(k => !loaded[k] && !failed[k]);
  const cut = (Object.keys(LEDGER_COLLECTIONS) as LedgerKey[])
    .filter(k => truncated?.[LEDGER_COLLECTIONS[k].collection])
    // closed years left to the server are said on their own line; the entry cap only when it is reached too
    .filter(k => k !== 'transactions' || !closedThrough || entryCount >= LEDGER_COLLECTIONS.transactions.cap);

  // loading floats over the page and takes no space: a bar appearing and going as each kind of data
  // arrives made the whole page jump up and down
  const loadingNote = loadingKeys.length > 0 && (
    <div role="status" className="pointer-events-none fixed bottom-4 left-1/2 -translate-x-1/2 z-[150] flex items-center gap-2 rounded-full border border-[var(--line)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--muted)] shadow-md">
      <Loader2 size={14} className="animate-spin" aria-hidden="true" />
      <span>{t('dataStatusBar.loading', { collectionList: collectionList(loadingKeys) })}</span>
    </div>
  );
  if (!failedKeys.length && !cut.length && !closedThrough) return loadingNote || null;
  return (
    <div className="border-b border-[var(--line)] text-xs px-4 py-1.5 space-y-1">
      {loadingNote}
      {failedKeys.length > 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-[var(--neg)]">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>
            {fillNodes(t('dataStatusBar.couldNotLoad'), {
              collectionList: collectionList(failedKeys),
              retry: failedKeys.map(k => (
                <button key={k} type="button" onClick={() => retry(k)} className="me-2 underline font-semibold">
                  {failedKeys.length > 1 ? t('dataStatusBar.tryAgainWhat', { label: collectionLabel(k) }) : t('dataStatusBar.tryAgain')}
                </button>
              )),
            })}
          </span>
        </div>
      )}
      {closedThrough && (
        <div role="status" data-testid="closed-years-note" className="text-[var(--muted)]">
          {t('dataStatusBar.entriesUpClosedYearsOpening', { closedThrough: formatDate(closedThrough) })}
        </div>
      )}
      {cut.length > 0 && (
        <div role="status" className="text-[var(--brass-text)]">
          {t('dataStatusBar.onlyMostRecentLoadedTotals', { cut: andList(cut.map(k => `${LEDGER_COLLECTIONS[k].cap.toLocaleString(screenLocale())} ${collectionLabel(k)}`)) })}
          {/* F-2: the server's reports count every record */}
          {fullReportsFor(cut).map(report => (
            <button key={report.tab} type="button" onClick={() => useUIStore.getState().setActiveTab(report.tab as AppTab)} className="ml-2 underline font-semibold">
              {t('dataStatusBar.seeFull', { label: report.label })}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
