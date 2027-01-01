import { workspaceIn } from '../db/oneSaving';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import { FieldValue } from '../db/firestore';
import { ledgerCreate, ledgerMark } from './ledgerDoor';
import type { DocumentData, Firestore, Transaction as DbTransaction } from '../db/firestore';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { inChartOrder, isIncomeAccount } from '../../lib/accountUtils';
import { accountInUse, DEFAULT_ACCOUNT_SLOTS } from '../../lib/accountDefaults';
import { documentControls } from './postedControlService';
import { formatMoney as formatCurrency } from '../../lib/moneyFormat';
import { formatTzDate } from '../../lib/calendarDate';
import {
  planFxRevaluation, revaluationDateProblem, reversalLines, REVALUATION_SIDES, revaluationReversalDate, revaluationSummary,
  type RevaluableDocument, type RevaluationDetail, type RevaluationLine, type RevaluationPlan, type RevaluationSide, type RevaluationSkip,
} from '../../lib/fxRevaluation';
import { writeServerAuditLog } from './auditLogService';
import { FxService } from './FxService';
import { workspaceRole } from '../../lib/periodLock';
import type { ChartAccount } from '../../types';
import { byCodeUnit } from '../../lib/codeUnitOrder';
import { ALLOCATIONS, allocationLedgerReady } from './allocationLedger';
import { documentOpen } from './openAmounts';
import { calculateAmountDue } from '../../lib/documentMath';
import type { OpenPart } from '../../lib/openParts';
import type { RequestUser } from '../auth/requestUser';
import { directoryAuthorityOf } from '../../areas/platform/server/platformAdminDirectory';

/**
 * Month-end currency revaluation (R-07): the open foreign-currency invoices and bills are worth a
 * different amount in the workspace's currency today than when they were booked, and a balance sheet
 * may need that number. This posts one entry — the receivables and payables move to today's value and
 * an unrealized FX gain/loss account takes the other side — together with its reversal the next day,
 * so the documents keep their own rates and the ledger after tomorrow reads exactly what they say.
 *
 * The rules it is built on (all of them are the reason the old run was switched off, L-187):
 * - only owners and accountants run it, and nothing is posted in a closed or locked period;
 * - today's rates come from the exchange service and are never invented; for a past month-end the
 *   caller must supply a positive rate for every open foreign currency, so today's rate is never
 *   mistaken for yesterday's; a missing rate stops the run;
 * - only the open balance of a document in a foreign currency is touched, and it moves from what the
 *   books hold for it (`documentOpen`, as for a payment), on its own accounts and under its own labels;
 * - no account is created here. The gain/loss account must exist in the chart of accounts;
 * - one run per date: the same date cannot be revalued twice (the message says where it is).
 *
 * The arithmetic and every skip rule are in `src/lib/fxRevaluation.ts`, where they are tested.
 */

/** The books' currency, or a refusal: a revaluation is measured in it, so there is no dollar default. */
function bookCurrency(workspace: DocumentData | undefined): string {
  const code = bookCurrencyFrom(workspace);
  if (!code) throw new FxRevaluationError(409, BOOK_CURRENCY_MISSING);
  return code;
}

export class FxRevaluationError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'FxRevaluationError';
  }
}

