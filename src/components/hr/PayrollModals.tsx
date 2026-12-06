import { StaleTaxTablesNotice } from '../common/StaleTaxTablesNotice';
import { staleTaxTable } from '../../lib/tax/taxTableLastDays';
import { US_WITHHOLDING_NO_TAX_STATES } from '../../lib/tax/usStatePayrollWithholding';
import { US_SUTA_RATES } from '../../lib/tax/usStateUnemployment';
import React from 'react';
import { Check, X } from 'lucide-react';
import type { ChartAccount, Employee } from '../../types';
import type { computePeriodPayroll, REGIONAL_TAX_LOOKUPS } from '../../lib/payroll-engine';
import { formatCurrency } from '../../lib/utils';
import { Labelled } from '../ui/Labelled';
import { RowTable } from '../ui/RowTable';
import { EmployeeInlineDetails } from './EmployeeInlineDetails';
import { LocalTaxNotCalculatedNote } from './LocalTaxNotCalculatedNote';

type PayrollCalculationResult = ReturnType<typeof computePeriodPayroll>;
type RegionalTaxLookup = (typeof REGIONAL_TAX_LOOKUPS)[string];

export interface CalculatedPayRunPreview {
  items: Array<{ employee: Employee; calc: PayrollCalculationResult }>;
  totalGrossCents: number;
  totalNetCents: number;
  totalTaxWithheldCents: number;
  totalEmployerTaxesCents: number;
  totalCostCents: number;
}

export interface AddEmployeeModalProps {
  dialogProps: React.HTMLAttributes<HTMLDivElement>;
  titleId: string;
  employeeSaving: boolean;
  canWrite: boolean;
  empName: string;
  setEmpName: (value: string) => void;
  empEmail: string;
  setEmpEmail: (value: string) => void;
  empRole: string;
  setEmpRole: (value: string) => void;
  empSalary: string;
  setEmpSalary: (value: string) => void;
  empFrequency: Employee['payFrequency'];
  setEmpFrequency: (value: Employee['payFrequency']) => void;
  empWorkerType: 'employee' | 'contractor';
  setEmpWorkerType: (value: 'employee' | 'contractor') => void;
  empStatus: Employee['filingStatus'];
  setEmpStatus: (value: Employee['filingStatus']) => void;
  empState: string;
  setEmpState: (value: string) => void;
  localTaxCity?: RegionalTaxLookup;
  empLocalTax: string;
  setEmpLocalTax: (value: string) => void;
  employeeError: string;
  onClose: () => void;
  onSave: () => void;
}

