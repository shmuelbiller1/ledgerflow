/**
 * Deductions (U-05 benefits and deductions, U-06 garnishments) in the Payroll employee directory:
 * under each employee's period net pay, what is deducted, and "Deductions" to add or remove pre-tax
 * (401(k), health), after-tax (Roth, dues) and garnishments (a court or agency order, limited to a
 * share of disposable earnings). Each shows what this period actually takes; one that does not fit
 * is cut, and the dialog says so. The rules are src/lib/payrollDeductions.ts; this saves the employee.
 */
import React, { useState } from 'react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { computePeriodPayroll } from '../../areas/payroll/domain/payroll-engine';
import { DEFAULT_GARNISHMENT_PERCENT, deductionProblem, KIND_LABEL, type DeductionKind, type EmployeeDeduction } from '../../areas/payroll/domain/payrollDeductions';
import { amountStep, formatCurrency, readAmountCents } from '../../lib/utils';
import type { Employee } from '../../types';
import { saveEmployee } from '../../lib/recordWrites';
import { hrWords } from '../../locales/areas/hr';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';

async function save(employee: Employee, deductions: EmployeeDeduction[]) {
  await saveEmployee(employee.workspaceId, employee.id, { deductions }, employee);
  useLedgerStore.setState(state => ({ employees: state.employees.map(e => (e.id === employee.id ? { ...e, deductions } : e)) }));
}

const describe = (d: EmployeeDeduction, currency: string) => {
  const how = d.amountCents !== undefined ? hrWords.t('deductionsCell.payPeriod', { amount: formatCurrency(d.amountCents, currency) }) : hrWords.t(d.kind === 'garnishment' ? 'deductionsCell.disposableEarnings' : 'deductionsCell.grossPay', { percent: String(d.percent) });
  if (d.kind === 'pre_tax' && d.ficaExempt) return hrWords.t('deductionsCell.section125OutsideSocialSecurity', { how });
  return d.kind === 'garnishment' ? hrWords.t('deductionsCell.mostDisposableEarnings', { how, maxPercent: d.maxPercent ?? DEFAULT_GARNISHMENT_PERCENT }) : how;
};

