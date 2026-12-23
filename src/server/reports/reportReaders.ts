/**
 * C01 (#1470): typed report and balance readers for the assistant read service.
 *
 * The assistant used to send itself through the Express routers. These functions are the same
 * reads against the same pure computations, scopes and parameter checks, but return a typed
 * `{ status, body }` instead of writing an HTTP response. Callers choose the reader by report name
 * or balance path; an undeclared parameter is still refused, never dropped, and membership is
 * still checked before any figure is read.
 */
import { z } from '../../lib/validation';
import { ReportRangeSchema, WorkspaceIdSchema } from '../../schemas';
import { id200, nonempty, optionalText, optionalText200 } from '../../lib/validation';
import { BOOK_CURRENCY_MISSING, isBookCurrencyMissing, requireBookCurrency } from '../../lib/bookCurrency';
import { addDaysYMD, getDateInTimezoneISO } from '../../lib/calendarDate';
import { isOpenBill, isOpenInvoice, isPostable, lineAmount } from '../../lib/txFilters';
import { agingBucket, daysOverdue, outstandingBaseCents } from '../../lib/aging';
import { openingDebitCents } from '../../lib/accountUtils';
import { LabelExpressionError, scopeTransactionsToExpression, type ResolvedLabelExpression, FULL_LABEL_SUPPORT } from '../../lib/labelExpression';
import { trendWindowStart } from '../../lib/documentTrends';
import { validCustomReportPeriod } from '../../lib/reportCustomPeriod';
import { PROFITABILITY_BY, type ProfitabilityBy } from '../../lib/profitabilityLines';
import { ENTRY_QUERY_TEXT_MAX } from '../../lib/entryQuery';
import type { RequestUser } from '../auth/requestUser';
import type { DocumentData, Firestore, Query } from '../db/firestore';
import type { Bill, Budget, ChartAccount, Invoice, Transaction as LedgerTransaction } from '../../types';
import { reportReadScope, isWorkspaceNotFoundError } from './readScope';
import { contractProblem, routeContract } from './reportContracts';
import { errorMessage } from '../auth/requestUser';
import {
  computeBalanceSheet, computeCashFlow, computeGeneralLedger, computeProfitAndLoss, computeTrialBalance, isCashFlowCashAccount,
  profitAndLossPeriodEntries,
} from './computeReports';
import { cashBasisBalanceSheet, cashBasisEntries, type CashBasisPayment } from './cashBasis';
import { balanceSheetByLabel, profitByLabel } from './byLabel';
import { GroupReportError, groupSummary } from './groupReport';
import { explainFigure } from './explain';
import { computeBudgetActual, legacyBudgetReport } from './budgetActual';
import { stockMovesReady } from '../services/stockMoveService';
import { itemDetails, stockAging, type StockMove } from '../../lib/stockMoves';
import { loadStatement, StatementScopeError } from '../services/statementService';
import { openingBefore, grossOf, labelOpeningOf } from './reportOpening';
import { buildServerMigrationControls } from '../services/migrationVerificationService';
import { executeRegisteredReport, ReportRegistryError } from '../services/registeredReportsService';
import {
  activityNote, chartWithoutOpenings, historyNote, LabelFilterRefusal, labelExpressionFromParams, resolveRequestLabels,
  scopeCashFlowEntries, type LabelScopeNote,
} from './labelledReports';
import {
  activityOver, balancesAsOf, chartExplorationOver, customerGrossProfitOver, customerLifetimeValueOver,
  entryQueryOver, entryYearsOf, expenseByCategoryOver, freshSnapshot, generalLedgerOver, incomeBySourceOver,
  itemGroupMarginOver, monthlyAveragesOver, profitabilityOver, purchaseTrendsOver, referencesOver,
  registrationThresholdOver, salesByItemOver, salesTrendsOver, spreadWaterfallOver, topLinesOver, tagReportOver,
  ALL_HISTORY_FROM,
} from '../services/balanceService';
import { assetRegisterAsOf, depreciationLedgerOver } from '../services/assetRegisterService';
import { LEDGER_COLLECTIONS } from '../../lib/ledgerCollections';
import { thresholdWindowStart } from '../../lib/registrationThresholdWatch';
import { monthsBetween } from '../../lib/spreadWaterfall';

export interface ReaderResult { status: number; body: unknown }
export interface ReportReadInput {
  live: Firestore;
  books: Firestore;
  user: RequestUser;
  workspaceId: string;
  query: Record<string, unknown>;
}
export interface BalanceReadInput extends ReportReadInput { path: string }

const ok = (body: unknown): ReaderResult => ({ status: 200, body: { status: 'success', ...(body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : { reportRows: body }) } });
const fail = (status: number, message: string, extra: Record<string, unknown> = {}): ReaderResult => ({ status, body: { status: 'error', message, ...extra } });

function errorResult(error: unknown, fallback: string): ReaderResult {
  if (error instanceof LabelFilterRefusal || error instanceof LabelExpressionError) {
    return { status: 400, body: { status: 'error', code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } };
  }
  if (error instanceof ReportRegistryError) {
    return { status: error.status, body: { status: 'error', code: error.code, message: error.message, ...(error.details !== undefined ? { details: error.details } : {}) } };
  }
  if (error instanceof GroupReportError) return fail(error.status, error.message);
  if (error instanceof StatementScopeError) return fail(400, error.message);
  const msg = errorMessage(error);
  if (msg === BOOK_CURRENCY_MISSING || isBookCurrencyMissing(error)) return fail(409, BOOK_CURRENCY_MISSING);
  if (/not a member|Unauthorized|FORBIDDEN/i.test(msg)) return fail(403, 'Forbidden');
  if (isWorkspaceNotFoundError(msg)) return fail(404, 'Workspace not found');
  return fail(500, fallback, { details: msg });
}

function stringQuery(query: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'string') out[key] = value;
    else if (typeof value === 'number' || typeof value === 'boolean') out[key] = String(value);
  }
  return out;
}

