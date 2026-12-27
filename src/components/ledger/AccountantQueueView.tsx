/**
 * A-155: Accountant queue screen — one unified triage inbox for entry questions, held approvals
 * (invoices, purchase orders, submitted expense claims), draft/pending manual journal adjustments,
 * and active period-lock exceptions, linking directly to the owning screen & record.
 */
import React, { useMemo } from 'react';
import { ArrowRight, ClipboardCheck } from 'lucide-react';
import { useKeptState } from '../../hooks/useKeptState';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useUIStore } from '../../stores/useUIStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useCollection } from '../../hooks/useCollection';
import { useClientQueries } from '../../services/clientQueryActions';
import type { PurchaseOrder } from '../../types';
import type { ClientQuery } from '../../lib/clientQueries';
import {
  buildAccountantQueue,
  type AccountantQueueItem,
  type AccountantQueueKind,
} from '../../lib/accountantQueue';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import type { ColumnDef } from '@tanstack/react-table';
import { useReportText } from '../reporting/useReportText';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { formatDate } from '../../lib/utils';

const KIND_LABELS: Record<'all' | AccountantQueueKind, string> = {
  get all() { return ledgerWords.t('accountantQueueView.allItems'); },
  get question() { return ledgerWords.t('accountantQueueView.entryQuestions'); },
  get approval() { return ledgerWords.t('accountantQueueView.approvals'); },
  get adjustment() { return ledgerWords.t('accountantQueueView.adjustmentsDrafts'); },
  get 'locked-period'() { return ledgerWords.t('accountantQueueView.lockedPeriodItems'); },
};

