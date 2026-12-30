import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useKeptState } from '../../hooks/useKeptState';
import { usePerformanceTrace } from '../../hooks/usePerformanceTrace';
import { History, Search, Download, User, Activity, Shield } from 'lucide-react';
import { DisclosureChevron } from '../ui/ExpandableSection';
import { cn } from '../../lib/utils';
import { auditDescription, auditTime } from '../../lib/auditFormat';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { VariableSizeList as List } from 'react-window';
import AutoSizer from 'react-virtualized-auto-sizer';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { useScreenText } from '../../lib/i18n/screenText';
import { AUDIT_TRAIL_TEXT } from '../../lib/i18n/screens/auditTrailText';
import { entryOriginFilterOf, entryOriginOf, ORIGIN_NOT_RECORDED } from '../../lib/entryOrigin';
import { useEntryOriginText } from '../../hooks/useEntryOriginText';
import { EntryOriginSelect } from '../ledger/EntryOriginSelect';
import { shortMoment } from '../../lib/monthTitle';

/** the event id is shown as hex, the same in both languages */
const HEX_PREFIX = '0x';

interface AuditTrailProps {
  auditLogs?: (Omit<import("../../types").AuditLog, 'uid'> & { uid?: string; targetId?: string })[];
}

/** a row's height before it is measured; the space between rows (`py-2`) is added to the measured card */
const ROW_ESTIMATE = 120;
const ROW_GAP = 16;