async function reportContext(input: ReportReadInput, workspaceId: string, startDate?: string, endDate?: string) {
  const scope = reportReadScope(input.live, input.books);
  const { data: ws } = await scope.authorize(workspaceId, input.user);
  const accountsSnap = await input.books.collection('chartAccounts').where('workspaceId', '==', workspaceId).get();
  let txQuery: Query = input.books.collection('transactions').where('workspaceId', '==', workspaceId);
  if (startDate) txQuery = txQuery.where('date', '>=', startDate);
  if (endDate) txQuery = txQuery.where('date', '<', addDaysYMD(endDate, 1));
  const transactions: LedgerTransaction[] = [];
  for await (const chunk of txQuery.stream() as AsyncIterable<{ id: string; data: () => DocumentData }>) {
    transactions.push({ ...chunk.data(), id: chunk.id } as LedgerTransaction);
  }
  return {
    accounts: accountsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }) as ChartAccount),
    transactions,
    baseCurrency: requireBookCurrency(ws as { currency?: unknown } | undefined),
    workspaceData: (ws || {}) as Record<string, unknown>,
    defaultAccountMappings: (ws as { defaultAccountMappings?: Record<string, string | undefined> } | undefined)?.defaultAccountMappings,
  };
}

async function loadCashBasisPayments(db: Firestore, workspaceId: string): Promise<CashBasisPayment[]> {
  const payments = (await db.collection('payments').where('workspaceId', '==', workspaceId).get()).docs.map(d => ({ ...d.data(), id: d.id }) as CashBasisPayment);
  const advanceRows = (await db.collection('paymentAllocations').where('workspaceId', '==', workspaceId).where('kind', '==', 'advance_application').get())
    .docs.map(d => d.data() as { sourceId?: string; documentId?: string; documentType?: 'invoice' | 'bill'; date?: string });
  const applicationsByPayment = new Map<string, CashBasisPayment['applications']>();
  for (const row of advanceRows) {
    if (!row.sourceId || !row.documentId || !row.date) continue;
    const list = applicationsByPayment.get(row.sourceId) ?? [];
    list.push({ documentId: row.documentId, documentType: row.documentType || 'invoice', date: row.date });
    applicationsByPayment.set(row.sourceId, list);
  }
  for (const payment of payments) {
    const applications = applicationsByPayment.get(payment.id);
    if (applications) payment.applications = applications;
  }
  return payments;
}

async function resolveLabels(input: ReportReadInput, workspaceId: string, workspaceData: Record<string, unknown>, query: Record<string, unknown>): Promise<ResolvedLabelExpression | null> {
  const expr = labelExpressionFromParams(query);
  if (!expr) return null;
  return resolveRequestLabels(input.books, workspaceId, workspaceData, expr, FULL_LABEL_SUPPORT);
}

const BASIS = z.enum(['accrual', 'cash']).optional();
const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const date = (value: unknown) => typeof value === 'string' ? value : '';

async function readProfitAndLoss(input: ReportReadInput, query: Record<string, unknown>): Promise<ReaderResult> {
  const parsed = ReportRangeSchema.safeParse(query);
  if (!parsed.success) return fail(400, 'Invalid parameters', { details: parsed.error.issues });
  if (!BASIS.safeParse(query.basis).success) return fail(400, 'basis must be accrual or cash');
  const { workspaceId, startDate, endDate } = parsed.data;
  try {
    const first = await reportContext(input, workspaceId, undefined, endDate);
    const labels = await resolveLabels(input, workspaceId, first.workspaceData, query);
    if (query.basis === 'cash') {
      const payments = await loadCashBasisPayments(input.books, workspaceId);
      const { entries, leftOut } = cashBasisEntries(first.accounts, first.transactions, payments, first.baseCurrency, endDate);
      return ok({ ...computeProfitAndLoss(first.accounts, scopeTransactionsToExpression(profitAndLossPeriodEntries(entries, startDate, endDate), labels), startDate, endDate, first.baseCurrency), basis: 'cash', leftOut, ...(labels ? { labelScope: activityNote(labels) } : {}) });
    }
    const context = startDate ? await reportContext(input, workspaceId, startDate, endDate) : first;
    const scopedLabels = await resolveLabels(input, workspaceId, context.workspaceData, query);
    return ok({ ...computeProfitAndLoss(context.accounts, scopeTransactionsToExpression(context.transactions, scopedLabels), startDate, endDate, context.baseCurrency), ...(scopedLabels ? { labelScope: activityNote(scopedLabels) } : {}) });
  } catch (error) { return errorResult(error, 'Internal Reporting Error'); }
}

async function readBalanceSheet(input: ReportReadInput, query: Record<string, unknown>): Promise<ReaderResult> {
  const parsed = ReportRangeSchema.extend({ asOfDate: DAY.optional() }).safeParse(query);
  if (!parsed.success) return fail(400, 'Invalid parameters', { details: parsed.error.issues });
  if (!BASIS.safeParse(query.basis).success) return fail(400, 'basis must be accrual or cash');
  if (parsed.data.asOfDate && parsed.data.endDate && parsed.data.asOfDate !== parsed.data.endDate) return fail(400, 'asOfDate and endDate name different dates; give one');
  const { workspaceId } = parsed.data;
  const endDate = parsed.data.endDate || parsed.data.asOfDate;
  try {
    const all = await reportContext(input, workspaceId, undefined, endDate);
    const labels = await resolveLabels(input, workspaceId, all.workspaceData, query);
    const cash = query.basis === 'cash';
    if (labels && cash) return { status: 400, body: { status: 'error', code: 'LABEL_UNSUPPORTED', message: 'The cash-basis balance sheet cannot be filtered by label (it reworks whole entries); use accrual basis' } };
    if (labels) {
      const chart = chartWithoutOpenings(all.accounts);
      const bs = computeBalanceSheet(chart.accounts, scopeTransactionsToExpression(all.transactions, labels), endDate, undefined, all.baseCurrency);
      return ok({ ...bs, ...(labels ? { labelScope: historyNote(labels, chart.excluded) } : {}) });
    }
    if (cash) {
      const payments = await loadCashBasisPayments(input.books, workspaceId);
      return ok(cashBasisBalanceSheet(all.accounts, all.transactions, payments, endDate || undefined, all.baseCurrency));
    }
    if (endDate) {
      const day = await reportContext(input, workspaceId, endDate, endDate);
      const opening = await openingBefore(input.books, workspaceId, day.accounts, endDate, { gross: true });
      if (opening) return ok(computeBalanceSheet(day.accounts, day.transactions, endDate, opening.accounts, day.baseCurrency));
    }
    return ok(computeBalanceSheet(all.accounts, all.transactions, endDate, undefined, all.baseCurrency));
  } catch (error) { return errorResult(error, 'Internal Reporting Error'); }
}

