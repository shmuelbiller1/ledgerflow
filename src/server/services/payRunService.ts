import { workspaceIn } from '../db/oneSaving';
import type { DocumentData, DocumentReference, Firestore, Transaction as Tx } from '../db/firestore';
import { ledgerCreate } from './ledgerDoor';
import { takeBackEntry } from './takeBackEntry';
import { FieldValue } from '../db/firestore';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { lockMessage, postingLock, workspaceRole, worldValuesOfEntry, worldValuesOfPayload } from '../../lib/periodLock';
import { mayApprove, TWO_PERSON_REFUSAL, twoPersonOn } from '../../lib/twoPersonRule';
import { hoursToPay, sharedTime, sharedTimeMessage, type PayableTime } from '../../areas/payroll/domain/hourlyPay';
import { TIME_KIND } from '../../areas/work/domain/timeEntries';
import { isVerifiedPayrollYear, VERIFIED_PAYROLL_YEARS } from '../../areas/payroll/domain/payroll-engine';
import { payRunLines, payRunTotals, totalsOfLines, ytdFicaWages, type PayRunAccounts, type PayRunEmployeeLine, type PayRunTotals, type PaySchedule } from '../../areas/payroll/domain/payRunPosting';
import { isCashAccount } from '../../lib/txFilters';
import { formatMoney as formatCurrency } from '../../lib/moneyFormat';
import { formatTzDate } from '../../lib/calendarDate';
import { addDaysYMD } from '../../lib/fiscalCalendar';
import type { ChartAccount, Employee, Transaction as LedgerEntry } from '../../types';
import { writeServerAuditLog } from './auditLogService';
import { notify } from './notificationService';
import { deferEffects } from './sandboxEffects';

/**
 * Pay runs (U-02), for owners and accountants: the server works out every active employee's pay for
 * one period (src/lib/payRunPosting.ts), posts one balanced entry on the pay date and keeps the run
 * with its per-employee amounts, in one database transaction with an audit line. A second run on the
 * same date is refused unless asked for; undo voids the entry while the date is open. Before, the
 * Payroll screen only changed what was on the screen: nothing was saved.
 *
 * Approval (U-10): an owner can require it. Then a run an accountant prepares is kept, not posted,
 * with its per-employee amounts, and the owners are told; an owner approves it (exactly those
 * amounts are posted) or sends it back with a note, and whoever prepared it is told. The preparer
 * can withdraw it while it waits. Owners' own runs post straight away.
 */
export class PayRunError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const ROLES = ['owner', 'accountant'];
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

interface Actor { workspaceId: string; uid: string; email?: string }
export interface PostPayRunInput extends Actor {
  date: string;
  bankAccountId: string;
  wagesAccountId: string;
  taxExpenseAccountId: string;
  liabilitiesAccountId: string;
  /** a second run on the same date (for example a bonus run) */
  again?: boolean;
  /** U-07: whom this run pays: one pay schedule, or everyone */
  schedule?: PaySchedule;
}

const AWAITING = 'awaiting_approval';

interface AccountIds { bankAccountId: string; wagesAccountId: string; taxExpenseAccountId: string; liabilitiesAccountId: string }

async function chooseAccounts(t: Tx, db: Firestore, workspaceId: string, ids: AccountIds): Promise<PayRunAccounts> {
  const accounts = (await t.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId))).docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
  const byId = new Map(accounts.filter(a => !a.isArchived).map(a => [a.id, a]));
  const pick = (id: string, what: string, ok: (a: ChartAccount) => boolean) => {
    const account = byId.get(id);
    if (!account || !ok(account)) throw new PayRunError(400, `Choose ${what}`);
    return { id: account.id, name: account.name };
  };
  const type = (a: ChartAccount) => String(a.type).toLowerCase();
  return {
    bank: pick(ids.bankAccountId, 'the bank account the pay goes out of', a => type(a) === 'asset' && isCashAccount(a)),
    wages: pick(ids.wagesAccountId, 'the wages expense account', a => ['expense', 'cost_of_goods'].includes(type(a))),
    taxExpense: pick(ids.taxExpenseAccountId, 'the payroll tax expense account', a => ['expense', 'cost_of_goods'].includes(type(a))),
    liabilities: pick(ids.liabilitiesAccountId, 'the payroll liabilities account', a => type(a) === 'liability'),
  };
}

/**
 * PY-01 (audit #1002): the payroll engine is an estimate (flat state and local rates, no W-4 Step 3/4
 * inputs), so a pay run is only posted — or sent for approval — once an owner has turned on posting
 * estimated payroll for the workspace, and only for a year whose federal tables are verified. Without
 * that, payroll goes into the books through the provider import (independently calculated figures).
 */
