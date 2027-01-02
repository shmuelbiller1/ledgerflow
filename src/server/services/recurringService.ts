/**
 * The daily recurring job (Vercel Cron, cronRoutes.ts). Only active schedules run (Pause on the
 * Recurring screen stops them; BE-03). Each occurrence runs once (its occurrence key):
 *  - a recurring **invoice** creates a draft invoice for the team to review and send, and tells
 *    them (invoices are posted when a person saves them, like any other invoice);
 *  - a recurring **bill** (BE-08) creates a draft bill the same way, for the team to check and save;
 *  - a recurring **estimate** (CC-04) creates a draft estimate with the next number, for the team to
 *    check and send (nothing is sent or posted);
 *  - a recurring **entry** is posted to the ledger only if its lines use real accounts of the
 *    workspace and balance; otherwise nothing is written and the schedule shows the problem.
 * Before this, invoice schedules wrote ledger entries with blank accounts and no workspace.
 */
import { booksAtRest } from '../../lib/scheduledWork';
import { withEntryOrigin } from '../utils/entryOriginContext';
import { getDb, FieldValue, isWorkspaceMemberData } from '../db/firestore';
import type { DocumentData, Firestore, Transaction as DbTransaction } from '../db/firestore';
import type { Bill, Estimate, Invoice, RecurringTransaction, Transaction } from '../../types';
import { freshCopy } from '../../lib/freshCopy';
import { nextEstimateDraft } from '../../lib/recurringEstimates';
import { isRetryable } from '../db/pg/sql';
import { isPastEnd } from '../../areas/accounting/domain/scheduleEnd';
import { INVOICE_LINE_NEGATIVE_MESSAGE, INVOICE_LINE_ZERO_MESSAGE, invoiceLineProblem } from '../../areas/accounting/domain/invoiceLineRules';
import { findDueRecurring } from '../../lib/recurringEngine';
import { addDaysYMD } from '../../lib/fiscalCalendar';
import { assertPostingOpen, worldValuesOfEntry } from '../../lib/periodLock';
import { LEDGER_WRITER_ROLES, roleInWorkspace } from '../middleware/requireLedgerWriter';
import { getAbsoluteTotal, settleHomeCurrency } from '../../lib/txFilters';
import { enforcedDimensions, labelRoleProblems } from '../../lib/labelRoles';
import { dayRateOf } from './dayRateService';
import { ledgerWrite } from './ledgerDoor';
import { allocateInTransaction } from './numberingService';
import { notify } from './notificationService';
import { logger } from '../utils/logger';
import { BudgetBlocked, budgetWarningsFor, enforceBudgetControl } from './budgetGuard';

export interface ProcessRecurringResult {
  processedCount: number;
  skippedCount: number;
  failedCount: number;
  totalDue: number;
  details: Array<{
    operationId: string;
    status: 'success' | 'skipped' | 'failed';
    error?: string;
    txId?: string;
    invoiceId?: string;
    billId?: string;
    estimateId?: string;
  }>;
}

class RecurringSkip extends Error {}

export function isInvoiceSchedule(rule: Partial<RecurringTransaction>): boolean {
  return rule.type === 'invoice' || Boolean(rule.invoiceTemplate) || Boolean(rule.template?.tags?.includes('invoice'));
}

export function isBillSchedule(rule: Partial<RecurringTransaction> & { billTemplate?: unknown }): boolean {
  return rule.type === 'bill' || Boolean(rule.billTemplate);
}

export function isEstimateSchedule(rule: Partial<RecurringTransaction> & { estimateTemplate?: unknown }): boolean {
  return rule.type === 'estimate' || Boolean(rule.estimateTemplate);
}

/** Why a recurring entry can't be posted, or null when it can. */
export function invalidEntryReason(lines: Transaction['lines'] | undefined, accountIds: Set<string>): string | null {
  if (!Array.isArray(lines) || lines.length < 2) return 'The entry needs at least two lines';
  if (lines.some(l => !l.accountId || !accountIds.has(l.accountId))) return 'A line has no account, or an account that is not in this workspace';
  if (lines.some(l => !Number.isInteger(l.amountCents))) return 'A line amount is not in whole cents';
  if (lines.reduce((sum, l) => sum + l.amountCents, 0) !== 0) return 'Debits and credits are not equal';
  return null;
}

async function markProblem(db: Firestore, ruleId: string, message: string) {
  await db.collection('recurring').doc(ruleId).update({ lastErrorCode: message.slice(0, 200), lastErrorAt: new Date().toISOString() });
}

