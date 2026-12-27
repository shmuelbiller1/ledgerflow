import ReportSchedule from '../reporting/ReportSchedule';
import { commonWords } from '../../locales/areas/common';

import React, { useState } from 'react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { formatCurrency, formatDate } from '../../lib/utils';
import { bankProblem, companyProblem, nachaFile, type BankAccountType, type CompanyBank, type EmployeeBank } from '../../lib/nacha';
import type { Employee, PayRun } from '../../types';
import { saveEmployee } from '../../lib/recordWrites';
import { hrWords } from '../../locales/areas/hr';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

const field = 'px-2 py-1 border border-[var(--line)] rounded text-xs';
const companyKey = (workspaceId: string) => `lf_ach_company:${workspaceId}`;
function readCompany(workspaceId: string, name: string): CompanyBank {
  try {
    const saved = JSON.parse(localStorage.getItem(companyKey(workspaceId)) || 'null');
    if (saved && typeof saved === 'object') return { routing: '', companyId: '', bankName: '', ...saved, companyName: saved.companyName || name };
  } catch { /* nothing kept */ }
  return { routing: '', companyId: '', bankName: '', companyName: name };
}

/** The last 4 digits only: account numbers are not shown in full. */
const masked = (account?: string) => (account ? `••••${account.slice(-4)}` : '');

/**
 * Direct deposit file (U-09) for a posted pay run: each person's net pay with their bank account
 * (add or fix one here; it is kept on the employee), the company's bank details (kept in this
 * browser only), and the NACHA file to upload to the bank. Nothing is posted.
 */