/**
 * The currency a posted pay run is kept in. Not a default: refuseEstimatedPosting refuses any book
 * that is not kept in dollars, because the federal tables are, so reaching a posting means dollars.
 */
const PAY_RUN_CURRENCY = 'USD'; // currency-fixed: US federal payroll tables are computed in dollars

export const PAYROLL_POSTING_OFF = 'Pay runs here are estimates (flat state and local rates), so posting them is off. An owner can turn on posting estimated payroll after checking the figures, or import the pay run from your payroll provider';
function refuseEstimatedPosting(workspace: DocumentData, date: string) {
  if (workspace.payrollPosting !== true) throw new PayRunError(409, PAYROLL_POSTING_OFF);
  // review #1062: the tables, wage bases and caps are US dollars; amounts in another currency's minor units
  // would be taxed as if they were cents
  // a workspace that never set its currency cannot be shown to keep dollars, so it is refused too
  const currency = String(workspace.currency || '').toUpperCase();
  if (currency !== 'USD') throw new PayRunError(409, `Pay runs are worked out with US federal tables in dollars; these books are kept in ${currency || 'no currency yet'}. Import pay runs from your payroll provider instead`);
  const year = Number(date.slice(0, 4));
  if (!isVerifiedPayrollYear(year)) throw new PayRunError(409, `There are no verified federal payroll tables for ${year} (only ${VERIFIED_PAYROLL_YEARS.join(', ')}); import this pay run from your payroll provider`);
}

/** The same people paid twice on one date is the mistake to catch; another schedule on that date is not. */
async function refuseSameDay(t: Tx, db: Firestore, workspaceId: string, date: string, totals: PayRunTotals, again: boolean, except?: string) {
  const paidIds = new Set(totals.employees.map(e => e.employeeId));
  const sameDay = (await t.get(db.collection('payRuns').where('workspaceId', '==', workspaceId).where('date', '==', date))).docs
    .filter(d => d.id !== except && ['processed', AWAITING].includes(String(d.data().status))
      && (!Array.isArray(d.data().employees) || (d.data().employees as Array<{ employeeId: string }>).some(e => paidIds.has(e.employeeId))));
  if (!sameDay.length || again) return;
  const waiting = sameDay.every(d => d.data().status === AWAITING);
  throw new PayRunError(409, waiting
    ? `A pay run on ${date} is already waiting for approval; prepare another only if it is meant (for example a bonus run)`
    : `A pay run on ${date} is already posted; post another only if it is meant (for example a bonus run)`);
}

