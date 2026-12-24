

import { RefreshCw, FileText } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';


import type { useApiHubModel } from './useApiHubModel';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { EmptyState } from '../ui/EmptyState';
import type { ColumnDef } from '@tanstack/react-table';
import { apiHubWords } from '../../locales/areas/api-hub';
import { useArea } from '../../locales/useArea';
import { screenLocale } from '../../lib/monthTitle';

/** One row of the API request log, as the model keeps it. */
type ApiLog = ReturnType<typeof useApiHubModel>['apiLogs'][number];
export function ApiHubLogs({ model }: { model: ReturnType<typeof useApiHubModel> }) {
 const t = useArea(apiHubWords);
 const { apiLogs, fetchLogs, logsError } = model;

  /**
   * One row per request. The path names the row; the credit cost and the credential label are worked
   * out from the method and key, exactly as the old table showed them. The timestamp sorts on the
   * stored value, not on the printed clock time.
   */
  const columns: ColumnDef<ApiLog, unknown>[] = [
    { id: 'timestamp', accessorFn: row => row.timestamp ?? '', header: t('apiHubLogs.timestamp'), cell: info => (
      <span className="whitespace-nowrap font-mono text-xs">{info.getValue() ? new Date(String(info.getValue())).toLocaleTimeString(screenLocale()) : new Date().toLocaleTimeString(screenLocale())}</span>
    ) },
    { id: 'specs', accessorFn: row => `${row.method || 'GET'} ${row.path || '/api/v1/status'}`, header: t('apiHubLogs.requestSpecs'), cell: info => {
      const row = info.row.original as ApiLog;
      return (
        <span className="flex items-center gap-2.5">
          <span className={cn(
            'px-2 py-0.5 rounded text-xs font-medium uppercase tracking-wider font-mono',
            row.method === 'POST' ? 'bg-[var(--pos)] text-[var(--on-pos)]'
              : row.method === 'PUT' ? 'bg-[var(--warn)] text-[var(--on-warn)]'
                : row.method === 'DELETE' ? 'bg-[var(--neg)] text-[var(--on-neg)]' : 'bg-[var(--brass)] text-[var(--on-brass)]',
          )}>{row.method || 'GET'}</span>
          <span className="font-mono text-xs font-bold max-w-[200px] truncate">{row.path || '/api/v1/status'}</span>
        </span>
      );
    } },
    { id: 'cost', accessorFn: row => (row.method === 'POST' && (row.path || '').includes('brain') ? 10 : row.method === 'POST' ? 3 : 1), header: t('apiHubLogs.keyCreditCost'), cell: info => (
      <span className="whitespace-nowrap text-xs font-mono font-bold bg-[var(--brass-soft)] px-2 py-0.5 rounded border border-[var(--brass-line)]">{t('apiHubLogs.cr', { value: String(info.getValue()) })}</span>
    ) },
    { id: 'credentials', accessorFn: row => row.apiKeyUsed || '', header: t('apiHubLogs.apiOriginCredentials'), cell: info => {
      const used = String(info.getValue());
      return <span className="text-xs font-mono bg-[var(--ink)] px-2 py-0.5 rounded border border-[var(--line)]">{used === 'Active Admin Session' ? t('apiHubLogs.adminSession') : t('apiHubLogs.keyLfId', { used: used.slice(-6) })}</span>;
    } },
    { id: 'status', accessorFn: row => row.statusCode, header: t('apiHubLogs.status'), cell: info => {
      const code = Number(info.getValue());
      const ok = code >= 200 && code < 300;
      return <span className={cn('px-2 py-0.5 rounded-full text-xs font-black tracking-wide font-mono uppercase', ok ? 'bg-[var(--pos)] text-[var(--on-pos)]' : 'bg-[var(--neg)] text-[var(--on-neg)]')}>{ok ? t('apiHubLogs.success', { code }) : t('apiHubLogs.error', { code })}</span>;
    } },
    { id: 'details', header: t('apiHubKeys.details'), cell: info => (
      <button
        type="button"
        onClick={() => toast.info(t('apiHubLogs.apiFrameInspected'), {
          description: <div className="font-mono text-xs text-left overflow-x-auto max-h-[140px] bg-[var(--surface)] text-[var(--faint)] p-2 rounded mt-2">{JSON.stringify(info.row.original, null, 2)}</div>,
          duration: 6000,
        })}
        className="text-xs font-bold text-[var(--brass-text)] hover:underline bg-transparent border-0 cursor-pointer"
      >
        {t('apiHubLogs.inspectRaw')}
      </button>
    ) },
  ];
 return (<div className="ledger-card p-6 space-y-6 animate-in fade-in duration-300 shadow-sm">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[var(--line)] pb-5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[var(--brass-soft)] text-[var(--brass-text)] flex items-center justify-center">
                <FileText aria-hidden="true" size={20} />
              </div>
              <div>
                <h3 className="font-header font-bold text-[var(--text)]">{t('apiHubLogs.apiPipelineChronologicalLogs')}</h3>
                <p className="text-xs text-[var(--muted)] font-medium">{t('apiHubLogs.diagnosticLedgerFeedKeyConsumption')}</p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 items-center">
              <button
                onClick={fetchLogs}
                className="p-2 bg-[var(--ink)] border border-[var(--line)] text-[var(--text)] rounded-lg hover:bg-[var(--surface)] transition-all flex items-center gap-1.5 text-xs font-bold shrink-0 cursor-pointer"
               aria-label={t('apiHubLogs.syncFeed')}>
                <RefreshCw aria-hidden="true" size={12} /> {t('apiHubLogs.syncFeed')}
              </button>
            </div>
          </div>

          {logsError && (
            <p role="alert" className="text-sm text-[var(--text)] border border-[var(--line)] rounded-lg p-3">
              {t('apiHubLogs.requestLogCouldNotBe', { logsError })}
            </p>
          )}
          {/* Table display */}
          <TanStackDataGrid
            caption={t('apiHubLogs.apiRequestLog')}
            data={apiLogs}
            columns={columns}
            pageSize={25}
            pageSizeOptions={[10, 25, 50, 100]}
            searchPlaceholder={t('apiHubLogs.searchPathsMethodsStatuses')}
            searchLabel={t('apiHubLogs.searchApiRequestLog')}
            columnScope="api-hub-logs"
            columnLabel={t('apiHubLogs.apiRequestLogColumns')}
            columnNames={[t('apiHubLogs.timestamp'), t('apiHubLogs.requestSpecs'), t('apiHubLogs.keyCreditCost'), t('apiHubLogs.apiOriginCredentials'), t('apiHubLogs.status'), t('apiHubKeys.details')]}
            emptyState={<EmptyState title={t('apiHubLogs.noIntegrationApiRequestsYet')} description={t('apiHubLogs.callApiFromPlaygroundSandbox')} />}
            filteredEmptyState={<EmptyState title={t('apiHubLogs.noRequestMatchesYourSearch')} description={t('apiHubLogs.tryPathMethodStatusCode')} />}
          />
        </div>);
}