/**
 * The books' currency, for a generated document or entry that does not name its own. There is no
 * dollar default: a schedule that names no currency and books that never set one are refused, so
 * the occurrence fails and is reported instead of being filed as dollars.
 */
function bookCurrencyOf(workspace: DocumentData): string {
  const currency = typeof workspace.currency === 'string' ? workspace.currency : '';
  if (!currency) throw new Error('Set the workspace currency before recurring documents are generated');
  return currency;
}

/** A schedule after it made one: its next day, its count, and no trouble left on it. */
const movedOn = (rule: DocumentData | undefined, date: string, nextOccurrence: string) => ({
  nextOccurrence, lastOccurrence: date, generatedCount: (Number(rule?.generatedCount) || 0) + 1,
  // CD-01: that was the last one before its last day
  ...(isPastEnd({ endDate: rule?.endDate }, nextOccurrence) ? { isActive: false, status: 'completed' } : {}),
  lastErrorCode: FieldValue.delete(), lastErrorAt: FieldValue.delete(), updatedAt: new Date().toISOString(),
});

/**
 * A draft in another currency gets the rate of its own day, never the one its first invoice had. When no rate is to be had it
 * gets none, and the form asks for one before it is posted.
 */
async function rateOfTheDay(currency: string, home: string, date: string): Promise<{ exchangeRate?: number; rateUsed?: { rate: number; source: 'live'; date: string } }> {
  if (currency.toUpperCase() === home.toUpperCase()) return { exchangeRate: 1 };
  const rate = await dayRateOf(currency, home, date);
  return rate === undefined ? {} : { exchangeRate: rate, rateUsed: { rate, source: 'live', date } };
}

/**
 * One schedule per invoice or estimate: when the same one was set to repeat twice, only the first runs. Read inside the
 * serializable transaction, so a schedule saved meanwhile is seen or the write retries.
 */
async function onlyTheFirstRuns(db: Firestore, tx: DbTransaction, rule: RecurringTransaction, field: 'sourceInvoiceId' | 'sourceEstimateId') {
  const source = (rule as { sourceInvoiceId?: string; sourceEstimateId?: string })[field];
  if (!source) return;
  const siblings = await tx.get(db.collection('recurring').where('workspaceId', '==', rule.workspaceId).where(field, '==', source));
  const first = siblings.docs.map(d => ({ id: d.id, ...d.data() } as { id: string; isActive?: boolean; createdAt?: string }))
    .filter(r => r.isActive !== false)
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || a.id.localeCompare(b.id))[0];
  if (first && first.id !== rule.id) throw new RecurringSkip(`${field === 'sourceInvoiceId' ? 'Invoice' : 'Estimate'} ${source} already repeats on schedule ${first.id}`);
}

