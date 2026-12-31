import { lineAmount } from '../../lib/txFilters';
import { runNamedCommand } from '../../lib/commandByName';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { runCommand } from '../../lib/runCommand';
import { Transaction } from '../../types';
import { toast } from 'sonner';
import { formatDate, formatCurrency } from '../../lib/utils';
import { describeError } from '../../lib/errorRemedies';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { safeConfirm, getLocalDateISO } from '../../lib/utils';
import { retentionFor } from '../../lib/retentionPolicy';
import { saveChartAccount } from '../../lib/recordWrites';
import { handleFirestoreError, OperationType } from '../../lib/firebaseUtils';
import type { ActionContext } from './shared';
import { errorMessage } from './shared';
import { csvMoneyForBook, downloadCsv } from '../../lib/csvExport';
import { lineLabel } from '../../lib/canonicalLineDimensions';
import { actionsWords } from '../../locales/areas/actions';
import { serverAnswer } from '../../locales/serverAnswer';

/** Workspace and period work: reset, year and month close, export, delete an account, recurring entries. (F-05, moved from useTransactionActions.) */
const yearCloseOperationIds = new Map<string, string>();

function yearCloseOperationId(fingerprint: string): string {
  let id = yearCloseOperationIds.get(fingerprint);
  if (!id) {
    id = globalThis.crypto.randomUUID();
    yearCloseOperationIds.set(fingerprint, id);
  }
  return id;
}

function clearYearCloseOperationId(fingerprint: string, id: string): void {
  if (yearCloseOperationIds.get(fingerprint) === id) yearCloseOperationIds.delete(fingerprint);
}

