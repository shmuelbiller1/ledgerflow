import { LinkedRecordBoundary } from '../common/LinkedRecordPage';
/**
 * Loans (A-2, K-30, AI #3): a loan the workspace owes, its schedule, and the two things it posts.
 *
 * The record and the schedule are pure (`src/lib/loans.ts`, `src/lib/loanSchedule.ts`). Creating a
 * loan is just a record — nothing is posted until money actually moves. Both movements go through
 * `POST /api/v1/transactions`, the same route every other posting screen uses, so the server
 * validates the entry and the period lock applies; the entry carries the loan's own reference
 * (`LOAN-…`) so the balance can be read straight back out of the ledger and compared with the
 * schedule. The screen never invents an account: the pickers list the workspace's own chart and a
 * loan is refused when the right account is missing.
 *
 * Viewer role: can read everything, posts nothing.
 */
import { RowTable } from '../ui/RowTable';
import { useOlderEntries } from '../../hooks/useOlderEntries';
import { OlderEntriesNote } from '../common/OlderEntriesNote';
import { runCommand, ServerCommandError } from '../../lib/runCommand';
import React, { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, BadgeCheck, Banknote, CalendarClock, CheckCircle2, Plus, X } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { recordLoanPayment } from '../../lib/recordWrites';
import { secureId } from '../../lib/secureId';
import { addToDateISO, cn, formatCurrency, getLocalDateISO, readAmountCents, formatDate } from '../../lib/utils';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { buildLoanSchedule, nextInstallment, scheduleBalanceCents, scheduleInterestPaidCents } from '../../lib/loanSchedule';
import type { LoanInstallment, LoanSchedule } from '../../lib/loanSchedule';
import {
  createLoanDisbursementEntry,
  createLoanPaymentEntry,
  entryBelongsToLoan,
  formatLoanRate,
  loanArrivalUndone,
  loanBankChoices,
  loanEntryId,
  loanInterestChoices,
  loanLedgerCents,
  loanLiabilityChoices,
  loanProblem,
  newLoanReference,
  recordedInstallments,
} from '../../lib/loans';
import type { Loan, LoanDraft } from '../../lib/loans';
import type { ChartAccount, Transaction } from '../../types';

import { BRAND_NAME } from '../../config/brand';
import { useReportText } from '../reporting/useReportText';
import { financeWords } from '../../locales/areas/finance';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';
const inputClass = 'w-full p-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]';

const accountLabel = (a: ChartAccount) => (a.code ? `${a.code} · ${a.name}` : a.name);

/** What a loan looks like before it is saved. */
interface LoanForm {
  lender: string;
  principal: string;
  ratePercent: string;
  termMonths: string;
  startDate: string;
  firstPaymentDate: string;
  liabilityAccountId: string;
  interestAccountId: string;
  bankAccountId: string;
  note: string;
}

function emptyForm(): LoanForm {
  const today = getLocalDateISO();
  return {
    lender: '', principal: '', ratePercent: '', termMonths: '12',
    startDate: today, firstPaymentDate: addToDateISO(today, { months: 1 }),
    liabilityAccountId: '', interestAccountId: '', bankAccountId: '', note: '',
  };
}

function asDraft(form: LoanForm, currency?: string): LoanDraft {
  return {
    lender: form.lender,
    principalCents: form.principal.trim() ? readAmountCents(form.principal, { currency }) ?? Number.NaN : 0,
    annualRate: form.ratePercent.trim() ? Number(form.ratePercent) / 100 : Number.NaN,
    termMonths: Number(form.termMonths),
    startDate: form.startDate,
    firstPaymentDate: form.firstPaymentDate,
    liabilityAccountId: form.liabilityAccountId,
    interestAccountId: form.interestAccountId,
    bankAccountId: form.bankAccountId,
  };
}

/**
 * Post one entry through the ordinary server route and return its id. Nothing is written when the
 * server refuses (a locked period, a balance that is off, a missing account), so the caller only
 * records the payment after this resolves.
 */