const ADMIN_ROLES = ['owner', 'accountant'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/**
 * The account the difference goes to; found by its name, never by a hardcoded id, the best match first: one for unrealized
 * differences, one for exchange differences, one that only says "revaluation" (of money: not of stock or property).
 */
const FX_ACCOUNT_NAMES = [
  /unreali[sz]ed.*(fx|exchange|currenc)/i,
  /fx.*(gain|loss)|foreign exchange|exchange (gain|loss)/i,
  /^(?!.*(inventory|stock|asset|property|investment)).*revaluation/i,
];

export interface RevaluationInput {
  workspaceId: string;
  user: RequestUser;
  /** today uses live rates; a past month-end uses only rates the caller enters for that day */
  date?: string;
  /** show what would be posted and post nothing */
  dryRun?: boolean;
  /** rates the caller already has (currency → the workspace's currency); the rest are fetched */
  rates?: Record<string, number>;
}

export interface RevaluationResult {
  date: string;
  reversalDate: string;
  baseCurrency: string;
  posted: boolean;
  transactionId: string | null;
  reversalTransactionId: string | null;
  netGainCents: number;
  debitTotalCents: number;
  documentCount: number;
  currencies: string[];
  lines: RevaluationLine[];
  details: RevaluationDetail[];
  skipped: RevaluationSkip[];
  unpriced: string[];
  summary: string;
}

/**
 * The account an open balance sits in: the document's own choice, then the account its entry really put it on, then the
 * one the workspace uses for new documents (its default, else the chart's own) — never a hardcoded id, and nothing is
 * created here.
 */
function ledgerAccountFor(accounts: ChartAccount[], control: 'ar' | 'ap', mappings: Record<string, string | undefined> | undefined, chosenId: string, posted: ChartAccount | undefined) {
  return (chosenId ? accounts.find(a => a.id === chosenId) : undefined) || posted
    || accountInUse(DEFAULT_ACCOUNT_SLOTS.find(slot => slot.key === control)!, accounts, mappings).account;
}

async function ratesFor(currencies: string[], base: string, given?: Record<string, number>): Promise<Record<string, number | undefined>> {
  const out: Record<string, number | undefined> = {};
  await Promise.all(currencies.map(async (currency) => {
    const provided = given?.[currency];
    if (typeof provided === 'number' && Number.isFinite(provided) && provided > 0) {
      out[currency] = provided;
      return;
    }
    try {
      out[currency] = await FxService.getRate(currency, base);
    } catch {
      out[currency] = undefined; // never a made-up rate (L-187)
    }
  }));
  return out;
}

function toRevaluable(
  rows: Array<DocumentData>,
  side: 'customer' | 'vendor',
  accounts: ChartAccount[],
  mappings: Record<string, string | undefined> | undefined,
  posted: Map<string, ChartAccount>,
  held: Map<string, OpenPart[]>,
): RevaluableDocument[] {
  const control = side === 'customer' ? 'ar' : 'ap';
  return rows
    .map((row) => {
      const account = ledgerAccountFor(accounts, control, mappings, String(row[`${control}AccountId`] || ''), posted.get(String(row.id)));
      return {
        id: String(row.id),
        side,
        number: row.number ? String(row.number) : undefined,
        partyName: side === 'customer' ? row.customerName || undefined : row.vendorName || undefined,
        currency: String(row.currency).toUpperCase(),
        exchangeRate: typeof row.exchangeRate === 'number' ? row.exchangeRate : undefined,
        amountCents: Number(row.amountCents) || 0,
        amountPaidCents: Number(row.amountPaidCents) || 0,
        depositCents: Number(row.depositCents) || 0,
        writtenOffCents: Number(row.writtenOffCents) || 0,
        writtenOffBaseCents: Number(row.writtenOffBaseCents) || 0,
        paidExcludesWriteOff: row.paidExcludesWriteOff === true,
        status: String(row.status || ''),
        accountId: account?.id,
        accountName: account?.name,
        accountCurrency: account?.currency,
        parts: held.get(String(row.id)),
      };
    });
}

async function postEntry(
  db: Firestore,
  t: DbTransaction,
  input: RevaluationInput,
  workspace: DocumentData,
  tx: DocumentData,
): Promise<DocumentData> {
  try {
    return await TransactionValidator.validateAndPrepare(
      {
        id: db.collection('transactions').doc().id,
        workspaceId: input.workspaceId,
        uid: input.user.uid,
        currency: bookCurrency(workspace),
        // the lines are already in the workspace's currency: a rate on the entry would convert twice
        exchangeRate: 1,
        type: 'journal',
        status: 'completed',
        ...tx,
      },
      { workspaceId: input.workspaceId, user: directoryAuthorityOf(input.user), wsData: workspace }, undefined, t,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/Period Locked/i.test(message)) throw new FxRevaluationError(409, `${message} Revaluation posts nothing in a closed period.`);
    throw new FxRevaluationError(400, message);
  }
}

function result(date: string, reversalDate: string, base: string, plan: RevaluationPlan, posted: boolean, transactionId: string | null, reversalTransactionId: string | null, rateDate?: string): RevaluationResult {
  const money = (cents: number) => formatCurrency(cents, base);
  return {
    date, reversalDate, baseCurrency: base, posted, transactionId, reversalTransactionId,
    netGainCents: plan.netGainCents, debitTotalCents: plan.debitTotalCents,
    documentCount: plan.documentCount, currencies: plan.currencies,
    lines: plan.lines, details: plan.details, skipped: plan.skipped, unpriced: plan.unpriced,
    summary: revaluationSummary(plan, money, rateDate),
  };
}

/** Preview or post the revaluation, in the same call: `dryRun` posts nothing and changes nothing. */
export async function revaluateForeignBalances(db: Firestore, input: RevaluationInput, transaction?: DbTransaction): Promise<RevaluationResult> {
  const run = async (t: DbTransaction) => {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new FxRevaluationError(404, 'Workspace not found');
    if (!ADMIN_ROLES.includes(workspaceRole(workspace, input.user.uid))) {
      throw new FxRevaluationError(403, 'Only owners and accountants run the currency revaluation');
    }
    const base = bookCurrency(workspace);
    const today = formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');
    const date = input.date || today;
    const dateProblem = revaluationDateProblem(date, today);
    if (dateProblem) throw new FxRevaluationError(400, dateProblem);
    const historical = date < today;
    const rateDate = historical ? date : undefined;
    const reversalDate = revaluationReversalDate(date);

    const accounts = inChartOrder((await t.get(db.collection('chartAccounts').where('workspaceId', '==', input.workspaceId)))
      .docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount));
    const profitAndLoss = accounts.filter(a => !a.isArchived && (isIncomeAccount(a) || a.type === 'expense'));
    const gainLoss = FX_ACCOUNT_NAMES.map(name => profitAndLoss.find(a => name.test(String(a.name || '')))).find(Boolean);
    if (!gainLoss) {
      throw new FxRevaluationError(400, 'Add an "Unrealized FX Gain/Loss" account (income or expense) in the chart of accounts first — the difference has to go somewhere.');
    }

    const openDocs = async (collection: string) => (await t.get(db.collection(collection).where('workspaceId', '==', input.workspaceId)))
      .docs.map(d => ({ ...d.data(), id: d.id }) as DocumentData);
    // #806: a past date takes the documents that existed then, and refuses when one of them was settled
    // after it: today's open amount is not that day's, and it cannot be rebuilt here
    const existedBy = (rows: DocumentData[]) => historical ? rows.filter(d => String(d.date || d.issueDate || '').slice(0, 10) <= date) : rows;
    const invoiceRows = existedBy(await openDocs('invoices'));
    const billRows = existedBy(await openDocs('bills'));
    const isForeign = (row: DocumentData) => { const currency = String(row.currency || '').trim().toUpperCase(); return Boolean(currency) && currency !== base; };
    const foreignInvoices = invoiceRows.filter(isForeign), foreignBills = billRows.filter(isForeign);
    if (historical) {
      // only what the rates move: a document in the books' own currency is worth the same whenever it was paid
      const known = new Set([...foreignInvoices, ...foreignBills].map(d => d.id));
      const settledLater = new Set<string>();
      for (const payment of (await t.get(db.collection('payments').where('workspaceId', '==', input.workspaceId))).docs.map(d => d.data())) {
        if (payment.status === 'void' || String(payment.date || '').slice(0, 10) <= date) continue;
        for (const a of Array.isArray(payment.allocations) ? payment.allocations : []) {
          if (known.has(a?.documentId) && Number(a?.amountCents) > 0) settledLater.add(a.documentId);
        }
      }
      // credits and write-offs settle a document too: every live row of the allocation ledger counts, and a write-off's own date (Gitar on #901)
      for (const a of (await t.get(db.collection(ALLOCATIONS).where('workspaceId', '==', input.workspaceId))).docs.map(d => d.data())) {
        if (a.kind === 'reversal' || a.reversedBy || String(a.date || '').slice(0, 10) <= date) continue;
        if (known.has(a.documentId) && Number(a.amountCents) > 0) settledLater.add(a.documentId);
      }
      for (const d of [...foreignInvoices, ...foreignBills]) {
        if (d.writtenOffAt && String(d.writtenOffAt).slice(0, 10) > date) settledLater.add(d.id);
      }
      if (settledLater.size > 0) {
        throw new FxRevaluationError(409, `${settledLater.size} ${settledLater.size === 1 ? 'document was' : 'documents were'} paid, credited or written off after ${date}, so the open amounts on that date cannot be rebuilt. Revalue as of a date after the last of those, or today. Nothing was posted.`);
      }
    }
    const [invoicesOn, billsOn] = await Promise.all([
      documentControls(db, t, input.workspaceId, 'invoice', foreignInvoices.filter(row => REVALUATION_SIDES.customer.open(row)), accounts),
      documentControls(db, t, input.workspaceId, 'bill', foreignBills.filter(row => REVALUATION_SIDES.vendor.open(row)), accounts),
    ]);
    const ledgerReady = await allocationLedgerReady(db, t);
    /** What the books still hold for each document, under its own labels: what a payment would take off it. */
    const held = async (rows: DocumentData[], side: RevaluationSide) => new Map(await Promise.all(rows
      .filter(row => REVALUATION_SIDES[side].open(row) && calculateAmountDue(row) > 0)
      .map(async row => [String(row.id), (await documentOpen(db, t, { workspaceId: input.workspaceId, type: side === 'customer' ? 'invoice' : 'bill', id: String(row.id), document: row, books: base, chart: accounts, mappings: workspace.defaultAccountMappings, ledgerReady })).parts] as const)));
    const docs = [
      ...toRevaluable(foreignInvoices, 'customer', accounts, workspace.defaultAccountMappings, invoicesOn, await held(foreignInvoices, 'customer')),
      ...toRevaluable(foreignBills, 'vendor', accounts, workspace.defaultAccountMappings, billsOn, await held(foreignBills, 'vendor')),
    ];

    // Only what is still open is anybody's business here: a paid bill with no A/P account is not a
    // reason to refuse the run, and a rate for its currency need not be fetched for it.
    const open = docs.filter(d => REVALUATION_SIDES[d.side].open({ status: d.status }));
    const noAccount = open.filter(d => !d.accountId);
    if (noAccount.length > 0) {
      const sides = [...new Set(noAccount.map(d => d.side === 'customer' ? 'an Accounts Receivable' : 'an Accounts Payable'))].join(' and ');
      throw new FxRevaluationError(400, `${noAccount.length} ${noAccount.length === 1 ? 'document has' : 'documents have'} no ${sides} account to move, and revaluation will not guess one. Set it up in the chart of accounts first.`);
    }

    const currencies = [...new Set(open.map(d => String(d.currency || '').toUpperCase()).filter(c => c && c !== base))].sort(byCodeUnit);
    const rates: Record<string, number | undefined> = historical
      ? Object.fromEntries(currencies.map(currency => {
        const rate = input.rates?.[currency];
        return [currency, typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : undefined];
      }))
      : await ratesFor(currencies, base, input.rates);
    const plan = planFxRevaluation(docs, currency => rates[String(currency).toUpperCase()], { id: gainLoss.id, name: String(gainLoss.name) }, base, rateDate, id => String(accounts.find(a => a.id === id)?.name || id));

    if (plan.unpriced.length > 0) {
      if (historical && input.dryRun) return result(date, reversalDate, base, plan, false, null, null, rateDate);
      if (historical) {
        const list = plan.unpriced.join(' and ');
        throw new FxRevaluationError(400, `Enter the ${list} rate${plan.unpriced.length === 1 ? '' : 's'} for ${date}. Nothing was posted.`);
      }
      const list = plan.unpriced.join(' and ');
      throw new FxRevaluationError(503, `The ${list} rate is not available from the exchange service right now, and a revaluation cannot leave a currency out. Nothing was posted — try again in a little while.`);
    }
    if (plan.lines.length === 0) return result(date, reversalDate, base, plan, false, null, null, rateDate);

    const sameDay = (await t.get(db.collection('transactions')
      .where('workspaceId', '==', input.workspaceId)
      .where('date', 'in', [date, reversalDate]))).docs
      .map(d => d.data() as DocumentData);
    // A8-001: ignore already-reversed/voided revaluations so re-running after undo succeeds
    if (sameDay.some(tx => tx.metadata?.type === 'fx-revaluation' && tx.metadata?.revaluationDate === date && !tx.reversalEventId && tx.status !== 'void')) {
      throw new FxRevaluationError(409, `A revaluation for ${date} is already in the books and reverses on ${reversalDate}. Undo it first if you mean to run ${date} again.`);
    }
    if (input.dryRun) return result(date, reversalDate, base, plan, false, null, null, rateDate);

    const description = `Currency revaluation at ${date} (${plan.currencies.join(', ')})`;
    // Both ids first: the entry is to be pointed at by its reversal and the reversal at it, and the
    // pair is written together so a half-posted revaluation cannot exist.
    const entryId = db.collection('transactions').doc().id;
    const reversalId = db.collection('transactions').doc().id;
    const entry = await postEntry(db, t, input, workspace, {
      id: entryId,
      date,
      description,
      totalAmountCents: plan.debitTotalCents,
      lines: plan.lines.map(l => ({ ...l })),
      // not `reversalEventId`: that word means "somebody undid this", and the reversal below is only
      // scheduled — it is dated tomorrow and has not taken effect. Undoing it early sets the field.
      metadata: {
        type: 'fx-revaluation',
        revaluationDate: date,
        reversalDate,
        reversalTransactionId: reversalId,
        currencies: plan.currencies,
        documents: plan.details.map(d => ({ id: d.id, side: d.side, currency: d.currency, deltaCents: d.deltaCents })),
      },
    });
    const reversal = await postEntry(db, t, input, workspace, {
      id: reversalId,
      date: reversalDate,
      description: `Reversal of ${description}`,
      totalAmountCents: plan.debitTotalCents,
      metadata: { type: 'fx-revaluation-reversal', revaluationDate: date, reversesTxId: entryId, isReversal: true, scheduledFor: reversalDate },
      lines: reversalLines(plan.lines),
    });

    const now = new Date().toISOString();
    ledgerCreate(t, db.collection('transactions').doc(String(entry.id)), { ...entry, createdAt: FieldValue.serverTimestamp(), updatedAt: now });
    ledgerCreate(t, db.collection('transactions').doc(String(reversal.id)), { ...reversal, createdAt: FieldValue.serverTimestamp(), updatedAt: now });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.user.uid, email: input.user.email,
      action: 'FX_REVALUATION_POSTED', entityType: 'workspace', entityId: input.workspaceId,
      details: {
        description: `${description}: ${plan.documentCount} ${plan.documentCount === 1 ? 'document' : 'documents'}, reverses ${reversalDate}`,
        date, reversalDate, currencies: plan.currencies, documentCount: plan.documentCount,
        netGainCents: plan.netGainCents, transactionId: entry.id, reversalTransactionId: reversal.id,
      },
    }, { db, tx: t });

    return result(date, reversalDate, base, plan, true, String(entry.id), String(reversal.id), rateDate);
  };
  return transaction ? run(transaction) : db.runTransaction(run);
}

