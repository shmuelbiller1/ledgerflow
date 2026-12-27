import { StaleTaxTablesNotice } from '../common/StaleTaxTablesNotice';
import { commonWords } from '../../locales/areas/common';

import { staleTaxTable } from '../../lib/tax/taxTableLastDays';
import React from 'react';
import { Check, X } from 'lucide-react';
import type { ChartAccount, Employee } from '../../types';
import type { computePeriodPayroll, REGIONAL_TAX_LOOKUPS } from '../../areas/payroll/domain/payroll-engine';
import { formatCurrency } from '../../lib/utils';
import { Labelled } from '../ui/Labelled';
import { RowTable } from '../ui/RowTable';
import { EmployeeInlineDetails } from '../../areas/payroll/ui/EmployeeInlineDetails';
import { LocalTaxNotCalculatedNote } from '../../areas/payroll/ui/LocalTaxNotCalculatedNote';
import { hrWords } from '../../locales/areas/hr';
import { useArea } from '../../locales/useArea';
import { currencyName } from '../../lib/currencySign';
import { useBookCurrency } from '../../hooks/useBookCurrency';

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
}) => {
  const t = useArea(hrWords);
  const salaryCurrency = useBookCurrency();
  return (
  <div {...dialogProps} className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50">
    <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-md w-full overflow-hidden border border-[var(--line)]">
      <div className="p-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--panel)]">
        <h2 id={titleId} className="text-sm font-bold text-[var(--text)]">{t('payrollModals.addEmployeeRoster')}</h2>
        <button disabled={employeeSaving} aria-busy={employeeSaving} aria-label={t('payrollModals.closeEmployeeDialog')} onClick={onClose} className="min-w-11 min-h-11 dialog-close p-1.5 text-[var(--muted)] hover:text-[var(--text)] rounded-md">
          <X aria-hidden="true" className="w-4 h-4" />
        </button>
      </div>

      <fieldset disabled={employeeSaving || !canWrite} className="p-5 space-y-4 text-xs">
        <div>
          <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={t('payrollModals.fullName')}>
            <input
              type="text" dir="auto"
              placeholder={t('payrollModals.eGAlexMorgan')}
              value={empName}
              onChange={e => setEmpName(e.target.value)}
              className="input-field w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
            />
          </Labelled>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={t('payrollModals.email')}>
              <input
                type="email"
                placeholder={t('payrollModals.alexCompanyCom')}
                value={empEmail}
                onChange={e => setEmpEmail(e.target.value)}
                className="input-field w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
              />
            </Labelled>
          </div>
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={t('payrollModals.jobRoleTitle')}>
              <input
                type="text" dir="auto"
                placeholder={t('payrollModals.seniorEngineer')}
                value={empRole}
                onChange={e => setEmpRole(e.target.value)}
                className="input-field w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
              />
            </Labelled>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={t('payrollModals.annualSalary', { currency: currencyName(salaryCurrency) })}>
              <input
                type="number"
                placeholder="95000"
                value={empSalary}
                onChange={e => setEmpSalary(e.target.value)}
                className="input-field w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden font-mono"
              />
            </Labelled>
          </div>
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={t('payrollModals.payFrequency')}>
              <select
                value={empFrequency}
                onChange={e => setEmpFrequency(e.target.value as Employee['payFrequency'])}
                className="input-field w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
              >
                <option value="Weekly">{t('payrollModals.weekly52Yr')}</option>
                <option value="Bi-Weekly">{t('payrollModals.biWeekly26Yr')}</option>
                <option value="Semi-Monthly">{t('payrollModals.semiMonthly24Yr')}</option>
                <option value="Monthly">{t('payrollModals.monthly12Yr')}</option>
              </select>
            </Labelled>
          </div>
        </div>

        <div>
          <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={t('payrollModals.workerType')}>
            <select value={empWorkerType} onChange={e => setEmpWorkerType(e.target.value === 'contractor' ? 'contractor' : 'employee')}
              className="input-field w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden">
              <option value="employee">{t('payrollModals.employeePayrollTaxesWithheld')}</option>
              <option value="contractor">{t('payrollModals.contractorPaidFullNothingWithheld')}</option>
            </select>
          </Labelled>
        </div>

        {empWorkerType === 'employee' && <div className="grid grid-cols-2 gap-3">
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={t('payrollModals.filingStatus')}>
              <select
                value={empStatus}
                onChange={e => setEmpStatus(e.target.value as Employee['filingStatus'])}
                className="input-field w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
              >
                <option value="Single">{t('payrollModals.single')}</option>
                <option value="Married">{t('payrollModals.marriedFilingJointly')}</option>
                <option value="Head of Household">{t('payrollModals.headHousehold')}</option>
              </select>
            </Labelled>
          </div>
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={t('payrollModals.stateTaxCode')}>
              <input
                type="text" dir="auto"
                maxLength={2}
                placeholder={t('payrollModals.caNyTx')}
                value={empState}
                onChange={e => setEmpState(e.target.value.toUpperCase())}
                className="input-field w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden uppercase"
              />
            </Labelled>
          </div>
          {localTaxCity && <div className="col-span-2"><Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={t('payrollModals.localIncomeTax')}>
            <select value={empLocalTax} onChange={e => setEmpLocalTax(e.target.value)} className="input-field w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden">
              <option value="">{t('payrollModals.noneDoesNotLiveWork')}</option>
              <option value={localTaxCity.cityCode}>{t('payrollModals.estimate', { cityName: localTaxCity.cityName ?? '' })}</option>
            </select>
          </Labelled></div>}
        </div>}

        {employeeError && <p role="alert" className="text-sm text-[var(--neg)]">{employeeError}</p>}
        <div className="pt-2 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={employeeSaving}
            aria-busy={employeeSaving}
            className="min-h-11 px-4 py-2 text-xs font-semibold text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg transition-colors cursor-pointer"
          >
            {t('directDepositDialog.cancel')}
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={!empName || !empSalary || employeeSaving || !canWrite}
            aria-busy={employeeSaving}
            className="min-h-11 px-4 py-2 text-xs font-semibold bg-[var(--contrast-bg)] hover:brightness-95 text-[var(--contrast-fg)] rounded-lg flex items-center gap-1.5 shadow-sm transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Check aria-hidden="true" className="w-3.5 h-3.5" />
            {employeeSaving ? t('payrollModals.savingEmployee') : t('payrollModals.saveEmployee')}
          </button>
        </div>
      </fieldset>
    </div>
  </div>
);
};

