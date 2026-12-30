import { askFor } from '../../areas/platform/ui/askFor';
import React, { useState, useEffect, useId, useRef } from 'react';
import { History, Search, User, Building, Calendar, Filter, ArrowRight } from 'lucide-react';
import { DisclosureChevron } from '../ui/ExpandableSection';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from '../../lib/utils';
import { auditDescription, auditTime } from '../../lib/auditFormat';
import { auth } from '../../firebase';
import { saveBlob, useServerExport } from '../../hooks/useServerExport';
import { Labelled } from '../ui/Labelled';
import { useAuthStore } from '../../stores/useAuthStore';
import { adminWords } from '../../locales/areas/admin';
import { useArea } from '../../locales/useArea';
import { screenLocale } from '../../lib/monthTitle';

const fetchWithAuth = async (url: string, options: RequestInit & { headers?: Record<string, string> } = {}) => {
  const token = await auth.currentUser?.getIdToken();
  const headers = { ...options.headers, 'Authorization': `Bearer ${token}` };
  return fetch(url, { ...options, headers });
};

const INITIAL_FILTERS = {
    userId: '',
    workspaceId: '',
    action: '',
    startDate: '',
    endDate: '',
    limit: 50
  };

type AuditLog = import('../../lib/auditFormat').DisplayAuditLog & { id: string; action: string; userEmail?: string; workspaceId?: string; userId?: string; before?: Record<string, unknown>; after?: Record<string, unknown> };
/** The server keeps the values before and after a change inside the row's details. */
function changeOf(log: AuditLog): [Record<string, unknown> | undefined, Record<string, unknown> | undefined] {
  const details = log.details && typeof log.details === 'object' ? log.details as { before?: unknown; after?: unknown } : {};
  const record = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined);
  return [log.before ?? record(details.before), log.after ?? record(details.after)];
}