async function readAging(input: ReportReadInput, query: Record<string, unknown>): Promise<ReaderResult> {
  const parsed = WorkspaceIdSchema.extend({ type: z.enum(['ar', 'ap']) }).safeParse(query);
  if (!parsed.success) return fail(400, 'Invalid parameters', { details: parsed.error.issues });
  const { workspaceId, type } = parsed.data;
  try {
    const scope = reportReadScope(input.live, input.books);
    const { data: wsData } = await scope.authorize(workspaceId, input.user);
    const snap = await input.books.collection(type === 'ar' ? 'invoices' : 'bills').where('workspaceId', '==', workspaceId).get();
    const items = snap.docs.map(doc => doc.data() as Invoice | Bill).filter(item => (type === 'ar' ? isOpenInvoice(item) : isOpenBill(item)));
    const aging = { current: 0, '1-30': 0, '31-60': 0, '61-90': 0, '90+': 0, total: 0 };
    const side = type === 'ar' ? 'customer' : 'vendor';
    const keyOf = { current: 'current', d1_30: '1-30', d31_60: '31-60', d61_90: '61-90', d90plus: '90+' } as const;
    const wsTimezone = typeof wsData?.timezone === 'string' ? wsData.timezone : undefined;
    const todayIso = getDateInTimezoneISO(new Date(), wsTimezone);
    const currency = String((wsData as { currency?: string } | undefined)?.currency || 'USD');
    for (const item of items) {
      const outstanding = outstandingBaseCents(item, side, currency);
      if (outstanding <= 0) continue;
      aging[keyOf[agingBucket(daysOverdue(item, todayIso))]] += outstanding;
      aging.total += outstanding;
    }
    return { status: 200, body: aging };
  } catch (error) { return errorResult(error, 'Failed to generate aging report'); }
}

async function readTrialBalance(input: ReportReadInput, query: Record<string, unknown>): Promise<ReaderResult> {
  const parsed = WorkspaceIdSchema.safeParse(query);
  if (!parsed.success) return fail(400, 'Invalid parameters', { details: parsed.error.issues });
  const { workspaceId } = parsed.data;
  if (typeof query.asOfDate === 'string' && typeof query.endDate === 'string' && query.asOfDate && query.endDate && query.asOfDate !== query.endDate) {
    return fail(400, 'asOfDate and endDate name different dates; give one');
  }
  if (query.includeMigrationControls !== undefined && query.includeMigrationControls !== '1' && query.includeMigrationControls !== '0') {
    return fail(400, 'includeMigrationControls must be 1 or 0');
  }
  const rawAsOfDate = query.asOfDate || query.endDate;
  if (rawAsOfDate !== undefined && typeof rawAsOfDate !== 'string') return fail(400, 'Invalid parameters');
  const asOfDate = rawAsOfDate as string | undefined;
  if (asOfDate && !DAY.safeParse(asOfDate).success) return fail(400, 'Invalid parameters');
  const includeMigrationControls = query.includeMigrationControls === '1';
  try {
    const all = await reportContext(input, workspaceId, undefined, asOfDate);
    const labels = await resolveLabels(input, workspaceId, all.workspaceData, query);
    if (labels) {
      if (includeMigrationControls) return fail(400, 'The migration controls cover the whole books; they cannot be combined with a label filter');
      const chart = chartWithoutOpenings(all.accounts);
      const tb = computeTrialBalance(chart.accounts, scopeTransactionsToExpression(all.transactions, labels), asOfDate, undefined, all.baseCurrency);
      return ok({ ...tb, ...(labels ? { labelScope: historyNote(labels, chart.excluded) } : {}) });
    }
    if (asOfDate) {
      const day = await reportContext(input, workspaceId, asOfDate, asOfDate);
      const opening = await openingBefore(input.books, workspaceId, day.accounts, asOfDate, { gross: true });
      if (opening) {
        const tb = computeTrialBalance(day.accounts, day.transactions, asOfDate, grossOf(opening), day.baseCurrency);
        if (includeMigrationControls) return ok({ ...tb, migrationControls: await buildServerMigrationControls(input.books, workspaceId, day.accounts, tb.accounts, day.baseCurrency, asOfDate, day.defaultAccountMappings) });
        return ok(tb);
      }
    }
    const tb = computeTrialBalance(all.accounts, all.transactions, asOfDate, undefined, all.baseCurrency);
    if (includeMigrationControls) return ok({ ...tb, migrationControls: await buildServerMigrationControls(input.books, workspaceId, all.accounts, tb.accounts, all.baseCurrency, asOfDate, all.defaultAccountMappings) });
    return ok(tb);
  } catch (error) { return errorResult(error, 'Trial Balance Failure'); }
}