export function createWorkspaceActions(ctx: ActionContext) {
  const { user, currentWorkspaceId, setIsSyncing } = ctx;

  const handleResetWorkspace = async () => {
    if (!user || !currentWorkspaceId) return;
    const workspace = useAuthStore.getState().getCurrentWorkspace();
    const name = workspace?.name || actionsWords.t('workspaceActions.workspace');
    const graceDays = retentionFor(workspace).deletionGraceDays;
    if (!safeConfirm(actionsWords.t('workspaceActions.deleteEverythingEntriesInvoicesBills', { name, graceDays }))) return;
    try {
      const body = await runCommand<{ scheduledPurgeAt?: string }>({
        path: `/api/v1/workspaces/${encodeURIComponent(currentWorkspaceId)}`,
        method: 'DELETE',
      });
      const when = body.scheduledPurgeAt ? formatDate(String(body.scheduledPurgeAt).slice(0, 10)) : actionsWords.t('workspaceActions.days', { graceDays });
      toast.success(actionsWords.t('workspaceActions.willBeDeleted', { name, when }), { description: actionsWords.t('workspaceActions.untilThenOwnerCanKeep') });
      useAuthStore.getState().setWorkspaces(useAuthStore.getState().workspaces.map(w => w.id === currentWorkspaceId ? { ...w, status: 'pending_deletion', scheduledPurgeAt: body.scheduledPurgeAt } as typeof w : w));
    } catch (error) {
      const described = describeError(error, 'delete', uiLanguageNow());
      toast.error(described.title, { description: described.remedy });
    }
  };

  const handleCloseYear = async (closingDate: string, lockPeriod: boolean = true) => {
    if (!user || !currentWorkspaceId) return;
    const fingerprint = JSON.stringify([user.uid, currentWorkspaceId, closingDate, lockPeriod]);
    const operationId = yearCloseOperationId(fingerprint);
    const loader = toast.loading(actionsWords.t('workspaceActions.initiatingFiscalYearCloseProtocol'));
    try {
      setIsSyncing(true);
      const response = await runCommand<{
        status: string;
        data: { yearStart: string; closingDate: string; lockPeriod: boolean; year: { netIncome: number }; closingVersion: number | null };
      }>({
        path: '/api/v1/commands/period.yearclose',
        method: 'POST',
        body: { workspaceId: currentWorkspaceId, input: { closingDate, lockPeriod } },
        headers: { 'Idempotency-Key': operationId },
      });
      const data = response.data;
      clearYearCloseOperationId(fingerprint, operationId);
      if (lockPeriod) useLedgerStore.getState().setLockDate(closingDate);
      const closeCurrency = useAuthStore.getState().getCurrentWorkspace()?.currency;
      const net = formatCurrency(Math.abs(data.year.netIncome), closeCurrency);
      toast.success(data.year.netIncome >= 0 ? lockPeriod ? actionsWords.t('workspaceActions.yearClosedNetProfitNow', { yearStart: data.yearStart, net }) : actionsWords.t('workspaceActions.yearClosedNetProfit', { yearStart: data.yearStart, net }) : lockPeriod ? actionsWords.t('workspaceActions.yearClosedNetLossNow', { yearStart: data.yearStart, net }) : actionsWords.t('workspaceActions.yearClosedNetLoss', { yearStart: data.yearStart, net }), { id: loader });
      return data;
    } catch (error) {
      console.error('Close Year Error:', error);
      toast.error(errorMessage(error) || actionsWords.t('workspaceActions.yearEndCloseFailed'), { id: loader });
      throw error;
    } finally {
      setIsSyncing(false);
    }
  };

  const handleExport = (transactions: Transaction[]) => {
    const headers = ['Date', 'Transaction ID', 'Description', 'Account ID', 'Account Name', 'Debit', 'Credit', 'Status', 'Project', 'Department'];
    const money = csvMoneyForBook(useAuthStore.getState().getCurrentWorkspace()?.currency);

    const rows: string[][] = [];
    transactions.forEach(t => {
      t.lines.forEach(l => {
        const amt = lineAmount(l, t, useAuthStore.getState().getCurrentWorkspace()?.currency);
        const debit = amt > 0 ? money(amt) : money(0);
        const credit = amt < 0 ? money(Math.abs(amt)) : money(0);
        rows.push([t.date, t.id, t.description, l.accountId, l.accountName || '', debit, credit, t.status, t.project || '', lineLabel(l, 'department') || '']);
      });
    });

    downloadCsv(`general_ledger_export_${getLocalDateISO()}.csv`, headers, rows);
    toast.success(actionsWords.t('workspaceActions.generalLedgerExportCompletedSuccessfully'));
  };

  const handleDeleteAccount = async (id: string, force = false) => {
    if (!user || !currentWorkspaceId) return;
    
    // Check if account has transactions
    const txs = useLedgerStore.getState().transactions;
    const jes = useLedgerStore.getState().journalEntries;
    const linkedTxs = txs.filter(t => t.lines?.some(l => l.accountId === id));
    const linkedJes = jes.filter(j => j.lines?.some(l => l.accountId === id));
    const hasTransactions = linkedTxs.length > 0 || linkedJes.length > 0;

    setIsSyncing(true);
    try {
      if (hasTransactions) {
        if (!force) {
          const confirmed = safeConfirm(actionsWords.t('workspaceActions.accountHasHistoricalRecordsDeactivating', { count: linkedTxs.length + linkedJes.length }));
          if (!confirmed) {
            setIsSyncing(false);
            return;
          }
        }

        // Safely archive account to preserve accounting integrity and prevent security rule violations.
        // `chartaccount.update` takes ONE `archived` flag and derives `isActive`/`isArchived` from it, so the two
        // can never disagree, and it writes the audit line the tab used to try to write itself.
        await saveChartAccount(currentWorkspaceId, { id, archived: true });
        toast.success(actionsWords.t('workspaceActions.accountDeactivatedArchivedTransactionHistory'));
      } else {
        if (!force) {
          const confirm = safeConfirm(actionsWords.t('workspaceActions.youSureYouWantDelete'));
          if (!confirm) {
            setIsSyncing(false);
            return;
          }
        }

        // `chartaccount.delete` refuses an account that anything names (a line, a budget, a rule) and writes the
        // audit line itself, so "empty account removed" cannot be said about an account that was not empty
        await runNamedCommand('chartaccount.delete', { id }, { workspaceId: currentWorkspaceId });

        toast.success(actionsWords.t('workspaceActions.accountNodeDecommissioned'));
      }
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `chartAccounts/${id}`);
      toast.error(actionsWords.t('workspaceActions.decommissioningSequenceFailed'), { description: errorMessage(e) });
    } finally {
      setIsSyncing(false);
    }
  };

  const handleCloseMonth = async (dateStr: string | null) => {
    if (!user || !currentWorkspaceId) return;
    
    const loader = toast.loading(actionsWords.t('workspaceActions.applyingFiscalPeriodLock'));
    try {
      setIsSyncing(true);
      // Extract YYYY-MM from YYYY-MM-DD
      const month = dateStr ? dateStr.substring(0, 7) : '';
      
      if (!month) {
        throw new Error(actionsWords.t('workspaceActions.invalidMonthFormatPeriodLock'));
      }

      const data = await runCommand<{ closingDate: string; message?: string }>({
        path: '/api/v1/transactions/close-month',
        method: 'POST',
        body: { workspaceId: currentWorkspaceId, month },
      });

      useLedgerStore.getState().setLockDate(data.closingDate);
      toast.success(serverAnswer(data.message) || actionsWords.t('workspaceActions.monthClosedSuccessfully'), { id: loader });
    } catch (error) {
      toast.error(errorMessage(error) || actionsWords.t('workspaceActions.monthEndCloseFailed'), { id: loader });
    } finally {
      setIsSyncing(false);
    }
  };

  const handleProcessDueRecurring = async () => {
    if (!user || !currentWorkspaceId) return { count: 0 };
    const loader = toast.loading(actionsWords.t('workspaceActions.triggeringServerRecurringTransactionProcessing'));
    try {
      const data = await runCommand<{ data?: { processedCount?: number } }>({
        path: '/api/v1/system/recurring/process',
        method: 'POST',
      });

      const processedCount = data.data?.processedCount ?? 0;
      if (processedCount === 0) {
        toast.info(actionsWords.t('workspaceActions.noRecurringTransactionsDueTime'), { id: loader });
      } else {
        toast.success(actionsWords.t('workspaceActions.successfullyPostedRecurringTransactionS', { processedCount }), { id: loader });
      }
      return { count: processedCount };
    } catch (err) {
      console.error('Failed to process recurring transactions:', err);
      toast.error(errorMessage(err) || actionsWords.t('workspaceActions.failedProcessRecurringTransactions'), { id: loader });
      return { count: 0 };
    }
  };

  return { handleResetWorkspace, handleCloseYear, handleExport, handleDeleteAccount, handleCloseMonth, handleProcessDueRecurring };
}

export type WorkspaceActions = ReturnType<typeof createWorkspaceActions>;