async function generateInvoice(db: Firestore, rule: RecurringTransaction, date: string, nextOccurrence: string) {
  // one draft per invoice and date, whichever of its schedules makes it (as for an estimate, below)
  const source = (rule as { sourceInvoiceId?: string }).sourceInvoiceId;
  const key = source ? `invoice:${source}:${date}` : `${rule.id}:${date}`;
  const existing = await db.collection('invoices').where('workspaceId', '==', rule.workspaceId).where('recurrenceOccurrenceKey', '==', key).limit(1).get();
  if (!existing.empty) throw new RecurringSkip(`Occurrence ${key} already generated`);
  const workspace = (await db.collection('workspaces').doc(rule.workspaceId).get()).data() || {};

  // a template saved from an invoice that was paid, spread, approved or sent can carry that: the new invoice has none of it
  const t = freshCopy((rule.invoiceTemplate || {}) as DocumentData) as DocumentData;
  const legacy = (rule.template || {}) as DocumentData;
  // the schedule's amount (saved with the schedule since it was created)
  const amountCents = typeof t.amountCents === 'number' ? t.amountCents : Number(rule.amountCents) || 0;
  const dueDays = Number.isInteger(t.dueDays) ? Number(t.dueDays) : 30;
  const items = Array.isArray(t.items) && t.items.length
    ? t.items
    : [{ id: `${rule.id}-line`, description: String(legacy.description || rule.description || ''), quantity: 1, rateCents: amountCents, amountCents, accountId: '' }];
  // APW-14: an old schedule saved before the rule cannot write a zero or negative invoice line either.
  const lineProblem = invoiceLineProblem(items);
  if (lineProblem?.code === 'zero-quantity') throw new Error(INVOICE_LINE_ZERO_MESSAGE);
  if (lineProblem?.code === 'negative-quantity') throw new Error(INVOICE_LINE_NEGATIVE_MESSAGE);
  const invoiceRef = db.collection('invoices').doc();
  const currency = String(t.currency || bookCurrencyOf(workspace));
  const { rateUsed, ...rate } = await rateOfTheDay(currency, bookCurrencyOf(workspace), date);
  let number = '';
  const invoice: Partial<Invoice> & DocumentData = {
    ...t,
    id: invoiceRef.id,
    workspaceId: rule.workspaceId,
    uid: rule.uid,
    number,
    status: 'draft',
    date,
    dueDate: addDaysYMD(date, dueDays),
    customerId: t.customerId || legacy.customerId || '',
    customerName: t.customerName || rule.payee || '',
    currency,
    ...rate,
    items,
    amountCents,
    recurrenceOccurrenceKey: key,
    metadata: { recurringTemplateId: rule.id, generatedAt: new Date().toISOString(), ...(rateUsed ? { rateUsed } : {}) },
    createdAt: new Date().toISOString(),
  };
  delete invoice.dueDays;

  await db.runTransaction(async (tx) => {
    const ruleSnap = await tx.get(db.collection('recurring').doc(rule.id));
    const again = await tx.get(db.collection('invoices').where('workspaceId', '==', rule.workspaceId).where('recurrenceOccurrenceKey', '==', key).limit(1));
    if (!ruleSnap.exists || !ruleSnap.data()?.isActive) throw new RecurringSkip(`Schedule ${rule.id} is paused`);
    if (!again.empty) throw new RecurringSkip(`Occurrence ${key} already generated`);
    await onlyTheFirstRuns(db, tx, rule, 'sourceInvoiceId');
    // RC-01: the number is taken in the same transaction as the write, so a skipped or paused
    // occurrence burns no invoice number (it is never allocated outside the serializable block)
    number = await allocateInTransaction(db, tx, rule.workspaceId, 'invoice');
    tx.set(invoiceRef, { ...invoice, number });
    tx.update(ruleSnap.ref, movedOn(ruleSnap.data(), date, nextOccurrence));
  });
  await notify(db, {
    workspaceId: rule.workspaceId, workspace, kind: 'invoice.draft_ready',
    title: `Recurring invoice ${number} is ready`,
    message: `A draft for ${String(invoice.customerName || 'the customer')} dated ${date}. Check it, save it as final and send it.`,
    eventKey: `invoice.draft_ready:${key}`, recordId: invoiceRef.id,
  });
  return { invoiceId: invoiceRef.id };
}

/** BE-08: a draft bill copied from the schedule (posted only when someone saves it as final). */
async function generateBill(db: Firestore, rule: RecurringTransaction & { billTemplate?: DocumentData }, date: string, nextOccurrence: string) {
  const key = `${rule.id}:${date}`;
  const existing = await db.collection('bills').where('workspaceId', '==', rule.workspaceId).where('recurrenceOccurrenceKey', '==', key).limit(1).get();
  if (!existing.empty) throw new RecurringSkip(`Occurrence ${key} already generated`);
  const workspace = (await db.collection('workspaces').doc(rule.workspaceId).get()).data() || {};
  const t = freshCopy(rule.billTemplate || {}) as DocumentData;
  const amountCents = typeof t.amountCents === 'number' ? t.amountCents : Number(rule.amountCents) || 0;
  const dueDays = Number.isInteger(t.dueDays) ? Number(t.dueDays) : 30;
  const billRef = db.collection('bills').doc();
  const currency = String(t.currency || bookCurrencyOf(workspace));
  const { rateUsed, ...rate } = await rateOfTheDay(currency, bookCurrencyOf(workspace), date);
  const bill: Partial<Bill> & DocumentData = {
    ...t,
    id: billRef.id,
    workspaceId: rule.workspaceId,
    uid: rule.uid,
    number: '',
    status: 'draft',
    date,
    dueDate: addDaysYMD(date, dueDays),
    vendorId: t.vendorId || '',
    vendorName: t.vendorName || rule.payee || '',
    currency,
    ...rate,
    splits: Array.isArray(t.splits) ? t.splits : [],
    amountCents,
    recurrenceOccurrenceKey: key,
    metadata: { recurringTemplateId: rule.id, generatedAt: new Date().toISOString(), ...(rateUsed ? { rateUsed } : {}) },
    createdAt: new Date().toISOString(),
  };
  delete bill.dueDays;
  await db.runTransaction(async (tx) => {
    const ruleSnap = await tx.get(db.collection('recurring').doc(rule.id));
    const again = await tx.get(db.collection('bills').where('workspaceId', '==', rule.workspaceId).where('recurrenceOccurrenceKey', '==', key).limit(1));
    if (!ruleSnap.exists || !ruleSnap.data()?.isActive) throw new RecurringSkip(`Schedule ${rule.id} is paused`);
    if (!again.empty) throw new RecurringSkip(`Occurrence ${key} already generated`);
    tx.set(billRef, bill);
    tx.update(ruleSnap.ref, movedOn(ruleSnap.data(), date, nextOccurrence));
  });
  await notify(db, {
    workspaceId: rule.workspaceId, workspace, kind: 'bill.draft_ready',
    title: `Recurring bill from ${String(bill.vendorName || 'a vendor')} is ready`,
    message: `A draft dated ${date}. Check it (add the vendor's bill number) and save it as final.`,
    eventKey: `bill.draft_ready:${key}`, recordId: billRef.id,
  });
  return { billId: billRef.id };
}

