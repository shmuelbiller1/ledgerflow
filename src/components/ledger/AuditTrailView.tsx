import React, { useMemo, useState } from 'react';
import { entryOriginFilterOf } from '../../lib/entryOrigin';
import { useEntryOriginText } from '../../hooks/useEntryOriginText';
import { EntryOriginSelect } from './EntryOriginSelect';
import { AuditLog } from '../../types';
import { ShieldCheck, History, User, Activity, Search, Filter, Download } from 'lucide-react';
import { format } from 'date-fns';
import { FixedSizeList as List } from 'react-window';
import AutoSizer from 'react-virtualized-auto-sizer';
import { cn, getLocalDateISO } from '../../lib/utils';
import { auditDescription, auditTime } from '../../lib/auditFormat';
import { downloadCsv } from '../../lib/csvExport';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';

interface AuditTrailViewProps {
  auditLogs: AuditLog[];
}

const Row = ({ index, style, data }: { index: number, style: React.CSSProperties, data: AuditLog[] }) => {
  const log = data[index];
  if (!log) return null;

  return (
    <div style={style} className="px-6 flex items-center">
      <div className="w-full flex items-center justify-between p-4 bg-[var(--ink)]/30 rounded-xl border border-[var(--line)] hover:border-[var(--brass-line)] transition-all group overflow-hidden">
        <div className="flex items-center gap-4 overflow-hidden">
          <div className="w-10 h-10 bg-[var(--surface)] rounded-lg flex items-center justify-center text-[var(--muted)] border border-[var(--line)] shrink-0">
            <Activity aria-hidden="true" size={18} className="group-hover:text-[var(--brass-text)] transition-colors" />
          </div>
          <div className="overflow-hidden">
            <div className="flex items-center gap-2 mb-1">
              <span className={cn(
                "px-2 py-0.5 rounded text-xs font-bold uppercase tracking-wider",
                log.action?.toLowerCase().includes('create') ? "bg-[var(--pos)]/10 text-[var(--pos)]" :
                log.action?.toLowerCase().includes('update') || log.action?.includes('ROLE') ? "bg-[var(--warn)]/10 text-[var(--warn)]" :
                log.action?.includes('INVITE') ? "bg-[var(--brass)]/10 text-[var(--brass-text)]" :
                "bg-[var(--neg)]/10 text-[var(--neg)]"
              )}>
                {log.action}
              </span>
              <p className="text-xs font-bold text-[var(--text)] uppercase tracking-tight truncate">
                {log.entityType} <span className="text-[var(--muted)] opacity-40 mx-1.5">{'//'}</span> {auditDescription(log) || log.entityId}
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs font-bold text-[var(--muted)] uppercase tracking-wider italic">
              <span className="flex items-center gap-1.5"><History aria-hidden="true" size={11} className="text-[var(--brass-text)]" />{auditTime(log) ? format(auditTime(log)!, 'MMM dd, HH:mm:ss') : 'N/A'}</span>
              <span className="flex items-center gap-1.5"><User aria-hidden="true" size={11} className="text-[var(--brass-text)]" />{log.email || log.userEmail || (log.uid && log.uid.substring(0, 8)) || 'System'}</span>
            </div>
          </div>
        </div>
        <div className="text-right hidden md:block shrink-0">
          <div className="px-2.5 py-1 bg-[var(--surface)] rounded border border-[var(--line)] mb-0.5">
            <p className="text-xs font-mono font-bold text-[var(--brass-text)]">
              {(log.id || '').substring(0, 10)}
            </p>
          </div>
          <p className="text-xs text-[var(--muted)] uppercase tracking-[0.2em] font-bold">Record ID</p>
        </div>
      </div>
    </div>
  );
};