export interface ExecutePayRunModalProps {
  dialogProps: React.HTMLAttributes<HTMLDivElement>;
  titleId: string;
  runPayDate: string;
  setRunPayDate: (value: string) => void;
  runSchedule: 'all' | Employee['payFrequency'];
  setRunSchedule: (value: 'all' | Employee['payFrequency']) => void;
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
}) => {
  const t = useArea(hrWords);
  const bookCurrency = useBookCurrency();
  const scheduleOptions: Array<{ value: ExecutePayRunModalProps['runSchedule']; label: string }> = [
    { value: 'all', label: t('payrollModals.everyoneEachOnePeriodTheir') },
    { value: 'Monthly', label: t('payrollModals.monthlyPaidPeople') },
    { value: 'Semi-Monthly', label: t('payrollModals.peoplePaidTwiceMonth') },
    { value: 'Bi-Weekly', label: t('payrollModals.peoplePaidEveryTwoWeeks') },
    { value: 'Weekly', label: t('payrollModals.weeklyPaidPeople') },
  ];
  const selectedScheduleLabel = (scheduleOptions.find(option => option.value === runSchedule) ?? scheduleOptions[0]).label;
  const whoPaidDetailId = `${titleId}-who-paid-detail`;
  return (
  <div {...dialogProps} className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50">
    <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-[var(--line)]">
      <div className="p-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--panel)]">
        <div>
          <h2 id={titleId} className="text-base font-bold text-[var(--text)]">{t('payrollModals.executePayRun')}</h2>
          <p className="text-xs text-[var(--muted)] mt-0.5">
            {t('payrollModals.previewWithholdingTaxesPostBalanced')}
          </p>
        </div>
        <button aria-label={t('payrollModals.closePayrollRunDialog')} onClick={onClose} disabled={posting} aria-busy={posting} className="min-w-11 min-h-11 dialog-close p-1.5 text-[var(--muted)] hover:text-[var(--text)] rounded-md">
          <X aria-hidden="true" className="w-4 h-4" />
        {posting && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
      </div>

      <div role="region" aria-label={t('payrollModals.executePayRun')} tabIndex={0} className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={t('payrollModals.disbursementDate')}>
              <input
                type="date"
                value={runPayDate}
                onChange={e => setRunPayDate(e.target.value)}
                className="input-field min-h-11 w-full p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg"
              />
            </Labelled>
          </div>
          <div className="sm:col-span-2">
            <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={t('payRunApprovals.whoPaid')}>
              <select value={runSchedule} onChange={e => setRunSchedule(e.target.value as typeof runSchedule)} aria-describedby={whoPaidDetailId} className="input-field min-h-11 w-full p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg">
                {scheduleOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </Labelled>
            <p id={whoPaidDetailId} className="mt-1 text-[var(--muted)] whitespace-normal break-words">{selectedScheduleLabel}</p>
          </div>
          {([
            [t('payrollModals.bankAccountPayGoesOut'), selectedBankAccountId, setSelectedBankAccountId, bankAccounts],
            [t('payrollModals.wagesExpenseAccount'), wagesAccountId, setWagesAccountId, expenseAccounts],
            [t('payrollModals.payrollTaxExpenseAccount'), taxExpenseAccountId, setTaxExpenseAccountId, expenseAccounts],
            [t('payrollModals.payrollLiabilitiesAccountTaxesDeductions'), liabilitiesAccountId, setLiabilitiesAccountId, liabilityAccounts],
          ] as const).map(([label, value, set, options]) => (
            <div key={label}>
              <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={label}>
                <select value={value} onChange={e => set(e.target.value)} className="input-field min-h-11 w-full p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg">
                  <option value="">{t('hourlyPayCell.choose')}</option>
                  {options.map(acc => <option key={acc.id} value={acc.id}>{acc.code ? `${acc.code} · ` : ''}{acc.name}</option>)}
                </select>
              </Labelled>
            </div>
          ))}
        </div>
        {postError && <p role="alert" className="text-[var(--neg)]">{postError}</p>}
        <StaleTaxTablesNotice family="us-federal-payroll" date={runPayDate} />

        {/* Calculation Summary KPIs */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-[var(--panel)] p-3 rounded-lg border border-[var(--line)]">
          <div>
            <div className="text-xs text-[var(--muted)]">{t('payrollModals.grossWages')}</div>
            <div className="font-mono font-bold text-[var(--text)]">{formatCurrency(calculatedPayRun.totalGrossCents, bookCurrency)}</div>
          </div>
          <div>
            <div className="text-xs text-[var(--muted)]">{t('payrollModals.employeeWithholdings')}</div>
            <div className="font-mono font-bold text-[var(--neg)]">{formatCurrency(calculatedPayRun.totalTaxWithheldCents, bookCurrency)}</div>
          </div>
          <div>
            <div className="text-xs text-[var(--muted)]">{t('payrollModals.employerTaxes')}</div>
            <div className="font-mono font-bold text-[var(--neg)]">{formatCurrency(calculatedPayRun.totalEmployerTaxesCents, bookCurrency)}</div>
          </div>
          <div>
            <div className="text-xs text-[var(--muted)]">{t('payrollModals.netDistribution')}</div>
            <div className="font-mono font-bold text-[var(--pos)]">{formatCurrency(calculatedPayRun.totalNetCents, bookCurrency)}</div>
          </div>
        </div>

        <LocalTaxNotCalculatedNote people={calculatedPayRun.items.map(i => ({ id: i.employee.id, name: i.employee.name, notCalculated: i.calc.localTaxNotCalculated }))} />
        {/* Employee Breakdown */}
        <div className="border border-[var(--line)] rounded-lg overflow-hidden">
          <RowTable
            rowHeaderColumn={false}
            caption={(<>{t('payrollModals.payRunEmployee')}</>)}
            rows={calculatedPayRun.items}
            rowKey={item => item.employee.id}
            tableClassName="w-full text-left text-xs"
            headRowClassName="bg-[var(--panel)] border-b border-[var(--line)] text-[var(--muted)] font-semibold"
            bodyClassName="divide-y divide-[var(--line)]"
            columns={[
              { header: t('payrollModals.employee'), className: "py-2 px-3 font-medium text-[var(--text)]", headClassName: "py-2 px-3", cell: (item) => <EmployeeInlineDetails employee={item.employee} /> },
              { header: t('payrollModals.gross'), align: 'right', className: "py-2 px-3 font-mono", headClassName: "py-2 px-3", cell: (item) => formatCurrency(item.calc.grossPayCents, bookCurrency) },
              { header: t('payrollModals.incomeTaxWH'), align: 'right', className: "py-2 px-3 font-mono text-[var(--muted)]", headClassName: "py-2 px-3", cell: (item) => formatCurrency(item.calc.employeeFederalTaxCents + item.calc.employeeStateTaxCents, bookCurrency) },
              { header: t('payrollModals.ficaMed'), align: 'right', className: "py-2 px-3 font-mono text-[var(--muted)]", headClassName: "py-2 px-3", cell: (item) => formatCurrency(item.calc.employeeFicaSocialSecurityCents + item.calc.employeeFicaMedicareCents, bookCurrency) },
              { header: t('payrollModals.netPay'), align: 'right', className: "py-2 px-3 font-mono font-bold text-[var(--pos)]", headClassName: "py-2 px-3", cell: (item) => formatCurrency(item.calc.netPayCents, bookCurrency) },
            ]}
          />
        </div>
      </div>

      {!postingOn && <p role="note" className="px-4 pt-3 text-xs text-[var(--muted)]">{role === 'owner' ? t('payrollModals.theseFiguresEstimatesSoPosting') : t('payrollModals.theseFiguresEstimatesSoPosting2')}</p>}
      <div className="p-4 border-t border-[var(--line)] bg-[var(--panel)] flex items-center justify-between">
        <button
          onClick={onClose}
          disabled={posting}
          aria-busy={posting}
          className="min-h-11 px-4 py-2 text-xs font-semibold text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg transition-colors cursor-pointer"
        >
          {t('directDepositDialog.cancel')}
        {posting && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
        <button
          type="button"
          onClick={onSubmit}
          disabled={posting || !canRunPayroll || !postingOn || staleTaxTable('us-federal-payroll', runPayDate) !== null}
          aria-busy={posting}
          title={!canRunPayroll ? t('payrollModals.ownersAccountantsPostPayRuns') : staleTaxTable('us-federal-payroll', runPayDate) ? t('payrollModals.payrollTaxTablesNeedUpdating') : postingOn ? undefined : t('payrollModals.postingEstimatedPayRunsOff')}
          className="min-h-11 px-4 py-2 text-xs font-semibold bg-[var(--contrast-bg)] hover:brightness-95 text-[var(--contrast-fg)] rounded-lg flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer disabled:opacity-50"
        >
          <Check aria-hidden="true" className="w-3.5 h-3.5" />
          {posting ? needsApproval ? t('payrollModals.sending') : t('payrollModals.posting') : needsApproval ? t('payrollModals.sendPayRunApproval') : t('payrollModals.postPayRunLedger')}
        </button>
      </div>
    </div>
  </div>
  );
};
