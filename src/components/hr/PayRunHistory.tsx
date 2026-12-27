import { listsWords } from '../../locales/both/lists';
import { commonWords } from '../../locales/areas/common';

import type { ColumnDef } from '@tanstack/react-table';
/**
 * The pay runs on Payroll (U-02): each run's date, people, cost and status (posted, undone, waiting
 * for approval, sent back with the owner's note, withdrawn), with payslips (U-01) and Undo for a
 * posted run, and the direct deposit file (U-09). Split out of PayrollView.
 */
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { runCommand, commandErrorMessage } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import React, { useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { getIdToken } from '../../firebase';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { formatCurrency, formatDate } from '../../lib/utils';
import type { PayRun } from '../../types';
import { DirectDepositDialog } from './DirectDepositDialog';
import { LocalTaxNotCalculatedNote } from '../../areas/payroll/ui/LocalTaxNotCalculatedNote';
import { hrWords } from '../../locales/areas/hr';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { stateWord } from '../../lib/stateWord';

const RUN_STATUS: Partial<Record<PayRun['status'], string>> = {
  get processed() { return hrWords.t('payRunHistory.postedLedger'); }, get undone() { return hrWords.t('payRunHistory.undone'); }, get awaiting_approval() { return hrWords.t('payRunHistory.waitingApproval'); }, get rejected() { return hrWords.t('payRunHistory.sentBack'); }, get withdrawn() { return hrWords.t('payRunHistory.withdrawn'); },
};

export function PayRunHistory({ payRuns, canRunPayroll, onDone, onError }: {
  payRuns: PayRun[];
  canRunPayroll: boolean;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}) {
  const t = useArea(hrWords);
  const bookCurrency = useBookCurrency();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const setPayRuns = useLedgerStore(s => s.setPayRuns);
  const [undoingRun, setUndoingRun] = useState('');
  const [payslipBusy, setPayslipBusy] = useState('');
  // U-01: the run whose payslips are listed
  const listText = useArea(listsWords);
  const [slipsOf, setSlipsOf] = useState('');
  // U-09: the run whose direct deposit file is being made
  const [depositOf, setDepositOf] = useState<PayRun | null>(null);
  const downloadPayslip = async (run: PayRun, employeeId: string, name: string) => {
    if (!workspace?.id || payslipBusy === `${run.id}:${employeeId}`) return;
    setPayslipBusy(`${run.id}:${employeeId}`);
    try {
      const res = await fetch(`/api/v1/workspaces/${encodeURIComponent(workspace.id)}/pay-runs/${encodeURIComponent(run.id)}/payslips/${encodeURIComponent(employeeId)}`, {
        headers: { Authorization: `Bearer ${await getIdToken()}` },
      });
      // the payslip is a PDF, not JSON: runCommand parses JSON, so this one stays a plain fetch
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { message?: string }).message || t('payRunHistory.payslipCouldNotBeMade'));
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `payslip_${run.date}_${name.replace(/[^\w.-]+/g, '_')}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (err) {
      onError(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      setPayslipBusy('');
    }
  };

  const undoRun = async (run: PayRun) => {
    if (undoingRun === run.id || !workspace?.id || !window.confirm(t('payRunHistory.undoPayRunItsLedger', { date: formatDate(run.date) }))) return;
    setUndoingRun(run.id);
    try {
      await runCommand({ path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/pay-runs/${encodeURIComponent(run.id)}`, method: 'DELETE' });
      setPayRuns(payRuns.map(r => (r.id === run.id ? { ...r, status: 'undone' } : r)));
      onDone(t('payRunHistory.payRunUndoneItsEntry', { date: formatDate(run.date) }));
    } catch (err) {
      onError(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      setUndoingRun('');
    }
  };

  return (
    <div className="bg-[var(--surface)] border border-[var(--line)] rounded-lg relative overflow-hidden shadow-xs">
      <TanStackDataGrid
        data={payRuns}
        getRowId={(run) => run.id}
        caption={listText('list.payRuns')}
        columnScope="pay-run-history"
        columnLabel={listText('list.payRuns')}
        rowHeaderColumn="date"
        hidePaginationOnSinglePage

        renderDetail={(run) => {
          // review on #1070: the local-tax note shows on every run that left a local tax out, for anyone who can
          // see the run (not only behind the payslip list, which needs payroll access)
          const localTaxMissing = (run.employees || []).some(e => (e.localTaxNotCalculated || []).length > 0);
          const showSlips = slipsOf === run.id;
          if (!localTaxMissing && !showSlips) return null;
          return (
            <div className="px-4 pb-3 bg-[var(--panel)]">
              <LocalTaxNotCalculatedNote people={(run.employees || []).map(e => ({ id: e.employeeId, name: e.name, notCalculated: e.localTaxNotCalculated }))} />
              {showSlips && <ul className="flex flex-wrap gap-2 pt-2">
                {(run.employees || []).map((e) => (
                  <li key={e.employeeId}>
                    <button
                      type="button"
                      onClick={() => void downloadPayslip(run, e.employeeId, e.name)}
                      disabled={payslipBusy === `${run.id}:${e.employeeId}`}
                      aria-busy={payslipBusy === `${run.id}:${e.employeeId}`}
                      className="min-h-11 btn-tonal px-2.5 text-xs font-semibold"
                    >
                      {payslipBusy === `${run.id}:${e.employeeId}` ? t('payroll.makingPayslip') : t('payRunHistory.payslipPdf', { name: e.name })}
                    {payslipBusy === `${run.id}:${e.employeeId}` && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
                  </li>
                ))}
              </ul>}
            </div>
          );
        }}
        columns={[
          {
            id: 'date', header: listText('list.payRunDate'), accessorFn: (run) => run.date,
            cell: ({ row: { original: run } }) => <div className="font-medium text-[var(--text)] font-mono">{formatDate(run.date)}</div>,
          },
          {
            id: 'employees', header: listText('list.employees'), accessorFn: (run) => run.employeeCount,
            cell: ({ row: { original: run } }) => (
              <div className="text-center text-[var(--muted)]">
                <>{t(run.employeeCount === 1 ? 'payRunHistory.teamMember' : 'payRunHistory.teamMembers', { employeeCount: run.employeeCount })}</>
              </div>
            ),
          },
          {
            id: 'total', header: listText('list.totalEmployerCost'), accessorFn: (run) => run.totalAmountCents,
            cell: ({ row: { original: run } }) => <div className="text-right font-mono font-bold text-[var(--text)]">{formatCurrency(run.totalAmountCents, bookCurrency)}</div>,
          },
          {
            id: 'status', header: listText('list.status'), accessorFn: (run) => run.status,
            cell: ({ row: { original: run } }) => (
              <div className="text-center">
                <>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 border rounded-full text-xs font-semibold ${run.status === 'processed' ? 'bg-[var(--pos)]/10 text-[var(--pos)] border-[var(--pos)]/30' : run.status === 'awaiting_approval' ? 'bg-[var(--warn-soft)] text-[var(--warn)] border-[var(--warn-line)]' : 'bg-[var(--panel)] text-[var(--text)] border-[var(--line)]'}`}
                  >
                    {run.status === 'processed' && <CheckCircle2 aria-hidden="true" className="w-3 h-3 text-[var(--pos)]" />}
                    {RUN_STATUS[run.status] || stateWord(run.status)}
                  </span>
                  {run.status === 'rejected' && run.rejectionNote && <p className="mt-1 text-xs text-[var(--muted)]">{run.rejectionNote}</p>}
                </>
              </div>
            ),
          },
          ...(canRunPayroll
            ? [
                {
                  id: 'actions',
                  header: listText('list.actions'),
                  cell: ({ row: { original: run } }) => (
                    <div className="text-right">
                      <>
                        {run.status === 'processed' && (run.employees || []).length > 0 && (
                          <button
                            type="button"
                            aria-expanded={slipsOf === run.id}
                            onClick={() => setSlipsOf(slipsOf === run.id ? '' : run.id)}
                            className="btn-quiet mr-3 inline-flex min-h-11 items-center px-1 text-xs font-semibold text-[var(--text)] link-affordance"
                          >
                            {t('payRunHistory.payslips')}<span className="sr-only"> {t('payRunHistory.payRun', { date: formatDate(run.date) })}</span>
                          </button>
                        )}
                        {run.status === 'processed' && (run.employees || []).length > 0 && (
                          <button type="button" onClick={() => setDepositOf(run)} className="btn-quiet mr-3 inline-flex min-h-11 items-center px-1 text-xs font-semibold text-[var(--text)] link-affordance">
                            {t('payRunHistory.directDepositFile')}<span className="sr-only"> {t('payRunHistory.payRun', { date: formatDate(run.date) })}</span>
                          </button>
                        )}
                        {run.status === 'processed' && run.transactionId && (
                          <button
                            type="button"
                            disabled={undoingRun === run.id}
                            aria-busy={undoingRun === run.id}
                            onClick={() => void undoRun(run)}
                            className="btn-quiet inline-flex min-h-11 items-center px-1 text-xs font-semibold link-affordance disabled:opacity-50"
                          >
                            {undoingRun === run.id ? t('payroll.undoing') : t('payRunHistory.undo')}<span className="sr-only"> {t('payRunApprovals.payRun', { date: formatDate(run.date) })}</span>
                          {undoingRun === run.id && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
                        )}
                      </>
                    </div>
                  ),
                },
              ] satisfies ColumnDef<PayRun>[]
            : []),
        ]}
      />
      {depositOf && workspace && <DirectDepositDialog run={depositOf} workspace={workspace} onClose={() => setDepositOf(null)} />}
    </div>
  );
}