async function readCashFlow(input: ReportReadInput, query: Record<string, unknown>): Promise<ReaderResult> {
  const parsed = ReportRangeSchema.safeParse(query);
  if (!parsed.success) return fail(400, 'Invalid parameters', { details: parsed.error.issues });
  const { workspaceId, startDate, endDate } = parsed.data;
  try {
    const all = await reportContext(input, workspaceId, undefined, endDate);
    const labels = await resolveLabels(input, workspaceId, all.workspaceData, query);
    if (labels) {
      const scoped = scopeCashFlowEntries(all.accounts, all.transactions, labels, all.baseCurrency, { startDate, endDate });
      const cf = computeCashFlow(all.accounts, scoped, startDate, endDate, all.baseCurrency);
      const cashIds = new Set(all.accounts.filter(isCashFlowCashAccount).map(a => a.id));
      const openingCashCents = startDate ? scoped.filter(t => isPostable(t) && String(t.date || '').slice(0, 10) < startDate)
        .reduce((sum, t) => sum + (t.lines || []).reduce((s2, l) => s2 + (cashIds.has(l.accountId) ? lineAmount(l, t, all.baseCurrency) : 0), 0), 0) : 0;
      const excluded = chartWithoutOpenings(all.accounts, isCashFlowCashAccount).excluded;
      const labelScope: LabelScopeNote | undefined = labels ? historyNote(labels, excluded) : undefined;
      return ok({ ...cf, openingCashCents, closingCashCents: openingCashCents + cf.netChange, ...(labelScope ? { labelScope } : {}) });
    }
    const context = startDate ? await reportContext(input, workspaceId, startDate, endDate) : all;
    const cf = computeCashFlow(context.accounts, context.transactions, startDate, endDate, context.baseCurrency);
    let before: Record<string, number> = {};
    if (startDate) {
      const opening = await openingBefore(input.books, workspaceId, context.accounts, startDate);
      if (opening) before = opening.accounts;
      else {
        const earlier = await reportContext(input, workspaceId, undefined, addDaysYMD(startDate, -1));
        for (const t of earlier.transactions) {
          if (!isPostable(t) || String(t.date || '').slice(0, 10) >= startDate) continue;
          for (const l of t.lines || []) before[l.accountId] = (before[l.accountId] || 0) + lineAmount(l, t, context.baseCurrency);
        }
      }
    }
    const openingCashCents = context.accounts.filter(isCashFlowCashAccount).reduce((sum, acc) => sum + openingDebitCents(acc) + (before[acc.id] || 0), 0);
    return ok({ ...cf, openingCashCents, closingCashCents: openingCashCents + cf.netChange });
  } catch (error) { return errorResult(error, 'Failed to generate cash flow statement'); }
}

async function readGeneralLedger(input: ReportReadInput, query: Record<string, unknown>): Promise<ReaderResult> {
  const parsed = ReportRangeSchema.extend({ accountId: optionalText }).safeParse(query);
  if (!parsed.success) return fail(400, 'Invalid parameters', { details: parsed.error.issues });
  const { workspaceId, startDate, endDate, accountId } = parsed.data;
  try {
    const all = await reportContext(input, workspaceId, undefined, endDate);
    const labels = await resolveLabels(input, workspaceId, all.workspaceData, query);
    if (labels) {
      const chart = chartWithoutOpenings(all.accounts, a => !accountId || a.id === accountId);
      const gl = computeGeneralLedger(chart.accounts, scopeTransactionsToExpression(all.transactions, labels), startDate, endDate, accountId, undefined, all.baseCurrency);
      return ok({ ...gl, ...(labels ? { labelScope: historyNote(labels, chart.excluded) } : {}) });
    }
    if (startDate) {
      const period = await reportContext(input, workspaceId, startDate, endDate);
      const opening = await openingBefore(input.books, workspaceId, period.accounts, startDate);
      if (opening) return ok(computeGeneralLedger(period.accounts, period.transactions, startDate, endDate, accountId, opening.accounts, period.baseCurrency));
      return ok(computeGeneralLedger(period.accounts, period.transactions, startDate, endDate, accountId, undefined, period.baseCurrency));
    }
    return ok(computeGeneralLedger(all.accounts, all.transactions, startDate, endDate, accountId, undefined, all.baseCurrency));
  } catch (error) { return errorResult(error, 'Failed to generate General Ledger report'); }
}

export async function readExplain(input: ReportReadInput, params: Record<string, unknown>): Promise<ReaderResult> {
  const parsed = z.object({
    workspaceId: id200, accountIds: z.array(id200).min(1).max(5000),
    startDate: DAY.optional(), endDate: DAY.optional(), labelDimension: z.string().max(100).optional(),
    labelValue: z.string().max(200).optional(), labels: z.string().max(2000).optional(),
  }).strict().safeParse(params);
  if (!parsed.success) return fail(400, 'Say which accounts and which period', { details: parsed.error.issues });
  const q = parsed.data;
  try {
    const all = await reportContext(input, q.workspaceId, undefined, q.endDate);
    const labels = await resolveLabels(input, q.workspaceId, all.workspaceData, {
      ...(q.labels !== undefined ? { labels: q.labels } : {}),
      ...(q.labelDimension !== undefined ? { labelDimension: q.labelDimension } : {}),
      ...(q.labelValue !== undefined ? { labelValue: q.labelValue } : {}),
    });
    const explanation = explainFigure(all.accounts, all.transactions, {
      homeCurrency: all.baseCurrency, accountIds: q.accountIds,
      ...(q.startDate ? { startDate: q.startDate } : {}), ...(q.endDate ? { endDate: q.endDate } : {}),
      ...(q.labelDimension && q.labelValue ? { label: { dimensionId: q.labelDimension, value: q.labelValue } } : {}),
    }, labels);
    const documentIds = [...new Set(explanation.lines.map(l => l.document?.type !== 'transaction' ? l.document?.id : undefined).filter((x): x is string => Boolean(x)))];
    if (documentIds.length > 0) {
      const rows = await input.books.readRows<{ id: string; n: number }>(
        `select data->>'linkedId' as id, count(*)::int as n from ${input.books.tableSource('documents')}
          where workspace_id = $1 and data->>'linkedId' = any($2) group by 1`, [q.workspaceId, documentIds],
      );
      const counts = new Map(rows.map(r => [r.id, r.n]));
      for (const line of explanation.lines) if (line.document) line.attachments = counts.get(line.document.id) || 0;
    }
    return { status: 200, body: explanation };
  } catch (error) { return errorResult(error, 'Could not explain this number'); }
}