async function readAuditLogs(filters: typeof INITIAL_FILTERS): Promise<AuditLog[]> {
  const params = new URLSearchParams({ ...filters, limit: String(filters.limit) });
  const res = await fetchWithAuth(`/api/v1/admin/audit-logs?${params}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data?.logs) || data.logs.some((log: { id?: unknown; action?: unknown }) => !log || typeof log.id !== 'string' || typeof log.action !== 'string')) throw new Error(adminWords.t('auditLogViewer.invalidAuditLogResponse'));
  return data.logs;
}

export default function AuditLogViewer() {
  const uid = useAuthStore(s => s.user?.uid || '');
  return <AuditLogViewerForUser key={uid} />;
}

function AuditLogViewerForUser() {
  const t = useArea(adminWords);
  const filterId = useId();
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [filters, setFilters] = useState(INITIAL_FILTERS);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState('');
  const hasWorkspace = useAuthStore(state => Boolean(state.currentWorkspaceId));
  const sequence = useRef(0);

  useEffect(() => {
    let live = true;
    const seq = sequence;
    const request = ++seq.current;
    void readAuditLogs(INITIAL_FILTERS).then(logs => {
      if (live && request === seq.current) setLogs(logs);
    }).catch(err => { if (live && request === seq.current) setError(err instanceof Error ? err.message : adminWords.t('auditLogViewer.requestFailed')); })
      .finally(() => { if (live && request === seq.current) setLoading(false); });
    return () => { live = false; seq.current++; };
  }, []);

  const handleApplyFilter = () => {
    const request = ++sequence.current;
    setLoading(true);
    setError('');
    void readAuditLogs(filters).then(logs => {
      if (request === sequence.current) setLogs(logs);
    }).catch(err => { if (request === sequence.current) setError(err instanceof Error ? err.message : t('auditLogViewer.requestFailed')); })
      .finally(() => { if (request === sequence.current) setLoading(false); });
  };

  /** The file holds who did what kind of thing, where and when; the server leaves out what was written about the books. */
  const { start: startExport } = useServerExport({
    allowed: hasWorkspace, setBusy: setExporting, setError: setExportNote, failure: adminWords.t('auditLogViewer.fileNotMade'),
    run: async ({ signal, stillHere }) => {
      const reason = await askFor({ title: adminWords.t('auditLogViewer.whyThisFile'), button: adminWords.t('auditLogViewer.makeFile'), least: { letters: 8, problem: adminWords.t('auditLogViewer.giveReason') } });
      if (reason === null || !stillHere()) return;
      const { limit: _limit, ...shown } = filters;
      const res = await fetchWithAuth('/api/v1/admin/audit-logs/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...shown, reason }), signal });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || adminWords.t('auditLogViewer.fileNotMadeHttp', { status: res.status }));
      const file = await res.blob();
      if (!stillHere()) return;
      saveBlob(file, 'audit-metadata.csv');
      if (res.headers.get('X-Truncated') === 'true') setExportNote(adminWords.t('auditLogViewer.newestRecordsOnly'));
    },
  });

  const handleFilterChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const { name, value } = e.target;
    setFilters(prev => ({ ...prev, [name]: value }));
  };

  const renderDiff = (before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined) => {
    if (!before || !after) return null;
    
    const allKeys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)]));
    const changedKeys = allKeys.filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));

    if (changedKeys.length === 0) return <p className="text-xs text-[var(--muted)] italic">{t('auditLogViewer.noFieldLevelChangesDetected')}</p>;

    return (
      <div className="space-y-2 mt-4">
        <h3 className="text-xs font-black uppercase tracking-widest text-[var(--muted)] mb-2">{t('auditLogViewer.fieldDiffs')}</h3>
        <div className="grid grid-cols-1 gap-2">
          {changedKeys.map(key => (
            <div key={key} className="flex flex-col p-2 bg-[var(--surface)] rounded-lg border border-[var(--line)]">
              <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-tight">{key}</span>
              <div className="flex items-center gap-2 mt-1">
                <span className="text-xs font-mono line-through text-[var(--neg)] bg-[var(--neg)]/10 px-1 rounded truncate max-w-[200px]">
                  {JSON.stringify(before[key])}
                </span>
                <ArrowRight aria-hidden="true" size={12} className="text-[var(--faint)] flex-shrink-0" />
                <span className="text-xs font-mono text-[var(--pos)] bg-[var(--pos)]/10 px-1 rounded truncate max-w-[200px]">
                  {JSON.stringify(after[key])}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Filters Header */}
      <div className="bg-[var(--surface)] border border-[var(--line)] rounded-xl p-6 shadow-3xs">
        <div className="flex items-center gap-3 mb-6">
          <Filter aria-hidden="true" size={18} className="text-[var(--muted)]" />
          <h2 className="text-xs font-black uppercase tracking-widest text-[var(--text)]">{t('auditLogViewer.auditChecksFilter')}</h2>
        </div>
        
        <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-4">
          <div className="space-y-1">
            <label htmlFor={`${filterId}-actor`} className="text-xs font-black uppercase tracking-widest text-[var(--muted)] ml-1">{t('auditLogViewer.actorUid')}</label>
            <div className="relative">
              <User aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" size={14} />
              <input 
                id={`${filterId}-actor`}
                name="userId"
                value={filters.userId}
                onChange={handleFilterChange}
                placeholder={t('auditLogViewer.filterActor')}
                className="input-field w-full bg-[var(--ink)] border border-[var(--line)] rounded-xl pl-9 pr-4 py-2 text-xs font-medium outline-none focus:border-[var(--focus)]"
              />
            </div>
          </div>
          <div className="space-y-1">
            <label htmlFor={`${filterId}-workspace`} className="text-xs font-black uppercase tracking-widest text-[var(--muted)] ml-1">{t('auditLogViewer.workspaceId')}</label>
            <div className="relative">
              <Building aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" size={14} />
              <input 
                id={`${filterId}-workspace`}
                name="workspaceId"
                value={filters.workspaceId}
                onChange={handleFilterChange}
                placeholder={t('auditLogViewer.filterWorkspace')}
                className="input-field w-full bg-[var(--ink)] border border-[var(--line)] rounded-xl pl-9 pr-4 py-2 text-xs font-medium outline-none focus:border-[var(--focus)]"
              />
            </div>
          </div>
          <div className="space-y-1">
            <Labelled labelClassName="text-xs font-black uppercase tracking-widest text-[var(--muted)] ml-1" label={t('auditLogViewer.actionType')}>
              <select 
                name="action"
                value={filters.action}
                onChange={handleFilterChange}
                className="input-field w-full bg-[var(--ink)] border border-[var(--line)] rounded-xl px-4 py-2 text-xs font-medium outline-none focus:border-[var(--focus)]"
              >
                <option value="">{t('auditLogViewer.allActions')}</option>
                <option value="USER_LOGIN">{t('auditLogViewer.actionUserLogin')}</option>
                <option value="USER_SESSION_RESUMED">{t('auditLogViewer.actionUserSessionResumed')}</option>
                <option value="WORKSPACE_OPENED">{t('auditLogViewer.actionWorkspaceOpened')}</option>
                <option value="ADMIN_WORKSPACE_UPDATED">{t('auditLogViewer.workspaceUpdate')}</option>
                <option value="ADMIN_USER_UPDATED">{t('auditLogViewer.userUpdate')}</option>
                <option value="ADMIN_GLOBAL_CONFIG_UPDATED">{t('auditLogViewer.globalConfig')}</option>
                <option value="ADMIN_WORKSPACE_DEFAULTS_APPLIED">{t('auditLogViewer.workspaceDefaultsApplied')}</option>
                <option value="PLATFORM_GRANT_CREATED">{t('auditLogViewer.grantCreated')}</option>
                <option value="PLATFORM_GRANT_EXTENDED">{t('auditLogViewer.grantExtended')}</option>
                <option value="PLATFORM_GRANT_SCOPE_CHANGED">{t('auditLogViewer.grantScopeChanged')}</option>
                <option value="PLATFORM_GRANT_REVOKED">{t('auditLogViewer.grantEnded')}</option>
                <option value="ADMIN_ACCESS_GIVEN">{t('auditLogViewer.accessGiven')}</option>
                <option value="AUTH_SESSIONS_REVOKED">{t('auditLogViewer.signInsEnded')}</option>
                <option value="ADMIN_AUDIT_EXPORTED">{t('auditLogViewer.auditExported')}</option>
              </select>
            </Labelled>
          </div>
          <div className="space-y-1">
            <label htmlFor={`${filterId}-start-date`} className="text-xs font-black uppercase tracking-widest text-[var(--muted)] ml-1">{t('auditLogViewer.startDate')}</label>
            <div className="relative">
              <Calendar aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" size={14} />
              <input 
                id={`${filterId}-start-date`}
                type="date"
                name="startDate"
                value={filters.startDate}
                onChange={handleFilterChange}
                className="input-field w-full bg-[var(--ink)] border border-[var(--line)] rounded-xl pl-9 pr-4 py-2 text-xs font-medium outline-none focus:border-[var(--focus)]"
              />
            </div>
          </div>
          <div className="flex items-end">
            <button 
              type="button"
              onClick={handleApplyFilter}
              aria-busy={loading || undefined}
              className="btn-primary w-full uppercase tracking-widest"
            >
              <Search aria-hidden="true" size={14} />
              {t('auditLogViewer.applyFilter')}
            </button>
          </div>
        </div>
      </div>

      {/* Log List */}
      <div className="bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-3xs overflow-hidden">
        <div className="p-6 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-3 bg-[var(--ink)]">
          <div className="flex items-center gap-3">
            <History aria-hidden="true" size={16} className="text-[var(--muted)]" />
            <h2 className="text-xs font-black uppercase tracking-widest text-[var(--text)]">{t('auditLogViewer.institutionalAuditTrail')}</h2>
          </div>
          <button type="button" onClick={() => void startExport()} disabled={exporting || !hasWorkspace} aria-busy={exporting || undefined} className="btn-tonal min-h-11 px-4 text-xs font-bold disabled:opacity-40">
            {exporting ? t('auditLogViewer.exporting') : t('auditLogViewer.exportWhoWhatWhen')}
          </button>
          {!loading && !error && <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{t('auditLogViewer.showingReturnedOperationsLimitedList', { count: logs.length })}</span>}
        </div>

        {exportNote && <p role="alert" className="px-6 py-3 text-sm text-[var(--neg)]">{exportNote}</p>}

        <div className="divide-y divide-[var(--line)]">
          {loading ? (
            <div className="p-20 flex flex-col items-center justify-center gap-3">
              <div className="w-8 h-8 border-2 border-[var(--line)] border-t-slate-900 rounded-full animate-spin" />
              <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{t('auditLogViewer.retrievingLogs')}</span>
            </div>
          ) : error ? (
            <div role="alert" className="p-6 text-[var(--neg)]">{t('auditLogViewer.couldNotLoadAuditRecords', { error })}</div>
          ) : logs.length === 0 ? (
            <div className="p-20 text-center text-[var(--muted)]">
              <p className="text-sm font-medium">{t('auditLogViewer.noAuditRecordsMatchYour')}</p>
            </div>
          ) : (
            logs.map((log) => (
              <div key={log.id} className={cn(
                "transition-all",
                expandedId === log.id ? "bg-[var(--surface)]/50" : "hover:bg-[var(--surface)]/30"
              )}>
                <button
                  type="button" onClick={() => setExpandedId(expandedId === log.id ? null : log.id)}
                  aria-expanded={expandedId === log.id}
                  className="btn-quiet w-full items-center justify-start gap-4 whitespace-normal rounded-none p-4 text-left md:p-6"
                >
                  <div className={cn(
                    "w-10 h-10 rounded-xl flex items-center justify-center border",
                    log.action.includes('UPDATED') ? "bg-[var(--warn-soft)] text-[var(--warn)] border-[var(--warn-line)]" : "bg-[var(--brass-soft)] text-[var(--brass-text)] border-[var(--brass-line)]"
                  )}>
                    <History aria-hidden="true" size={18} />
                  </div>
                  
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-xs font-black uppercase tracking-widest text-[var(--text)]">
                        {log.action === 'USER_LOGIN' ? t('auditLogViewer.actionUserLogin') :
                         log.action === 'USER_SESSION_RESUMED' ? t('auditLogViewer.actionUserSessionResumed') :
                         log.action === 'WORKSPACE_OPENED' ? t('auditLogViewer.actionWorkspaceOpened') : log.action}
                        {(log.action === 'USER_LOGIN' || log.action === 'USER_SESSION_RESUMED' || log.action === 'WORKSPACE_OPENED') && <span className="ml-1.5 font-mono opacity-60">{log.action}</span>}
                      </span>
                      <span className="text-xs font-bold text-[var(--muted)]">•</span>
                      <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{auditTime(log)?.toLocaleString(screenLocale()) || ''}</span>
                    </div>
                    <p className="text-sm font-medium text-[var(--muted)] truncate">{auditDescription(log)}</p>
                    <div className="flex items-center gap-3 mt-1.5">
                      <div className="flex items-center gap-1">
                        <User aria-hidden="true" size={10} className="text-[var(--muted)]" />
                        <span className="text-xs font-bold text-[var(--muted)]">{log.userEmail}</span>
                      </div>
                      <div className="flex items-center gap-1">
                        <Building aria-hidden="true" size={10} className="text-[var(--muted)]" />
                        <span className="text-xs font-bold text-[var(--muted)]">{log.workspaceId}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className={cn(
                      "p-2 rounded-lg transition-all",
                      expandedId === log.id ? "bg-[var(--elevated)]" : "bg-[var(--surface)]"
                    )}>
                      <DisclosureChevron open={expandedId === log.id} size={14} />
                    </div>
                  </div>
                </button>

                <AnimatePresence>
                  {expandedId === log.id && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      className="overflow-hidden"
                    >
                      <div className="px-6 pb-6 pt-2 border-t border-[var(--line)]">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                          <div className="space-y-4">
                            <h3 className="text-xs font-black uppercase tracking-widest text-[var(--muted)]">{t('auditLogViewer.operationMetadata')}</h3>
                            <div className="space-y-2">
                              <div className="flex justify-between py-1.5 border-b border-dashed border-[var(--line)]">
                                <span className="text-xs font-bold text-[var(--muted)] uppercase">{t('auditLogViewer.auditId')}</span>
                                <span className="text-xs font-mono text-[var(--muted)]">{log.id}</span>
                              </div>
                              <div className="flex justify-between py-1.5 border-b border-dashed border-[var(--line)]">
                                <span className="text-xs font-bold text-[var(--muted)] uppercase">{t('auditLogViewer.actorUid')}</span>
                                <span className="text-xs font-mono text-[var(--muted)]">{log.userId}</span>
                              </div>
                            </div>
                          </div>
                          
                          <div>
                            {renderDiff(...changeOf(log))}
                          </div>
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