async function postEntry(id: string, transaction: Partial<Transaction>): Promise<string> {
  // the entry's own id is what keeps the same payment from being booked twice (loanEntryId)
  try {
    await runCommand({
    path: '/api/v1/transactions',
    method: 'POST',
      headers: { 'x-operation-id': `${id}_${crypto.randomUUID()}` },
      body: {
        transaction: {
          ...transaction,
          id,
          status: 'completed',
          type: 'actual',
          isCleared: false,
          schemaVersion: '1.1',
          createdAt: new Date().toISOString(),
        },
      },
      });
  } catch (error) {
    // The ledger entry is committed and the id is known; only the answer was unreadable. Throwing here
    // would leave the installment unpaid in the schedule, and a retry posts a second entry.
    if (!(error instanceof ServerCommandError && error.accepted)) throw error;
  }
  return id;
}

/** The one sentence a loan reads as: size, rate, term, what is left. */
function loanSummary(loan: Loan, outstandingCents: number, money: (cents: number) => string): string {
  const term = loan.termMonths === 1 ? financeWords.t('loansView.1MonthlyPayment') : financeWords.t('loansView.monthlyPayments', { termMonths: loan.termMonths });
  return financeWords.t('loansView.fromStillOwed', { amount: money(loan.principalCents), lender: loan.lender, loanRate: formatLoanRate(loan.annualRate), term, amount2: money(outstandingCents) });
}

const LOAN_ENTRIES = { kind: 'loans' } as const;