/** Posts the entry and keeps the run, inside the caller's database transaction. */
async function postRun(t: Tx, db: Firestore, workspace: DocumentData, input: {
  workspaceId: string; uid: string; email?: string; date: string; schedule: PaySchedule; chosen: PayRunAccounts; totals: PayRunTotals;
  runRef: DocumentReference; runFields?: DocumentData; action: string; describe?: string;
}) {
  const { totals, schedule } = input;
  const lines = payRunLines(totals, input.chosen);
  const currency = PAY_RUN_CURRENCY;
  const description = `Payroll ${input.date}${schedule === 'all' ? '' : ` (${schedule.toLowerCase()})`}: ${totals.employees.length} ${totals.employees.length === 1 ? 'person' : 'people'}`;
  let ledgerTx;
  try {
    ledgerTx = await TransactionValidator.validateAndPrepare({
      id: db.collection('transactions').doc().id,
      workspaceId: input.workspaceId, uid: input.uid, date: input.date, description,
      totalAmountCents: totals.costCents, currency, exchangeRate: 1, status: 'completed', type: 'journal',
      metadata: { type: 'pay-run', payRunId: input.runRef.id },
      lines: lines.map(l => ({ accountId: l.accountId, accountName: l.accountName, amountCents: l.amountCents, description: l.description, ...(l.dimensions ? { dimensions: l.dimensions } : {}) })),
    }, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/Period Locked/i.test(message)) throw new PayRunError(409, message);
    throw err;
  }
  ledgerCreate(t, db.collection('transactions').doc(ledgerTx.id), { ...ledgerTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  t.set(input.runRef, {
    workspaceId: input.workspaceId, uid: input.uid, date: input.date, createdAt: new Date().toISOString(), schedule,
    ...input.runFields,
    status: 'processed', transactionId: ledgerTx.id, postedAt: new Date().toISOString(), ...runAmounts(totals),
  });
  await writeServerAuditLog({
    workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: input.action, entityType: 'payRuns', entityId: input.runRef.id,
    details: { description: `${description}; gross ${formatCurrency(totals.grossCents, currency)}, net ${formatCurrency(totals.netCents, currency)}, cost ${formatCurrency(totals.costCents, currency)}${input.describe || ''}`, transactionId: ledgerTx.id },
  }, { db, tx: t });
  // the posted entry goes back with the result, so a review can show exactly what was posted (FLO-15)
  return { payRunId: input.runRef.id, transactionId: ledgerTx.id, ledgerTransaction: ledgerTx };
}

const runAmounts = (totals: PayRunTotals) => ({
  totalAmountCents: totals.costCents, employeeCount: totals.employees.length,
  grossCents: totals.grossCents, netCents: totals.netCents, withheldCents: totals.withheldCents,
  employerTaxCents: totals.employerTaxCents, deductionsCents: totals.deductionsCents, employees: totals.employees,
});

interface StandingRun { id: string; date: string; employees?: PayRunEmployeeLine[]; postedAt?: string; approvedAt?: string; createdAt?: string }

/**
 * PY-01: each person's FICA wages already posted this year up to the pay date (the capped taxes run on it).
 * Review #1062: this app's processed runs are the one year-to-date basis. A provider import holds the pay
 * date's totals, not each person's wages, so in a year with one (not reversed) the capped taxes cannot be
 * worked out and the automatic run is refused; it is never estimated from the aggregate journals.
 */
async function standingYtd(t: Tx, db: Firestore, workspaceId: string, date: string): Promise<{ ytd: Map<string, number>; standing: StandingRun[] }> {
  const year = date.slice(0, 4);
  const imported = (await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.type', '==', 'payroll-import'))).docs
    .map(d => d.data()).filter(e => e.status !== 'void' && !e.reversalEventId && String(e.date || '').slice(0, 4) === year);
  if (imported.length) {
    const dates = [...new Set(imported.map(e => String(e.date)))].sort((a, b) => a.localeCompare(b));
    throw new PayRunError(409, `Payroll for ${year} was imported from your payroll provider (${dates.slice(0, 3).join(', ')}${dates.length > 3 ? ', …' : ''}). Imports hold totals, not each person's year-to-date wages, so Social Security, FUTA and SUTA caps cannot be worked out here; keep importing ${year}'s pay runs from the provider.`);
  }
  const standing = (await t.get(db.collection('payRuns').where('workspaceId', '==', workspaceId).where('status', '==', 'processed'))).docs
    .map(d => ({ ...d.data(), id: d.id }) as StandingRun);
  return { ytd: ytdFicaWages(standing.map(r => ({ ...r, status: 'processed' })), date), standing };
}

const paidPeople = (lines: PayRunEmployeeLine[] | undefined) => new Set((lines || []).filter(l => !l.contractor).map(l => l.employeeId));
const postedOrder = (run: { postedAt?: string; approvedAt?: string; createdAt?: string }) => String(run.postedAt || run.approvedAt || run.createdAt || '');

/**
 * Review #1062: the year to date is cumulative, so a run dated before a processed run of the same year for the
 * same people changes the basis that run's capped taxes were worked on (a December run at FUTA $42, then a
 * January run posted after it at $30: $72 against a $42 cap). It is refused: undo the later runs, post this
 * one, then post them again in date order.
 */
function refuseBackdated(standing: StandingRun[], date: string, lines: PayRunEmployeeLine[]) {
  const people = paidPeople(lines);
  const later = standing.filter(r => r.date.slice(0, 4) === date.slice(0, 4) && r.date > date && (r.employees || []).some(l => !l.contractor && people.has(l.employeeId)));
  if (later.length) {
    const dates = [...new Set(later.map(r => r.date))].sort((a, b) => a.localeCompare(b));
    throw new PayRunError(409, `A pay run dated ${dates.join(', ')} is already posted for the same people; a run dated ${date} would change the year to date its Social Security, FUTA and SUTA were worked on. Undo the later run first, post this one, then post the later one again.`);
  }
}

/** Review #1062: undoing a run under a later one would leave that run's capped taxes worked on wages that are gone. */
function refuseUndoUnder(standing: StandingRun[], run: StandingRun) {
  const people = paidPeople(run.employees);
  const after = standing.filter(r => r.id !== run.id && r.date.slice(0, 4) === run.date.slice(0, 4)
    && (r.date > run.date || (r.date === run.date && postedOrder(r) > postedOrder(run)))
    && (r.employees || []).some(l => !l.contractor && people.has(l.employeeId)));
  if (after.length) {
    const dates = [...new Set(after.map(r => r.date))].sort((a, b) => a.localeCompare(b));
    throw new PayRunError(409, `The pay run of ${dates.join(', ')} was worked out on this run's wages; undo it first, then this one`);
  }
}

const ytdBasisOf = (lines: PayRunEmployeeLine[], ytd: Map<string, number>) =>
  Object.fromEntries(lines.filter(l => !l.contractor).map(l => [l.employeeId, ytd.get(l.employeeId) || 0]));

/**
 * PY-01 (Codex #1062): a waiting run's capped taxes were worked out on the year to date at the time it was
 * prepared. If another run for the same people has posted since (two runs prepared together), its saved
 * amounts would over-withhold past the caps, so it must be prepared again. A run kept before the basis was
 * recorded was calculated on no year to date.
 */
function refuseChangedYtd(run: StoredRun, ytd: Map<string, number>) {
  const basis = run.ytdBasis || {};
  const changed = (run.employees || []).filter(l => !l.contractor && (basis[l.employeeId] || 0) !== (ytd.get(l.employeeId) || 0));
  if (changed.length) throw new PayRunError(409, `Pay posted since this run was prepared changes the year to date of ${changed.map(l => l.name).join(', ')}; send it back and prepare it again`);
}

/**
 * Codex #1062: net pay below zero would post as money coming into the bank. Deductions and taxes that are
 * more than someone's pay are a setup to fix (lower the deduction), never a payment to record.
 */
function refuseNegativeNet(lines: PayRunEmployeeLine[]) {
  const short = lines.filter(l => l.netCents < 0);
  if (short.length) throw new PayRunError(400, `Deductions and taxes are more than the pay of ${short.map(l => l.name).join(', ')}; lower their deductions before running payroll`);
}

/** U-11: the workspace's time entries that could be paid (read before anything is written). */
async function payableTime(t: Tx, db: Firestore, workspaceId: string): Promise<PayableTime[]> {
  const snap = await t.get(db.collection('documents').where('workspaceId', '==', workspaceId).where('kind', '==', TIME_KIND));
  return snap.docs.map(d => ({ ...(d.data() as Omit<PayableTime, 'id'>), id: d.id }));
}

/** U-11: the time a run pays is marked with it, so no later run pays it again; freed when the run does not stand. */
function markTime(t: Tx, db: Firestore, lines: PayRunEmployeeLine[], runId: string | null) {
  for (const line of lines) for (const id of line.timeEntryIds || []) t.update(db.collection('documents').doc(id), { paidRunId: runId });
}

export interface PayRunTxOptions {
  tx?: Tx;
  afterCommit?: (callback: () => Promise<void> | void) => void;
}

function runPayRunTx<R>(db: Firestore, tx: Tx | undefined, work: (t: Tx) => Promise<R>): Promise<R> {
  return tx ? work(tx) : db.runTransaction(work);
}

/** Read adapter for the service's transaction-shaped read helpers; deliberately opens no transaction/connection. */
function readOnlyTx(): Tx {
  return { get: (ref: { get(): Promise<unknown> }) => ref.get() } as unknown as Tx;
}

/** Exact expense lines for a pay run, read-only, so a budget preflight can happen before the writer transaction. */
export async function payRunBudgetPreview(db: Firestore, input: PostPayRunInput, transaction?: Tx): Promise<LedgerEntry | null> {
  {
    const t = transaction || readOnlyTx();
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) return null;
    const role = workspaceRole(workspace, input.uid);
    if (!ROLES.includes(role)) return null;
    if ((workspace.payrollApproval === true && role !== 'owner') || twoPersonOn(workspace)) return null;
    const chosen = await chooseAccounts(t, db, input.workspaceId, input);
    const employees = (await t.get(db.collection('employees').where('workspaceId', '==', input.workspaceId))).docs.map(d => ({ ...d.data(), id: d.id }) as Employee);
    const schedule = input.schedule || 'all';
    const time = await payableTime(t, db, input.workspaceId);
    if (sharedTime(employees, time, input.date, schedule).length) return null;
    const hours = hoursToPay(employees, time, input.date);
    const { ytd, standing } = await standingYtd(t, db, input.workspaceId, input.date);
    const totals = payRunTotals(employees, input.date, schedule, hours, ytd);
    if (!totals.employees.length) return null;
    refuseNegativeNet(totals.employees);
    refuseBackdated(standing, input.date, totals.employees);
    const lines = payRunLines(totals, chosen);
    return { id: `payrun-budget-${input.workspaceId}-${input.date}`, workspaceId: input.workspaceId, uid: input.uid, date: input.date,
      description: 'Payroll budget preflight', totalAmountCents: totals.costCents, currency: PAY_RUN_CURRENCY, status: 'completed', type: 'journal',
      lines: lines.map(line => ({ accountId: line.accountId, amountCents: line.amountCents, ...(line.dimensions ? { dimensions: line.dimensions } : {}) })) } as unknown as LedgerEntry;
  }
}

export async function postPayRun(db: Firestore, input: PostPayRunInput, options?: PayRunTxOptions) {
  if (!DAY.test(input.date)) throw new PayRunError(400, 'Choose the pay date');
  const result = await runPayRunTx(db, options?.tx, async t => {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new PayRunError(404, 'Workspace not found');
    const role = workspaceRole(workspace, input.uid);
    if (!ROLES.includes(role)) throw new PayRunError(403, 'Only owners and accountants run payroll');
    refuseEstimatedPosting(workspace, input.date);
    const chosen = await chooseAccounts(t, db, input.workspaceId, input);
    const employees = (await t.get(db.collection('employees').where('workspaceId', '==', input.workspaceId))).docs.map(d => ({ ...d.data(), id: d.id }) as Employee);
    const schedule: PaySchedule = input.schedule || 'all';
    const time = await payableTime(t, db, input.workspaceId);
    // U-12: one person's time pays one employee
    const shared = sharedTime(employees, time, input.date, schedule);
    if (shared.length > 0) throw new PayRunError(409, sharedTimeMessage(shared));
    const hours = hoursToPay(employees, time, input.date);
    // PY-01: the capped taxes (Social Security, FUTA, SUTA, Additional Medicare) run on each person's year to date
    const { ytd, standing } = await standingYtd(t, db, input.workspaceId, input.date);
    const totals = payRunTotals(employees, input.date, schedule, hours, ytd);
    if (totals.employees.length === 0) throw new PayRunError(400, schedule === 'all' ? 'There is nobody on the payroll' : `Nobody is paid ${schedule.toLowerCase()}`);
    refuseNegativeNet(totals.employees);
    refuseBackdated(standing, input.date, totals.employees);
    await refuseSameDay(t, db, input.workspaceId, input.date, totals, Boolean(input.again));
    const today = formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');
    if (input.date > addDaysYMD(today, 31)) throw new PayRunError(400, 'The pay date is more than a month away');
    const runRef = db.collection('payRuns').doc();

    if ((workspace.payrollApproval === true && role !== 'owner') || twoPersonOn(workspace)) {
      // A8-014: verify the pay date is in an open period before locking time entries in awaiting_approval
      const submitLock = postingLock(input.date, workspace as never, input.uid, worldValuesOfPayload(input, workspace as never));
      if (submitLock) throw new PayRunError(409, lockMessage(input.date, submitLock));
      // U-10: kept with its amounts until an owner approves it; nothing is posted yet (with the
      // two-person rule, P-05, every run waits for someone other than whoever prepared it)
      const now = new Date().toISOString();
      t.set(runRef, {
        workspaceId: input.workspaceId, uid: input.uid, submittedByEmail: input.email || '', date: input.date, createdAt: now, schedule,
        status: AWAITING, again: Boolean(input.again), ytdBasis: ytdBasisOf(totals.employees, ytd),
        accountIds: { bankAccountId: chosen.bank.id, wagesAccountId: chosen.wages.id, taxExpenseAccountId: chosen.taxExpense.id, liabilitiesAccountId: chosen.liabilities.id },
        ...runAmounts(totals),
      });
      markTime(t, db, totals.employees, runRef.id);
      const currency = PAY_RUN_CURRENCY;
      await writeServerAuditLog({
        workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'PAY_RUN_SUBMITTED', entityType: 'payRuns', entityId: runRef.id,
        details: { description: `Sent the pay run of ${input.date} for approval: ${totals.employees.length} ${totals.employees.length === 1 ? 'person' : 'people'}, cost ${formatCurrency(totals.costCents, currency)}` },
      }, { db, tx: t });
      return { awaitingApproval: true as const, payRunId: runRef.id, currency, ...totals };
    }
    const posted = await postRun(t, db, workspace, { ...input, schedule, chosen, totals, runRef, action: 'PAY_RUN_POSTED' });
    markTime(t, db, totals.employees, runRef.id);
    return { ...posted, ...totals, date: input.date, schedule, currency: PAY_RUN_CURRENCY };
  });
  if ('awaitingApproval' in result) {
    const sendNotification = () => notifyPayRun(db, { workspaceId: input.workspaceId, payRunId: result.payRunId, event: 'requested', date: input.date, costCents: result.costCents, currency: result.currency, actorUid: input.uid });
    // FLO-15: a sandbox draft records the notification as an intended effect and sends nothing; the
    // accepted replay (or any live call) sends it only after its transaction commits
    if (options?.afterCommit) deferEffects(db, [{ kind: 'notification', action: 'payroll.approval_requested' }], options.afterCommit, sendNotification);
    else await sendNotification();
  }
  return result;
}

interface StoredRun { workspaceId: string; uid: string; date: string; status: string; schedule?: PaySchedule; again?: boolean; accountIds?: AccountIds; employees?: PayRunEmployeeLine[]; submittedByEmail?: string; createdAt?: string; ytdBasis?: Record<string, number> }

async function waitingRun(t: Tx, db: Firestore, input: Actor & { payRunId: string }, approving = false) {
  const wsRef = db.collection('workspaces').doc(input.workspaceId);
  const workspace = (await t.get(wsRef)).data();
  if (!workspace) throw new PayRunError(404, 'Workspace not found');
  // P-05: with the two-person rule an accountant may decide too, but never on a run they prepared
  const twoPerson = twoPersonOn(workspace);
  const role = workspaceRole(workspace, input.uid);
  if (role !== 'owner' && !(twoPerson && role === 'accountant')) throw new PayRunError(403, 'Only an owner approves or sends back a pay run');
  const runRef = db.collection('payRuns').doc(input.payRunId);
  const run = (await t.get(runRef)).data() as StoredRun | undefined;
  if (!run || run.workspaceId !== input.workspaceId) throw new PayRunError(404, 'That pay run is not in this workspace');
  if (run.status !== AWAITING) throw new PayRunError(409, 'This pay run is not waiting for approval');
  if (approving && !mayApprove(twoPerson, input.uid, run.uid)) throw new PayRunError(403, TWO_PERSON_REFUSAL);
  return { workspace, runRef, run };
}

/** Budget preflight for approving the immutable, stored pay-run lines. */
export async function payRunApprovalBudgetPreview(db: Firestore, input: Actor & { payRunId: string }, transaction?: Tx): Promise<LedgerEntry | null> {
  const run = (await (transaction ? transaction.get(db.collection('payRuns').doc(input.payRunId)) : db.collection('payRuns').doc(input.payRunId).get())).data() as StoredRun | undefined;
  if (!run || run.workspaceId !== input.workspaceId || !Array.isArray(run.employees) || !run.employees.length || !run.accountIds) return null;
  const chosen = await chooseAccounts(transaction || readOnlyTx(), db, input.workspaceId, run.accountIds);
  const totals = totalsOfLines(run.employees);
  const lines = payRunLines(totals, chosen);
  return { id: `payrun-approval-budget-${input.payRunId}`, workspaceId: input.workspaceId, uid: input.uid, date: run.date,
    description: 'Payroll approval budget preflight', totalAmountCents: totals.costCents, currency: PAY_RUN_CURRENCY, status: 'completed', type: 'journal',
    lines: lines.map(line => ({ accountId: line.accountId, amountCents: line.amountCents, ...(line.dimensions ? { dimensions: line.dimensions } : {}) })) } as unknown as LedgerEntry;
}

/** U-10: an owner approves a waiting run; the amounts that were sent for approval are posted. */
export async function approvePayRun(db: Firestore, input: Actor & { payRunId: string; again?: boolean }, options?: PayRunTxOptions) {
  const result = await runPayRunTx(db, options?.tx, async t => {
    const { workspace, runRef, run } = await waitingRun(t, db, input, true);
    refuseEstimatedPosting(workspace, run.date);
    if (!run.accountIds || !Array.isArray(run.employees) || run.employees.length === 0) throw new PayRunError(409, 'This pay run is incomplete; send it back and prepare it again');
    const chosen = await chooseAccounts(t, db, input.workspaceId, run.accountIds);
    const totals = totalsOfLines(run.employees);
    const { ytd, standing } = await standingYtd(t, db, input.workspaceId, run.date);
    refuseBackdated(standing, run.date, run.employees);
    refuseChangedYtd(run, ytd);
    refuseNegativeNet(run.employees);
    await refuseSameDay(t, db, input.workspaceId, run.date, totals, Boolean(run.again || input.again), runRef.id);
    const now = new Date().toISOString();
    const posted = await postRun(t, db, workspace, {
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, date: run.date, schedule: run.schedule || 'all', chosen, totals, runRef,
      runFields: { uid: run.uid, createdAt: run.createdAt || now, submittedByEmail: run.submittedByEmail || '', accountIds: run.accountIds, approvedBy: input.uid, approvedByEmail: input.email || '', approvedAt: now },
      action: 'PAY_RUN_APPROVED', describe: `; prepared by ${run.submittedByEmail || 'a teammate'}`,
    });
    return { ...posted, submitter: run.uid, date: run.date, costCents: totals.costCents, currency: PAY_RUN_CURRENCY };
  });
  const sendNotification = () => notifyPayRun(db, { workspaceId: input.workspaceId, payRunId: result.payRunId, event: 'approved', date: result.date, costCents: result.costCents, currency: result.currency, actorUid: input.uid, submitter: result.submitter });
  if (options?.afterCommit) options.afterCommit(sendNotification);
  else await sendNotification();
  return {
    payRunId: result.payRunId,
    transactionId: result.transactionId,
    date: result.date,
    costCents: result.costCents,
    currency: result.currency,
  };
}

/** U-10: an owner sends a waiting run back, with a note for whoever prepared it. Nothing was posted. */
export async function rejectPayRun(db: Firestore, input: Actor & { payRunId: string; note?: string }, options?: PayRunTxOptions) {
  const note = String(input.note || '').trim().slice(0, 500);
  const result = await runPayRunTx(db, options?.tx, async t => {
    const { runRef, run } = await waitingRun(t, db, input);
    const now = new Date().toISOString();
    t.update(runRef, { status: 'rejected', rejectedBy: input.uid, rejectedByEmail: input.email || '', rejectedAt: now, rejectionNote: note });
    markTime(t, db, run.employees || [], null);
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'PAY_RUN_REJECTED', entityType: 'payRuns', entityId: input.payRunId,
      details: { description: `Sent back the pay run of ${run.date} prepared by ${run.submittedByEmail || 'a teammate'}${note ? `: ${note}` : ''}` },
    }, { db, tx: t });
    const totals = totalsOfLines(run.employees || []);
    return { submitter: run.uid, date: run.date, costCents: totals.costCents, currency: PAY_RUN_CURRENCY };
  });
  const sendNotification = () => notifyPayRun(db, { workspaceId: input.workspaceId, payRunId: input.payRunId, event: 'rejected', note, actorUid: input.uid, ...result });
  if (options?.afterCommit) options.afterCommit(sendNotification);
  else await sendNotification();
  return { payRunId: input.payRunId };
}