async function readGroupSummary(input: ReportReadInput, query: Record<string, unknown>): Promise<ReaderResult> {
  if (input.books.sandboxId) return fail(403, 'Group reports span multiple workspaces and are not available in a sandbox');
  const parsed = z.object({
    workspaceId: optionalText,
    groupId: nonempty.max(100), startDate: DAY, endDate: DAY,
    reportCurrency: z.string().regex(/^[A-Z]{3}$/).optional(), rates: z.string().max(5000).optional(),
    detail: z.enum(['accounts']).optional(),
  }).safeParse(query);
  if (!parsed.success) return fail(400, 'Choose a group and the period (YYYY-MM-DD)', { details: parsed.error.issues });
  let rates: Record<string, { closing: number; average: number; historical: number }> | undefined;
  try {
    rates = parsed.data.rates ? z.record(z.string().regex(/^[A-Z]{3}$/), z.object({ closing: z.number(), average: z.number(), historical: z.number() })).parse(JSON.parse(parsed.data.rates)) : undefined;
  } catch { return fail(400, 'The rates could not be read'); }
  if (input.user.developerWorkspaceId) return fail(403, 'Group reports are not available with an API key');
  try {
    return { status: 200, body: await groupSummary(input.books, { uid: input.user.uid, ...parsed.data, rates }) };
  } catch (error) { return errorResult(error, 'Could not make the group summary'); }
}

async function readLegacyReport(input: ReportReadInput, query: Record<string, unknown>): Promise<ReaderResult> {
  const parsed = WorkspaceIdSchema.extend({
    type: z.enum(['customer', 'vendor']), contactId: nonempty, startDate: optionalText, endDate: optionalText, entity: optionalText200,
  }).safeParse(query);
  if (!parsed.success) return fail(400, 'Invalid parameters', { details: parsed.error.issues });
  const { workspaceId, type, contactId, startDate, endDate, entity } = parsed.data;
  try {
    const scope = reportReadScope(input.live, input.books);
    await scope.authorize(workspaceId, input.user);
    const loaded = await loadStatement(input.books, workspaceId, contactId, { startDate, endDate, entity }, type);
    if (!loaded) return fail(404, 'Contact not found');
    return { status: 200, body: loaded.entity ? { ...loaded.statement, entity: loaded.entity } : loaded.statement };
  } catch (error) { return errorResult(error, 'Failed to generate Statement'); }
}