function LoansView() {
  const words = useArea(financeWords);
  const reportText = useReportText();
  const { loading } = useLedgerCollections('loans');
  const dataHealth = useScreenDataHealth(['loans']);
  // selectors return the stored reference itself (a fresh `|| []` here would rebuild the memos)
  const loans = useLedgerStore(s => s.loans);
  const accounts = useLedgerStore(s => s.accounts);
  // the loan's own entries, those of closed years too: a payment is never offered twice
  const older = useOlderEntries(LOAN_ENTRIES);
  const role = useCurrentRole();
  const { addEntity } = useEntityOperations();
  const getCurrentWorkspace = useAuthStore(s => s.getCurrentWorkspace);
  const workspace = getCurrentWorkspace();
  const currency = workspace?.currency || openBooksCurrency();
  const money = (cents: number) => formatCurrency(cents, currency);
  const canWrite = role !== 'viewer';

  const [form, setForm] = useState<LoanForm>(emptyForm);
  const [formOpen, setFormOpen] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [openLoanId, setOpenLoanId] = useState('');
  const [paymentDates, setPaymentDates] = useState<Record<string, string>>({});
  const [notices, setNotices] = useState<Record<string, string>>({});

  const liabilityAccounts = useMemo(() => loanLiabilityChoices(accounts || []), [accounts]);
  const interestAccounts = useMemo(() => loanInterestChoices(accounts || []), [accounts]);
  const bankAccounts = useMemo(() => loanBankChoices(accounts || []), [accounts]);
  const chartReady = liabilityAccounts.length > 0 && interestAccounts.length > 0 && bankAccounts.length > 0;

  const schedules = useMemo(() => {
    const map = new Map<string, { schedule: LoanSchedule | null; problem: string | null }>();
    for (const loan of loans || []) {
      const result = buildLoanSchedule({
        principalCents: loan.principalCents,
        annualRate: loan.annualRate,
        termMonths: loan.termMonths,
        startDate: loan.startDate,
        firstPaymentDate: loan.firstPaymentDate,
      });
      map.set(loan.id, result.ok
        ? { schedule: result.schedule, problem: null }
        : { schedule: null, problem: result.problem });
    }
    return map;
  }, [loans]);

  const rows = loans || [];
  const chart = accounts || [];
  const ledger = older.entries;
  const account = (id: string) => chart.find(a => a.id === id);
  const openLoan = rows.find(l => l.id === openLoanId) || rows[0];

  const set = (patch: Partial<LoanForm>) => {
    setForm(current => ({ ...current, ...patch }));
    setRefused(null);
  };

  const saveLoan = async () => {
    const draft = asDraft(form, currency);
    const problem = loanProblem(draft, chart);
    if (problem) { setRefused(problem); return; }
    setBusy(true);
    try {
      // the record's id is minted here and handed to `addEntity`, which writes the row
      const id = secureId('loan-');
      if (!id) throw new Error(words('loansView.secureRandomIdentifiersUnavailable'));
      const record: Loan = {
        id,
        uid: workspace?.uid,
        workspaceId: workspace?.id || '',
        lender: draft.lender.trim(),
        principalCents: draft.principalCents,
        annualRate: draft.annualRate,
        termMonths: draft.termMonths,
        startDate: draft.startDate,
        firstPaymentDate: draft.firstPaymentDate,
        liabilityAccountId: draft.liabilityAccountId,
        interestAccountId: draft.interestAccountId,
        bankAccountId: draft.bankAccountId,
        currency,
        reference: newLoanReference(id),
        ...(form.note.trim() ? { note: form.note.trim() } : {}),
        payments: [],
      };
      // addEntity stamps id/uid/workspaceId/createdAt and reports a refusal the usual way
      const saved = await addEntity('loans', record, words('loansView.fromSaved', { amount: money(record.principalCents), lender: record.lender }));
      if (!saved) throw new Error(words('loansView.nothingWasSavedIfWorkspace'));
      setOpenLoanId(id);
      setForm(emptyForm());
      setFormOpen(false);
      setRefused(null);
    } catch (error) {
      setRefused(error instanceof Error ? error.message : words('loansView.loanCouldNotBeSaved'));
    } finally {
      setBusy(false);
    }
  };

  const recordMoneyArriving = async (loan: Loan) => {
    const bank = account(loan.bankAccountId);
    const liability = account(loan.liabilityAccountId);
    if (!bank || !liability) { toast.error(words('loansView.loanPointsAccountNoLonger')); return; }
    setBusy(true);
    try {
      await postEntry(loanEntryId(loan, null, ledger), createLoanDisbursementEntry({ loan, bank, liability }));
      const notice = words('loansView.recordedDebitedCredited', { amount: money(loan.principalCents), name: bank.name, name2: liability.name });
      setNotices(current => ({ ...current, [loan.id]: notice }));
      toast.success(notice);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : words('loansView.entryWasRefused'));
    } finally {
      older.reload();
      setBusy(false);
    }
  };

  const recordPayment = async (loan: Loan, installment: LoanInstallment) => {
    const bank = account(loan.bankAccountId);
    const liability = account(loan.liabilityAccountId);
    const interest = account(loan.interestAccountId);
    if (!bank || !liability || !interest) { toast.error(words('loansView.loanPointsAccountNoLonger')); return; }
    const date = paymentDates[loan.id] || installment.dueDate;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { toast.error(words('loansView.giveDatePaymentWasMade')); return; }
    setBusy(true);
    try {
      const transactionId = await postEntry(loanEntryId(loan, installment.number, ledger), createLoanPaymentEntry({ loan, installment, date, bank, liability, interest }));
      // `loan.payment` records the instalment against the loan the server reads: a retry answers "already recorded"
      // instead of appending a second line, and two tabs recording two instalments keep both
      await recordLoanPayment(loan.workspaceId || workspace?.id || '', loan, { installment: installment.number, date, transactionId });
      setPaymentDates(current => ({ ...current, [loan.id]: addToDateISO(date, { months: 1 }) }));
      const notice = words('loansView.paymentRecordedOffLoanInterest', { number: installment.number, termMonths: loan.termMonths, amount: money(installment.principalCents), amount2: money(installment.interestCents) });
      setNotices(current => ({ ...current, [loan.id]: notice }));
      toast.success(notice);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : words('loansView.entryWasRefused'));
    } finally {
      older.reload();
      setBusy(false);
    }
  };

  if (loading) return (
    <div className="p-8">
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={words('loansView.yourLoans')} />
      <LoadingState what={words('loansView.loans')} />
    </div>
  );

  const addButton = canWrite && (
    <button
      type="button"
      onClick={() => { setFormOpen(open => !open); setRefused(null); }}
      className="px-4 py-2 rounded-lg bg-[var(--text)] text-[var(--surface)] text-sm font-bold inline-flex items-center gap-2"
    >
      {formOpen ? <X className="w-4 h-4" aria-hidden="true" /> : <Plus className="w-4 h-4" aria-hidden="true" />}
      {formOpen ? words('loansView.closeForm') : words('loansView.addLoan')}
    </button>
  );

  if (!rows.length && !formOpen) {
    return (
      <div className="h-full overflow-auto p-6 md:p-8 space-y-4" id="loans-view">
        <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={words('loansView.yourLoans')} />
        {/* every screen has its page heading, the empty one too */}
        <h1 className="max-w-5xl mx-auto text-xl font-bold text-[var(--text)] flex items-center gap-2">
          <Banknote className="w-5 h-5 text-[var(--brass-text)]" aria-hidden="true" /> {words('loansView.loans2')}
        </h1>
        <EmptyState
          title={words('loansView.noLoansYet')}
          description={canWrite
            ? words('loansView.addLoanScheduleWorkedOut')
            : words('loansView.loanHoldsLenderPrincipalRate')}
          actionLabel={canWrite ? words('loansView.addLoan') : undefined}
          onAction={canWrite ? () => setFormOpen(true) : undefined}
        />
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto p-6 md:p-8" id="loans-view">
      <div className="max-w-5xl mx-auto space-y-6">
        <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={words('loansView.yourLoans')} />
        <div className="flex items-end justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-xl font-bold text-[var(--text)] flex items-center gap-2">
              <Banknote className="w-5 h-5 text-[var(--brass-text)]" aria-hidden="true" /> {words('loansView.loans2')}
            </h1>
            <p className="text-sm text-[var(--muted)] mt-1">
              {words('loansView.everyPaymentSplitIntoInterest')}
            </p>
          </div>
          {addButton}
        </div>
        <OlderEntriesNote read={older} />

        {formOpen && canWrite && (
          <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-4" aria-labelledby="new-loan">
            <h2 id="new-loan" className="text-lg font-medium text-[var(--text)]">{words('loansView.newLoan')}</h2>
            {!chartReady && (
              <p role="alert" className="text-sm text-[var(--warn)] dark:text-[var(--warn)] flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 mt-0.5" aria-hidden="true" />
                <span>
                  {!liabilityAccounts.length ? `${words('loansView.workspaceHasNoLiabilityAccount')} ` : ''}{!interestAccounts.length ? `${words('loansView.hasNoExpenseAccountInterest')} ` : ''}{!bankAccounts.length ? `${words('loansView.hasNoBankCashAccount')} ` : ''}{words('loansView.addOneChartAccountsDoes', { product: BRAND_NAME })}
                </span>
              </p>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label htmlFor="loan-lender" className="block text-xs font-semibold text-[var(--muted)] mb-1">{words('loansView.lender')}</label>
                <input id="loan-lender" value={form.lender} onChange={e => set({ lender: e.target.value })} placeholder={words('loansView.eGNorthwindBank')} className={['input-field', inputClass].filter(Boolean).join(' ')} />
              </div>
              <div>
                <label htmlFor="loan-principal" className="block text-xs font-semibold text-[var(--muted)] mb-1">{words('loansView.principal')}</label>
                <input id="loan-principal" inputMode="decimal" value={form.principal} onChange={e => set({ principal: e.target.value })} placeholder="0.00" className={['input-field', inputClass].filter(Boolean).join(' ')} />
              </div>
              <div>
                <label htmlFor="loan-rate" className="block text-xs font-semibold text-[var(--muted)] mb-1">{words('loansView.rateYear')}</label>
                <input id="loan-rate" inputMode="decimal" value={form.ratePercent} onChange={e => set({ ratePercent: e.target.value })} placeholder="6.5" className={['input-field', inputClass].filter(Boolean).join(' ')} />
              </div>
              <div>
                <label htmlFor="loan-term" className="block text-xs font-semibold text-[var(--muted)] mb-1">{words('loansView.termMonthlyPayments')}</label>
                <input id="loan-term" inputMode="numeric" value={form.termMonths} onChange={e => set({ termMonths: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')} />
              </div>
              <div>
                <label htmlFor="loan-start" className="block text-xs font-semibold text-[var(--muted)] mb-1">{words('loansView.moneyArrived')}</label>
                <input id="loan-start" type="date" value={form.startDate} onChange={e => set({ startDate: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')} />
              </div>
              <div>
                <label htmlFor="loan-first-payment" className="block text-xs font-semibold text-[var(--muted)] mb-1">{words('loansView.firstPayment')}</label>
                <input id="loan-first-payment" type="date" value={form.firstPaymentDate} onChange={e => set({ firstPaymentDate: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')} />
              </div>
              <div>
                <label htmlFor="loan-liability" className="block text-xs font-semibold text-[var(--muted)] mb-1">{words('loansView.loanLiabilityAccount')}</label>
                <select id="loan-liability" value={form.liabilityAccountId} onChange={e => set({ liabilityAccountId: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                  <option value="">{words('loansView.chooseAccount')}</option>
                  {liabilityAccounts.map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="loan-interest" className="block text-xs font-semibold text-[var(--muted)] mb-1">{words('loansView.interestExpenseAccount')}</label>
                <select id="loan-interest" value={form.interestAccountId} onChange={e => set({ interestAccountId: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                  <option value="">{words('loansView.chooseAccount')}</option>
                  {interestAccounts.map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="loan-bank" className="block text-xs font-semibold text-[var(--muted)] mb-1">{words('loansView.bankMoneyComes')}</label>
                <select id="loan-bank" value={form.bankAccountId} onChange={e => set({ bankAccountId: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                  <option value="">{words('loansView.chooseAccount')}</option>
                  {bankAccounts.map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                </select>
              </div>
              <div className="sm:col-span-3">
                <label htmlFor="loan-note" className="block text-xs font-semibold text-[var(--muted)] mb-1">{words('loansView.noteOptional')}</label>
                <input id="loan-note" value={form.note} onChange={e => set({ note: e.target.value })} placeholder={words('loansView.eGEquipmentLoan')} className={['input-field', inputClass].filter(Boolean).join(' ')} />
              </div>
            </div>
            {refused && <p role="alert" className="text-sm text-[var(--neg)]">{refused}</p>}
            <button type="button" disabled={busy} onClick={saveLoan} className="px-4 py-2 rounded-lg bg-[var(--text)] text-[var(--surface)] text-sm font-bold disabled:opacity-50">
              {words('loansView.saveLoan')}
            </button>
          </section>
        )}

        <section className="space-y-4" aria-label={words('loansView.loans2')}>
          {rows.map(loan => {
            const info = schedules.get(loan.id);
            const posted = ledger.some(t => entryBelongsToLoan(loan, t));
            const arrivalMissing = !posted || loanArrivalUndone(loan, ledger);
            const ledgerOwed = loanLedgerCents(loan, ledger, currency);
            // noted on the loan or found in the ledger: a payment is never offered twice
            const recorded = recordedInstallments(loan, ledger);
            const scheduleOwed = info?.schedule ? scheduleBalanceCents(info.schedule, recorded) : 0;
            const interestPaid = info?.schedule ? scheduleInterestPaidCents(info.schedule, recorded) : 0;
            const next = info?.schedule ? nextInstallment(info.schedule, recorded) : null;
            const paidCount = recorded.length;
            const isOpen = openLoan?.id === loan.id;
            const liability = account(loan.liabilityAccountId);
            return (
              <article key={loan.id} className={cn('rounded-2xl border bg-[var(--surface)] p-5 space-y-3', isOpen ? 'border-[var(--brass)]' : 'border-[var(--line)]')}>
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div>
                    <h2 className="text-lg font-medium text-[var(--text)]">{loan.lender}</h2>
                    <p className="text-sm text-[var(--muted)]">{loanSummary(loan, scheduleOwed, money)}</p>
                    <p className="text-xs text-[var(--muted)] mt-1">
                      {formatDate(loan.startDate)} {words('loansView.firstPayment2', { firstPaymentDate: formatDate(loan.firstPaymentDate), value: loan.reference ? ` · ${loan.reference}` : '', value2: loan.note ? ` · ${loan.note}` : '' })}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    {posted
                      ? <span className="text-xs font-semibold text-[var(--pos)] inline-flex items-center gap-1"><BadgeCheck className="w-4 h-4" aria-hidden="true" /> {words('loansView.books')}</span>
                      : older.state === 'complete' && <span className="text-xs font-semibold text-[var(--warn)] dark:text-[var(--warn)] inline-flex items-center gap-1"><AlertTriangle className="w-4 h-4" aria-hidden="true" /> {words('loansView.notBooksYet')}</span>}
                    {!isOpen && (
                      <button type="button" onClick={() => setOpenLoanId(loan.id)} className="text-xs font-semibold text-[var(--brass-text)] link-affordance">
                        {words('loansView.openSchedule')}
                      </button>
                    )}
                  </div>
                </div>

                {isOpen && info?.problem && <p role="alert" className="text-sm text-[var(--neg)]">{info.problem}</p>}

                {isOpen && info?.schedule && (
                  <>
                    {arrivalMissing && older.state === 'complete' && canWrite && (
                      <button type="button" disabled={busy} onClick={() => recordMoneyArriving(loan)}
                        className="px-3 py-2 rounded-lg border border-[var(--line)] text-sm font-semibold text-[var(--text)] disabled:opacity-50 inline-flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4" aria-hidden="true" /> {words('loansView.recordArriving', { amount: money(loan.principalCents) })}
                      </button>
                    )}

                    <div className="overflow-x-auto rounded-xl border border-[var(--line)]" role="region" aria-label={words('loansView.repaymentSchedule', { lender: loan.lender })} tabIndex={0}>{/* NOSONAR: named, keyboard-scrollable schedule */}
                      <RowTable
                        caption={
                          <>
                            {words('loansView.repaymentScheduleLoanFromMonthly', { lender: loan.lender, count: info.schedule.installments.length, amount: money(info.schedule.paymentCents) })}
                          </>
                        }
                        captionClassName="sr-only"
                        tableClassName="w-full border-collapse text-sm tabular-nums"
                        headRowClassName="bg-[var(--ink)]"
                        bodyClassName=""
                        rowClassName={({ record }) => cn('border-t border-[var(--line)]', record && 'text-[var(--muted)]')}
                        rows={info.schedule.installments.map((installment) => {
                          const record = recorded.find((p) => p.installment === installment.number);
                          return { installment, record };
                        })}
                        rowKey={({ installment }) => installment.number}
                        footer={
                          <tr className="border-t border-[var(--line)] font-semibold">
                            <td className="p-3" />
                            <td className="p-3">{words('loansView.total')}</td>
                            <td className="p-3 text-right whitespace-nowrap">{money(info.schedule.totalPaymentsCents)}</td>
                            <td className="p-3 text-right whitespace-nowrap">{money(info.schedule.totalInterestCents)}</td>
                            <td className="p-3 text-right whitespace-nowrap">{money(info.schedule.principalCents)}</td>
                            <td className="p-3 text-right">—</td>
                            <td className="p-3" />
                          </tr>
                        }
                        columns={[
                          { header: '#', headClassName: 'p-3 text-left', className: 'p-3 text-left', cell: ({ installment }) => installment.number },
                          {
                            header: (
                              <>
                                <CalendarClock className="w-4 h-4 inline" aria-hidden="true" /> {words('loansView.due')}
                              </>
                            ),
                            headClassName: 'p-3 text-left whitespace-nowrap', className: 'p-3 whitespace-nowrap',
                            cell: ({ installment }) => formatDate(installment.dueDate),
                          },
                          { header: reportText('r.payment', 'Payment'), headClassName: 'p-3 text-right', className: 'p-3 text-right whitespace-nowrap', cell: ({ installment }) => money(installment.paymentCents) },
                          {
                            header: reportText('r.col-interest', 'Interest'),
                            headClassName: 'p-3 text-right', className: 'p-3 text-right whitespace-nowrap',
                            cell: ({ installment }) => money(installment.interestCents),
                          },
                          {
                            header: reportText('r.col-principal', 'Principal'),
                            headClassName: 'p-3 text-right', className: 'p-3 text-right whitespace-nowrap',
                            cell: ({ installment }) => money(installment.principalCents),
                          },
                          {
                            header: reportText('r.col-balance-after', 'Balance after'),
                            headClassName: 'p-3 text-right', className: 'p-3 text-right whitespace-nowrap',
                            cell: ({ installment }) => money(installment.balanceCents),
                          },
                          {
                            header: reportText('r.recorded-2', 'Recorded'),
                            headClassName: 'p-3 text-right', className: 'p-3 text-right whitespace-nowrap',
                            cell: ({ installment, record }) =>
                              record ? (
                                <span className="inline-flex items-center gap-1 text-[var(--pos)]">
                                  <CheckCircle2 className="w-4 h-4" aria-hidden="true" /> {formatDate(record.date)}
                                </span>
                              ) : canWrite && older.state === 'complete' && next?.number === installment.number ? (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => recordPayment(loan, installment)}
                                  className="text-xs font-semibold text-[var(--brass-text)] link-affordance disabled:opacity-50"
                                >
                                  {words('loansView.recordPayment')}
                                </button>
                              ) : (
                                <span className="text-xs text-[var(--muted)]">{next ? words('loansView.notYet') : words('loansView.notRecorded')}</span>
                              ),
                          },
                        ]}
                      />
                    </div>

                    <div className="flex items-end justify-between gap-4 flex-wrap text-sm">
                      <p className="text-[var(--muted)]">
                        {paidCount ? words('loansView.recordedInterestSoFar', { paidCount, termMonths: loan.termMonths, amount: money(interestPaid) }) : words('loansView.nothingRecordedYet')}{next ? ` ${words('loansView.nextPaymentDue', { number: next.number, dueDate: formatDate(next.dueDate) })}` : ` ${words('loansView.loanRepaid')}`}
                      </p>
                      {canWrite && next && (
                        <div className="flex items-end gap-2">
                          <div>
                            <label htmlFor={`loan-payment-date-${loan.id}`} className="block text-xs font-semibold text-[var(--muted)] mb-1">{words('loansView.paymentDate')}</label>
                            <input
                              id={`loan-payment-date-${loan.id}`}
                              type="date"
                              value={paymentDates[loan.id] ?? next.dueDate}
                              onChange={e => setPaymentDates(current => ({ ...current, [loan.id]: e.target.value }))}
                              className={['input-field', inputClass].filter(Boolean).join(' ')}
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {notices[loan.id] && <p role="status" className="text-sm text-[var(--text)]">{notices[loan.id]}</p>}

                    {posted ? (
                      <p className={cn('text-sm font-medium', Math.abs(ledgerOwed - scheduleOwed) > 0.5 ? 'text-[var(--warn)] dark:text-[var(--warn)]' : 'text-[var(--pos)]')}>
                        {Math.abs(ledgerOwed - scheduleOwed) > 0.5 ? words('loansView.ledgerSaysOwedScheduleSays', { amount: money(ledgerOwed), amount2: money(scheduleOwed) }) : liability ? words('loansView.ledgerAgreesOwed', { amount: money(ledgerOwed), name: liability.name }) : words('loansView.ledgerAgreesOwedLoanAccount', { amount: money(ledgerOwed) })}
                      </p>
                    ) : (
                      <p className="text-sm text-[var(--muted)]">{words('loansView.nothingFromLoanLedgerYet')}</p>
                    )}
                  </>
                )}
              </article>
            );
          })}
        </section>
      </div>
    </div>
  );
}

export default function LoansViewScreen() {
  return <LinkedRecordBoundary types={['loan']}><LoansView /></LinkedRecordBoundary>;
}