export const AddEmployeeModal: React.FC<AddEmployeeModalProps> = ({
  dialogProps,
  titleId,
  employeeSaving,
  canWrite,
  empName,
  setEmpName,
  empEmail,
  setEmpEmail,
  empRole,
  setEmpRole,
  empSalary,
  setEmpSalary,
  empFrequency,
  setEmpFrequency,
  empWorkerType,
  setEmpWorkerType,
  empStatus,
  setEmpStatus,
  empState,
  setEmpState,
  localTaxCity,
  empLocalTax,
  setEmpLocalTax,
  employeeError,
  onClose,
  onSave,
}) => (
  <div {...dialogProps} className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50">
    <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-md w-full overflow-hidden border border-[var(--line)]">
      <div className="p-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--panel)]">
        <h2 id={titleId} className="text-sm font-bold text-[var(--text)]">Add Employee to Roster</h2>
        <button disabled={employeeSaving} aria-label="Close employee dialog" onClick={onClose} className="p-1.5 text-[var(--muted)] hover:text-[var(--text)] rounded-md">
          <X aria-hidden="true" className="w-4 h-4" />
        </button>
      </div>

      <fieldset disabled={employeeSaving || !canWrite} className="p-5 space-y-4 text-xs">
        <div>
          <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label="Full Name">
            <input
              type="text" dir="auto"
              placeholder="e.g. Alex Morgan"
              value={empName}
              onChange={e => setEmpName(e.target.value)}
              className="w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-neutral-500 focus:outline-hidden"
            />
          </Labelled>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label="Email">
              <input
                type="email"
                placeholder="alex@company.com"
                value={empEmail}
                onChange={e => setEmpEmail(e.target.value)}
                className="w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-neutral-500 focus:outline-hidden"
              />
            </Labelled>
          </div>
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label="Job Role / Title">
              <input
                type="text" dir="auto"
                placeholder="Senior Engineer"
                value={empRole}
                onChange={e => setEmpRole(e.target.value)}
                className="w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-neutral-500 focus:outline-hidden"
              />
            </Labelled>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label="Annual Salary ($)">
              <input
                type="number"
                placeholder="95000"
                value={empSalary}
                onChange={e => setEmpSalary(e.target.value)}
                className="w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-neutral-500 focus:outline-hidden font-mono"
              />
            </Labelled>
          </div>
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label="Pay Frequency">
              <select
                value={empFrequency}
                onChange={e => setEmpFrequency(e.target.value as Employee['payFrequency'])}
                className="w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-neutral-500 focus:outline-hidden"
              >
                <option value="Weekly">Weekly (52/yr)</option>
                <option value="Bi-Weekly">Bi-Weekly (26/yr)</option>
                <option value="Monthly">Monthly (12/yr)</option>
              </select>
            </Labelled>
          </div>
        </div>

        <div>
          <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label="Worker type">
            <select value={empWorkerType} onChange={e => setEmpWorkerType(e.target.value === 'contractor' ? 'contractor' : 'employee')}
              className="w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-neutral-500 focus:outline-hidden">
              <option value="employee">Employee on the payroll (taxes withheld)</option>
              <option value="contractor">Contractor (paid in full, nothing withheld; 1099-NEC)</option>
            </select>
          </Labelled>
        </div>

        {empWorkerType === 'employee' && <div className="grid grid-cols-2 gap-3">
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label="Filing Status">
              <select
                value={empStatus}
                onChange={e => setEmpStatus(e.target.value as Employee['filingStatus'])}
                className="w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-neutral-500 focus:outline-hidden"
              >
                <option value="Single">Single</option>
                <option value="Married">Married Filing Jointly</option>
                <option value="Head of Household">Head of Household</option>
              </select>
            </Labelled>
          </div>
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label="State Tax Code">
              <input
                type="text" dir="auto"
                list="payroll-us-states"
                maxLength={2}
                placeholder="CA / NY / TX"
                value={empState}
                onChange={e => setEmpState(e.target.value.toUpperCase())}
                className="w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-neutral-500 focus:outline-hidden uppercase"
              />
            </Labelled>
            <datalist id="payroll-us-states">
              {US_SUTA_RATES.map(r => (
                <option key={r.state} value={r.state}>
                  {r.stateName}{US_WITHHOLDING_NO_TAX_STATES.includes(r.state) ? ' · no state income tax' : ''}
                </option>
              ))}
            </datalist>
            {US_WITHHOLDING_NO_TAX_STATES.includes(empState.trim().toUpperCase()) && (
              <p className="text-[11px] text-[var(--muted)] mt-1">No state wage income tax withheld in {empState.trim().toUpperCase()}.</p>
            )}
          </div>
          {localTaxCity && <div className="col-span-2"><Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label="Local income tax">
            <select value={empLocalTax} onChange={e => setEmpLocalTax(e.target.value)} className="w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-neutral-500 focus:outline-hidden">
              <option value="">None (does not live or work in a taxing city)</option>
              <option value={localTaxCity.cityCode}>{localTaxCity.cityName} (estimate)</option>
            </select>
          </Labelled></div>}
        </div>}

        {employeeError && <p role="alert" className="text-sm text-red-700">{employeeError}</p>}
        <div className="pt-2 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={employeeSaving}
            className="px-4 py-2 text-xs font-semibold text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={!empName || !empSalary || employeeSaving || !canWrite}
            className="px-4 py-2 text-xs font-semibold bg-neutral-900 hover:bg-neutral-800 text-white rounded-lg flex items-center gap-1.5 shadow-sm transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Check aria-hidden="true" className="w-3.5 h-3.5" />
            {employeeSaving ? 'Saving employee…' : 'Save Employee'}
          </button>
        </div>
      </fieldset>
    </div>
  </div>
);