async function readBudgetVsActual(input: ReportReadInput, query: Record<string, unknown>): Promise<ReaderResult> {
  const parsed = WorkspaceIdSchema.extend({ month: optionalText }).safeParse(query);
  if (!parsed.success) return fail(400, 'Invalid parameters', { details: parsed.error.issues });
  const { workspaceId, month } = parsed.data;
  try {
    const scope = reportReadScope(input.live, input.books);
    const { data: ws } = await scope.authorize(workspaceId, input.user);
    const wsTimezone = typeof ws?.timezone === 'string' ? ws.timezone : undefined;
    const targetMonth = month ? String(month) : getDateInTimezoneISO(new Date(), wsTimezone).substring(0, 7);
    const [yearStr, monthNumStr] = targetMonth.split('-');
    const year = Number.parseInt(yearStr, 10); const monthNum = Number.parseInt(monthNumStr, 10);
    const lastDay = new Date(year, monthNum, 0).getDate();
    const startDate = `${year}-${String(monthNum).padStart(2, '0')}-01`;
    const endDate = `${year}-${String(monthNum).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    const budgetsSnap = await input.books.collection('budgets').where('workspaceId', '==', workspaceId).get();
    const context = await reportContext(input, workspaceId, startDate, endDate);
    return { status: 200, body: legacyBudgetReport(computeBudgetActual({
      budgets: budgetsSnap.docs.map(doc => doc.data() as Budget & { accountId?: string }), accounts: context.accounts,
      transactions: context.transactions, month: targetMonth, bookCurrency: context.baseCurrency,
    })) as unknown as Record<string, unknown> };
  } catch (error) { return errorResult(error, 'Failed to generate budget vs actual report'); }
}

async function readStock(input: ReportReadInput, query: Record<string, unknown>): Promise<ReaderResult> {
  const parsed = z.object({ workspaceId: id200, startDate: DAY, endDate: DAY }).safeParse(query);
  const agingParsed = z.object({ workspaceId: id200, asOf: DAY }).safeParse(query);
  const isAging = !parsed.success && agingParsed.success;
  if (!parsed.success && !agingParsed.success) return fail(400, 'Say the workspace and the period (from before to)', { details: (parsed.success ? agingParsed : parsed).error.issues });
  const workspaceId = String((parsed.success ? parsed.data.workspaceId : agingParsed.success ? agingParsed.data.workspaceId : ''));
  try {
    const scope = reportReadScope(input.live, input.books);
    await scope.authorize(workspaceId, input.user);
    if (!(await stockMovesReady(input.books))) return fail(503, 'Stock history is not set up in this database yet');
    const asOf = isAging && agingParsed.success ? agingParsed.data.asOf : parsed.success ? parsed.data.endDate : '';
    const moves = (await input.books.collection('stockMoves').where('workspaceId', '==', workspaceId).where('date', '<=', asOf).get()).docs.map(d => ({ ...d.data(), id: d.id }) as StockMove);
    if (isAging) return ok({ asOf, items: stockAging(moves, asOf) });
    if (!parsed.success) return fail(400, 'Invalid parameters');
    return ok({ startDate: parsed.data.startDate, endDate: parsed.data.endDate, items: itemDetails(moves, parsed.data.startDate, parsed.data.endDate) });
  } catch (error) { return errorResult(error, 'Could not read the stock history'); }
}

async function readRegistered(input: ReportReadInput, reportId: string, query: Record<string, unknown>): Promise<ReaderResult> {
  const workspaceId = typeof query.workspaceId === 'string' ? query.workspaceId.trim() : '';
  if (!workspaceId) return fail(400, 'workspaceId is required');
  const params: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(query)) if (!['workspaceId', 'format', 'locale', '_read'].includes(key)) params[key] = value;
  try {
    const scope = reportReadScope(input.live, input.books);
    return { status: 200, body: await executeRegisteredReport(scope, input.user, workspaceId, reportId, params) };
  } catch (error) { return errorResult(error, 'Failed to execute registered report'); }
}

function trimSlashes(path: string): string {
  let start = 0; let end = path.length;
  while (start < end && path.charCodeAt(start) === 47) start++;
  while (end > start && path.charCodeAt(end - 1) === 47) end--;
  return path.slice(start, end);
}

/** One typed reader for every report route the assistant service can call. */
export async function readReport(input: ReportReadInput, reportPath: string, query: Record<string, unknown>): Promise<ReaderResult> {
  const report = trimSlashes(reportPath);
  if (report.startsWith('registry/')) return readRegistered(input, report.slice('registry/'.length), query);
  const contract = routeContract('reports', 'GET', `/${report}`);
  if (contract) {
    const problem = contractProblem(contract, query);
    if (problem) return fail(400, problem.message, { code: problem.code, details: { unsupported: problem.unsupported, accepted: contract.params } });
  }
  switch (report) {
    case 'profit-and-loss': case 'pl': return readProfitAndLoss(input, query);
    case 'balance-sheet': return readBalanceSheet(input, query);
    case 'aging': return readAging(input, query);
    case 'trial-balance': return readTrialBalance(input, query);
    case 'cash-flow': return readCashFlow(input, query);
    case 'general-ledger': return readGeneralLedger(input, query);
    case 'group-summary': return readGroupSummary(input, query);
    case 'budget-vs-actual': return readBudgetVsActual(input, query);
    case 'statement': return readLegacyReport(input, query);
    case 'inventory-details': case 'stock-aging': return readStock(input, query);
    case 'explain': {
      const raw = query.accountIds;
      return readExplain(input, { ...query, accountIds: Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',').filter(Boolean) : raw });
    }
    case 'by-label': {
      const parsed = z.object({ workspaceId: id200, dimensionId: nonempty.max(100), startDate: DAY, endDate: DAY }).safeParse(query);
      if (!parsed.success || parsed.data.startDate > parsed.data.endDate) return fail(400, 'Choose a label and the period (from before to)');
      try {
        const q = parsed.data; const context = await reportContext(input, q.workspaceId, q.startDate, q.endDate);
        return { status: 200, body: profitByLabel(context.accounts, context.transactions, q.dimensionId, q.startDate, q.endDate, context.baseCurrency) as unknown as Record<string, unknown> };
      } catch (error) { return errorResult(error, 'Could not make the report by label'); }
    }
    case 'balance-sheet-by-label': {
      const parsed = z.object({ workspaceId: id200, dimensionId: nonempty.max(100), value: id200, endDate: DAY }).safeParse(query);
      if (!parsed.success) return fail(400, 'Choose a label, one of its values and the date');
      try {
        const q = parsed.data;
        const day = await reportContext(input, q.workspaceId, q.endDate, q.endDate);
        const opening = await openingBefore(input.books, q.workspaceId, day.accounts, q.endDate, { byLabel: true, gross: true });
        if (opening) return { status: 200, body: balanceSheetByLabel(day.accounts, day.transactions, q.dimensionId, q.value, q.endDate, labelOpeningOf(opening, q.dimensionId, q.value), day.baseCurrency) as unknown as Record<string, unknown> };
        const context = await reportContext(input, q.workspaceId, undefined, q.endDate);
        return { status: 200, body: balanceSheetByLabel(context.accounts, context.transactions, q.dimensionId, q.value, q.endDate, undefined, context.baseCurrency) as unknown as Record<string, unknown> };
      } catch (error) { return errorResult(error, 'Could not make the balance sheet by label'); }
    }
    default: return fail(404, `No such report: ${report}`, { code: 'REPORT_NOT_FOUND' });
  }
}

// ── Balances ─────────────────────────────────────────────────────────────────────────────────

const MAX_DAYS = 3 * 366;
const oneCalendarYear = (from: string, to: string) => /^\d{4}-01-01$/.test(from) && to === `${from.slice(0, 4)}-12-31`;
const validDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

function rangeOf(query: Record<string, unknown>, extraValid = true): { workspaceId: string; from: string; to: string } | null {
  const workspaceId = typeof query.workspaceId === 'string' ? query.workspaceId : '';
  const from = typeof query.from === 'string' ? query.from : '';
  const to = typeof query.to === 'string' ? query.to : '';
  if (!workspaceId || !validDate(from) || !validDate(to) || from > to || (Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_DAYS || !extraValid) return null;
  return { workspaceId, from, to };
}

async function authorizedBalance(input: BalanceReadInput, workspaceId: string): Promise<ReaderResult | null> {
  try {
    await reportReadScope(input.live, input.books).authorize(workspaceId, input.user);
    return null;
  } catch (error) {
    if (isWorkspaceNotFoundError(errorMessage(error))) return fail(404, 'Workspace not found');
    return fail(403, 'Forbidden');
  }
}

/** One typed reader for every balance route contract. */
export async function readBalance(input: BalanceReadInput): Promise<ReaderResult> {
  const query = input.query;
  const path = trimSlashes(input.path);
  const workspaceIdRaw = typeof query.workspaceId === 'string' ? query.workspaceId : '';
  const contract = routeContract('balances', 'GET', `/${path}`);
  if (contract) {
    const problem = contractProblem(contract, query);
    if (problem) return fail(400, problem.message, { code: problem.code, details: { unsupported: problem.unsupported, accepted: contract.params } });
  }
  try {
    if (path === '') {
      const asOf = date(query.asOf);
      const byLabel = query.byLabel === '1' || query.byLabel === 'true';
      if (!workspaceIdRaw || !validDate(asOf)) return fail(400, 'workspaceId and asOf (YYYY-MM-DD) are required');
      const denied = await authorizedBalance(input, workspaceIdRaw); if (denied) return denied;
      const result = await balancesAsOf(input.books, workspaceIdRaw, asOf, { byLabel });
      return ok({ workspaceId: workspaceIdRaw, asOf, accounts: result.accounts, retainedEarnings: result.retainedEarnings, ...(byLabel ? { byLabel: result.byLabel || {} } : {}), snapshot: result.snapshot, entriesRead: result.entriesRead });
    }
    if (path === 'dashboard-snapshot') {
      if (!workspaceIdRaw) return fail(400, 'workspaceId is required');
      if (input.user.assistantSandboxId) return fail(403, 'Only the person can use this address', { code: 'PERSON_ONLY' });
      const denied = await authorizedBalance(input, workspaceIdRaw); if (denied) return denied;
      const includeScenarios = query.includeScenarios === '1';
      const keys: Array<keyof typeof LEDGER_COLLECTIONS> = ['accounts', 'transactions', 'invoices', 'bills', 'customers', 'vendors'];
      if (includeScenarios) keys.push('scenarios');
      const result = await input.books.runTransaction(async tx => {
        const values: Record<string, unknown[]> = {}; const truncated: string[] = [];
        for (const key of keys) {
          const spec = LEDGER_COLLECTIONS[key] as { collection: string; cap: number; newestFirstBy?: string };
          let read: Query = input.books.collection(spec.collection).where('workspaceId', '==', workspaceIdRaw);
          if (spec.newestFirstBy) read = read.orderBy(spec.newestFirstBy, 'desc');
          read = read.limit(spec.cap);
          const snap = await tx.get(read);
          values[key] = snap.docs.map(doc => ({ id: doc.id, ...doc.data(), ...(key === 'vendors' && { bankDetails: undefined, metadata: undefined }) }));
          if (snap.docs.length >= spec.cap) truncated.push(key);
        }
        return { values, truncated };
      }, { readOnly: true });
      return ok({ workspaceId: workspaceIdRaw, ...result });
    }
    if (path === 'closed-through') {
      if (!workspaceIdRaw) return fail(400, 'workspaceId is required');
      const denied = await authorizedBalance(input, workspaceIdRaw); if (denied) return denied;
      const count = await input.books.collection('transactions').where('workspaceId', '==', workspaceIdRaw).count().get();
      const big = count.data().count > LEDGER_COLLECTIONS.transactions.cap;
      const snapshot = big ? await freshSnapshot(input.books, workspaceIdRaw, new Date().toISOString().slice(0, 10)) : null;
      return ok({ workspaceId: workspaceIdRaw, closedThrough: snapshot ? snapshot.asOf : null });
    }
    if (path === 'activity') {
      const from = date(query.from); const to = date(query.to); const exclude = date(query.excludeDocumentId);
      if (!workspaceIdRaw || !validDate(from) || !validDate(to) || from > to || (Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_DAYS || exclude.length > 200) {
        return fail(400, `workspaceId, from and to (YYYY-MM-DD, from ≤ to, at most ${MAX_DAYS} days) are required`);
      }
      const denied = await authorizedBalance(input, workspaceIdRaw); if (denied) return denied;
      const result = await activityOver(input.books, workspaceIdRaw, from, to, exclude || undefined, input.user.uid);
      return ok({ workspaceId: workspaceIdRaw, from, to, months: result.months, entriesRead: result.entriesRead, ...(result.pendingReversal ? { pendingReversal: result.pendingReversal } : {}) });
    }
    if (path === 'top-lines') {
      const limit = query.limit === undefined ? 25 : Number(query.limit);
      const range = rangeOf(query, Number.isInteger(limit) && limit >= 1 && limit <= 100);
      if (!range) return fail(400, `workspaceId, from and to (YYYY-MM-DD, from ≤ to, at most ${MAX_DAYS} days) and a limit of 1–100 are required`);
      const denied = await authorizedBalance(input, range.workspaceId); if (denied) return denied;
      const result = await topLinesOver(input.books, range.workspaceId, range.from, range.to, limit);
      return ok({ ...range, limit, topExpenses: result.topExpenses, topIncome: result.topIncome, entriesRead: result.entriesRead });
    }
    if (path === 'sales-by-item') {
      const range = rangeOf(query);
      if (!range) return fail(400, `workspaceId, from and to (YYYY-MM-DD, from ≤ to, at most ${MAX_DAYS} days) are required`);
      const denied = await authorizedBalance(input, range.workspaceId); if (denied) return denied;
      const result = await salesByItemOver(input.books, range.workspaceId, range.from, range.to);
      return ok({ ...range, rows: result.rows, totals: result.totals, invoicesRead: result.invoicesRead });
    }
    if (path === 'asset-register') {
      const asOf = date(query.asOf);
      if (!workspaceIdRaw || !validDate(asOf) || !validCustomReportPeriod({ startDate: asOf, endDate: asOf })) return fail(400, 'workspaceId and asOf (YYYY-MM-DD) are required');
      const denied = await authorizedBalance(input, workspaceIdRaw); if (denied) return denied;
      return ok({ workspaceId: workspaceIdRaw, asOf, ...await assetRegisterAsOf(input.books, workspaceIdRaw, asOf) });
    }
    if (path === 'depreciation-ledger') {
      const from = date(query.from); const to = date(query.to);
      if (!workspaceIdRaw || !validDate(from) || !validDate(to) || !validCustomReportPeriod({ startDate: from, endDate: to })) return fail(400, 'workspaceId, from and to (YYYY-MM-DD, from ≤ to) are required');
      const denied = await authorizedBalance(input, workspaceIdRaw); if (denied) return denied;
      return ok({ workspaceId: workspaceIdRaw, from, to, ...await depreciationLedgerOver(input.books, workspaceIdRaw, from, to) });
    }
    if (path === 'profitability') {
      const by = date(query.by);
      const range = rangeOf(query, (PROFITABILITY_BY as readonly string[]).includes(by));
      if (!range) return fail(400, `workspaceId, from and to (YYYY-MM-DD, from ≤ to, at most ${MAX_DAYS} days) and by (customer, item or project) are required`);
      const denied = await authorizedBalance(input, range.workspaceId); if (denied) return denied;
      return ok({ ...range, by, ...await profitabilityOver(input.books, range.workspaceId, by as ProfitabilityBy, range.from, range.to) });
    }
    if (path === 'sales-trends') {
      const group = date(query.group); const from = date(query.from); const to = date(query.to);
      let trend = false; try { trend = from === trendWindowStart(to); } catch { trend = false; }
      const range = rangeOf(query, (group === 'customer' || group === 'item') && trend);
      if (!range) return fail(400, `workspaceId, from and to (YYYY-MM-DD, from ≤ to, at most ${MAX_DAYS} days) covering the twelve months that end on to, and group (customer or item) are required`);
      const denied = await authorizedBalance(input, range.workspaceId); if (denied) return denied;
      return ok({ ...range, group, ...await salesTrendsOver(input.books, range.workspaceId, group as 'customer' | 'item', range.from, range.to) });
    }
    if (path === 'registration-threshold') {
      const from = date(query.from); const to = date(query.to);
      const entityDimensionId = date(query.entity); const activityDimensionId = date(query.activity);
      if (!workspaceIdRaw || !validDate(from) || !validDate(to) || from > to || to !== thresholdWindowStart(to) || entityDimensionId.length > 200 || activityDimensionId.length > 200) return fail(400, 'workspaceId, from and to (YYYY-MM-DD, ending on the threshold window end) are required');
      const denied = await authorizedBalance(input, workspaceIdRaw); if (denied) return denied;
      return ok({ workspaceId: workspaceIdRaw, from, to, ...await registrationThresholdOver(input.books, workspaceIdRaw, from, to, { entityDimensionId, activityDimensionId }) });
    }
    if (path === 'spread-waterfall') {
      const from = date(query.from); const to = date(query.to); const side = date(query.side);
      let valid = false; try { valid = from === monthsBetween(from, to)[0]; } catch { valid = false; }
      if (!workspaceIdRaw || !validDate(from) || !validDate(to) || from > to || !valid || (side !== 'invoice' && side !== 'bill')) return fail(400, 'workspaceId, from and to (YYYY-MM-DD, from ≤ to) and side (invoice or bill) are required');
      const denied = await authorizedBalance(input, workspaceIdRaw); if (denied) return denied;
      return ok({ workspaceId: workspaceIdRaw, from, to, side, ...await spreadWaterfallOver(input.books, workspaceIdRaw, side, from, to) });
    }
    if (path === 'customer-lifetime-value') {
      const from = date(query.from) || ALL_HISTORY_FROM; const to = date(query.to); const lifespan = Number(query.lifespan);
      if (!workspaceIdRaw || !validDate(from) || !validDate(to) || from > to || !validCustomReportPeriod({ startDate: from, endDate: to }) || !Number.isInteger(lifespan) || lifespan < 1 || lifespan > 20) {
        return fail(400, 'workspaceId, from and to (YYYY-MM-DD, 1900–2999, from ≤ to) and lifespan (1–20 years) are required');
      }
      const denied = await authorizedBalance(input, workspaceIdRaw); if (denied) return denied;
      return ok({ workspaceId: workspaceIdRaw, from, to, lifespan, ...await customerLifetimeValueOver(input.books, workspaceIdRaw, from, to, lifespan) });
    }
    if (path === 'entry-query') {
      const text = (k: string) => date(query[k]);
      const cents = (k: string) => (text(k) === '' ? undefined : Number(text(k)));
      const min = cents('min'); const max = cents('max');
      const accountIds = text('accounts') ? text('accounts').split(',').filter(Boolean) : [];
      const good = [min, max].every(v => v === undefined || Number.isSafeInteger(v)) && text('q').length <= ENTRY_QUERY_TEXT_MAX && accountIds.length <= 200;
      const range = rangeOf(query, good);
      if (!range) return fail(400, `workspaceId, from and to (YYYY-MM-DD, from ≤ to, at most ${MAX_DAYS} days), q (at most ${ENTRY_QUERY_TEXT_MAX} characters), min and max (whole cents), accounts (at most 200 ids) are required`);
      const denied = await authorizedBalance(input, range.workspaceId); if (denied) return denied;
      return ok({ ...range, ...await entryQueryOver(input.books, range.workspaceId, range.from, range.to, { searchTerm: text('q') || undefined, minAmountCents: min, maxAmountCents: max, accountIds }) });
    }
    if (path === 'entry-years') {
      if (!workspaceIdRaw) return fail(400, 'workspaceId is required');
      const denied = await authorizedBalance(input, workspaceIdRaw); if (denied) return denied;
      return ok({ workspaceId: workspaceIdRaw, years: await entryYearsOf(input.books, workspaceIdRaw) });
    }
    const oneYear = path === 'monthly-averages' || path === 'item-group-margin' || path === 'purchase-trends';
    const range = rangeOf(query, !oneYear || oneCalendarYear(date(query.from), date(query.to)));
    if (!range) return fail(400, `workspaceId, from and to (YYYY-MM-DD, from ≤ to, at most ${MAX_DAYS} days)${oneYear ? ' covering one calendar year' : ''} are required`);
    const readers: Record<string, (db: Firestore, ws: string, from: string, to: string) => Promise<Record<string, unknown>>> = {
      'expense-by-category': (db, ws, from, to) => expenseByCategoryOver(db, ws, from, to),
      'income-by-source': (db, ws, from, to) => incomeBySourceOver(db, ws, from, to),
      'monthly-averages': (db, ws, from, to) => monthlyAveragesOver(db, ws, from, to),
      'tag-breakdown': (db, ws, from, to) => tagReportOver(db, ws, from, to),
      'customer-gross-profit': (db, ws, from, to) => customerGrossProfitOver(db, ws, from, to),
      'item-group-margin': (db, ws, from, to) => itemGroupMarginOver(db, ws, from, to),
      'purchase-trends': (db, ws, from, to) => purchaseTrendsOver(db, ws, from, to),
      'chart-exploration': (db, ws, from, to) => chartExplorationOver(db, ws, from, to),
      'transactions-by-reference': (db, ws, from, to) => referencesOver(db, ws, from, to),
      'general-ledger': (db, ws, from, to) => generalLedgerOver(db, ws, from, to),
    };
    const reader = readers[path];
    if (!reader) return fail(404, `No such balance report: ${path}`, { code: 'REPORT_NOT_FOUND' });
    const denied = await authorizedBalance(input, range.workspaceId); if (denied) return denied;
    return ok({ ...range, ...await reader(input.books, range.workspaceId, range.from, range.to) });
  } catch (error) {
    return fail(500, `Could not read ${path || 'the balances'}`, { details: errorMessage(error) });
  }
}

export function stringBalanceQuery(query: Record<string, unknown>): Record<string, string> {
  return stringQuery(query);
}

export function stringReportQuery(query: Record<string, unknown>): Record<string, string> {
  return stringQuery(query);
}