export function DeductionsCell({ employee, canWrite }: { employee: Employee; canWrite: boolean }) {
  const t = useArea(hrWords);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<DeductionKind>('pre_tax');
  const [how, setHow] = useState<'amount' | 'percent'>('amount');
  const [value, setValue] = useState('');
  const [limit, setLimit] = useState(String(DEFAULT_GARNISHMENT_PERCENT));
  const [section125, setSection125] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const currency = useBookCurrency();
  const deductionDirty = canWrite && Boolean(
    name.trim() ||
    value.trim() ||
    kind !== 'pre_tax' ||
    how !== 'amount' ||
    limit !== String(DEFAULT_GARNISHMENT_PERCENT) ||
    section125,
  );
  const guardedClose = useGuardedClose(deductionDirty, t('deductionsCell.deduction'), () => setOpen(false), open);
  const closeDialog = () => { if (!busy) guardedClose(); };
  const { dialogProps, titleId } = useDialog(closeDialog, open);

  if (employee.workerType === 'contractor') return null;
  const list = employee.deductions || [];
  const period = computePeriodPayroll(employee);
  const total = period.preTaxDeductionsCents + period.garnishmentsCents + period.postTaxDeductionsCents;
  const taken = new Map(period.deductionLines.map(l => [l.id, l]));

  const start = () => {
    setName('');
    setKind('pre_tax');
    setHow('amount');
    setValue('');
    setLimit(String(DEFAULT_GARNISHMENT_PERCENT));
    setSection125(false);
    setError('');
    setOpen(true);
  };

  const store = async (next: EmployeeDeduction[], done: string) => {
    if (busy) return false;
    setBusy(true);
    setError('');
    try {
      await save(employee, next);
      toast.success(done);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    // review #1062: an amount is read in the books' currency (whole yen, three-decimal dinars), not times 100
    const number = how === 'amount' ? readAmountCents(value, { currency }) ?? Number.NaN : Number(value);
    const entry: EmployeeDeduction = {
      id: `ded_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name: name.trim(), kind,
      ...(how === 'amount' ? { amountCents: number } : { percent: number }),
      ...(kind === 'garnishment' ? { maxPercent: Number(limit) } : {}),
      ...(kind === 'pre_tax' && section125 ? { ficaExempt: true } : {}) };
    if (!value.trim() || !Number.isFinite(number)) { setError(how === 'amount' ? t('deductionsCell.enterAmountPayPeriod') : t('deductionsCell.enterPercent')); return; }
    const problem = deductionProblem(entry);
    if (problem) { setError(problem); return; }
    if (await store([...list, entry], `${entry.name} added`)) { setName(''); setValue(''); setSection125(false); }
  };

  return (
    <>
      {total > 0 && <div className="text-xs text-[var(--muted)]">{t('deductionsCell.afterDeducted', { amount: formatCurrency(total, currency) })}</div>}
      <button type="button" onClick={start} className="btn-quiet mt-1 min-h-0 min-w-0 px-0 py-0 text-xs font-semibold text-[var(--text)] link-affordance">
        {t('deductionsCell.deductions')}<span className="sr-only"> {t('deductionsCell.of', { name: employee.name })}</span>
      </button>
      {open && (
        <div {...dialogProps} className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
          <div role="region" aria-label={t('deductionsCell.deduction')} tabIndex={0} className="bg-[var(--surface)] rounded-xl shadow-xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-5 space-y-4 text-xs text-left font-sans">
            <div className="flex items-start justify-between gap-3">
              <h2 id={titleId} className="text-base font-bold text-[var(--text)]">{t('deductionsCell.deductions2', { name: employee.name })}</h2>
              <button type="button" onClick={closeDialog} className="btn-quiet text-xs font-semibold">{t('deductionsCell.close')}</button>
            </div>
            <p role="status" className="text-sm text-[var(--text)]">
              {t('deductionsCell.payPeriodGrossTaxesDeducted', { amount: formatCurrency(period.grossPayCents, currency), amount2: formatCurrency(period.totalWithholdingCents, currency), amount3: formatCurrency(total, currency), amount4: formatCurrency(period.netPayCents, currency) })}
            </p>
            {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}

            {list.length === 0 && !employee.preTaxDeductionsCents ? <p className="text-[var(--muted)]">{t('deductionsCell.noDeductions')}</p> : (
              <ul aria-label={t('deductionsCell.deductions3', { name: employee.name })} className="divide-y divide-[var(--line)] border-y border-[var(--line)]">
                {employee.preTaxDeductionsCents ? (
                  <li className="py-1.5">{t('deductionsCell.preTaxDeductionsPayPeriod', { amount: formatCurrency(employee.preTaxDeductionsCents, currency) })}</li>
                ) : null}
                {list.map(d => {
                  const line = taken.get(d.id);
                  return (
                    <li key={d.id} className="flex items-start justify-between gap-2 py-1.5">
                      <span>
                        <span className="font-semibold">{d.name}</span> · {KIND_LABEL[d.kind]} · {describe(d, currency)}
                        {line && line.cents < line.requestedCents && (
                          <span className="block text-[var(--warn)]">{t(d.kind === 'garnishment' ? 'deductionsCell.periodTakesLimitPayLeft' : 'deductionsCell.periodTakesNotEnoughPay', { amount: formatCurrency(line.cents, currency), amount2: formatCurrency(line.requestedCents, currency) })}</span>
                        )}
                      </span>
                      {canWrite && (
                        <button type="button" disabled={busy} aria-busy={busy} onClick={() => void store(list.filter(x => x.id !== d.id), `${d.name} removed`)} className="btn-danger px-2 text-xs font-semibold disabled:opacity-50 link-affordance">
                          {busy ? t('payroll.saving') : t('deductionsCell.remove')}<span className="sr-only link-affordance"> {d.name}</span>
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {canWrite && (
              <fieldset disabled={busy} className="space-y-2">
                <legend className="font-semibold text-[var(--text)]">{t('deductionsCell.addDeduction')}</legend>
                <div className="grid grid-cols-2 gap-2">
                  <label className="block">{t('deductionsCell.name')}
                    <input type="text" maxLength={60} value={name} onChange={e => setName(e.target.value)} placeholder={t('deductionsCell.401KHealthChildSupport')} className="input-field mt-1 w-full rounded-lg border border-[var(--line)] p-2" />
                  </label>
                  <label className="block">{t('deductionsCell.kind')}
                    <select value={kind} onChange={e => setKind(e.target.value as DeductionKind)} className="input-field mt-1 w-full rounded-lg border border-[var(--line)] p-2">
                      <option value="pre_tax">{t('deductionsCell.preTax401KHealth')}</option>
                      <option value="post_tax">{t('deductionsCell.afterTaxRothDues')}</option>
                      <option value="garnishment">{t('deductionsCell.garnishmentCourtAgencyOrder')}</option>
                    </select>
                  </label>
                  <label className="block">{t('deductionsCell.howMuch')}
                    <select value={how} onChange={e => setHow(e.target.value as 'amount' | 'percent')} className="input-field mt-1 w-full rounded-lg border border-[var(--line)] p-2">
                      <option value="amount">{t('deductionsCell.amountEachPayPeriod')}</option>
                      <option value="percent">{kind === 'garnishment' ? t('deductionsCell.percentDisposableEarnings') : t('deductionsCell.percentGrossPay')}</option>
                    </select>
                  </label>
                  <div className="block">
                    <label className="block">{how === 'amount' ? t('deductionsCell.amount') : t('deductionsCell.percent')}
                      <input type="number" min="0" step={how === 'amount' ? amountStep(currency) : '0.5'} value={value} onChange={e => setValue(e.target.value)} className="input-field mt-1 w-full rounded-lg border border-[var(--line)] p-2" />
                    </label>
                    {how === 'amount' && <span className="block text-xs text-[var(--muted)]">{currency}</span>}
                  </div>
                  {kind === 'garnishment' && (
                    <label className="block col-span-2">{t('deductionsCell.mostOrderAllowsDisposableEarnings')}
                      <input type="number" min="1" max="65" step="1" value={limit} onChange={e => setLimit(e.target.value)} className="input-field mt-1 w-full rounded-lg border border-[var(--line)] p-2" />
                    </label>
                  )}
                  {kind === 'pre_tax' && (
                    <label className="col-span-2 flex items-start gap-2">
                      <input type="checkbox" className="mt-0.5" checked={section125} onChange={e => setSection125(e.target.checked)} />
                      <span>{t('deductionsCell.section125CafeteriaPlanE')}</span>
                    </label>
                  )}
                </div>
                <button type="button" disabled={busy} aria-busy={busy} onClick={() => void add()} className="btn-primary font-semibold">{busy ? t('payroll.saving') : t('deductionsCell.add')}</button>
              </fieldset>
            )}
          </div>
        </div>
      )}
    </>
  );
}
