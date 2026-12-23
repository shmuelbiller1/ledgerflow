import { staleTaxTable } from '../../lib/tax/taxTableLastDays';
import { useListText } from '../../lib/i18n/useListText';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { runCommand, commandErrorMessage, ServerCommandError } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { inlineRecordAdapter } from '../../lib/inlineRecordAdapter';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { EmployeeInlineDetails } from './EmployeeInlineDetails';
import { AddEmployeeModal, ExecutePayRunModal } from './PayrollModals';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { ChartAccount, Employee, PayRun } from '../../types';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { computePeriodPayroll, PAYROLL_DISCLAIMER, REGIONAL_TAX_LOOKUPS } from '../../lib/payroll-engine';
import { formatCurrency, formatDate, getLocalDateISO, readAmountCents } from '../../lib/utils';
import { isCashAccount } from '../../lib/txFilters';
import { contractorsToReport, necThresholdCents, yearToDate, ytdFicaWages } from '../../lib/payRunPosting';
import { useTimeout } from '../../hooks/useTimeout';
import { 
  Users, 
  Plus, 
  Play, 
  CheckCircle2, 
  AlertCircle, 
  Briefcase, 
  X,
} from 'lucide-react';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import PayRunApprovals from './PayRunApprovals';
import { TimeOffCell } from './TimeOffCell';
import { DeductionsCell } from './DeductionsCell';
import { PayRunHistory } from './PayRunHistory';
import { IsraelForm102Review } from './IsraelForm102Review';
import { UsW2Review } from './UsW2Review';
import PayrollImportDialog from './PayrollImportDialog';
import { HourlyPayCell } from './HourlyPayCell';
import { asPaidFor, hoursToPay, isHourly, type PayableTime } from '../../lib/hourlyPay';
import { isEmailShape } from '../../lib/textShape';
import { secureId } from '../../lib/secureId';
import { addEmployee } from '../../lib/recordWrites';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