const AuditTrailView = React.memo(({ auditLogs = [] }: AuditTrailViewProps) => {
  useLedgerCollections('auditLogs');
  const [searchTerm, setSearchTerm] = useState('');
  const [userFilter, setUserFilter] = useState('ALL');
  const [actionFilter, setActionFilter] = useState('ALL');
  const [enteredVia, setEnteredVia] = useState<string | undefined>(undefined);
  const { originText, label: enteredLabel } = useEntryOriginText();
  const auditTruncated = useLedgerStore(s => Boolean(s.truncatedCollections?.auditLogs));

  // Extract unique users and actions for filter dropdowns
  const uniqueUsers = useMemo(() => {
    const users = new Set<string>();
    auditLogs.forEach(l => {
      const u = l.email || l.userEmail || l.uid;
      if (u) users.add(u);
    });
    return Array.from(users);
  }, [auditLogs]);

  const uniqueActions = useMemo(() => {
    const actions = new Set<string>();
    auditLogs.forEach(l => {
      if (l.action) actions.add(l.action);
    });
    return Array.from(actions);
  }, [auditLogs]);

  const filteredLogs = useMemo(() => {
    return auditLogs.filter(log => {
      const userMatch = userFilter === 'ALL' || (log.email === userFilter || log.userEmail === userFilter || log.uid === userFilter);
      const actionMatch = actionFilter === 'ALL' || log.action === actionFilter;
      
      const search = searchTerm.toLowerCase();
      const textMatch = !searchTerm ||
        log.entityType?.toLowerCase().includes(search) ||
        log.action?.toLowerCase().includes(search) ||
        log.entityId?.toLowerCase().includes(search) ||
        log.email?.toLowerCase().includes(search) ||
        auditDescription(log).toLowerCase().includes(search);

      return userMatch && actionMatch && textMatch && (!enteredVia || entryOriginFilterOf(log.details || {}) === enteredVia);
    }).sort((a, b) => {
      const timeA = auditTime(a)?.getTime() || 0;
      const timeB = auditTime(b)?.getTime() || 0;
      return timeB - timeA;
    });
  }, [auditLogs, userFilter, actionFilter, searchTerm, enteredVia]);

  const handleExportCSV = () => {
    downloadCsv(`audit_trail_export_${getLocalDateISO()}.csv`,
      ['Timestamp', 'Action', 'User/Email', 'Entity Type', 'Entity ID', 'Description', enteredLabel],
      filteredLogs.map(l => [auditTime(l)?.toISOString() || '', l.action || '', l.email || l.userEmail || l.uid || '', l.entityType || '', l.entityId || '', auditDescription(l), originText(l.details || {})]));
  };

  return (
    <div className="bg-[var(--surface)] rounded-2xl border border-[var(--line)] shadow-sm overflow-hidden flex-1 min-h-[500px] flex flex-col">
      <div className="p-4 md:p-6 border-b border-[var(--line)] flex flex-col md:flex-row md:items-center justify-between gap-4 bg-[var(--ink)]/30 shrink-0">
        <div>
          <h2 className="text-lg font-black text-[var(--text)] uppercase tracking-tight">Audit Trail Matrix</h2>
          <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mt-0.5">Hash-chained record of system actions: an edit or gap shows when the chain is checked</p>
          {auditTruncated && (
            <p role="status" className="text-xs font-semibold text-[var(--warn)] mt-1">
              Loaded audit trail is capped in the browser; CSV export includes only loaded entries. Download an Audit Evidence Pack in Settings for the full server archive.
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleExportCSV}
            className="px-3 py-1.5 bg-[var(--surface)] hover:bg-[var(--elevated)] border border-[var(--line)] text-[var(--faint)] rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all"
          >
            <Download aria-hidden="true" size={14} /> Export CSV
          </button>
        </div>
      </div>

      {/* Filter Controls Bar */}
      <div className="p-4 border-b border-[var(--line)] bg-[var(--ink)]/10 grid grid-cols-1 sm:grid-cols-12 gap-3 shrink-0">
        <div className="relative sm:col-span-12 lg:col-span-4">
          <Search aria-hidden="true" size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
          <input aria-label="Search audit trail by description, entity, or ID"
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search audit trail by description, entity, or ID..."
            className="input-field w-full pl-9 pr-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-xs font-semibold text-[var(--text)] focus:outline-none focus:ring-1 focus:ring-[var(--focus)]"
          />
        </div>

        <div className="sm:col-span-4 lg:col-span-3 flex items-center gap-2">
          <Filter aria-hidden="true" size={14} className="text-[var(--muted)] shrink-0" />
          <select aria-label="Filter audit trail by user"
            value={userFilter}
            onChange={(e) => setUserFilter(e.target.value)}
            className="input-field w-full px-2.5 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-xs font-bold text-[var(--text)] focus:outline-none focus:ring-1 focus:ring-[var(--focus)]"
          >
            <option value="ALL">All Users / Service Accounts</option>
            {uniqueUsers.map(u => (
              <option key={u} value={u}>{u}</option>
            ))}
          </select>
        </div>

        <div className="sm:col-span-4 lg:col-span-2">
          <select aria-label="Filter audit trail by action"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            className="input-field w-full px-2.5 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-xs font-bold text-[var(--text)] focus:outline-none focus:ring-1 focus:ring-[var(--focus)]"
          >
            <option value="ALL">All Action Directives</option>
            {uniqueActions.map(a => (
              <option key={a} value={a}>{a}</option>
            ))}
          </select>
        </div>

        <div className="sm:col-span-4 lg:col-span-3">
          <EntryOriginSelect value={enteredVia} onChange={setEnteredVia} className="w-full" />
        </div>
      </div>

      <div className="flex-1 min-h-0 bg-[var(--surface)]">
        {filteredLogs.length > 0 ? (
          <AutoSizer>
            {({ height, width }) => (
              <List
                height={height}
                itemCount={filteredLogs.length}
                itemSize={100}
                width={width}
                className="py-4"
                itemData={filteredLogs}
              >
                {Row}
              </List>
            )}
          </AutoSizer>
        ) : (
          <div className="h-full flex flex-col items-center justify-center p-12 text-center">
            <div className="w-16 h-16 bg-[var(--ink)] rounded-2xl flex items-center justify-center mx-auto mb-4 border border-[var(--line)]">
              <ShieldCheck aria-hidden="true" size={32} className="text-[var(--muted)]" />
            </div>
            <p className="font-bold uppercase tracking-wider text-xs text-[var(--muted)]">No matching audit directives found</p>
          </div>
        )}
      </div>
    </div>
  );
});

export default AuditTrailView;
