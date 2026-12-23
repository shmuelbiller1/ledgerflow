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
import { computePeriodPayroll } from '../../lib/payroll-engine';
import { DEFAULT_GARNISHMENT_PERCENT, deductionProblem, KIND_LABEL, type DeductionKind, type EmployeeDeduction } from '../../lib/payrollDeductions';
import { formatCurrency, readAmountCents } from '../../lib/utils';
import { useAuthStore } from '../../stores/useAuthStore';
import type { Employee } from '../../types';
import { saveEmployee } from '../../lib/recordWrites';
import { useBookCurrency } from '../../hooks/useBookCurrency';

async function save(employee: Employee, deductions: EmployeeDeduction[]) {
  await saveEmployee(employee.workspaceId, employee.id, { deductions });
  useLedgerStore.setState(state => ({ employees: state.employees.map(e => (e.id === employee.id ? { ...e, deductions } : e)) }));
}

const describe = (d: EmployeeDeduction) => {
  const how = d.amountCents !== undefined ? `${formatCurrency(d.amountCents)} a pay period` : `${d.percent}% of ${d.kind === 'garnishment' ? 'disposable earnings' : 'gross pay'}`;
  if (d.kind === 'pre_tax' && d.ficaExempt) return `${how}, section 125 (outside Social Security and Medicare)`;
  return d.kind === 'garnishment' ? `${how}, at most ${d.maxPercent ?? DEFAULT_GARNISHMENT_PERCENT}% of disposable earnings` : how;
};