export function DirectDepositDialog({ run, workspace, onClose }: { run: PayRun; workspace: { id: string; name?: string; currency?: string }; onClose: () => void }) {
  const t = useArea(hrWords);
  useLedgerCollections('employees');
  const employees = useLedgerStore(s => (s.employees || []) as Employee[]);
  const setEmployees = useLedgerStore(s => s.setEmployees);
  const [company, setCompany] = useState<CompanyBank>(() => readCompany(workspace.id, workspace.name || ''));
  const [savedCompanyJson, setSavedCompanyJson] = useState(() => JSON.stringify(readCompany(workspace.id, workspace.name || '')));
  const [editing, setEditing] = useState<{ id: string; bank: EmployeeBank } | null>(null);
  const [busy, setBusy] = useState(false);
  const dirty = editing !== null || JSON.stringify(company) !== savedCompanyJson;
  const guardedClose = useGuardedClose(dirty, t('directDepositDialog.directDeposit'), onClose, true);
  const requestClose = () => { if (!busy) guardedClose(); };
  const { dialogProps, titleId } = useDialog(requestClose, true);
  const bankOf = (id: string): EmployeeBank => {
    const e = employees.find(x => x.id === id);
    return { bankRouting: e?.bankRouting, bankAccount: e?.bankAccount, bankAccountType: e?.bankAccountType };
  };
  const lines = (run.employees || []).map(e => ({ employeeId: e.employeeId, name: e.name, netCents: e.netCents, bank: bankOf(e.employeeId) }));
  const ready = lines.filter(l => !bankProblem(l.bank));
  const companyIssue = companyProblem(company);
  const setCo = (change: Partial<CompanyBank>) => setCompany(c => ({ ...c, ...change }));

  const saveBank = async () => {
    if (!editing || busy) return;
    const problem = bankProblem(editing.bank);
    if (problem) { toast.error(problem); return; }
    setBusy(true);
    try {
      const fields = { bankRouting: editing.bank.bankRouting, bankAccount: editing.bank.bankAccount, bankAccountType: editing.bank.bankAccountType };
      await saveEmployee(workspace.id, editing.id, fields);
      const stamped = { ...fields, updatedAt: new Date().toISOString() };
      // the list as it is now: other books may have been opened while this was saved
      setEmployees(useLedgerStore.getState().employees.map(e => (e.id === editing.id ? { ...e, ...stamped } as Employee : e)));
      setEditing(null);
    } catch (err) { toast.error(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };

  const download = () => {
    const file = nachaFile(company, lines, run.date, new Date());
    try { localStorage.setItem(companyKey(workspace.id), JSON.stringify(company)); } catch { /* kept for this visit only */ }
    setSavedCompanyJson(JSON.stringify(company));
    const blob = new Blob([file.text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `direct-deposit_${run.date}.ach`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    toast.success(t(file.entries === 1 ? 'directDepositDialog.1DepositUploadFileYour' : 'directDepositDialog.depositsUploadFileYourBank', { entries: file.entries, amount: formatCurrency(file.totalCents, workspace.currency || openBooksCurrency()) }));
  };

  return (
    <div {...dialogProps} className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
      <div role="region" aria-label={t('directDepositDialog.directDeposit')} tabIndex={0} className="bg-[var(--surface)] rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-5 space-y-4 text-xs text-left font-sans">
        <div className="flex items-start justify-between gap-3">
          <h2 id={titleId} className="text-base font-bold text-[var(--text)]">{t('directDepositDialog.directDepositFilePayRun', { date: formatDate(run.date) })}</h2>
          <button type="button" onClick={requestClose} disabled={busy} aria-busy={busy} className="btn-quiet text-xs font-semibold link-affordance">{busy ? t('payroll.saving') : t('deductionsCell.close')}</button>
        </div>
        <p className="text-[var(--text)]">{t('directDepositDialog.nachaAchFileEachPersons')}</p>
        <fieldset className="space-y-2">
          <legend className="font-semibold text-[var(--text)]">{t('directDepositDialog.yourBankKeptBrowserOnly')}</legend>
          <div className="flex flex-wrap gap-2">
            <label className="flex flex-col gap-1">{t('directDepositDialog.companyName')}<input value={company.companyName} onChange={e => setCo({ companyName: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} /></label>
            <label className="flex flex-col gap-1">{t('directDepositDialog.companyIdFromYourBank')}<input value={company.companyId} maxLength={10} onChange={e => setCo({ companyId: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} /></label>
            <label className="flex flex-col gap-1">{t('directDepositDialog.yourBanksRoutingNumber')}<input inputMode="numeric" value={company.routing} maxLength={9} onChange={e => setCo({ routing: e.target.value.replace(/\D/g, '') })} className={['input-field', field].filter(Boolean).join(' ')} /></label>
            <label className="flex flex-col gap-1">{t('directDepositDialog.yourBanksName')}<input value={company.bankName || ''} onChange={e => setCo({ bankName: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} /></label>
          </div>
          {companyIssue && <p role="status" className="text-[var(--warn)] dark:text-[var(--warn)]">{companyIssue}</p>}
        </fieldset>
        <ReportSchedule
          caption={
            <>
              {t('directDepositDialog.depositsReady', { count: ready.length, count2: lines.length })}
            </>
          }
          captionClassName="text-left font-semibold text-[var(--text)] pb-1"
          tableClassName="w-full"
          headRowClassName="border-b text-[var(--muted)]"
          bodyClassName=""
          rowClassName="border-b border-[var(--line)]"
          rows={lines}
          rowKey={(l) => l.employeeId}
          renderDetail={(l) =>
            editing?.id === l.employeeId ? (
              <div className="py-2 bg-[var(--panel)]">
                <div className="flex flex-wrap items-end gap-2 px-2">
                  <label className="flex flex-col gap-1">
                    {t('directDepositDialog.routingNumber')}
                    <input
                      inputMode="numeric"
                      maxLength={9}
                      value={editing.bank.bankRouting || ''}
                      onChange={(e) => setEditing({ ...editing, bank: { ...editing.bank, bankRouting: e.target.value.replace(/\D/g, '') } })}
                      className={['input-field', field].filter(Boolean).join(' ')}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    {t('directDepositDialog.accountNumber')}
                    <input
                      inputMode="numeric"
                      maxLength={17}
                      value={editing.bank.bankAccount || ''}
                      onChange={(e) => setEditing({ ...editing, bank: { ...editing.bank, bankAccount: e.target.value.replace(/\D/g, '') } })}
                      className={['input-field', field].filter(Boolean).join(' ')}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    {t('directDepositDialog.type')}
                    <select
                      value={editing.bank.bankAccountType || 'checking'}
                      onChange={(e) => setEditing({ ...editing, bank: { ...editing.bank, bankAccountType: e.target.value as BankAccountType } })}
                      className={['input-field', field].filter(Boolean).join(' ')}
                    >
                      <option value="checking">{t('directDepositDialog.checking')}</option>
                      <option value="savings">{t('directDepositDialog.savings')}</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    aria-busy={busy}
                    onClick={() => void saveBank()}
                    className="btn-tonal px-2.5 text-xs font-semibold disabled:opacity-50"
                  >
                    {busy ? t('payroll.saving') : t('directDepositDialog.saveAccount')}
                  </button>
                  <button type="button" onClick={() => setEditing(null)} disabled={busy} aria-busy={busy} className="btn-quiet text-xs font-semibold link-affordance">
                    {t('directDepositDialog.cancel')}
                  {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
                </div>
              </div>
            ) : null
          }
          columns={[
            { header: t('directDepositDialog.person'), headClassName: 'text-left py-1', className: 'text-left font-normal py-1', cell: (l) => <bdi>{l.name}</bdi> },
            {
              header: t('directDepositDialog.account'),
              headClassName: 'text-left py-1', className: 'py-1',
              cell: (l) =>
                bankProblem(l.bank) ? (
                  <span className="text-[var(--warn)] dark:text-[var(--warn)]">{t('directDepositDialog.noBankAccountYet')}</span>
                ) : (
                  t('directDepositDialog.at', { bankAccountType: String(l.bank.bankAccountType), masked: masked(l.bank.bankAccount), bankRouting: String(l.bank.bankRouting) })
                ),
            },
            {
              header: t('directDepositDialog.netPay'),
              headClassName: 'text-right py-1', className: 'py-1 text-right font-mono',
              cell: (l) => formatCurrency(l.netCents, workspace.currency || openBooksCurrency()),
            },
            {
              header: <span className="sr-only">{t('directDepositDialog.change')}</span>,
              headClassName: '', className: 'py-1 text-right',
              cell: (l) => (
                <button
                  type="button"
                  onClick={() => setEditing({ id: l.employeeId, bank: { bankAccountType: 'checking', ...l.bank } })}
                  className="btn-quiet min-h-0 min-w-0 px-0 py-0 text-xs font-semibold text-[var(--text)] underline"
                >
                  {bankProblem(l.bank) ? t('deductionsCell.add') : t('directDepositDialog.change')}
                  <span className="sr-only"> {t('directDepositDialog.bankAccount', { name: l.name })}</span>
                </button>
              ),
            },
          ]}
        />
        {ready.length < lines.length && <p className="text-[var(--warn)] dark:text-[var(--warn)]">{t('directDepositDialog.peopleWithoutBankAccountLeft')}</p>}
        <button type="button" disabled={Boolean(companyIssue) || ready.length === 0} onClick={download} className="btn-primary px-3 text-xs font-semibold disabled:opacity-50">{t('directDepositDialog.downloadFile')}</button>
      </div>
    </div>
  );
}