export default function AccountantQueueView({
  purchaseOrders: purchaseOrdersProp,
  queries: queriesProp,
}: {
  purchaseOrders?: PurchaseOrder[];
  queries?: ClientQuery[];
} = {}) {
  const t = useArea(ledgerWords);
  const reportText = useReportText();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const transactions = useLedgerStore(s => s.transactions);
  const setActiveTab = useUIStore(s => s.setActiveTab);
  const openRecord = useUIStore(s => s.openRecord);
  const { loading } = useLedgerCollections('invoices', 'bills', 'transactions');
  const { data: loadedOrders } = useCollection<PurchaseOrder>('purchaseOrders', {
    orderByField: 'createdAt',
    orderDirection: 'desc',
    limit: 500,
  });
  const { queries: loadedQueries } = useClientQueries(workspaceId);

  const purchaseOrders = purchaseOrdersProp ?? loadedOrders;
  const queries = queriesProp ?? loadedQueries;

  const [filterKind, setFilterKind] = useKeptState<'all' | AccountantQueueKind>('accountantQueue.kind', 'all');

  const queue = useMemo(
    () => buildAccountantQueue({
      queries: queries || [],
      invoices: invoices || [],
      purchaseOrders: purchaseOrders || [],
      bills: bills || [],
      transactions: transactions || [],
      workspace,
    }),
    [queries, invoices, purchaseOrders, bills, transactions, workspace],
  );

  /**
   * One row per thing waiting for an accountant: what kind it is, what it is about, the date, the
   * amount when there is one, and the way in. The item names the row; Review still opens it.
   */
  const columns: ColumnDef<AccountantQueueItem, unknown>[] = [
    { id: 'kind', accessorFn: row => KIND_LABELS[row.kind], header: reportText('r.category', 'Category'), cell: info => (
      <span className="inline-block px-2 py-0.5 text-xs font-semibold rounded bg-[var(--elevated)] text-[var(--text)]">{String(info.getValue())}</span>
    ) },
    { id: 'item', accessorFn: row => `${row.title} ${row.subtitle}`, header: reportText('r.item', 'Item'), cell: info => {
      const row = info.row.original as AccountantQueueItem;
      return (
        <span className="block">
          <span className="block font-semibold"><bdi>{row.title}</bdi></span>
          <span className="block text-xs text-[var(--muted)]"><bdi>{row.subtitle}</bdi></span>
        </span>
      );
    } },
    { id: 'date', accessorFn: row => row.date || '', header: reportText('r.rov.col.date', 'Date'), cell: info => <span className="tabular-nums text-[var(--muted)]">{formatDate(info.row.original.date) || '—'}</span> },
    { id: 'amount', accessorFn: row => row.amountFormatted || '', header: reportText('r.amount', 'Amount'), cell: info => <span className="tabular-nums font-semibold">{String(info.getValue()) || '—'}</span> },
    { id: 'open', header: reportText('r.open', 'Open'), cell: info => (
      <button
        type="button"
        onClick={() => handleOpen(info.row.original as AccountantQueueItem)}
        className="min-h-10 px-3 py-1.5 text-xs font-semibold rounded-lg bg-[var(--brass-soft)] text-[var(--brass-text)] hover:bg-[var(--brass-soft)] dark:text-[var(--brass-text)] inline-flex items-center gap-1"
      >
        {t('accountantQueueView.review')} <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
    ) },
  ];

  const visible = useMemo(
    () => (filterKind === 'all' ? queue : queue.filter(i => i.kind === filterKind)),
    [queue, filterKind],
  );

  const handleOpen = (item: AccountantQueueItem) => {
    setActiveTab(item.targetTab);
    if (item.recordRef) {
      openRecord(item.recordRef);
    }
  };

  if (loading) {
    // a named placeholder: the queue below can say "queue clear", so it must say "still loading" first
    return <LoadingState what={t('accountantQueueView.accountantQueue')} rows={5} />;
  }

  return (
    <div className="space-y-6 p-4 sm:p-6 max-w-6xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold text-[var(--text)] tracking-tight flex items-center gap-2">
          <ClipboardCheck className="w-6 h-6 text-[var(--brass-text)]" aria-hidden="true" />
          {t('accountantQueueView.accountantQueue2')}
        </h1>
        <p className="text-sm text-[var(--muted)] mt-1">
          {t('accountantQueueView.questionsEntriesHeldApprovalsAcross')}
        </p>
      </div>

      <div role="tablist" aria-label={t('accountantQueueView.filterAccountantQueue')} className="flex flex-wrap gap-2">
        {(Object.keys(KIND_LABELS) as Array<'all' | AccountantQueueKind>).map(k => {
          const count = k === 'all' ? queue.length : queue.filter(i => i.kind === k).length;
          const active = filterKind === k;
          return (
            <button
              key={k}
              role="tab"
              type="button"
              aria-selected={active}
              onClick={() => setFilterKind(k)}
              className={`option-state min-h-11 px-4 py-2 text-sm font-semibold rounded-lg border transition-colors ${
                active ? '' : 'bg-[var(--surface)] text-[var(--muted)] border-[var(--line)] hover:bg-[var(--elevated)]'
              }`}
            >
              {KIND_LABELS[k]} ({count})
            </button>
          );
        })}
      </div>

      <TanStackDataGrid
        caption={t('accountantQueueView.accountantTriageQueue')}
        data={visible}
        columns={columns}
        rowHeaderColumn="item"
        pageSize={25}
        searchPlaceholder={t('accountantQueueView.searchQuestionsItemsDates')}
        searchLabel={t('accountantQueueView.searchTriageQueue')}
        columnScope="accountant-queue"
        columnLabel={t('accountantQueueView.triageQueueColumns')}
        columnNames={[t('accountantQueueView.category'), t('accountantQueueView.item'), t('accountantQueueView.date'), t('accountantQueueView.amount'), t('accountantQueueView.open')]}
        exportConfig={{
          filename: 'accountant-triage-queue.csv',
          label: t('accountantQueueView.exportCsv'),
          headers: ['Category', 'Item', 'Detail', 'Date', 'Amount'],
          mapRow: row => [KIND_LABELS[row.kind], row.title, row.subtitle, row.date || '', row.amountFormatted || ''],
        }}
        emptyState={<EmptyState title={t('accountantQueueView.queueClear')} description={t('accountantQueueView.noOpenQuestionsHeldApprovals')} />}
        filteredEmptyState={<EmptyState title={t('accountantQueueView.nothingQueueMatchesYourSearch')} description={t('accountantQueueView.tryAnotherWordClearSearch')} />}
      />
    </div>
  );
}
