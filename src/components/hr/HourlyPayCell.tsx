import React, { useRef, useState } from 'react';
import { commonWords } from '../../locales/areas/common';

import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { formatCurrency, readAmountCents } from '../../lib/utils';
import { currencyDigits } from '../../lib/currencyMinorUnits';
import { hourlyProblem, isHourly } from '../../areas/payroll/domain/hourlyPay';
import { useHandOvers } from '../collaboration/useHandOvers';
import type { Employee } from '../../types';
import { saveEmployee } from '../../lib/recordWrites';
import { hrWords } from '../../locales/areas/hr';
import { useArea } from '../../locales/useArea';
import { andList } from '../../locales/andList';
import { useBookCurrency } from '../../hooks/useBookCurrency';

/**
 * How an employee is paid (U-11): a yearly salary, or by the hour from their approved time on Time.
 * For hourly pay: the rate and whose time it is (the person in this workspace who logs it).
 */
export function HourlyPayCell({ employee, canWrite }: { employee: Employee; canWrite: boolean }) {
  const t = useArea(hrWords);
  const [open, setOpen] = useState(false);
  useLedgerCollections('employees');
  const employees = useLedgerStore(s => s.employees);
  const setEmployees = useLedgerStore(s => s.setEmployees);
  const { people } = useHandOvers();
  const initialHourly = isHourly(employee);
  // review #1062: the rate is in the books' currency and its minor units (whole yen, three-decimal dinars)
  const currency = useBookCurrency();
  const initialRate = employee.hourlyRateCents ? String(employee.hourlyRateCents / 10 ** currencyDigits(currency)) : '';
  const initialTimeUid = employee.timeUid || '';
  const [hourly, setHourly] = useState(initialHourly);
  const [rate, setRate] = useState(initialRate);
  const [timeUid, setTimeUid] = useState(initialTimeUid);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const payDirty = hourly !== initialHourly || (hourly && (rate !== initialRate || timeUid !== initialTimeUid));
  const guardedClose = useGuardedClose(payDirty, t('hourlyPayCell.paySetting'), () => setOpen(false), open);
  const closeDialog = () => { if (!busy) guardedClose(); };
  const { dialogProps, titleId } = useDialog(closeDialog, open);
  const savePending = useRef(false);
  if (employee.workerType === 'contractor') return null;
  const draft = { payType: hourly ? 'hourly' as const : 'salary' as const, hourlyRateCents: readAmountCents(rate.replace(',', '.'), { currency }) ?? Number.NaN, timeUid };
  const problem = hourlyProblem(draft);
  // U-12: one person's time pays one employee — a run with two of them refuses
  const alsoPaid = hourly && timeUid ? employees.filter(e => e.id !== employee.id && isHourly(e) && e.timeUid === timeUid && e.status !== 'Terminated') : [];

  const save = async () => {
    if (savePending.current || busy) return;
    if (problem) { setError(problem); return; }
    savePending.current = true;
    setBusy(true);
    try {
      const fields = hourly ? { payType: 'hourly' as const, hourlyRateCents: draft.hourlyRateCents, timeUid } : { payType: 'salary' as const };
      await saveEmployee(employee.workspaceId, employee.id, fields);
      const stamped = { ...fields, updatedAt: new Date().toISOString() };
      // the list as it is now: other books may have been opened while this was saved
      setEmployees(useLedgerStore.getState().employees.map(e => (e.id === employee.id ? { ...e, ...stamped } as Employee : e)));
      setOpen(false);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { savePending.current = false; setBusy(false); }
  };

  return (
    <>
      <button type="button" disabled={!canWrite} onClick={() => {
        setHourly(initialHourly);
        setRate(initialRate);
        setTimeUid(initialTimeUid);
        setError('');
        setOpen(true);
      }} className="btn-quiet min-h-0 min-w-0 px-0 py-0 text-xs font-normal text-[var(--muted)] link-affordance disabled:no-underline">
        {isHourly(employee) ? t('hourlyPayCell.hourlyHour', { amount: formatCurrency(employee.hourlyRateCents || 0, currency) }) : t('hourlyPayCell.salary')}<span className="sr-only">{t('hourlyPayCell.howPaid', { name: employee.name })}</span>
      </button>
      {open && (
        <div {...dialogProps} className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-md w-full p-5 space-y-3 text-xs text-left font-sans">
            <h2 id={titleId} className="text-base font-bold text-[var(--text)]">{t('hourlyPayCell.howPaid2', { name: employee.name })}</h2>
            <label className="flex items-center gap-2"><input type="radio" name={`pay-${employee.id}`} checked={!hourly} onChange={() => setHourly(false)} />{t('hourlyPayCell.yearlySalary', { amount: formatCurrency(employee.salaryCents || 0, currency) })}</label>
            <label className="flex items-center gap-2"><input type="radio" name={`pay-${employee.id}`} checked={hourly} onChange={() => setHourly(true)} />{t('hourlyPayCell.hourFromTheirApprovedTime')}</label>
            {hourly && (
              <div className="space-y-2 pl-6">
                <label className="flex flex-col gap-1">{t('hourlyPayCell.hourlyRate')} ({currency})<input inputMode="decimal" value={rate} onChange={e => setRate(e.target.value)} className="input-field px-2 py-1 border border-[var(--line)] rounded w-28" /></label>
                <label className="flex flex-col gap-1">{t('hourlyPayCell.whoseTimePaysThem')}
                  <select value={timeUid} onChange={e => setTimeUid(e.target.value)} className="input-field px-2 py-1 border border-[var(--line)] rounded">
                    <option value="">{t('hourlyPayCell.choose')}</option>
                    {people.map(p => <option key={p.uid} value={p.uid}>{p.email || t('hourlyPayCell.teammate', { role: p.role })}</option>)}
                  </select>
                </label>
                {alsoPaid.length > 0 && <p role="status" className="text-[var(--warn)]">{t(alsoPaid.length === 1 ? 'hourlyPayCell.alreadyPaidFromPersonsTime' : 'hourlyPayCell.alreadyPaidFromPersonsTime2', { alsoPaid: andList(alsoPaid.map(e => e.name)) })}</p>}
                <p className="text-[var(--muted)]">{t('hourlyPayCell.eachPayRunPaysTheir')}</p>
              </div>
            )}
            {error && <p role="alert" className="text-[var(--neg)]">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={closeDialog} disabled={busy} aria-busy={busy} className="btn-quiet text-xs font-semibold link-affordance">{t('directDepositDialog.cancel')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
              <button type="button" disabled={busy} aria-busy={busy} onClick={() => void save()} className="btn-primary px-3 font-semibold link-affordance">{busy ? t('payroll.saving') : t('hourlyPayCell.save')}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