const PayrollViewContent: React.FC = () => {
  const bookCurrency = useBookCurrency();
  const employees = useLedgerStore(s => (s.employees || []) as Employee[]);
  const payRuns = useLedgerStore(s => (s.payRuns || []) as PayRun[]);
  const setPayRuns = useLedgerStore(s => s.setPayRuns);
  const accounts = useLedgerStore(s => s.accounts) as ChartAccount[];
  const baseCurrency = useLedgerStore(s => s.baseCurrency) || openBooksCurrency();
  useLedgerCollections('employees', 'payRuns');
  const getCurrentWorkspace = useAuthStore(s => s.getCurrentWorkspace);
  const user = useAuthStore(s => s.user);
  const currentWorkspace = getCurrentWorkspace();

  const listText = useListText();
  const [activeTab, setActiveTab] = useState<'runs' | 'employees'>('runs');
  const [isAddingEmployee, setIsAddingEmployee] = useState(false);
  const [isGeneratingRun, setIsGeneratingRun] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const { setSafeTimeout } = useTimeout();

  const role = useCurrentRole();
  const canWrite = role !== 'viewer';
  // U-02: owners and accountants post pay runs (the server checks too)
  const canRunPayroll = role === 'owner' || role === 'accountant';
  // PY-01: estimated pay runs are posted only once an owner turned that on (Payroll → Approval)
  const postingOn = currentWorkspace?.payrollPosting === true;
  // U-10: with approval on, an accountant's run waits for an owner instead of posting
  const needsApproval = (currentWorkspace?.payrollApproval === true && role !== 'owner') || currentWorkspace?.twoPersonRule === true;
  const [employeeSaving, setEmployeeSaving] = useState(false);
  const [employeeError, setEmployeeError] = useState('');
  const employeeBusy = useRef(false);
  const employeeDraftIdentity = useRef<{ id: string; createdAt: string } | null>(null);

  // New employee form
  const [empName, setEmpName] = useState('');
  const [empEmail, setEmpEmail] = useState('');
  const [empRole, setEmpRole] = useState('');
  const [empSalary, setEmpSalary] = useState('');
  const [empFrequency, setEmpFrequency] = useState<Employee['payFrequency']>('Monthly');
  const [empStatus, setEmpStatus] = useState<Employee['filingStatus']>('Single');
  const [empWorkerType, setEmpWorkerType] = useState<'employee' | 'contractor'>('employee');
  const [empState, setEmpState] = useState('CA');
  const [empLocalTax, setEmpLocalTax] = useState(''); // PY-01: a city's income tax applies only by residency or work location
  const localTaxCity = REGIONAL_TAX_LOOKUPS[empState]?.cityCode ? REGIONAL_TAX_LOOKUPS[empState] : undefined;

  const resetEmployeeDraft = () => {
    employeeDraftIdentity.current = null;
    setEmpName('');
    setEmpEmail('');
    setEmpRole('');
    setEmpSalary('');
    setEmpFrequency('Monthly');
    setEmpStatus('Single');
    setEmpWorkerType('employee');
    setEmpState('CA');
    setEmpLocalTax('');
    setEmployeeError('');
  };

  const employeeDirty =
    isAddingEmployee &&
    (empName.trim() !== '' ||
      empEmail.trim() !== '' ||
      empRole.trim() !== '' ||
      empSalary.trim() !== '' ||
      empFrequency !== 'Monthly' ||
      empStatus !== 'Single' ||
      empWorkerType !== 'employee' ||
      empState !== 'CA' ||
      empLocalTax !== '');

  const closeEmployeeModal = useGuardedClose(
    employeeDirty,
    'employee',
    () => {
      if (employeeSaving) return;
      resetEmployeeDraft();
      setIsAddingEmployee(false);
    },
    isAddingEmployee,
  );
  const { dialogProps: overlay1DialogProps, titleId: overlay1TitleId } = useDialog(closeEmployeeModal, isAddingEmployee);

  // Pay run generation form
  const [runPayDate, setRunPayDate] = useState(getLocalDateISO());
  const [selectedBankAccountId, setSelectedBankAccountId] = useState<string>('');
  // U-07: whom this run pays
  const [runSchedule, setRunSchedule] = useState<'all' | Employee['payFrequency']>('all');
  const [wagesAccountId, setWagesAccountId] = useState('');
  const [taxExpenseAccountId, setTaxExpenseAccountId] = useState('');
  const [liabilitiesAccountId, setLiabilitiesAccountId] = useState('');
  const [posting, setPosting] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [postError, setPostError] = useState('');
  const [runBaseline, setRunBaseline] = useState(() => ({
    runPayDate: getLocalDateISO(),
    runSchedule: 'all' as 'all' | Employee['payFrequency'],
    selectedBankAccountId: '',
    wagesAccountId: '',
    taxExpenseAccountId: '',
    liabilitiesAccountId: '',
  }));
  // U-03: what this year's posted pay runs paid each employee
  const thisYear = getLocalDateISO().slice(0, 4);
  const ytd = useMemo(() => yearToDate(payRuns as Parameters<typeof yearToDate>[0], thisYear), [payRuns, thisYear]);
  const necList = useMemo(() => contractorsToReport(payRuns as Parameters<typeof contractorsToReport>[0], thisYear), [payRuns, thisYear]);
  const usable = accounts.filter(a => !a.isArchived);
  const typeOf = (a: ChartAccount) => String(a.type).toLowerCase();
  const bankAccounts = usable.filter(a => typeOf(a) === 'asset' && isCashAccount(a));
  const expenseAccounts = usable.filter(a => ['expense', 'cost_of_goods'].includes(typeOf(a)));
  const liabilityAccounts = usable.filter(a => typeOf(a) === 'liability');
  const openRun = () => {
    // suggested by name; every one can be changed, none is invented
    const named = (list: ChartAccount[], pattern: RegExp) => list.find(a => pattern.test(a.name))?.id || '';
    const nextBank = selectedBankAccountId || bankAccounts[0]?.id || '';
    const nextWages = wagesAccountId || named(expenseAccounts, /wage|salar|payroll(?!.*tax)/i);
    const nextTaxExpense = taxExpenseAccountId || named(expenseAccounts, /payroll tax|employer tax/i) || named(expenseAccounts, /wage|salar|payroll/i);
    const nextLiabilities = liabilitiesAccountId || named(liabilityAccounts, /payroll|wage|withhold|tax payable/i);
    setSelectedBankAccountId(nextBank);
    setWagesAccountId(nextWages);
    setTaxExpenseAccountId(nextTaxExpense);
    setLiabilitiesAccountId(nextLiabilities);
    setRunBaseline({
      runPayDate,
      runSchedule,
      selectedBankAccountId: nextBank,
      wagesAccountId: nextWages,
      taxExpenseAccountId: nextTaxExpense,
      liabilitiesAccountId: nextLiabilities,
    });
    setPostError('');
    setIsGeneratingRun(true);
  };

  const runDirty =
    isGeneratingRun &&
    (runPayDate !== runBaseline.runPayDate ||
      runSchedule !== runBaseline.runSchedule ||
      selectedBankAccountId !== runBaseline.selectedBankAccountId ||
      wagesAccountId !== runBaseline.wagesAccountId ||
      taxExpenseAccountId !== runBaseline.taxExpenseAccountId ||
      liabilitiesAccountId !== runBaseline.liabilitiesAccountId);

  const closePayRunModal = useGuardedClose(
    runDirty,
    'pay run',
    () => {
      if (!posting) setIsGeneratingRun(false);
    },
    isGeneratingRun,
  );
  const { dialogProps: overlay2DialogProps, titleId: overlay2TitleId } = useDialog(closePayRunModal, isGeneratingRun);

  // U-11: approved time not paid yet, for hourly employees (read when there are any)
  const anyHourly = employees.some(isHourly);
  const [payableTime, setPayableTime] = useState<PayableTime[]>([]);
  useEffect(() => {
    if (!anyHourly || !currentWorkspace?.id || !canRunPayroll) return;
    let live = true;
    (async () => {
      const answer = await runCommand<{ entries?: PayableTime[] }>({ path: `/api/v1/workspaces/${encodeURIComponent(currentWorkspace.id)}/time` });
      return answer.entries || [];
    })().then(list => { if (live) setPayableTime(list); }).catch((err) => { console.warn('[PayrollView] Could not load payable time entries:', err); });
    return () => { live = false; };
  }, [anyHourly, currentWorkspace?.id, canRunPayroll]);

  // Auto-calculated pay run preview
  const calculatedPayRun = useMemo(() => {
    const hours = hoursToPay(employees, payableTime, runPayDate);
    const activeEmployees = employees.filter(e => e.status !== 'Terminated' && (runSchedule === 'all' || e.payFrequency === runSchedule) && (!isHourly(e) || (hours.get(e.id)?.minutes || 0) > 0));
    let totalGrossCents = 0;
    let totalNetCents = 0;
    let totalTaxWithheldCents = 0;
    let totalEmployerTaxesCents = 0;

    // A-295: past the last verified payroll table no figures are worked out (the last year is not reused);
    // the run screen says the tables need updating, and the server refuses to post such a run
    if (staleTaxTable('us-federal-payroll', runPayDate)) return { items: [] as { employee: Employee; calc: ReturnType<typeof computePeriodPayroll> }[], totalGrossCents: 0, totalNetCents: 0, totalTaxWithheldCents: 0, totalEmployerTaxesCents: 0, totalCostCents: 0 };
    const breakdownItems = [];
    // PY-01: the same year to date the server posts on, so the capped taxes shown are the ones that will post
    const ficaYtd = ytdFicaWages(payRuns as Parameters<typeof ytdFicaWages>[0], runPayDate);
    for (const emp of activeEmployees) {
      const calc = computePeriodPayroll(isHourly(emp) ? asPaidFor(emp, hours.get(emp.id)?.minutes || 0) : emp, runPayDate, ficaYtd.get(emp.id) || 0);
      totalGrossCents += calc.grossPayCents;
      totalNetCents += calc.netPayCents;
      totalTaxWithheldCents += calc.totalWithholdingCents;
      totalEmployerTaxesCents += calc.totalEmployerTaxCents;

      breakdownItems.push({ employee: emp, calc });
    }

    return {
      items: breakdownItems,
      totalGrossCents,
      totalNetCents,
      totalTaxWithheldCents,
      totalEmployerTaxesCents,
      totalCostCents: totalGrossCents + totalEmployerTaxesCents
    };
  }, [employees, runPayDate, runSchedule, payableTime, payRuns]);

  const handleSaveEmployee = async () => {
    if (!empName || !empSalary || employeeBusy.current) return;
    const session = inlineRecordAdapter.session();
    if (!session?.writable) { setEmployeeError('Your workspace role cannot add employees.'); return; }

    const salaryCents = readAmountCents(empSalary, { currency: currentWorkspace?.currency }) ?? Number.NaN; // review #1062: the books' minor units
    if (!Number.isSafeInteger(salaryCents) || salaryCents < 0) { setEmployeeError('Enter a valid annual salary.'); return; }
    if (empEmail && !isEmailShape(empEmail)) { setEmployeeError('Enter a valid email address.'); return; }
    if (!employeeDraftIdentity.current) {
      const id = secureId('emp_');
      if (!id) { setEmployeeError('Could not create a secure employee ID in this browser.'); return; }
      employeeDraftIdentity.current = { id, createdAt: new Date().toISOString() };
    }
    const identity = employeeDraftIdentity.current;
    const newEmp: Employee = {
      id: identity.id,
      uid: session.uid,
      workspaceId: session.workspaceId,
      name: empName,
      email: empEmail || undefined,
      role: empRole || 'Team Member',
      salaryCents,
      payFrequency: empFrequency,
      filingStatus: empStatus,
      workerType: empWorkerType,
      state: empState,
      ...(localTaxCity && empLocalTax === localTaxCity.cityCode ? { localTaxCode: empLocalTax } : {}),
      status: 'Active',
      createdAt: identity.createdAt
    };

    employeeBusy.current = true; setEmployeeSaving(true); setEmployeeError('');
    try {
      await addEmployee(newEmp.workspaceId, { ...newEmp });
      const current = inlineRecordAdapter.session();
      if (!current?.writable || current.uid !== session.uid || current.workspaceId !== session.workspaceId) throw new Error('Workspace changed. Reopen the roster.');
      useLedgerStore.setState(state => ({ employees: [...state.employees.filter(employee => employee.id !== newEmp.id), newEmp] }));
      employeeDraftIdentity.current = null;
      setIsAddingEmployee(false);
      setEmpName(''); setEmpEmail(''); setEmpRole(''); setEmpSalary('');
      setSuccessMessage(`Added employee "${newEmp.name}" to roster.`);
      setSafeTimeout(() => setSuccessMessage(null), 4000);
    } catch (error) { setEmployeeError(error instanceof Error ? error.message : 'Could not save the employee. Your draft is retained.'); }
    finally { employeeBusy.current = false; setEmployeeSaving(false); }
  };

  const handlePostPayRunToLedger = async (again = false) => {
    if (calculatedPayRun.items.length === 0 || !currentWorkspace?.id) return;
    if (!selectedBankAccountId || !wagesAccountId || !taxExpenseAccountId || !liabilitiesAccountId) {
      setPostError('Choose the bank account, the wages and payroll tax expense accounts and the payroll liabilities account.');
      return;
    }
    setPosting(true);
    setPostError('');
    try {
      let data: PayRunAnswer;
      try {
        data = await runCommand<PayRunAnswer>({
          path: `/api/v1/workspaces/${encodeURIComponent(currentWorkspace.id)}/pay-runs`,
          method: 'POST',
          body: { date: runPayDate, bankAccountId: selectedBankAccountId, wagesAccountId, taxExpenseAccountId, liabilitiesAccountId, ...(runSchedule !== 'all' ? { schedule: runSchedule } : {}), ...(again ? { again } : {}) } });
      } catch (err) {
        // a 409 here is not a failure: it is the server saying a pay run for this date is already
        // posted or waiting, and asking whether a second one is really wanted. That question keeps
        // its own wording, so it is caught before the generic message.
        if (err instanceof ServerCommandError && err.status === 409 && !again && /already (posted|waiting)/.test(err.message)) {
          if (window.confirm(`${err.message}. ${needsApproval ? 'Prepare' : 'Post'} another pay run on ${runPayDate}?`)) { setPosting(false); await handlePostPayRunToLedger(true); }
          return;
        }
        throw err;
      }
      const waits = data.awaitingApproval === true;
      const record: PayRun = {
        id: data.payRunId, uid: user?.uid || '', workspaceId: currentWorkspace.id, date: runPayDate, totalAmountCents: data.costCents,
        employeeCount: (data.employees || []).length, status: waits ? 'awaiting_approval' : 'processed', createdAt: new Date().toISOString(),
        ...(waits ? { submittedByEmail: user?.email || '' } : { transactionId: data.transactionId }),
        schedule: runSchedule, employees: data.employees || [], grossCents: data.grossCents, netCents: data.netCents, withheldCents: data.withheldCents,
        employerTaxCents: data.employerTaxCents, deductionsCents: data.deductionsCents };
      setPayRuns([...payRuns.filter(r => r.id !== record.id), record]);
      setIsGeneratingRun(false);
      setSuccessMessage(waits
        ? `Pay run of ${formatDate(runPayDate)} sent for approval: an owner approves it before it is posted (${formatCurrency(data.costCents, bookCurrency)} total cost).`
        : `Pay run of ${formatDate(runPayDate)} posted: ${formatCurrency(data.costCents, bookCurrency)} total cost, ${formatCurrency(data.netCents, bookCurrency)} paid out.`);
      setSafeTimeout(() => setSuccessMessage(null), 5000);
    } catch (err) {
      setPostError(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      setPosting(false);
    }
  };

  return (
    <div className="space-y-6 max-w-6xl mx-auto p-4 sm:p-6" id="payroll-view">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--line)] pb-5">
        <div>
          <h1 className="text-xl font-bold text-[var(--text)] flex items-center gap-2">
            <Users aria-hidden="true" className="w-5 h-5 text-[var(--text)]" />
            Payroll & Compensation Engine
          </h1>
          <p className="text-sm text-[var(--muted)] mt-1">
            Progressive gross-to-net calculations, statutory tax withholding schedules, and atomic general ledger postings.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {canRunPayroll && (
            <button onClick={() => setImportOpen(true)} className="min-h-11 px-3.5 py-2 text-xs font-semibold bg-[var(--elevated)] hover:bg-[var(--elevated)] text-[var(--text)] rounded-lg border border-[var(--line)] cursor-pointer" id="import-payroll-btn">
              Import from payroll provider
            </button>
          )}
          <button
            disabled={!canWrite}
            onClick={() => { setEmployeeError(''); setIsAddingEmployee(true); }}
            className="px-3.5 py-2 text-xs font-semibold bg-[var(--elevated)] hover:bg-[var(--elevated)] text-[var(--text)] rounded-lg flex items-center gap-1.5 transition-colors border border-[var(--line)] cursor-pointer"
            id="add-employee-btn"
          >
            <Plus aria-hidden="true" className="w-3.5 h-3.5" />
            Add Employee
          </button>
          <button
            onClick={openRun}
            disabled={employees.length === 0}
            className="px-4 py-2 text-xs font-semibold bg-[var(--contrast-bg)] hover:brightness-95 text-[var(--contrast-fg)] rounded-lg flex items-center gap-1.5 shadow-sm transition-colors disabled:opacity-50 cursor-pointer"
            id="create-pay-run-btn"
          >
            <Play aria-hidden="true" className="w-3.5 h-3.5" />
            Generate Pay Run
          </button>
        </div>
      </div>

      {importOpen && currentWorkspace && (
        <PayrollImportDialog workspaceId={currentWorkspace.id} accounts={usable} dimensions={currentWorkspace.dimensions || []} currency={currentWorkspace.currency} onClose={() => setImportOpen(false)} />
      )}

      {/* Statutory Disclaimer Banner */}
      <div className="p-3 bg-[var(--warn-soft)] border border-[var(--warn-line)] rounded-lg text-[var(--warn)] text-xs flex items-start gap-2.5">
        <AlertCircle aria-hidden="true" className="w-4 h-4 text-[var(--warn)] shrink-0 mt-0.5" />
        <div>
          <span className="font-bold">Statutory Note: </span>
          {PAYROLL_DISCLAIMER}
        </div>
      </div>

      {successMessage && (
        <div className="p-4 bg-[var(--pos)]/10 border border-[var(--pos)]/30 rounded-lg text-[var(--pos)] text-sm flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 aria-hidden="true" className="w-4 h-4 text-[var(--pos)]" />
            <span>{successMessage}</span>
          </div>
          <button aria-label="Dismiss payroll confirmation" onClick={() => setSuccessMessage(null)} className="text-[var(--pos)] hover:text-[var(--pos)]">
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Tab Switcher */}
      <div className="flex border-b border-[var(--line)] bg-[var(--elevated)]/60 p-1 rounded-lg w-fit">
        <button
          onClick={() => setActiveTab('runs')}
          className={`px-4 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
            activeTab === 'runs' ? 'bg-[var(--surface)] text-[var(--text)] shadow-xs' : 'text-[var(--muted)] hover:text-[var(--text)]'
          }`}
        >
          Pay Runs History ({payRuns.length})
        </button>
        <button
          onClick={() => setActiveTab('employees')}
          className={`px-4 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
            activeTab === 'employees' ? 'bg-[var(--surface)] text-[var(--text)] shadow-xs' : 'text-[var(--muted)] hover:text-[var(--text)]'
          }`}
        >
          Employee Directory ({employees.length})
        </button>
      </div>

      {activeTab === 'runs' && <PayRunApprovals />}

      {/* Main Content */}
      {activeTab === 'runs' ? (
        payRuns.length === 0 ? (
          <div className="text-center py-12 bg-[var(--surface)] rounded-lg border border-[var(--line)] p-6">
            <Briefcase aria-hidden="true" className="w-8 h-8 text-[var(--faint)] mx-auto mb-3" />
            <h2 className="text-sm font-semibold text-[var(--text)]">No Pay Runs Processed Yet</h2>
            <p className="text-xs text-[var(--muted)] mt-1 max-w-md mx-auto">
              Add employees to your roster and execute your first automated pay run to calculate deductions and post wages to the ledger.
            </p>
            <button
              onClick={openRun}
              disabled={employees.length === 0}
              className="mt-4 px-4 py-2 text-xs font-semibold bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <Play aria-hidden="true" className="w-3.5 h-3.5" />
              Generate First Pay Run
            </button>
          </div>
        ) : (
          <PayRunHistory payRuns={payRuns} canRunPayroll={canRunPayroll}
            onDone={message => { setPostError(''); setSuccessMessage(message); setSafeTimeout(() => setSuccessMessage(null), 5000); }}
            onError={message => { setSuccessMessage(null); setPostError(message); }} />
        )
      ) : (
        employees.length === 0 ? (
          <div className="text-center py-12 bg-[var(--surface)] rounded-lg border border-[var(--line)] p-6">
            <Users aria-hidden="true" className="w-8 h-8 text-[var(--faint)] mx-auto mb-3" />
            <h2 className="text-sm font-semibold text-[var(--text)]">No Employees in Directory</h2>
            <p className="text-xs text-[var(--muted)] mt-1 max-w-md mx-auto">
              Add team members to calculate recurring payroll obligations, tax withholdings, and pay stubs.
            </p>
            <button
              disabled={!canWrite}
            onClick={() => { setEmployeeError(''); setIsAddingEmployee(true); }}
              className="mt-4 px-4 py-2 text-xs font-semibold bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus aria-hidden="true" className="w-3.5 h-3.5" />
              Add Employee
            </button>
          </div>
        ) : (
          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-lg overflow-hidden shadow-xs">
            <TanStackDataGrid
              data={employees.map((emp) => {
                const est = computePeriodPayroll(emp);
                return { emp, est };
              })}
              getRowId={({ emp }) => emp.id}
              caption={listText('Employees')}
              columnScope="payroll"
              columnLabel={listText('Employees')}
              rowHeaderColumn="employee"
              hidePaginationOnSinglePage

              columns={[
                {
                  id: 'employee', header: listText('Employee'), accessorFn: ({ emp }) => emp.name,
                  cell: ({ row: { original: { emp } } }) => <EmployeeInlineDetails employee={emp} />,
                },
                {
                  id: 'role', header: listText('Role & State'), accessorFn: ({ emp }) => emp.state,
                  cell: ({ row: { original: { emp } } }) => (
                    <>
                      <span className="sr-only">Role is editable beside the employee name</span>
                      <div className="text-xs text-[var(--muted)]">
                        {emp.workerType === 'contractor' ? (
                          'Contractor · nothing withheld'
                        ) : (
                          <>
                            {emp.state || 'CA'} &bull; {emp.filingStatus || 'Single'}
                          </>
                        )}
                      </div>
                    </>
                  ),
                },
                {
                  id: 'frequency', header: listText('Frequency'), accessorFn: ({ emp }) => emp.payFrequency,
                  cell: ({ row: { original: { emp } } }) => emp.payFrequency,
                },
                {
                  id: 'gross', header: listText('Annual Gross'), accessorFn: ({ emp }) => emp.salaryCents,
                  cell: ({ row: { original: { emp } } }) => (
                    <div className="text-right font-mono font-medium text-[var(--text)]">
                      <>
                        {isHourly(emp) ? '' : formatCurrency(emp.salaryCents || 0, bookCurrency)}
                        <div>
                          <HourlyPayCell employee={emp} canWrite={canWrite} />
                        </div>
                      </>
                    </div>
                  ),
                },
                {
                  id: 'net', header: listText('Period Net Pay'), accessorFn: ({ est }) => est.netPayCents,
                  cell: ({ row: { original: { emp, est } } }) => (
                    <div className="text-right font-mono font-bold text-[var(--pos)]">
                      <>
                        {formatCurrency(est.netPayCents, bookCurrency)}
                        <div className="font-normal">
                          <DeductionsCell employee={emp} canWrite={canWrite} />
                        </div>
                      </>
                    </div>
                  ),
                },
                {
                  id: 'paid', header: listText('Paid in {year}', { year: thisYear }), accessorFn: ({ emp }) => ytd.get(emp.id)?.grossCents,
                  cell: ({ row: { original: { emp } } }) => (
                    <div className="text-right font-mono text-[var(--text)]">
                      {ytd.get(emp.id) ? (
                        <>
                          <div>{formatCurrency(ytd.get(emp.id)!.grossCents, bookCurrency)} gross</div>
                          <div className="text-xs text-[var(--muted)]">
                            {formatCurrency(ytd.get(emp.id)!.withheldCents, bookCurrency)} withheld · {formatCurrency(ytd.get(emp.id)!.netCents, bookCurrency)} net · {ytd.get(emp.id)!.runs} run
                            {ytd.get(emp.id)!.runs === 1 ? '' : 's'}
                          </div>
                        </>
                      ) : (
                        <span className="text-[var(--muted)]">nothing yet</span>
                      )}
                    </div>
                  ),
                },
                {
                  id: 'timeOff',
                  header: listText('Time off'),
                  cell: ({ row: { original: { emp } } }) => (
                    <div className="text-right">
                      <TimeOffCell employee={emp} runs={payRuns} canWrite={canWrite} />
                    </div>
                  ),
                },
                {
                  id: 'status', header: listText('Status'), accessorFn: ({ emp }) => emp.status,
                  cell: ({ row: { original: { emp } } }) => (
                    <div className="text-center">
                      <span className="inline-block px-2 py-0.5 bg-[var(--pos)]/10 text-[var(--pos)] border border-[var(--pos)]/30 rounded-full text-xs font-semibold">
                        {emp.status}
                      </span>
                    </div>
                  ),
                },
              ]}
            />
          {necList.length > 0 && (
            <section aria-labelledby="nec-title" className="border-t border-[var(--line)] p-4 text-xs">
              <h2 id="nec-title" className="text-sm font-semibold text-[var(--text)]">1099-NEC for {thisYear}</h2>
              <p className="text-[var(--muted)] mt-0.5">{necThresholdCents(thisYear) !== undefined ? `Contractors paid ${formatCurrency(necThresholdCents(thisYear)!, 'USD')} or more this year by posted pay runs (the IRS 1099-NEC threshold for ${thisYear}); each needs a 1099-NEC.` : `No IRS 1099-NEC threshold is recorded for ${thisYear} yet, so every contractor paid by posted pay runs is listed for review.`}</p>
              <ul className="mt-2 divide-y divide-[var(--line)]">
                {necList.map(c => (
                  <li key={c.employeeId} className="py-1.5 flex justify-between"><span>{c.name}</span><span className="font-mono">{formatCurrency(c.paidCents, bookCurrency)}</span></li>
                ))}
              </ul>
            </section>
          )}
          </div>
        )
      )}

      {activeTab === 'runs' && <IsraelForm102Review payRuns={payRuns} homeCurrency={baseCurrency} />}
      {activeTab === 'runs' && <UsW2Review key={currentWorkspace?.id || 'none'} payRuns={payRuns} homeCurrency={baseCurrency} />}

      {/* Add Employee Modal */}
      {isAddingEmployee && (
        <AddEmployeeModal
          dialogProps={overlay1DialogProps}
          titleId={overlay1TitleId}
          employeeSaving={employeeSaving}
          canWrite={canWrite}
          empName={empName}
          setEmpName={setEmpName}
          empEmail={empEmail}
          setEmpEmail={setEmpEmail}
          empRole={empRole}
          setEmpRole={setEmpRole}
          empSalary={empSalary}
          setEmpSalary={setEmpSalary}
          empFrequency={empFrequency}
          setEmpFrequency={setEmpFrequency}
          empWorkerType={empWorkerType}
          setEmpWorkerType={setEmpWorkerType}
          empStatus={empStatus}
          setEmpStatus={setEmpStatus}
          empState={empState}
          setEmpState={setEmpState}
          localTaxCity={localTaxCity}
          empLocalTax={empLocalTax}
          setEmpLocalTax={setEmpLocalTax}
          employeeError={employeeError}
          onClose={closeEmployeeModal}
          onSave={handleSaveEmployee}
        />
      )}

      {/* Generate Pay Run Modal & Preview */}
      {isGeneratingRun && (
        <ExecutePayRunModal
          dialogProps={overlay2DialogProps}
          titleId={overlay2TitleId}
          runPayDate={runPayDate}
          setRunPayDate={setRunPayDate}
          runSchedule={runSchedule}
          setRunSchedule={setRunSchedule}
          selectedBankAccountId={selectedBankAccountId}
          setSelectedBankAccountId={setSelectedBankAccountId}
          wagesAccountId={wagesAccountId}
          setWagesAccountId={setWagesAccountId}
          taxExpenseAccountId={taxExpenseAccountId}
          setTaxExpenseAccountId={setTaxExpenseAccountId}
          liabilitiesAccountId={liabilitiesAccountId}
          setLiabilitiesAccountId={setLiabilitiesAccountId}
          bankAccounts={bankAccounts}
          expenseAccounts={expenseAccounts}
          liabilityAccounts={liabilityAccounts}
          postError={postError}
          calculatedPayRun={calculatedPayRun}
          postingOn={postingOn}
          role={role}
          posting={posting}
          canRunPayroll={canRunPayroll}
          needsApproval={needsApproval}
          onClose={closePayRunModal}
          onSubmit={() => void handlePostPayRunToLedger()}
        />
      )}
    </div>
  );
};


export const PayrollView: React.FC = () => {
  const uid = useAuthStore(state => state.user?.uid), workspace = useAuthStore(state => state.currentWorkspaceId);
  const role = useCurrentRole();
  if (role === 'viewer') return <section className="p-4 text-[var(--text)]"><h1 className="text-xl font-bold">Payroll</h1><p className="mt-2">Payroll records are restricted to book writers. Ask an authorized person for payroll details.</p></section>;
  return <PayrollViewContent key={`${uid}:${workspace}`} />;
};

/** What posting a pay run answers: the run it made, or that an owner has to approve it first. */
interface PayRunAnswer {
  message?: string;
  payRunId: string;
  costCents: number;
  awaitingApproval?: boolean;
  transactionId?: string;
  employees?: PayRun['employees'];
  grossCents: number;
  netCents: number;
  withheldCents: number;
  employerTaxCents: number;
  deductionsCents: number;
}

export default PayrollView;