/** CC-04: a draft estimate copied from the schedule, with the next estimate number. */
async function generateEstimate(db: Firestore, rule: RecurringTransaction & { estimateTemplate?: DocumentData }, date: string, nextOccurrence: string) {
  // one draft per estimate and date, whichever schedule makes it: two schedules for the same estimate
  // share this key, so the second is skipped whatever their timestamps say
  const source = (rule as { sourceEstimateId?: string }).sourceEstimateId;
  const key = source ? `estimate:${source}:${date}` : `${rule.id}:${date}`;
  const existing = await db.collection('estimates').where('workspaceId', '==', rule.workspaceId).where('recurrenceOccurrenceKey', '==', key).limit(1).get();
  if (!existing.empty) throw new RecurringSkip(`Occurrence ${key} already generated`);
  const t = (rule.estimateTemplate || {}) as Partial<Estimate> & DocumentData;
  if (!t.customerId) throw new Error('The schedule has no customer');
  if (!Array.isArray(t.lines) || t.lines.length === 0) {
    await markProblem(db, rule.id, 'The estimate has no lines');
    throw new Error('The estimate has no lines');
  }
  const workspace = (await db.collection('workspaces').doc(rule.workspaceId).get()).data() || {};
  const estimateRef = db.collection('estimates').doc();
  let number = '';
  let customerName = t.customerName;
  await db.runTransaction(async (tx) => {
    const ruleSnap = await tx.get(db.collection('recurring').doc(rule.id));
    // the template as stored now (a contact merge may have changed it since the job read the schedule)
    const current = (ruleSnap.data()?.estimateTemplate || {}) as Partial<Estimate> & DocumentData;
    const again = await tx.get(db.collection('estimates').where('workspaceId', '==', rule.workspaceId).where('recurrenceOccurrenceKey', '==', key).limit(1));
    if (!ruleSnap.exists || !ruleSnap.data()?.isActive) throw new RecurringSkip(`Schedule ${rule.id} is paused`);
    if (!current.customerId) throw new Error('The schedule has no customer');
    if (!Array.isArray(current.lines) || current.lines.length === 0) throw new Error('The estimate has no lines');
    if (!again.empty) throw new RecurringSkip(`Occurrence ${key} already generated`);
    await onlyTheFirstRuns(db, tx, rule, 'sourceEstimateId');
    // the number is taken in the same transaction, so a skipped draft leaves no gap
    number = await allocateInTransaction(db, tx, rule.workspaceId, 'estimate');
    const draft = nextEstimateDraft(current, { id: estimateRef.id, number, date });
    const { validityDays: _validity, ...fields } = draft as Estimate & { validityDays?: number };
    // the copy's own fields; empty ones (no signing link, no conversion) are left out
    const estimate: DocumentData = Object.fromEntries(Object.entries({
      ...fields,
      workspaceId: rule.workspaceId,
      uid: rule.uid,
      currency: (current.currency as string | undefined) || bookCurrencyOf(workspace),
      recurrenceOccurrenceKey: key,
      metadata: { recurringTemplateId: rule.id, generatedAt: new Date().toISOString() },
      createdAt: new Date().toISOString(),
    }).filter(([, v]) => v !== undefined));
    tx.set(estimateRef, estimate);
    customerName = estimate.customerName;
    tx.update(ruleSnap.ref, movedOn(ruleSnap.data(), date, nextOccurrence));
  });
  await notify(db, {
    workspaceId: rule.workspaceId, workspace, kind: 'estimate.draft_ready',
    title: `Recurring estimate ${number} is ready`,
    message: `A draft for ${String(customerName || 'the customer')} dated ${date}. Check it and send it.`,
    eventKey: `estimate.draft_ready:${key}`, recordId: estimateRef.id,
  });
  return { estimateId: estimateRef.id };
}

