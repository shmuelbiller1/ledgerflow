import { useListText } from '../../lib/i18n/useListText';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { runCommand, commandErrorMessage, ServerCommandError } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { inlineRecordAdapter } from '../../lib/inlineRecordAdapter';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { EmployeeInlineDetails } from './EmployeeInlineDetails';
import { LocalTaxNotCalculatedNote } from './LocalTaxNotCalculatedNote';
import { useDialog } from '../../hooks/useDialog';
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
  Check
} from 'lucide-react';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { Labelled } from '../ui/Labelled';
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
import { RowTable } from '../ui/RowTable';
import { addEmployee } from '../../lib/recordWrites';

const PayrollViewContent: React.FC = () => {
  const employees = useLedgerStore(s => (s.employees || []) as Employee[]);
  const payRuns = useLedgerStore(s => (s.payRuns || []) as PayRun[]);
  const setPayRuns = useLedgerStore(s => s.setPayRuns);
  const accounts = useLedgerStore(s => s.accounts) as ChartAccount[];
  const baseCurrency = useLedgerStore(s => s.baseCurrency) || 'USD';
  useLedgerCollections('employees', 'payRuns');
  const getCurrentWorkspace = useAuthStore(s => s.getCurrentWorkspace);
  const user = useAuthStore(s => s.user);
  const currentWorkspace = getCurrentWorkspace();

  const listText = useListText();
  const [activeTab, setActiveTab] = useState<'runs' | 'employees'>('runs');
  const [isAddingEmployee, setIsAddingEmployee] = useState(false);
  const { dialogProps: overlay1DialogProps, titleId: overlay1TitleId } = useDialog(() => { if (!employeeSaving) setIsAddingEmployee(false); }, isAddingEmployee);
  const [isGeneratingRun, setIsGeneratingRun] = useState(false);
  const { dialogProps: overlay2DialogProps, titleId: overlay2TitleId } = useDialog(() => setIsGeneratingRun(false), isGeneratingRun);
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
    setSelectedBankAccountId(id => id || bankAccounts[0]?.id || '');
    setWagesAccountId(id => id || named(expenseAccounts, /wage|salar|payroll(?!.*tax)/i));
    setTaxExpenseAccountId(id => id || named(expenseAccounts, /payroll tax|employer tax/i) || named(expenseAccounts, /wage|salar|payroll/i));
    setLiabilitiesAccountId(id => id || named(liabilityAccounts, /payroll|wage|withhold|tax payable/i));
    setPostError('');
    setIsGeneratingRun(true);
  };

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
        ? `Pay run of ${formatDate(runPayDate)} sent for approval: an owner approves it before it is posted (${formatCurrency(data.costCents)} total cost).`
        : `Pay run of ${formatDate(runPayDate)} posted: ${formatCurrency(data.costCents)} total cost, ${formatCurrency(data.netCents)} paid out.`);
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
            <button onClick={() => setImportOpen(true)} className="min-h-11 px-3.5 py-2 text-xs font-semibold bg-[var(--elevated)] hover:bg-neutral-200 text-[var(--text)] rounded-lg border border-[var(--line)] cursor-pointer" id="import-payroll-btn">
              Import from payroll provider
            </button>
          )}
          <button
            disabled={!canWrite}
            onClick={() => { setEmployeeError(''); setIsAddingEmployee(true); }}
            className="px-3.5 py-2 text-xs font-semibold bg-[var(--elevated)] hover:bg-neutral-200 text-[var(--text)] rounded-lg flex items-center gap-1.5 transition-colors border border-[var(--line)] cursor-pointer"
            id="add-employee-btn"
          >
            <Plus aria-hidden="true" className="w-3.5 h-3.5" />
            Add Employee
          </button>
          <button
            onClick={openRun}
            disabled={employees.length === 0}
            className="px-4 py-2 text-xs font-semibold bg-neutral-900 hover:bg-neutral-800 text-white rounded-lg flex items-center gap-1.5 shadow-sm transition-colors disabled:opacity-50 cursor-pointer"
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
      <div className="p-3 bg-amber-50/80 border border-amber-200 rounded-lg text-amber-900 text-xs flex items-start gap-2.5">
        <AlertCircle aria-hidden="true" className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
        <div>
          <span className="font-bold">Statutory Note: </span>
          {PAYROLL_DISCLAIMER}
        </div>
      </div>

      {successMessage && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-lg text-emerald-800 text-sm flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 aria-hidden="true" className="w-4 h-4 text-[var(--pos)]" />
            <span>{successMessage}</span>
          </div>
          <button aria-label="Dismiss payroll confirmation" onClick={() => setSuccessMessage(null)} className="text-emerald-700 hover:text-emerald-900">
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
            <Briefcase aria-hidden="true" className="w-8 h-8 text-neutral-300 mx-auto mb-3" />
            <h2 className="text-sm font-semibold text-[var(--text)]">No Pay Runs Processed Yet</h2>
            <p className="text-xs text-[var(--muted)] mt-1 max-w-md mx-auto">
              Add employees to your roster and execute your first automated pay run to calculate deductions and post wages to the ledger.
            </p>
            <button
              onClick={openRun}
              disabled={employees.length === 0}
              className="mt-4 px-4 py-2 text-xs font-semibold bg-neutral-900 text-white rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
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
            <Users aria-hidden="true" className="w-8 h-8 text-neutral-300 mx-auto mb-3" />
            <h2 className="text-sm font-semibold text-[var(--text)]">No Employees in Directory</h2>
            <p className="text-xs text-[var(--muted)] mt-1 max-w-md mx-auto">
              Add team members to calculate recurring payroll obligations, tax withholdings, and pay stubs.
            </p>
            <button
              disabled={!canWrite}
            onClick={() => { setEmployeeError(''); setIsAddingEmployee(true); }}
              className="mt-4 px-4 py-2 text-xs font-semibold bg-neutral-900 text-white rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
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
                      <div className="text-[11px] text-[var(--muted)]">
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
                        {isHourly(emp) ? '' : formatCurrency(emp.salaryCents || 0)}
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
                        {formatCurrency(est.netPayCents)}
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
                          <div>{formatCurrency(ytd.get(emp.id)!.grossCents)} gross</div>
                          <div className="text-[10px] text-[var(--muted)]">
                            {formatCurrency(ytd.get(emp.id)!.withheldCents)} withheld · {formatCurrency(ytd.get(emp.id)!.netCents)} net · {ytd.get(emp.id)!.runs} run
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
                      <span className="inline-block px-2 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full text-[10px] font-semibold">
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
              <ul className="mt-2 divide-y divide-neutral-100">
                {necList.map(c => (
                  <li key={c.employeeId} className="py-1.5 flex justify-between"><span>{c.name}</span><span className="font-mono">{formatCurrency(c.paidCents)}</span></li>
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
        <div {...overlay1DialogProps} className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-md w-full overflow-hidden border border-[var(--line)]">
            <div className="p-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--panel)]">
              <h2 id={overlay1TitleId} className="text-sm font-bold text-[var(--text)]">Add Employee to Roster</h2>
              <button disabled={employeeSaving} aria-label="Close employee dialog" onClick={() => setIsAddingEmployee(false)} className="p-1.5 text-[var(--muted)] hover:text-[var(--text)] rounded-md">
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
                      maxLength={2}
                      placeholder="CA / NY / TX"
                      value={empState}
                      onChange={e => setEmpState(e.target.value.toUpperCase())}
                      className="w-full p-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-neutral-500 focus:outline-hidden uppercase"
                    />
                  </Labelled>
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
                  onClick={() => setIsAddingEmployee(false)}
                  disabled={employeeSaving}
                  className="px-4 py-2 text-xs font-semibold text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSaveEmployee}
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
      )}

      {/* Generate Pay Run Modal & Preview */}
      {isGeneratingRun && (
        <div {...overlay2DialogProps} className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-[var(--line)]">
            <div className="p-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--panel)]">
              <div>
                <h2 id={overlay2TitleId} className="text-base font-bold text-[var(--text)]">Execute Pay Run</h2>
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  Preview withholding taxes and post balanced journal entries to the ledger.
                </p>
              </div>
              <button aria-label="Close payroll run dialog" onClick={() => setIsGeneratingRun(false)} className="p-1.5 text-[var(--muted)] hover:text-[var(--text)] rounded-md">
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
              </div>
              {postError && <p role="alert" className="text-rose-700">{postError}</p>}

              {/* Calculation Summary KPIs */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-[var(--panel)] p-3 rounded-lg border border-[var(--line)]">
                <div>
                  <div className="text-[11px] text-[var(--muted)]">Gross Wages</div>
                  <div className="font-mono font-bold text-[var(--text)]">{formatCurrency(calculatedPayRun.totalGrossCents)}</div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--muted)]">Employee Withholdings</div>
                  <div className="font-mono font-bold text-rose-600">{formatCurrency(calculatedPayRun.totalTaxWithheldCents)}</div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--muted)]">Employer Taxes</div>
                  <div className="font-mono font-bold text-rose-600">{formatCurrency(calculatedPayRun.totalEmployerTaxesCents)}</div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--muted)]">Net Distribution</div>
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
                  tableClassName="w-full text-left text-[11px]"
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
                onClick={() => setIsGeneratingRun(false)}
                className="px-4 py-2 text-xs font-semibold text-[var(--text)] hover:bg-neutral-200 rounded-lg transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handlePostPayRunToLedger()}
                disabled={posting || !canRunPayroll || !postingOn}
                title={!canRunPayroll ? 'Owners and accountants post pay runs' : postingOn ? undefined : 'Posting estimated pay runs is off'}
                className="px-4 py-2 text-xs font-semibold bg-neutral-900 hover:bg-neutral-800 text-white rounded-lg flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer disabled:opacity-50"
              >
                <Check aria-hidden="true" className="w-3.5 h-3.5" />
                {posting ? (needsApproval ? 'Sending…' : 'Posting…') : needsApproval ? 'Send the pay run for approval' : 'Post the pay run to the ledger'}
              </button>
            </div>
          </div>
        </div>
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