/** PY-01: owners decide whether estimated pay runs may be posted at all (off until they turn it on). */
export async function setPayrollPosting(db: Firestore, input: Actor & { enabled: boolean }, options?: PayRunTxOptions) {
  return runPayRunTx(db, options?.tx, async t => {
    const ref = db.collection('workspaces').doc(input.workspaceId);
    const workspace = (await t.get(ref)).data();
    if (!workspace) throw new PayRunError(404, 'Workspace not found');
    if (workspaceRole(workspace, input.uid) !== 'owner') throw new PayRunError(403, 'Only owners decide whether estimated payroll is posted');
    t.update(ref, { payrollPosting: input.enabled, updatedAt: new Date().toISOString() });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'PAYROLL_POSTING_SET', entityType: 'workspaces', entityId: input.workspaceId,
      details: { description: input.enabled ? 'Estimated pay runs may now be posted to the ledger (the owner checks the figures)' : 'Estimated pay runs are no longer posted; import pay runs from the payroll provider' },
    }, { db, tx: t });
    return { enabled: input.enabled };
  });
}

/** U-10: owners decide whether pay runs prepared by others need their approval. */
export async function setPayrollApproval(db: Firestore, input: Actor & { required: boolean }, options?: PayRunTxOptions) {
  return runPayRunTx(db, options?.tx, async t => {
    const ref = db.collection('workspaces').doc(input.workspaceId);
    const workspace = (await t.get(ref)).data();
    if (!workspace) throw new PayRunError(404, 'Workspace not found');
    if (workspaceRole(workspace, input.uid) !== 'owner') throw new PayRunError(403, 'Only owners decide whether payroll needs approval');
    t.update(ref, { payrollApproval: input.required, updatedAt: new Date().toISOString() });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'PAYROLL_APPROVAL_SET', entityType: 'workspaces', entityId: input.workspaceId,
      details: { description: input.required ? 'Pay runs prepared by others now need an owner\'s approval' : 'Pay runs no longer need approval' },
    }, { db, tx: t });
    return { required: input.required };
  });
}

