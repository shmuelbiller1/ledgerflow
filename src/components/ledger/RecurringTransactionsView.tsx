import { normalizeSearchText } from '../../lib/textNormalization';
import { ClearSearchButton } from '../ui/ClearSearchButton';
import { RowTable } from '../ui/RowTable';
import React, { useMemo } from 'react';
import { 
  RefreshCw, 
  Plus, 
  Search, 
  Calendar, 
  Clock, 
  Play, 
  Pause, 
  Trash2,
  AlertCircle,
  FileText,
  DollarSign,
  Receipt
} from 'lucide-react';
import InlineEdit from '../ui/InlineEdit';
import { useKeptState } from '../../hooks/useKeptState';
import { suggestionsFrom } from '../../lib/inlineEdit';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { RecurringTransaction, Transaction } from '../../types';
import { baseAbsoluteTotal } from '../../lib/txFilters';
import { scheduleMoney } from '../../lib/recurringBills';
import { formatCurrency, formatDate } from '../../lib/utils';
import { addDays } from 'date-fns';
import { cn } from '../../lib/utils';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useRecordFocus, recordElementId } from '../../hooks/useRecordFocus';
import { useScopedRecord } from '../../hooks/useScopedRecord';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { LoadingState } from '../ui/LoadingState';
import { EmptyState } from '../ui/EmptyState';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { inBackground } from '../../lib/inBackground';
import { useUIStore } from '../../stores/useUIStore';
import { useReportText } from '../reporting/useReportText';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { runsLeft, withEnd } from '../../areas/accounting/domain/scheduleEnd';

/**
 * Recurring invoices and entries. The daily job (src/server/services/recurringService.ts) runs
 * the active ones: an invoice becomes a draft to review and send; an entry is posted. Pause
 * stops a schedule until it is resumed (BE-03).
 */
const FREQUENCIES: RecurringTransaction['frequency'][] = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'];

/** a schedule whose last day is over is done, not paused: a new last day starts it again */
const statusOf = (rule: RecurringTransaction) => (rule.status === 'completed' && !rule.isActive ? 'completed' : rule.isActive ? 'active' : 'paused');