export function DeductionsCell({ employee, canWrite }: { employee: Employee; canWrite: boolean }) {
  const bookCurrency = useBookCurrency();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<DeductionKind>('pre_tax');
  const [how, setHow] = useState<'amount' | 'percent'>('amount');
  const [value, setValue] = useState('');
  const [limit, setLimit] = useState(String(DEFAULT_GARNISHMENT_PERCENT));
  const [section125, setSection125] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const currency = useAuthStore(s => s.getCurrentWorkspace()?.currency);
  const deductionDirty = canWrite && Boolean(
    name.trim() ||
    value.trim() ||
    kind !== 'pre_tax' ||
    how !== 'amount' ||
    limit !== String(DEFAULT_GARNISHMENT_PERCENT) ||
    section125,
  );
  const closeDialog = useGuardedClose(deductionDirty, 'deduction', () => setOpen(false), open);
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
    if (!value.trim() || !Number.isFinite(number)) { setError(how === 'amount' ? 'Enter the amount a pay period' : 'Enter the percent'); return; }
    const problem = deductionProblem(entry);
    if (problem) { setError(problem); return; }
    if (await store([...list, entry], `${entry.name} added`)) { setName(''); setValue(''); setSection125(false); }
  };

  return (
    <>
      {total > 0 && <div className="text-xs text-[var(--muted)]">after {formatCurrency(total, bookCurrency)} deducted</div>}
      <button type="button" onClick={start} className="mt-1 text-xs font-semibold text-[var(--text)] hover:underline">
        Deductions<span className="sr-only"> of {employee.name}</span>
      </button>
      {open && (
        <div {...dialogProps} className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-5 space-y-4 text-xs text-left font-sans">
            <div className="flex items-start justify-between gap-3">
              <h2 id={titleId} className="text-base font-bold text-[var(--text)]">Deductions: {employee.name}</h2>
              <button type="button" onClick={closeDialog} className="text-[var(--muted)] hover:text-[var(--text)]">Close</button>
            </div>
            <p role="status" className="text-sm text-[var(--text)]">
              This pay period: {formatCurrency(period.grossPayCents, bookCurrency)} gross, {formatCurrency(period.totalWithholdingCents, bookCurrency)} taxes, {formatCurrency(total, bookCurrency)} deducted, {formatCurrency(period.netPayCents, bookCurrency)} net pay.
            </p>
            {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}

            {list.length === 0 && !employee.preTaxDeductionsCents ? <p className="text-[var(--muted)]">No deductions.</p> : (
              <ul aria-label={`Deductions of ${employee.name}`} className="divide-y divide-[var(--line)] border-y border-[var(--line)]">
                {employee.preTaxDeductionsCents ? (
                  <li className="py-1.5">Pre-tax deductions: {formatCurrency(employee.preTaxDeductionsCents, bookCurrency)} a pay period</li>
                ) : null}
                {list.map(d => {
                  const line = taken.get(d.id);
                  return (
                    <li key={d.id} className="flex items-start justify-between gap-2 py-1.5">
                      <span>
                        <span className="font-semibold">{d.name}</span> · {KIND_LABEL[d.kind]} · {describe(d)}
                        {line && line.cents < line.requestedCents && (
                          <span className="block text-[var(--warn)]">This period takes {formatCurrency(line.cents, bookCurrency)} of {formatCurrency(line.requestedCents, bookCurrency)}: {d.kind === 'garnishment' ? 'the limit or the pay left allows no more' : 'not enough pay is left'}</span>
                        )}
                      </span>
                      {canWrite && (
                        <button type="button" disabled={busy} onClick={() => void store(list.filter(x => x.id !== d.id), `${d.name} removed`)} className="text-[var(--muted)] hover:underline disabled:opacity-50">
                          Remove<span className="sr-only"> {d.name}</span>
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {canWrite && (
              <fieldset disabled={busy} className="space-y-2">
                <legend className="font-semibold text-[var(--text)]">Add a deduction</legend>
                <div className="grid grid-cols-2 gap-2">
                  <label className="block">Name
                    <input type="text" maxLength={60} value={name} onChange={e => setName(e.target.value)} placeholder="401(k), Health, Child support" className="input-field mt-1 w-full rounded-lg border border-[var(--line)] p-2" />
                  </label>
                  <label className="block">Kind
                    <select value={kind} onChange={e => setKind(e.target.value as DeductionKind)} className="input-field mt-1 w-full rounded-lg border border-[var(--line)] p-2">
                      <option value="pre_tax">Pre-tax (401(k), health, HSA)</option>
                      <option value="post_tax">After-tax (Roth, dues)</option>
                      <option value="garnishment">Garnishment (court or agency order)</option>
                    </select>
                  </label>
                  <label className="block">How much
                    <select value={how} onChange={e => setHow(e.target.value as 'amount' | 'percent')} className="input-field mt-1 w-full rounded-lg border border-[var(--line)] p-2">
                      <option value="amount">An amount each pay period</option>
                      <option value="percent">{kind === 'garnishment' ? 'A percent of disposable earnings' : 'A percent of gross pay'}</option>
                    </select>
                  </label>
                  <label className="block">{how === 'amount' ? 'Amount' : 'Percent'}
                    <input type="number" min="0" step={how === 'amount' ? '0.01' : '0.5'} value={value} onChange={e => setValue(e.target.value)} className="input-field mt-1 w-full rounded-lg border border-[var(--line)] p-2" />
                  </label>
                  {kind === 'garnishment' && (
                    <label className="block col-span-2">Most the order allows (% of disposable earnings: pay less taxes)
                      <input type="number" min="1" max="65" step="1" value={limit} onChange={e => setLimit(e.target.value)} className="input-field mt-1 w-full rounded-lg border border-[var(--line)] p-2" />
                    </label>
                  )}
                  {kind === 'pre_tax' && (
                    <label className="col-span-2 flex items-start gap-2">
                      <input type="checkbox" className="mt-0.5" checked={section125} onChange={e => setSection125(e.target.checked)} />
                      <span>Section 125 (cafeteria plan, e.g. health insurance): also outside Social Security and Medicare. Leave unchecked for a 401(k), which is still taxed for them.</span>
                    </label>
                  )}
                </div>
                <button type="button" disabled={busy} onClick={() => void add()} className="min-h-9 px-3 rounded-lg bg-[var(--contrast-bg)] text-[var(--contrast-fg)] font-semibold disabled:opacity-50">Add</button>
              </fieldset>
            )}
          </div>
        </div>
      )}
    </>
  );
}