const Row = ({ index, style, data }: { index: number, style: React.CSSProperties, data: { logs: (Omit<import("../../types").AuditLog, 'uid'> & { uid?: string; targetId?: string })[], expandedId: string | null, setExpandedId: (id: string | null) => void, measure: (index: number, id: string, height: number) => void } }) => {
  const log = data.logs[index];
  const trailText = useScreenText(AUDIT_TRAIL_TEXT);
  const { originText } = useEntryOriginText();
  const cardRef = useRef<HTMLDivElement>(null);
  const { measure } = data;
  const logId = log?.id;
  const open = Boolean(log) && data.expandedId === log?.id;
  // Each row is as tall as its card: an open record (details, fingerprint, chain notice) is not clipped or painted
  // over by the next row, on any width. Re-measured whenever the card's size changes (opening, wrapping, resizing).
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card || !logId) return undefined;
    const report = () => measure(index, logId, Math.ceil(card.getBoundingClientRect().height) + ROW_GAP);
    report();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(report);
    observer.observe(card);
    return () => observer.disconnect();
  }, [index, logId, measure, open]);
  if (!log) return null;

  const isExpanded = data.expandedId === log.id;
  // #1319 line 89: what the chain shows for this record, and what it cannot show. A record with only some of the
  // chain fields is not "from before chaining": the verifier fails on it, and the notice says so.
  const hasSeq = typeof log.seq === 'number';
  let chainText = trailText('trail.unchained', 'This record is from before hash-chaining, so no chain check covers it.');
  if (hasSeq && log.prevHash && log.entryHash) {
    chainText = trailText('trail.chained', 'Hash-chained audit record {seq}. The hash covers who (as a user id), the action, the record touched, the time and the event details, not the email or the target ID shown here. If one of those is edited, or a record between this one and the next is removed, the chain check fails (Settings, Security, Audit evidence pack). The check cannot show the newest records removed, or a log rewritten with fresh hashes, unless a head hash kept outside the books is compared.', { seq: log.seq as number });
  } else if (hasSeq || log.prevHash || log.entryHash) {
    chainText = trailText('trail.chainPartial', 'This record has only some of its hash-chain fields (sequence number, previous hash, own hash), so the chain check fails on it. Run the full check in Settings, Security, Audit evidence pack.');
  }

  return (
    <div style={style} className="px-8 py-2">
      <div
        ref={cardRef}
        className={cn(
          "w-full flex flex-col p-5 bg-[var(--surface)] rounded-xl border transition-all group overflow-hidden",
          isExpanded ? "border-[var(--brass)] ring-1 ring-[var(--focus)]/20" : "border-[var(--line)] hover:border-[var(--line)]"
        )}
      >
        <button
          className="w-full text-left flex items-center justify-between cursor-pointer"
          type="button" aria-expanded={isExpanded} onClick={() => data.setExpandedId(isExpanded ? null : log.id)}
        >
          <div className="flex items-center gap-6 overflow-hidden">
            <div className={cn(
              "w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border border-[var(--line)] transition-colors",
              log.action?.includes('ERROR') || log.action?.includes('DRIFT') ? "bg-[var(--neg)]/10 text-[var(--neg)]" : "bg-[var(--bg)] text-[var(--muted)]"
            )}>
              <Activity aria-hidden="true" size={18} />
            </div>
            <div className="overflow-hidden">
              <div className="flex items-center gap-3 mb-1">
                <span className={cn(
                  "px-2 py-0.5 rounded text-xs font-medium uppercase tracking-wider",
                  log.action?.toLowerCase() === 'create' ? "bg-[var(--pos)]/20 text-[var(--pos)]" :
                  log.action?.toLowerCase() === 'update' ? "bg-[var(--brass)]/20 text-[var(--brass-text)] dark:text-[var(--brass-text)]" :
                  log.action?.includes('DRIFT') ? "bg-[var(--neg)]/20 text-[var(--neg)]" :
                  "bg-[var(--muted)]/20 text-[var(--muted)] dark:text-[var(--faint)]"
                )}>
                  {log.action === 'USER_LOGIN' ? trailText('trail.actionUserLogin', 'Signed in') :
                   log.action === 'USER_SESSION_RESUMED' ? trailText('trail.actionUserSessionResumed', 'Session resumed') :
                   log.action === 'WORKSPACE_OPENED' ? trailText('trail.actionWorkspaceOpened', 'Workspace opened') : log.action}
                  {(log.action === 'USER_LOGIN' || log.action === 'USER_SESSION_RESUMED' || log.action === 'WORKSPACE_OPENED') && <span className="ml-1.5 font-mono opacity-60">{log.action}</span>}
                </span>
                <p className="text-xs font-black text-[var(--text)] uppercase tracking-tight truncate">
                  {log.entityType} <span className="opacity-20 mx-1">/</span> {auditDescription(log) || log.entityId || trailText('trail.system', 'SYSTEM')}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-black text-[var(--muted)] uppercase tracking-widest italic opacity-60">
                <span className="flex items-center gap-1.5"><History aria-hidden="true" size={10} />{auditTime(log) ? shortMoment(auditTime(log)!, true) : trailText('trail.na', 'N/A')}</span>
                <span className="flex items-center gap-1.5"><User aria-hidden="true" size={10} />{log.userEmail || log.email || log.uid?.substring(0, 8) || trailText('trail.system', 'SYSTEM')}</span>
                {entryOriginOf(log.details || {}) && <span>{originText(log.details || {})}</span>}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <div className="hidden md:flex flex-col items-end gap-1">
              <div className="px-2 py-0.5 bg-[var(--bg)] rounded border border-[var(--line)]">
                <p className="text-xs font-mono font-bold text-[var(--brass-text)] dark:text-[var(--brass-text)]">
                  {HEX_PREFIX}{(log.id || 'xxxxxx').substring(0, 8).toUpperCase()}
                </p>
              </div>
            </div>
            <DisclosureChevron open={isExpanded} size={18} className="text-[var(--faint)] transition-transform" />
          </div>
        </button>

        {isExpanded && (
          <div className="mt-4 pt-4 border-t border-[var(--line)] animate-in fade-in slide-in-from-top-2 duration-300">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="space-y-2">
                <p className="text-xs font-bold text-[var(--muted)] dark:text-[var(--faint)] uppercase tracking-widest">{trailText('trail.payload', 'Payload Context')}</p>
                <div className="bg-[var(--bg)] rounded-2xl p-4 border border-[var(--line)] overflow-auto max-h-64">
                  <pre className="text-xs font-mono text-[var(--brass-text)] whitespace-pre-wrap">
                    {JSON.stringify(log.details || {}, null, 2)}
                  </pre>
                </div>
              </div>
              <div className="space-y-4">
                <div className="space-y-2">
                  <p className="text-xs font-bold text-[var(--muted)] dark:text-[var(--faint)] uppercase tracking-widest">{trailText('trail.fingerprint', 'Session Fingerprint')}</p>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="bg-[var(--bg)] p-3 rounded-xl border border-[var(--line)]">
                      <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)] uppercase mb-1">{trailText('trail.entityId', 'Entity ID')}</p>
                      <p className="text-xs font-mono truncate">{log.entityId || trailText('trail.system', 'SYSTEM')}</p>
                    </div>
                    <div className="bg-[var(--bg)] p-3 rounded-xl border border-[var(--line)]">
                      <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)] uppercase mb-1">{trailText('trail.targetId', 'Target ID')}</p>
                      <p className="text-xs font-mono truncate">{log.targetId || trailText('trail.na', 'N/A')}</p>
                    </div>
                  </div>
                </div>
                <div className="bg-[var(--brass)]/5 p-4 rounded-2xl border border-[var(--brass)]/10 flex items-start gap-3">
                  <Shield aria-hidden="true" size={16} className="text-[var(--brass-text)] shrink-0 mt-0.5" />
                  <p className="text-xs text-[var(--brass-text)] leading-relaxed italic">
                    {chainText}
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const AuditTrail = React.memo(({ auditLogs: passedLogs }: AuditTrailProps) => {
  usePerformanceTrace("AuditTrail");

  const storeLogs = useLedgerStore(state => state.auditLogs || []);
  const { loading } = useLedgerCollections('auditLogs');
  const dataHealth = useScreenDataHealth(['auditLogs']);
  const auditLogs = passedLogs || storeLogs;
  const [searchTerm, setSearchTerm] = useKeptState('history.search', '');
  const [enteredVia, setEnteredVia] = React.useState<string | undefined>(undefined);
  const [expandedId, setExpandedId] = React.useState<string | null>(null);
  const trailText = useScreenText(AUDIT_TRAIL_TEXT);

  const filteredLogs = useMemo(() => {
    let base = auditLogs.map(log => ({
      ...log,
      _timestampMs: auditTime(log)?.getTime() || 0
    }));

    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      base = base.filter(log => 
        (log.action?.toLowerCase() || '').includes(term) ||
        (log.entityType?.toLowerCase() || '').includes(term) ||
        (log.userEmail?.toLowerCase() || '').includes(term) ||
        (log.email?.toLowerCase() || '').includes(term) ||
        (log.entityId?.toLowerCase() || '').includes(term)
      );
    }
    
    // how an entry came in (PLAN §20): "not recorded" is about older entries, not about records of other things
    if (enteredVia) base = base.filter(log => entryOriginFilterOf(log.details || {}) === enteredVia
      && (enteredVia !== ORIGIN_NOT_RECORDED || /transaction/i.test(log.entityType || '')));

    return base.sort((a, b) => b._timestampMs - a._timestampMs);
  }, [auditLogs, searchTerm, enteredVia]);
  const narrowed = Boolean(searchTerm || enteredVia);

  const downloadAuditLog = () => {
    const blob = new Blob([JSON.stringify(auditLogs, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `audit_log_${new Date().toISOString()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // measured heights by record id; the list is told to re-lay-out from the first row whose height changed
  const listRef = useRef<List | null>(null);
  const heights = useRef(new Map<string, number>());
  // rows measure in their layout effects, which run before the list's own ref is attached: heights measured by
  // then are applied the moment it is
  const attachList = useCallback((list: List | null) => {
    listRef.current = list;
    if (list && heights.current.size > 0) list.resetAfterIndex(0);
  }, []);
  const measure = useCallback((index: number, id: string, height: number) => {
    if (heights.current.get(id) === height) return;
    heights.current.set(id, height);
    listRef.current?.resetAfterIndex(index);
  }, []);
  const itemSize = useCallback((index: number) => heights.current.get(filteredLogs[index]?.id ?? '') ?? ROW_ESTIMATE, [filteredLogs]);
  // a new search or new records put other records at each index
  useEffect(() => { listRef.current?.resetAfterIndex(0); }, [filteredLogs]);

  const itemData = useMemo(() => ({
    logs: filteredLogs,
    expandedId,
    setExpandedId,
    measure,
  }), [filteredLogs, expandedId, measure]);

  return (
    <div className="h-full flex flex-col space-y-8 animate-in fade-in duration-500">
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={trailText('trail.whatTrail', 'the audit trail')} />
      {/* A-276: the header stacks on a phone, so the search and Export stay on screen */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-black text-[var(--brass-text)] dark:text-[var(--brass-text)] uppercase tracking-widest truncate mb-4">
            <Shield aria-hidden="true" size={14} />
            {trailText('trail.kicker', 'Audit stream')}
          </div>
          <h1 className="text-3xl md:text-5xl font-black text-[var(--text)] tracking-tighter">{trailText('trail.title', 'Audit Trail')}</h1>
          <p className="text-[var(--muted)] font-normal text-lg mt-2 max-w-xl leading-relaxed italic opacity-80">{trailText('trail.subtitle', 'Every change to the books: who made it, what changed and when.')}</p>
        </div>
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:justify-end items-stretch sm:items-center gap-4 w-full sm:w-auto">
          <div className="relative group/search w-full sm:w-auto">
            <Search aria-hidden="true" className="absolute left-5 top-1/2 -translate-y-1/2 text-[var(--muted)] group-hover/search:text-[var(--brass-text)] transition-colors" size={18} />
            <input aria-label={trailText('trail.search', 'Search history')}
              type="text"
              placeholder={trailText('trail.searchPlaceholder', 'Search history...')}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="input-field w-full sm:w-80 h-14 pl-14 pr-6 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-xs font-bold text-[var(--text)] focus:outline-none focus:border-[var(--focus)] transition-all shadow-sm"
            />
          </div>
          <EntryOriginSelect value={enteredVia} onChange={setEnteredVia} className="w-full sm:w-auto" />
          <button 
            onClick={downloadAuditLog}
            className="h-14 px-8 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] hover:brightness-95 rounded-xl flex items-center justify-center gap-3 text-xs font-medium uppercase tracking-wider transition-all shadow-xl w-full sm:w-auto"
           aria-label={trailText('trail.exportLabel', 'Export history')}>
            <Download aria-hidden="true" size={18} />
            {trailText('trail.export', 'Export')}
          </button>
        </div>
      </div>

      <div className="flex-1 bg-[var(--surface)] rounded-xl border border-[var(--line)] overflow-hidden shadow-2xl relative min-h-[500px]">
        <div className="absolute inset-0 z-10">
          {filteredLogs.length > 0 ? (
            <AutoSizer>
              {({ height, width }) => (
                <List
                  ref={attachList}
                  height={height}
                  itemCount={filteredLogs.length}
                  itemSize={itemSize}
                  estimatedItemSize={ROW_ESTIMATE}
                  itemKey={(index, rows) => rows.logs[index]?.id ?? index}
                  width={width}
                  className="py-8 scrollbar-hide"
                  itemData={itemData}
                >
                  {Row}
                </List>
              )}
            </AutoSizer>
          ) : loading && !passedLogs ? (
            <LoadingState what={trailText('trail.whatTrail', 'the audit trail')} />
          ) : (
            <div className="h-full flex items-center justify-center p-6">
              <EmptyState
                title={narrowed ? trailText('trail.noMatch', 'Nothing matches the search') : trailText('trail.empty', 'No activity yet')}
                description={narrowed ? trailText('trail.noMatchHelp', 'Try other words, or clear the search.') : trailText('trail.emptyHelp', 'Every change to the books (who, what, when) is listed here as soon as it happens.')}
                actionLabel={narrowed ? trailText('trail.clear', 'Clear the search') : undefined}
                onAction={narrowed ? () => { setSearchTerm(''); setEnteredVia(undefined); } : undefined}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

export default AuditTrail;