export default function RecurringTransactionsView() {
  const t = useArea(ledgerWords);
  const bookCurrency = useBookCurrency();
  const reportText = useReportText();
  const allRecurring = useLedgerStore(s => s.recurring);
  const requestedId = useUIStore(s => s.focusRecord?.type === 'recurring' ? s.focusRecord.id : null);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const actor = useAuthStore(s => s.user?.uid || '');
  const guest = useAuthStore(s => s.isGuest && !s.user);
  const loadedWorkspace = useDataNeedsStore(s => s.loadedWorkspaceId);
  const loaded = useDataNeedsStore(s => s.loaded.recurring);
  const capped = useLedgerStore(s => Boolean(s.truncatedCollections?.recurring));
  const current = !!workspaceId && loadedWorkspace === workspaceId && (guest || !!actor);
  const recurring = useMemo(() => requestedId ? (current ? allRecurring.filter(r => r.workspaceId === workspaceId) : []) : allRecurring,
    [allRecurring, requestedId, current, workspaceId]);
  const listed = requestedId ? recurring.find(r => r.id === requestedId) : undefined;
  const direct = useScopedRecord<RecurringTransaction>({ enabled: Boolean(requestedId && current && loaded && capped && !listed),
    collection: 'recurring', id: requestedId || '', workspaceId, sessionKey: guest ? 'guest' : actor });
  const visibleRecurring = useMemo(() => direct.record ? [...recurring, direct.record] : recurring, [recurring, direct.record]);
  // I-23: a schedule's name suggests the names and payees the other schedules use, most used first
  const scheduleNames = useMemo(() => suggestionsFrom(visibleRecurring, r => [r.description, r.payee]), [visibleRecurring]);
  const [searchTerm, setSearchTerm] = useKeptState('recurring.search', '');
  const focusedId = useRecordFocus('recurring', { ready: Boolean(requestedId && (listed || direct.record)), onFocus: () => setSearchTerm('') });
  const { loading } = useLedgerCollections('recurring');
  const dataHealth = useScreenDataHealth(['recurring']);
  const { updateEntity, deleteEntity } = useEntityOperations();
  const role = useCurrentRole();
  const canEdit = role === 'owner' || role === 'accountant' || role === 'bookkeeper';
  // A-272: the empty list offers the one action that fills it (a schedule starts on an invoice)
  const openSales = useUIStore(s => s.setActiveTab);

  const togglePause = (rule: RecurringTransaction) => updateEntity('recurring', rule.id,
    { isActive: !rule.isActive, status: rule.isActive ? 'paused' : 'active' },
    rule.isActive ? t('recurringTransactionsView.paused', { description: rule.description }) : t('recurringTransactionsView.resumed', { description: rule.description }));

  const remove = (rule: RecurringTransaction) => {
    if (!window.confirm(t('recurringTransactionsView.deleteScheduleInvoicesEntriesAlready', { description: rule.description }))) return;
    inBackground(deleteEntity('recurring', rule.id, t('recurringTransactionsView.scheduleDeleted')));
  };

  const filteredRecurring = useMemo(() => {
    const typed = normalizeSearchText(searchTerm).trim();
    return visibleRecurring.filter(r => !typed || [r.description, r.payee].some(text => normalizeSearchText(text).includes(typed))).sort((a, b) => (a.nextOccurrence || '').localeCompare(b.nextOccurrence || ''));
  }, [visibleRecurring, searchTerm]);

  const getFrequencyLabel = (freq: string) => {
    switch (freq) {
      case 'daily': return t('recurringTransactionsView.daily');
      case 'weekly': return t('recurringTransactionsView.weekly');
      case 'monthly': return t('recurringTransactionsView.monthly');
      case 'quarterly': return t('recurringTransactionsView.quarterly');
      case 'yearly': return t('recurringTransactionsView.yearly');
      default: return freq;
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'active': return 'text-[var(--pos)] bg-[var(--pos)]/10 border-[var(--pos)]/30/20';
      case 'paused': return 'text-[var(--warn)] bg-[var(--warn)]/10 border-[var(--warn-line)]/20';
      case 'completed': return 'text-[var(--muted)] dark:text-[var(--faint)] bg-[var(--muted)]/10 border-[var(--line)]/20';
      default: return 'text-[var(--muted)] dark:text-[var(--faint)] bg-[var(--muted)]/10 border-[var(--line)]/20';
    }
  };

  return (
    <div className="flex flex-col h-full bg-[var(--bg)]">
      <div className="px-6 pt-6">
        <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={t('recurringTransactionsView.theseSchedules')} />
        {capped && <p role="status" className="text-sm text-[var(--muted)]">{t('recurringTransactionsView.onlyPartScheduleListLoaded')}</p>}
        {requestedId && (!current || direct.status === 'loading') && <p role="status">{t('recurringTransactionsView.loadingLinkedSchedule')}</p>}
        {requestedId && current && direct.status === 'error' && <div role="status">{t('recurringTransactionsView.linkedScheduleCouldNotBe')} <button type="button" onClick={direct.retry}>{t('chartOfAccountsView.tryAgain')}</button></div>}
        {requestedId && current && (direct.status === 'missing' || (!!loaded && !capped && !listed)) && <p role="status">{t('recurringTransactionsView.scheduleWasNotFoundThese')}</p>}
      </div>
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between p-6 border-b border-[var(--line)] bg-[var(--surface)] gap-4">
        <div className="flex items-center gap-4">
          <div className="h-12 w-12 bg-[var(--brass)]/10 text-[var(--brass-text)] rounded-xl flex items-center justify-center">
            <RefreshCw aria-hidden="true" size={24} />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">{t('recurringTransactionsView.recurringTransactions')}</h1>
            <p className="text-[var(--muted)] dark:text-[var(--faint)] text-sm">{t('recurringTransactionsView.automateYourRegularInvoicesBills')}</p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="relative group">
            <Search aria-hidden="true" size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--faint)] group-focus-within:text-[var(--brass-text)] transition-colors" />
            <input aria-label={t('recurringTransactionsView.searchRecurringTemplates')}
              type="text"
              placeholder={t('recurringTransactionsView.searchTemplates')}
              className="input-field pl-10 pr-4 py-2 bg-[var(--bg)] border border-[var(--line)] rounded-lg text-sm w-full md:w-64 focus:ring-2 focus:ring-[var(--focus)] focus:border-[var(--focus)] outline-none transition-all"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          
          <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)] max-w-[220px]">
            <Plus size={12} className="inline" aria-hidden="true" /> {t('recurringTransactionsView.newRecurringInvoiceCreateInvoice')} {t('recurringTransactionsView.newRecurringEntry')}
          </p>
        </div>
      </div>

      {/* Stats Summary */}
      {!loading && !capped && !requestedId && recurring.length === 0 && (
        <div className="p-6">
          <EmptyState
            title={t('recurringTransactionsView.noRecurringInvoicesEntriesYet')}
            description={t('recurringTransactionsView.scheduleRepeatsOneInvoiceEntry')}
            actionLabel={t('recurringTransactionsView.goSalesSetOneUp')}
            onAction={() => openSales('sales')}
          />
        </div>
      )}
      {!capped && recurring.length > 0 && (
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 p-6 bg-[var(--bg)]">
        <div className="bg-[var(--surface)] p-4 rounded-xl border border-[var(--line)]">
          <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)] uppercase font-bold tracking-wider mb-1">{t('recurringTransactionsView.activeRules')}</p>
          <p className="text-2xl font-bold text-[var(--text)]">{recurring.filter(r => r.isActive).length}</p>
        </div>
        <div className="bg-[var(--surface)] p-4 rounded-xl border border-[var(--line)]">
          <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)] uppercase font-bold tracking-wider mb-1">{t('recurringTransactionsView.monthlyVolume')}</p>
          <p className="text-2xl font-bold text-[var(--pos)]">
            {formatCurrency(recurring.filter(r => r.isActive && r.frequency === 'monthly').reduce((acc, curr) => acc + baseAbsoluteTotal({ ...scheduleMoney(curr, bookCurrency), lines: [], totalAmountCents: curr.amountCents || 0 } as unknown as Transaction, bookCurrency), 0), bookCurrency)}
          </p>
        </div>
        <div className="bg-[var(--surface)] p-4 rounded-xl border border-[var(--line)]">
          <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)] uppercase font-bold tracking-wider mb-1">{t('recurringTransactionsView.next7Days')}</p>
          <p className="text-2xl font-bold text-[var(--brass-text)]">
            {recurring.filter(r => r.isActive && r.nextOccurrence && new Date(r.nextOccurrence) <= addDays(new Date(), 7)).length}
          </p>
        </div>
        <div className="bg-[var(--surface)] p-4 rounded-xl border border-[var(--line)]">
          <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)] uppercase font-bold tracking-wider mb-1">{t('recurringTransactionsView.totalAutomated')}</p>
          <p className="text-2xl font-bold text-[var(--muted)] dark:text-[var(--faint)]">{recurring.length}</p>
        </div>
      </div>
      )}

      {/* Content: nothing scheduled is said once, above, with the action that fills it */}
      {(!loading && !capped && !requestedId && recurring.length === 0) ? null : (
      <div className="flex-1 overflow-auto p-6 pt-0">
        <div role="region" aria-label={t('recurringTransactionsView.scrollableRecurringTemplates')} tabIndex={0} className="relative bg-[var(--surface)] border border-[var(--line)] rounded-2xl overflow-x-auto shadow-sm">{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
          <RowTable
caption={t('recurringTransactionsView.recurringTransactions')}
captionClassName={"sr-only"}
tableClassName={"w-full text-left border-collapse"}
headRowClassName={''}
headerRowClassName={"bg-[var(--bg)]/50 text-xs uppercase font-bold text-[var(--muted)] dark:text-[var(--faint)] tracking-widest border-b border-[var(--line)]"}
bodyClassName={"divide-y divide-[var(--line)]"}
rows={filteredRecurring}
rowKey={rule => rule.id}
rowHeaderClassName={'font-normal text-start'}
rowClassName={rule => cn("hover:bg-[var(--muted)]/5 transition-colors group", focusedId === rule.id && "ring-2 ring-inset ring-[var(--brass)]")}
rowProps={rule => ({ "id": recordElementId('recurring', rule.id), "aria-current": focusedId === rule.id ? 'true' : undefined })}
emptyRow={<tr>
                  <td colSpan={8}>
                    {loading ? <LoadingState what={t('recurringTransactionsView.recurringSchedules')} /> : (
                      <div className="px-6 py-12 text-center text-[var(--muted)] dark:text-[var(--faint)]">
                        <RefreshCw aria-hidden="true" size={48} className="mx-auto mb-4 opacity-10" />
                        <p className="text-sm font-medium">{t('recurringTransactionsView.noScheduleMatchesSearch')}</p>
                        <p className="mt-2 text-xs">{t('recurringTransactionsView.tryOtherWordsClearSearch', { count: recurring.length })}</p>
                        {searchTerm.trim() && <ClearSearchButton onClear={() => setSearchTerm('')} />}
                      </div>
                    )}
                  </td>
                </tr>}
columns={[
{ header: reportText('r.col-template-description', 'Template Description'), headClassName: "px-6 py-4", className: "px-6 py-4", cell: rule => (<div className="flex items-center gap-3">
                      <div className="h-8 w-8 rounded-lg bg-[var(--muted)]/10 text-[var(--muted)] dark:text-[var(--faint)] flex items-center justify-center shrink-0">
                        {(rule.type === 'invoice' || rule.invoiceTemplate || rule.template?.tags?.includes('invoice')) ? <FileText aria-hidden="true" size={16} aria-label={t('recurringTransactionsView.invoice')} />
                          : rule.type === 'bill' ? <Receipt aria-hidden="true" size={16} aria-label={t('recurringTransactionsView.bill')} /> : <DollarSign aria-hidden="true" size={16} aria-label={t('clientQueryThread.entry')} />}
                      </div>
                      <div>
                        <InlineEdit value={rule.description} label={t('recurringTransactionsView.nameSchedule', { description: rule.description })} canEdit={canEdit} suggestions={scheduleNames}
                          validate={v => (String(v).trim() ? null : t('recurringTransactionsView.scheduleNeedsName'))}
                          onSave={v => updateEntity('recurring', rule.id, { description: String(v) }, t('recurringTransactionsView.nameSaved'))}
                          className="text-sm font-semibold text-[var(--text)]" />
                        <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)]">{rule.payee || t('recurringTransactionsView.internalTransfer')}</p>
                      </div>
                    </div>) },
{ header: reportText('r.frequency', 'Frequency'), headClassName: "px-6 py-4", className: "px-6 py-4", cell: rule => (<div className="flex items-center gap-2 text-sm text-[var(--text)]">
                      <Clock aria-hidden="true" size={14} className="text-[var(--faint)]" />
                      <InlineEdit kind="select" value={rule.frequency} label={t('recurringTransactionsView.howOftenRuns', { description: rule.description })} canEdit={canEdit}
                        options={FREQUENCIES.map(f => ({ value: f, label: getFrequencyLabel(f) }))} display={getFrequencyLabel(rule.frequency)}
                        onSave={v => updateEntity('recurring', rule.id, { frequency: String(v) as RecurringTransaction['frequency'] }, t('chartOfAccountsView.saved'))} />
                    </div>) },
{ header: reportText('r.col-last-run', 'Last Run'), headClassName: "px-6 py-4", className: "px-6 py-4", cell: rule => (<p className="text-sm text-[var(--text)]">
                      {rule.lastOccurrence ? formatDate(rule.lastOccurrence) : t('recurringTransactionsView.never')}
                    </p>) },
{ header: reportText('r.col-next-occurrence', 'Next Occurrence'), headClassName: "px-6 py-4", className: "px-6 py-4", cell: rule => (<div className="flex items-center gap-2 text-sm font-medium text-[var(--brass-text)]">
                      <Calendar aria-hidden="true" size={14} />
                      {/* the next date also sets the day of the month it keeps to */}
                      <InlineEdit kind="date" value={rule.nextOccurrence} label={t('recurringTransactionsView.nextDate', { description: rule.description })} canEdit={canEdit && statusOf(rule) !== 'completed'}
                        display={statusOf(rule) === 'completed' ? '—' : rule.nextOccurrence ? formatDate(rule.nextOccurrence) : t('recurringTransactionsView.notScheduled')}
                        validate={v => (!v ? t('recurringTransactionsView.enterDate') : rule.lastOccurrence && String(v) <= rule.lastOccurrence ? t('recurringTransactionsView.afterLastRun', { lastOccurrence: rule.lastOccurrence }) : null)}
                        onSave={v => updateEntity('recurring', rule.id, { nextOccurrence: String(v), anchorDay: Number(String(v).slice(8, 10)), ...(rule.endDate ? withEnd({ ...rule, nextOccurrence: String(v) }, rule.endDate) : {}) }, t('recurringTransactionsView.nextDateSaved'))} />
                    </div>) },
{ header: t('recurringTransactionsView.ends'), headClassName: "px-6 py-4", className: "px-6 py-4", cell: rule => {
                      const left = runsLeft(rule);
                      return <div className="text-sm text-[var(--text)]">
                        <InlineEdit kind="date" value={rule.endDate || ''} label={t('recurringTransactionsView.lastDay', { description: rule.description })} canEdit={canEdit}
                          display={rule.endDate ? formatDate(rule.endDate) : t('recurringTransactionsView.never2')}
                          onSave={v => updateEntity('recurring', rule.id, withEnd(rule, String(v || '')), t('chartOfAccountsView.saved'))} />
                        {rule.status !== 'completed' && left !== null && <p className="text-xs text-[var(--muted)]">{t(left === 1 ? 'recurringTransactionsView.oneMore' : 'recurringTransactionsView.moreRuns', { count: left })}</p>}
                      </div>;
                    } },
{ header: reportText('r.amount', 'Amount'), headClassName: "px-6 py-4 text-right", className: "px-6 py-4 text-right", cell: rule => (<p className="text-sm font-bold text-[var(--text)]">
                      {formatCurrency(rule.amountCents || 0, scheduleMoney(rule, bookCurrency).currency)}
                    </p>) },
{ header: reportText('r.status', 'Status'), headClassName: "px-6 py-4", className: "px-6 py-4", cell: rule => (<><span className={cn(
                      "px-2.5 py-1 rounded-full text-xs font-bold uppercase tracking-wider border",
                      getStatusColor(statusOf(rule))
                    )}>
                      {statusOf(rule) === 'completed' ? t('recurringTransactionsView.completed') : rule.isActive ? t('recurringTransactionsView.active') : t('recurringTransactionsView.paused2')}
                    </span>
                    {rule.lastErrorCode && (
                      <p className="mt-1 max-w-[220px] text-xs text-[var(--neg)]" title={rule.lastErrorAt || ''}>
                        <AlertCircle size={11} className="inline mr-1" aria-hidden="true" />{rule.lastErrorCode}
                      </p>
                    )}</>) },
{ header: <span className="sr-only">{t('chartOfAccountsView.actions')}</span>, headClassName: "px-6 py-4 w-20", className: "px-6 py-4", cell: rule => (canEdit && (
                      <div className="flex items-center justify-end gap-2">
                        {statusOf(rule) !== 'completed' && <button type="button" onClick={() => togglePause(rule)}
                          className="p-1.5 text-[var(--faint)] hover:text-[var(--brass-text)] hover:bg-[var(--brass)]/10 rounded-lg transition-all"
                          aria-label={rule.isActive ? t('recurringTransactionsView.pause', { description: rule.description }) : t('recurringTransactionsView.resume', { description: rule.description })} title={rule.isActive ? t('recurringTransactionsView.pause2') : t('recurringTransactionsView.resume2')}>
                          {rule.isActive ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
                        </button>}
                        <button type="button" onClick={() => remove(rule)}
                          className="p-1.5 text-[var(--faint)] hover:text-[var(--neg)] hover:bg-[var(--neg)]/10 rounded-lg transition-all"
                          aria-label={t('recurringTransactionsView.delete', { description: rule.description })} title={t('chartOfAccountsView.delete')}>
                          <Trash2 size={16} aria-hidden="true" />
                        </button>
                      </div>
                    )) }
]}
/>
        </div>
      </div>
      )}
    </div>
  );
}