async function generateEntry(db: Firestore, rule: RecurringTransaction, generated: Partial<Transaction>, nextOccurrence: string) {
  const date = String(generated.date);
  const key = `${rule.id}:${date}`;
  const workspace = (await db.collection('workspaces').doc(rule.workspaceId).get()).data() || {};
  const accounts = await db.collection('chartAccounts').where('workspaceId', '==', rule.workspaceId).get();
  const accountRows = accounts.docs.map(d => ({ id: d.id, name: String((d.data() as { name?: string }).name || d.id) }));
  const problem = invalidEntryReason(rule.template?.lines, new Set(accountRows.map(a => a.id)));
  if (problem) {
    await markProblem(db, rule.id, problem);
    throw new Error(problem);
  }
  try {
    assertPostingOpen(date, workspace, rule.uid, worldValuesOfEntry({ lines: rule.template?.lines }, workspace as never));
  } catch {
    await markProblem(db, rule.id, `The period of ${date} is closed`);
    throw new Error(`The period of ${date} is closed`);
  }
  const txRef = db.collection('transactions').doc();
  await db.runTransaction(async (tx) => {
    const wsNow = (await tx.get(db.collection('workspaces').doc(rule.workspaceId))).data() || {};
    if (!isWorkspaceMemberData(wsNow, { uid: rule.uid }, rule.workspaceId) || !LEDGER_WRITER_ROLES.includes(roleInWorkspace(wsNow, rule.uid))) {
      throw new Error(`Schedule owner ${rule.uid} no longer holds writer permissions in workspace ${rule.workspaceId}`);
    }
    const ruleSnap = await tx.get(db.collection('recurring').doc(rule.id));
    const existing = await tx.get(db.collection('transactions').where('workspaceId', '==', rule.workspaceId).where('recurrenceOccurrenceKey', '==', key).limit(1));
    if (!ruleSnap.exists || !ruleSnap.data()?.isActive) throw new RecurringSkip(`Schedule ${rule.id} is paused`);
    if (!existing.empty) throw new RecurringSkip(`Occurrence ${key} already generated`);
    const entryToPost = {
      ...generated,
      id: txRef.id,
      workspaceId: rule.workspaceId,
      uid: rule.uid,
      currency: rule.template?.currency || bookCurrencyOf(wsNow),
      exchangeRate: rule.template?.exchangeRate ?? 1,
      lines: rule.template?.lines?.map(l => ({ ...l })),
      totalAmountCents: rule.template!.lines!.reduce((sum, l) => sum + Math.max(0, l.amountCents), 0),
      createdAt: new Date().toISOString(),
    } as Transaction;
    settleHomeCurrency(entryToPost, bookCurrencyOf(wsNow));
    // #654: the total is the settled home-currency debits, as every validated entry's is
    entryToPost.totalAmountCents = getAbsoluteTotal(entryToPost, bookCurrencyOf(wsNow));
    assertPostingOpen(date, wsNow, rule.uid, worldValuesOfEntry(entryToPost, wsNow));
    // Generated postings use the same strict dimension gate as hand-entered entries: a recurring
    // template without its required labels must not keep posting after enforceOnPost is enabled.
    const enforced = enforcedDimensions((wsNow as { dimensions?: import('../../types').DimensionDefinition[] }).dimensions);
    if (enforced.length) {
      const strictProblems = labelRoleProblems(entryToPost, enforced, accountRows);
      if (strictProblems.length) {
        const first = strictProblems[0];
        throw new Error(`Posting blocked by strict ${first.dimensionName} dimension policy (${first.kind}). Correct the dimension labels or turn off enforceOnPost for this axis.`);
      }
    }
    const plannedBudgetWarnings = await budgetWarningsFor(db, rule.workspaceId, wsNow, [entryToPost], tx);
    try { enforceBudgetControl(wsNow, plannedBudgetWarnings); } catch (err) {
      if (err instanceof BudgetBlocked) throw new Error(err.message, { cause: err });
      throw err;
    }
    await ledgerWrite(tx, txRef, entryToPost as unknown as Record<string, unknown>);
    tx.update(ruleSnap.ref, movedOn(ruleSnap.data(), date, nextOccurrence));
  });
  return { txId: txRef.id };
}