/** Tells the owners a run waits, or whoever prepared it what was decided. Never breaks the save. */
async function notifyPayRun(db: Firestore, input: {
  workspaceId: string; payRunId: string; event: 'requested' | 'approved' | 'rejected'; date: string; costCents: number; currency: string;
  actorUid: string; submitter?: string; note?: string;
}) {
  const amount = formatCurrency(input.costCents, input.currency);
  await notify(db, {
    workspaceId: input.workspaceId,
    kind: input.event === 'requested' ? 'payroll.approval_requested' : 'payroll.decided',
    title: input.event === 'requested' ? `The pay run of ${input.date} waits for your approval`
      : input.event === 'approved' ? `The pay run of ${input.date} was approved and posted` : `The pay run of ${input.date} was sent back`,
    message: input.event === 'requested' ? `It costs ${amount} and is not posted until an owner approves it.`
      : input.event === 'approved' ? `${amount} is in the books.` : `Nothing was posted${input.note ? `: "${input.note.slice(0, 200)}"` : '.'}`,
    eventKey: `payrun:${input.payRunId}:${input.event}`,
    recordId: input.payRunId,
    actorUid: input.actorUid,
    ...(input.submitter ? { onlyUids: [input.submitter] } : {}),
  });
}

/** Undo a pay run: its entry is voided and the run marked undone, while the date is open. */
export async function undoPayRun(db: Firestore, input: Actor & { payRunId: string }, options?: PayRunTxOptions) {
  return runPayRunTx(db, options?.tx, async t => {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new PayRunError(404, 'Workspace not found');
    if (!ROLES.includes(workspaceRole(workspace, input.uid))) throw new PayRunError(403, 'Only owners and accountants run payroll');
    const runRef = db.collection('payRuns').doc(input.payRunId);
    const run = (await t.get(runRef)).data();
    if (!run || run.workspaceId !== input.workspaceId) throw new PayRunError(404, 'That pay run is not in this workspace');
    if (run.status === AWAITING) {
      // U-10: whoever prepared it, or an owner, withdraws it while it waits; nothing was posted
      if (run.uid !== input.uid && workspaceRole(workspace, input.uid) !== 'owner') throw new PayRunError(403, 'Only whoever prepared this pay run, or an owner, can withdraw it');
      t.update(runRef, { status: 'withdrawn', withdrawnAt: new Date().toISOString() });
      markTime(t, db, (run.employees || []) as PayRunEmployeeLine[], null);
      await writeServerAuditLog({
        workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'PAY_RUN_WITHDRAWN', entityType: 'payRuns', entityId: input.payRunId,
        details: { description: `Withdrew the pay run of ${String(run.date)} before it was approved` },
      }, { db, tx: t });
      return { payRunId: input.payRunId, withdrawn: true as const, date: String(run.date) };
    }
    if (run.status !== 'processed' || !run.transactionId) throw new PayRunError(409, 'This pay run is not posted');
    const later = (await t.get(db.collection('payRuns').where('workspaceId', '==', input.workspaceId).where('status', '==', 'processed'))).docs
      .map(d => ({ ...d.data(), id: d.id }) as StandingRun);
    refuseUndoUnder(later, { ...(run as StandingRun), id: input.payRunId });
    const txRef = db.collection('transactions').doc(String(run.transactionId));
    const txSnap = await t.get(txRef);
    const txData = txSnap.data();
    if (txData && txData.workspaceId !== input.workspaceId) {
      throw new PayRunError(403, 'Pay run ledger transaction does not belong to this workspace');
    }
    const lock = postingLock(String(run.date), workspace as never, input.uid, worldValuesOfEntry(txData as never, workspace as never));
    if (lock) throw new PayRunError(409, lockMessage(String(run.date), lock));
    const takeBack = txData && await takeBackEntry(db, t, { ...input, workspace, kind: 'payRun', reason: 'Pay run undone' }, { ...txData, id: txRef.id } as never);
    const now = new Date().toISOString();
    const { voided } = takeBack?.() ?? { voided: true };
    t.update(runRef, { status: 'undone', undoneAt: now });
    markTime(t, db, (run.employees || []) as PayRunEmployeeLine[], null);
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'PAY_RUN_UNDONE', entityType: 'payRuns', entityId: input.payRunId,
      details: { description: voided ? `Undid the pay run of ${String(run.date)}; its entry is void` : `Undid the pay run of ${String(run.date)}; an opposite entry was posted, as a finished bank statement has its entry`, transactionId: run.transactionId },
    }, { db, tx: t });
    // what was undone goes back with the result, so a review can show the run and the entry it voids (FLO-15)
    return {
      payRunId: input.payRunId, date: String(run.date), employeeCount: run.employeeCount, grossCents: run.grossCents, deductionsCents: run.deductionsCents,
      withheldCents: run.withheldCents, employerTaxCents: run.employerTaxCents, netCents: run.netCents, totalAmountCents: run.totalAmountCents,
      ledgerTransaction: txData ? { ...txData, id: txRef.id } : undefined,
    };
  });
}