export interface ExecutePayRunModalProps {
  dialogProps: React.HTMLAttributes<HTMLDivElement>;
  titleId: string;
  runPayDate: string;
  setRunPayDate: (value: string) => void;
  runSchedule: 'all' | Employee['payFrequency'];
  setRunSchedule: (value: 'all' | Employee['payFrequency']) => void;
  assignedSutaRateText?: string;
  setAssignedSutaRateText?: (value: string) => void;
  selectedBankAccountId: string;
  setSelectedBankAccountId: (value: string) => void;
  wagesAccountId: string;
  setWagesAccountId: (value: string) => void;
  taxExpenseAccountId: string;
  setTaxExpenseAccountId: (value: string) => void;
  liabilitiesAccountId: string;
  setLiabilitiesAccountId: (value: string) => void;
  bankAccounts: ChartAccount[];
  expenseAccounts: ChartAccount[];
  liabilityAccounts: ChartAccount[];
  postError: string;
  calculatedPayRun: CalculatedPayRunPreview;
  postingOn: boolean;
  role: string;
  posting: boolean;
  canRunPayroll: boolean;
  needsApproval: boolean;
  onClose: () => void;
  onSubmit: () => void;
}

export const ExecutePayRunModal: React.FC<ExecutePayRunModalProps> = ({
  dialogProps,
  titleId,
  runPayDate,
  setRunPayDate,
  runSchedule,
  setRunSchedule,
  assignedSutaRateText = '',
  setAssignedSutaRateText,
  selectedBankAccountId,
  setSelectedBankAccountId,
  wagesAccountId,
  setWagesAccountId,
  taxExpenseAccountId,
  setTaxExpenseAccountId,
  liabilitiesAccountId,
  setLiabilitiesAccountId,
  bankAccounts,
  expenseAccounts,
  liabilityAccounts,
  postError,
  calculatedPayRun,
  postingOn,
  role,
  posting,
  canRunPayroll,
  needsApproval,
  onClose,
  onSubmit,
}) => (
  <div {...dialogProps} className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50">
    <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-[var(--line)]">
      <div className="p-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--panel)]">
        <div>
          <h2 id={titleId} className="text-base font-bold text-[var(--text)]">Execute Pay Run</h2>
          <p className="text-xs text-[var(--muted)] mt-0.5">
            Preview withholding taxes and post balanced journal entries to the ledger.
          </p>
        </div>
        <button aria-label="Close payroll run dialog" onClick={onClose} className="p-1.5 text-[var(--muted)] hover:text-[var(--text)] rounded-md">
          <X aria-hidden="true" className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label="Disbursement Date">
              <input
                type="date"
                value={runPayDate}
                onChange={e => setRunPayDate(e.target.value)}
                className="w-full p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg"
              />
            </Labelled>
          </div>
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label="Who is paid">
              <select value={runSchedule} onChange={e => setRunSchedule(e.target.value as typeof runSchedule)} className="w-full p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg">
                <option value="all">Everyone (each one period of their own schedule)</option>
                <option value="Monthly">Monthly-paid people</option>
                <option value="Bi-Weekly">People paid every two weeks</option>
                <option value="Weekly">Weekly-paid people</option>
              </select>
            </Labelled>
          </div>
          {([
            ['Bank account the pay goes out of', selectedBankAccountId, setSelectedBankAccountId, bankAccounts],
            ['Wages expense account', wagesAccountId, setWagesAccountId, expenseAccounts],
            ['Payroll tax expense account', taxExpenseAccountId, setTaxExpenseAccountId, expenseAccounts],
            ['Payroll liabilities account (taxes and deductions to pay over)', liabilitiesAccountId, setLiabilitiesAccountId, liabilityAccounts],
          ] as const).map(([label, value, set, options]) => (
            <div key={label}>
              <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={label}>
                <select value={value} onChange={e => set(e.target.value)} className="w-full p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg">
                  <option value="">Choose…</option>
                  {options.map(acc => <option key={acc.id} value={acc.id}>{acc.code ? `${acc.code} · ` : ''}{acc.name}</option>)}
                </select>
              </Labelled>
            </div>
          ))}
          {setAssignedSutaRateText && (
            <div className="sm:col-span-2">
              <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label="Assigned SUTA rate (%) — optional">
                <input
                  type="number"
                  step="0.001"
                  min="0"
                  max="25"
                  placeholder="Leave blank to use each state's published new-employer rate"
                  value={assignedSutaRateText}
                  onChange={e => setAssignedSutaRateText(e.target.value)}
                  className="w-full p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg font-mono"
                />
              </Labelled>
            </div>
          )}
        </div>
        {postError && <p role="alert" className="text-rose-700">{postError}</p>}
        <StaleTaxTablesNotice family="us-federal-payroll" date={runPayDate} />

        {/* Calculation Summary KPIs */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-[var(--panel)] p-3 rounded-lg border border-[var(--line)]">
          <div>
            <div className="text-xs text-[var(--muted)]">Gross Wages</div>
            <div className="font-mono font-bold text-[var(--text)]">{formatCurrency(calculatedPayRun.totalGrossCents)}</div>
          </div>
          <div>
            <div className="text-xs text-[var(--muted)]">Employee Withholdings</div>
            <div className="font-mono font-bold text-rose-600">{formatCurrency(calculatedPayRun.totalTaxWithheldCents)}</div>
          </div>
          <div>
            <div className="text-xs text-[var(--muted)]">Employer Taxes</div>
            <div className="font-mono font-bold text-rose-600">{formatCurrency(calculatedPayRun.totalEmployerTaxesCents)}</div>
          </div>
          <div>
            <div className="text-xs text-[var(--muted)]">Net Distribution</div>
            <div className="font-mono font-bold text-[var(--pos)]">{formatCurrency(calculatedPayRun.totalNetCents)}</div>
          </div>
        </div>

        <LocalTaxNotCalculatedNote people={calculatedPayRun.items.map(i => ({ id: i.employee.id, name: i.employee.name, notCalculated: i.calc.localTaxNotCalculated }))} />
        {/* Employee Breakdown */}
        <div className="border border-[var(--line)] rounded-lg overflow-hidden">
          <RowTable
            rowHeaderColumn={false}
            caption={(<>Pay run by employee</>)}
            rows={calculatedPayRun.items}
            rowKey={item => item.employee.id}
            tableClassName="w-full text-left text-xs"
            headRowClassName="bg-[var(--panel)] border-b border-[var(--line)] text-[var(--muted)] font-semibold"
            bodyClassName="divide-y divide-neutral-100"
            columns={[
              { header: "Employee", className: "py-2 px-3 font-medium text-[var(--text)]", headClassName: "py-2 px-3", cell: (item) => <EmployeeInlineDetails employee={item.employee} /> },
              { header: "Gross", align: 'right', className: "py-2 px-3 font-mono", headClassName: "py-2 px-3", cell: (item) => formatCurrency(item.calc.grossPayCents) },
              { header: "Income Tax W/H", align: 'right', className: "py-2 px-3 font-mono text-[var(--muted)]", headClassName: "py-2 px-3", cell: (item) => formatCurrency(item.calc.employeeFederalTaxCents + item.calc.employeeStateTaxCents) },
              { header: "FICA & Med", align: 'right', className: "py-2 px-3 font-mono text-[var(--muted)]", headClassName: "py-2 px-3", cell: (item) => formatCurrency(item.calc.employeeFicaSocialSecurityCents + item.calc.employeeFicaMedicareCents) },
              { header: "Net Pay", align: 'right', className: "py-2 px-3 font-mono font-bold text-[var(--pos)]", headClassName: "py-2 px-3", cell: (item) => formatCurrency(item.calc.netPayCents) },
            ]}
          />
        </div>
      </div>

      {!postingOn && <p role="note" className="px-4 pt-3 text-xs text-[var(--muted)]">These figures are estimates, so posting pay runs is off. {role === 'owner' ? 'Turn on posting estimated pay runs under Approval' : 'An owner can turn on posting estimated pay runs'} after checking them, or import the pay run from your payroll provider.</p>}
      <div className="p-4 border-t border-[var(--line)] bg-[var(--panel)] flex items-center justify-between">
        <button
          onClick={onClose}
          className="px-4 py-2 text-xs font-semibold text-[var(--text)] hover:bg-neutral-200 rounded-lg transition-colors cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onSubmit}
          disabled={posting || !canRunPayroll || !postingOn || staleTaxTable('us-federal-payroll', runPayDate) !== null}
          title={!canRunPayroll ? 'Owners and accountants post pay runs' : staleTaxTable('us-federal-payroll', runPayDate) ? 'The payroll tax tables need updating for this date' : postingOn ? undefined : 'Posting estimated pay runs is off'}
          className="px-4 py-2 text-xs font-semibold bg-neutral-900 hover:bg-neutral-800 text-white rounded-lg flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer disabled:opacity-50"
        >
          <Check aria-hidden="true" className="w-3.5 h-3.5" />
          {posting ? (needsApproval ? 'Sending…' : 'Posting…') : needsApproval ? 'Send the pay run for approval' : 'Post the pay run to the ledger'}
        </button>
      </div>
    </div>
  </div>
);