/**
 * One occurrence is written whole or not at all and has a key of its own, so when it only lost to other writes of the same
 * moment it is made again now, instead of a day later with a notice that it could not be created.
 */
export async function againWhenBusy<T>(make: () => Promise<T>): Promise<T> {
  for (let left = 3; ; left--) {
    // the transaction has waited between its own tries already
    try { return await make(); } catch (err) { if (left === 0 || !isRetryable(err)) throw err; }
  }
}

/** Every workspace's schedules that are due, or those of one workspace. */
export async function processRecurring(db: Firestore, asOf?: string, workspaceId?: string): Promise<ProcessRecurringResult> {
  const result: ProcessRecurringResult = { processedCount: 0, skippedCount: 0, failedCount: 0, totalDue: 0, details: [] };
  const active = db.collection('recurring').where('isActive', '==', true);
  const snap = await (workspaceId ? active.where('workspaceId', '==', workspaceId) : active).get();
  const rules = new Map(snap.docs.map(d => [d.id, { ...d.data(), id: d.id } as RecurringTransaction]));
  const { generatedTransactions } = findDueRecurring([...rules.values()], asOf);
  result.totalDue = generatedTransactions.length;
  const failedRules = new Set<string>();
  // books at rest are read only: their schedules stop without a complaint every day, and catch up if the books come back
  const owners = [...new Set(generatedTransactions.map(item => rules.get(item.templateId)?.workspaceId).filter((id): id is string => Boolean(id)))];
  const resting = new Set((owners.length ? await db.getAll(...owners.map(id => db.collection('workspaces').doc(id))) : []).filter(doc => booksAtRest(doc.data())).map(doc => doc.id));

  for (const item of generatedTransactions) {
    const rule = rules.get(item.templateId);
    const operationId = `${item.templateId}:${item.transaction.date}`;
    if (!rule?.workspaceId || failedRules.has(item.templateId) || resting.has(rule.workspaceId)) continue; // later occurrences wait for the first
    try {
      const out = await againWhenBusy<Partial<Record<'invoiceId' | 'billId' | 'estimateId' | 'txId', string>>>(() => withEntryOrigin({ via: 'recurring', from: { kind: 'recurring', id: rule.id } }, () => isInvoiceSchedule(rule)
        ? generateInvoice(db, rule, String(item.transaction.date), item.updatedNextOccurrence)
        : isBillSchedule(rule)
          ? generateBill(db, rule, String(item.transaction.date), item.updatedNextOccurrence)
          : isEstimateSchedule(rule)
            ? generateEstimate(db, rule, String(item.transaction.date), item.updatedNextOccurrence)
            : generateEntry(db, rule, item.transaction, item.updatedNextOccurrence)));
      result.processedCount++;
      result.details.push({ operationId, status: 'success', ...out });
    } catch (err) {
      if (err instanceof RecurringSkip) {
        result.skippedCount++;
        result.details.push({ operationId, status: 'skipped', error: err.message });
      } else {
        failedRules.add(item.templateId);
        result.failedCount++;
        const why = err instanceof Error ? err.message : String(err);
        result.details.push({ operationId, status: 'failed', error: why });
        logger.warn('recurring occurrence failed', { operationId, error: why });
        // S-12: the people who keep the books hear about it (once per occurrence), not only the job log
        const what = isInvoiceSchedule(rule) ? 'invoice' : isBillSchedule(rule) ? 'bill' : isEstimateSchedule(rule) ? 'estimate' : 'entry';
        await notify(db, {
          workspaceId: rule.workspaceId, kind: 'recurring.failed',
          title: `A recurring ${what} could not be created`,
          message: `${rule.description || `Recurring ${what}`} for ${item.transaction.date}: ${why}`,
          eventKey: `recurring.failed:${operationId}`, recordId: rule.id,
        });
      }
    }
  }
  return result;
}

export async function processAllRecurring(): Promise<ProcessRecurringResult> {
  return processRecurring(getDb());
}