/**
 * Undo a revaluation by posting its mirror today and voiding the paired next-day reversal in the
 * same transaction. Refuses unless both entries still agree and it has not already been undone.
 */
export async function undoRevaluation(db: Firestore, input: { workspaceId: string; user: RevaluationInput['user']; date: string }, transaction?: DbTransaction): Promise<{ transactionId: string; reversesTxId: string }> {
  const date = String(input.date || '');
  if (!DAY.test(date)) throw new FxRevaluationError(400, 'Date must be YYYY-MM-DD');
  const run = async (t: DbTransaction) => {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new FxRevaluationError(404, 'Workspace not found');
    if (!ADMIN_ROLES.includes(workspaceRole(workspace, input.user.uid))) {
      throw new FxRevaluationError(403, 'Only owners and accountants undo a currency revaluation');
    }
    const candidates = (await t.get(db.collection('transactions')
      .where('workspaceId', '==', input.workspaceId)
      .where('date', '==', date))).docs
      .map(d => ({ ...d.data(), id: d.id }) as DocumentData)
      .filter(tx => tx.metadata?.type === 'fx-revaluation' && String(tx.metadata?.revaluationDate || '') === date);
    if (candidates.length === 0) throw new FxRevaluationError(404, `No revaluation for ${date} was found`);
    const found = candidates.find(tx => !tx.reversalEventId && tx.status !== 'void') || candidates[candidates.length - 1];
    if (found.reversalEventId) throw new FxRevaluationError(409, `The revaluation for ${date} is already reversed`);
    const scheduledId = String(found.metadata?.reversalTransactionId || '');
    if (!scheduledId) throw new FxRevaluationError(409, `The revaluation for ${date} has no scheduled reversal, so it cannot be safely undone.`);
    const scheduled = db.collection('transactions').doc(scheduledId);
    const scheduledData = (await t.get(scheduled)).data();
    if (!scheduledData
      || scheduledData.workspaceId !== input.workspaceId
      || scheduledData.metadata?.type !== 'fx-revaluation-reversal'
      || String(scheduledData.metadata?.reversesTxId || '') !== String(found.id)
      || scheduledData.status !== 'completed') {
      throw new FxRevaluationError(409, `The scheduled reversal for ${date} is missing or no longer active, so nothing was undone.`);
    }

    const today = formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');
    // AUP-34: once the scheduled reversal's date has come, it has taken effect and reports up to today
    // already count it; the revaluation is fully reversed. Voiding it now (and posting a mirror today)
    // would rewrite every as-of balance in between, so there is nothing left to undo.
    const scheduledDate = String(scheduledData.date || '').slice(0, 10);
    if (scheduledDate && scheduledDate <= today) {
      throw new FxRevaluationError(409, `The revaluation for ${date} already reversed itself on ${scheduledDate}, so there is nothing to undo. Run a new revaluation if the rates need correcting.`);
    }
    const lines = reversalLines(((found.lines as Array<Partial<RevaluationLine> & { accountId: string }>) || []).map(l => ({
      accountId: l.accountId,
      accountName: String(l.accountName || ''),
      amountCents: Number(l.amountCents || 0),
      description: String(l.description || ''),
      ...(l.dimensions ? { dimensions: l.dimensions } : {}),
    }))).map(l => ({ ...l, description: `Undone early: revaluation of ${date}` }));
    const reversal = await postEntry(db, t, { ...input, date: today }, workspace, {
      date: today,
      description: `Reversal of currency revaluation at ${date}`,
      totalAmountCents: Number(found.totalAmountCents) || 0,
      metadata: { type: 'fx-revaluation-reversal', revaluationDate: date, reversesTxId: found.id, isReversal: true },
      lines,
    });
    const now = new Date().toISOString();
    ledgerCreate(t, db.collection('transactions').doc(String(reversal.id)), { ...reversal, createdAt: FieldValue.serverTimestamp(), updatedAt: now });
    ledgerMark(t, db.collection('transactions').doc(String(found.id)), { reversalEventId: reversal.id, updatedAt: now });
    // The active scheduled entry was checked above and is voided in the same transaction as this
    // mirror. It stays in the audit trail; isPostable drops it so it cannot reverse the entry twice.
    ledgerMark(t, scheduled, { status: 'void', voidedReason: `Undone early, with an entry dated ${today}`, updatedAt: now });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.user.uid, email: input.user.email,
      action: 'FX_REVALUATION_UNDONE', entityType: 'workspace', entityId: input.workspaceId,
      details: {
        description: `Reversal of the revaluation of ${date}`, revaluationDate: date,
        transactionId: found.id, reversalTransactionId: reversal.id,
        scheduledReversalVoided: Boolean(found.metadata?.reversalTransactionId),
      },
    }, { db, tx: t });
    return { transactionId: String(reversal.id), reversesTxId: String(found.id) };
  };
  return transaction ? run(transaction) : db.runTransaction(run);
}
