import { errorMessage, requestUser } from '../auth/requestUser';
import express from "express";
import type { DecodedIdToken } from "../auth/supabaseAuth";
import type { DocumentData, Query } from "../db/firestore";
import { id200, nonempty, optionalText, optionalText200, z } from '../../lib/validation';
import { BOOK_CURRENCY_MISSING, BookCurrencyMissingError, bookCurrencyFrom, isBookCurrencyMissing, booksCurrency } from '../../lib/bookCurrency';
import { getDb } from "../db/firestore";
import { isOpenBill, isOpenInvoice, isPostable, lineAmount } from "../../lib/txFilters";
import { ReportRangeSchema, WorkspaceIdSchema } from "../../schemas";
import { addDaysYMD, getDateInTimezoneISO } from "../../lib/calendarDate";
import {
  computeProfitAndLoss,
  profitAndLossPeriodEntries,
  computeBalanceSheet,
  computeTrialBalance,
  computeCashFlow,
  computeGeneralLedger,
  isCashFlowCashAccount
} from "../reports/computeReports";
import type { Bill, Budget, ChartAccount, Invoice, Transaction as LedgerTransaction } from "../../types";
import { agingBucket, overdueDaysOf, outstandingAsOfCents } from '../../lib/aging';
import { GroupReportError, groupSummary } from '../reports/groupReport';
import { loadStatement, StatementScopeError } from '../services/statementService';
import { isWorkspaceNotFoundError } from '../reports/readScope';
import { balanceSheetByLabel, profitByLabel } from '../reports/byLabel';
import { cashBasisBalanceSheet, cashBasisEntries, type CashBasisPayment } from '../reports/cashBasis';
import { explainFigure } from '../reports/explain';
import { budgetLabel } from '../../lib/budgetByLabel';
import { computeBudgetActual, legacyBudgetReport, type BudgetActualSourceLine } from '../reports/budgetActual';
import { explainBudgetActual } from '../reports/budgetActualExplain';
import { recordHash } from '../../lib/recordLinks';
import { statementEntityDimension } from '../../lib/statementByEntity';
import { stockMovesReady } from '../services/stockMoveService';
import { itemDetailsWithPlaces, stockAging, type StockMove } from '../../lib/stockMoves';
import { openingDebitCents } from '../../lib/accountUtils';
export { balanceRouter } from './balanceRoutes';
import { grossOf, labelOpeningOf, openingBefore, openingKey } from '../reports/reportOpening';
import { logSafe, logSafeFields, logSafeMessage } from '../utils/logSafe';
import { safeRequestTarget } from '../http/safeRequestTarget';
import { createOperationalReportRouter } from './operationalReportRoutes';
import { createRegisteredReportRouter } from './registeredReportRoutes';
import type { ReportOutput } from '../reports/registry';
import { buildServerMigrationControls } from '../services/migrationVerificationService';
import { reportReadScope } from '../reports/readScope';
import { enforceRouteContract } from '../reports/reportContracts';
import { stableLabelValue } from '../../lib/dimensionUtils';
import { chartWithoutOpenings, historyNote, activityNote, LabelFilterRefusal, labelExpressionFromParams, loadLabelValues, resolveRequestLabels, scopeCashFlowEntries, type LabelScopeNote } from '../reports/labelledReports';
import { FULL_LABEL_SUPPORT, LabelExpressionError, scopeTransactionsToExpression, type LabelExpression, type ResolvedLabelExpression } from '../../lib/labelExpression';

import { loadAgingSettlements } from '../reports/agingSettlements';
import { REPORT_CACHE, remember, withProvenance, getCacheKey } from '../reports/reportCache';
export { invalidateWorkspaceReportCache, REPORT_CACHE_LIMIT, rememberReport, reportCacheSize, getCacheKey } from '../reports/reportCache';

interface AuthUser extends DecodedIdToken {
  email_verified: boolean;
}

interface AuthenticatedRequest extends express.Request {
  user: AuthUser;
}

function sendError(res: express.Response, message: string, status: number = 500, details?: unknown) {
  console.error(`[API Error] ${status}: ${logSafeMessage(message)} (Path: ${logSafe(safeRequestTarget(res.req?.originalUrl || "unknown"))})`, logSafeFields(details));
  res.status(status).json({
    status: "error",
    message,
    ...(details ? { details } : {})
  });
}

function reportError(res: express.Response, error: unknown, fallbackMessage = "Internal Reporting Error") {
  if (error instanceof LabelFilterRefusal || error instanceof LabelExpressionError) {
    return res.status(400).json({ status: 'error', code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) });
  }
  const msg = errorMessage(error);
  if (msg === BOOK_CURRENCY_MISSING || isBookCurrencyMissing(error)) return sendError(res, BOOK_CURRENCY_MISSING, 409);
  if (/not a member|Unauthorized|FORBIDDEN/i.test(msg)) return sendError(res, "Forbidden", 403);
  if (isWorkspaceNotFoundError(msg)) return sendError(res, "Workspace not found", 404);
  sendError(res, fallbackMessage, 500, msg);
}

async function loadCashBasisPayments(db: ReturnType<typeof getDb>, workspaceId: string): Promise<CashBasisPayment[]> {
  const payments = (await db.collection('payments').where('workspaceId', '==', workspaceId).get()).docs.map(d => ({ ...d.data(), id: d.id }) as CashBasisPayment);
  const advanceRows = (await db.collection('paymentAllocations').where('workspaceId', '==', workspaceId).where('kind', '==', 'advance_application').get())
    .docs.map(d => d.data() as { sourceId?: string; documentId?: string; documentType?: 'invoice' | 'bill'; date?: string });
  const applicationsByPayment = new Map<string, CashBasisPayment['applications']>();
  for (const r of advanceRows) {
    if (!r.sourceId || !r.documentId || !r.date) continue;
    const list = applicationsByPayment.get(r.sourceId) ?? [];
    list.push({ documentId: r.documentId, documentType: r.documentType || 'invoice', date: r.date });
    applicationsByPayment.set(r.sourceId, list);
  }
  for (const p of payments) {
    const applications = applicationsByPayment.get(p.id);
    if (applications) p.applications = applications;
  }
  return payments;
}

export function createReportRouter(live = getDb(), db = live): express.Router {
  const scope = reportReadScope(live, db);
  const reportRouter = express.Router();
  reportRouter.use(enforceRouteContract('reports'));
  if (db.sandboxId) reportRouter.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  const operationalReportRouter = createOperationalReportRouter(scope);
  reportRouter.use(operationalReportRouter);
  const registeredReportRouter = createRegisteredReportRouter(scope, {
    async read(req, workspaceId, reportId, params) {
      if (db.sandboxId) return { key: null };
      const snapPart =
        reportId === 'balance-sheet' && params.basis !== 'cash'
          ? await openingKey(db, workspaceId, typeof params.endDate === 'string' ? params.endDate : undefined)
          : 'none';
      const key = getCacheKey(req, `reg:${reportId}:${snapPart}`, { workspaceId, reportId, ...params });
      const cached = REPORT_CACHE.get(key);
      if (cached && cached.expiry > Date.now()) {
        return { key, hit: { data: cached.data as ReportOutput, at: cached.at } };
      }
      return { key };
    },
    write(key, workspaceId, output) {
      remember(key, output, workspaceId);
    },
  });
  reportRouter.use(registeredReportRouter);

  async function authorizeWorkspace(req: AuthenticatedRequest, workspaceId: string) {
    return scope.authorize(workspaceId, req.user);
  }

  function bookCurrency(ws: { currency?: string } | undefined): string {
    const code = bookCurrencyFrom(ws);
    if (!code) throw new BookCurrencyMissingError();
    return code;
  }

  async function getReportContext(req: AuthenticatedRequest, workspaceId: string, startDate?: string, endDate?: string) {
    const { data: ws } = await authorizeWorkspace(req, workspaceId);
    const accountsSnap = await db.collection("chartAccounts").where("workspaceId", "==", workspaceId).get();

    let txQuery: Query = db.collection("transactions").where("workspaceId", "==", workspaceId);
    if (startDate) {
      txQuery = txQuery.where("date", ">=", startDate);
    }
    if (endDate) {
      txQuery = txQuery.where("date", "<", addDaysYMD(endDate, 1));
    }

    const transactions: LedgerTransaction[] = [];
    const txStream = txQuery.stream();

    for await (const chunk of txStream as AsyncIterable<{ id: string; data: () => DocumentData }>) {
      transactions.push({ ...chunk.data(), id: chunk.id } as LedgerTransaction);
    }

    return {
      accounts: accountsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as ChartAccount),
      transactions,
      baseCurrency: bookCurrency(ws as { currency?: string } | undefined),
      workspaceData: (ws || {}) as Record<string, unknown>,
      defaultAccountMappings: (ws as { defaultAccountMappings?: Record<string, string | undefined> } | undefined)?.defaultAccountMappings,
    };
  }

  function requestLabels(res: express.Response, params: Record<string, unknown>): { expr: LabelExpression | null } | null {
    try {
      return { expr: labelExpressionFromParams(params) };
    } catch (error) {
      reportError(res, error);
      return null;
    }
  }
  const labelsOf = (workspaceId: string, workspaceData: Record<string, unknown>, expr: LabelExpression | null): Promise<ResolvedLabelExpression | null> =>
    resolveRequestLabels(db, workspaceId, workspaceData, expr, FULL_LABEL_SUPPORT);
  const BASIS = z.enum(['accrual', 'cash']).optional();

  reportRouter.get(["/profit-and-loss", "/pl"], async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const result = ReportRangeSchema.safeParse(req.query);
    if (!result.success) return sendError(res, "Invalid parameters", 400, result.error.issues);
    // RCC-1: a basis other than accrual or cash is refused (it used to read as accrual)
    const basisParsed = BASIS.safeParse(req.query.basis);
    if (!basisParsed.success) return sendError(res, "basis must be accrual or cash", 400);
    const { workspaceId, startDate, endDate } = result.data;
    const labelled = requestLabels(res, req.query);
    if (!labelled) return;
    try {
      // AF-015: membership first, so someone removed from the workspace is not served its cached figures
      await authorizeWorkspace(authReq, workspaceId);
      const cacheKey = db.sandboxId ? null : getCacheKey(req, 'none', { workspaceId, startDate, endDate, basis: req.query.basis === 'cash' ? 'cash' : 'accrual' });
      const cached = cacheKey === null ? undefined : REPORT_CACHE.get(cacheKey);
      if (cached && cached.expiry > Date.now()) return res.json(withProvenance(cached.data, cached.at));
      // N-08: on cash basis, invoices and bills count when paid (cashBasis.ts): their postings may be
      // older than the period, so the whole history up to the end is read, with the payments
      if (req.query.basis === 'cash') {
        const { accounts, transactions, baseCurrency, workspaceData } = await getReportContext(authReq, workspaceId, undefined, endDate || undefined);
        const labels = await labelsOf(workspaceId, workspaceData, labelled.expr);
        const payments = await loadCashBasisPayments(db, workspaceId);
        // BM-04 (#651): the books' currency, so a payment in ¥ (no decimals) or KWD (three) is converted with
        // the minor-unit shift; the same rate-only conversion made cash-basis revenue 100x too small.
        const { entries, leftOut } = cashBasisEntries(accounts, transactions, payments, baseCurrency, endDate);
        // RCC-1: the settlement copies keep their lines' labels, so the filter applies to the paid share
        // only the period's entries are checked against the filter: an older ambiguous label cannot change this figure
        const pl = { ...computeProfitAndLoss(accounts, scopeTransactionsToExpression(profitAndLossPeriodEntries(entries, startDate, endDate), labels), startDate, endDate, baseCurrency), basis: 'cash', leftOut, ...(labels ? { labelScope: activityNote(labels) } : {}) };
        remember(cacheKey, pl, workspaceId);
        return res.json(withProvenance(pl));
      }
      const { accounts, transactions, baseCurrency, workspaceData } = await getReportContext(authReq, workspaceId, startDate, endDate);
      const labels = await labelsOf(workspaceId, workspaceData, labelled.expr);
      const pl = { ...computeProfitAndLoss(accounts, scopeTransactionsToExpression(transactions, labels), startDate, endDate, baseCurrency), ...(labels ? { labelScope: activityNote(labels) } : {}) };
      remember(cacheKey, pl, workspaceId);
      res.json(withProvenance(pl));
    } catch (error) {
      reportError(res, error);
    }
  });

  reportRouter.get("/balance-sheet", async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const result = ReportRangeSchema.extend({ asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).safeParse(req.query);
    if (!result.success) return sendError(res, "Invalid parameters", 400, result.error.issues);
    const basisParsed = BASIS.safeParse(req.query.basis);
    if (!basisParsed.success) return sendError(res, "basis must be accrual or cash", 400);
    // RCC-1: asOfDate is the balance sheet's date too (it used to be ignored, giving every date); two different dates are refused
    if (result.data.asOfDate && result.data.endDate && result.data.asOfDate !== result.data.endDate) {
      return sendError(res, "asOfDate and endDate name different dates; give one", 400);
    }
    const { workspaceId } = result.data;
    const endDate = result.data.endDate || result.data.asOfDate;
    const labelled = requestLabels(res, req.query);
    if (!labelled) return;
    if (labelled.expr && req.query.basis === 'cash') {
      return res.status(400).json({ status: 'error', code: 'LABEL_UNSUPPORTED', message: 'The cash-basis balance sheet cannot be filtered by label (it reworks whole entries); use accrual basis' });
    }
    try {
      const cash = req.query.basis === 'cash';
      if (labelled.expr) {
        // RCC-1: every labelled line since the beginning, without the accounts' own opening balances (no label)
        const { accounts, transactions, baseCurrency, workspaceData } = await getReportContext(authReq, workspaceId, undefined, endDate);
        const labels = await labelsOf(workspaceId, workspaceData, labelled.expr);
        const chart = chartWithoutOpenings(accounts);
        const bs = computeBalanceSheet(chart.accounts, scopeTransactionsToExpression(transactions, labels), endDate, undefined, baseCurrency);
        return res.json(withProvenance({ ...bs, ...(labels ? { labelScope: historyNote(labels, chart.excluded) } : {}) }));
      }
      // L-123: the cache key carries the snapshot read, checked only once the person may see the workspace
      await authorizeWorkspace(authReq, workspaceId);
      const cacheKey = db.sandboxId ? null : getCacheKey(req, cash ? 'none' : await openingKey(db, workspaceId, endDate), { workspaceId, endDate, basis: cash ? 'cash' : 'accrual' });
      const cached = cacheKey === null ? undefined : REPORT_CACHE.get(cacheKey);
      if (cached && cached.expiry > Date.now()) return res.json(withProvenance(cached.data, cached.at));
      if (!cash && endDate) {
        const { accounts, transactions, baseCurrency } = await getReportContext(authReq, workspaceId, endDate, endDate);
        const opening = await openingBefore(db, workspaceId, accounts, endDate, { gross: true });
        if (opening) {
          const bs = computeBalanceSheet(accounts, transactions, endDate, opening.accounts, baseCurrency);
          remember(cacheKey, bs, workspaceId);
          return res.json(withProvenance(bs));
        }
      }
      const { accounts, transactions, baseCurrency } = await getReportContext(authReq, workspaceId, undefined, endDate);
      // N-08: on cash basis, without trade receivables and payables (cashBasis.ts)
      if (cash) {
        const payments = await loadCashBasisPayments(db, workspaceId);
        const cashBs = cashBasisBalanceSheet(accounts, transactions, payments, endDate || undefined, baseCurrency);
        remember(cacheKey, cashBs, workspaceId);
        return res.json(withProvenance(cashBs));
      }
      const bs = computeBalanceSheet(accounts, transactions, endDate, undefined, baseCurrency);
      remember(cacheKey, bs, workspaceId);
      res.json(withProvenance(bs));
    } catch (error) {
      reportError(res, error);
    }
  });

  reportRouter.get("/aging", async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const result = WorkspaceIdSchema.extend({ type: z.enum(['ar', 'ap']) }).safeParse(req.query);
    if (!result.success) return sendError(res, "Invalid parameters", 400, result.error.issues);
    const { workspaceId, type } = result.data;

    try {
      const { data: wsData } = await authorizeWorkspace(authReq, workspaceId);
      const collectionName = type === 'ar' ? 'invoices' : 'bills';
      const snap = await db.collection(collectionName)
        .where("workspaceId", "==", workspaceId)
        .get();

      const items = snap.docs.map((doc) => ({ ...doc.data(), id: doc.id }) as Invoice | Bill)
        // open documents only (approved bills too; drafts, void, cancelled and paid are not owed)
        .filter(item => (type === 'ar' ? isOpenInvoice(item) : isOpenBill(item)));
      const aging = {
        current: 0,
        "1-30": 0,
        "31-60": 0,
        "61-90": 0,
        "90+": 0,
        total: 0
      };

      // the same rule as the aging screens (src/lib/aging.ts): what is still owed, base currency, by due date
      const keyOf = { current: 'current', d1_30: '1-30', d31_60: '31-60', d61_90: '61-90', d90plus: '90+' } as const;
      const wsTimezone = typeof wsData?.timezone === 'string' ? wsData.timezone : undefined;
      const todayIso = getDateInTimezoneISO(new Date(), wsTimezone);
      // #816: convert into the book's currency (¥ has no decimals, KWD has three), not the helper's USD default
      const bookCurrency = booksCurrency(wsData);
      // what each settlement cleared in the books, so that this is the receivable to the last unit, as the party aging is
      const settlements = await loadAgingSettlements(db, workspaceId, type === 'ar' ? 'invoice' : 'bill', bookCurrency);
      items.forEach((item) => {
        const outstanding = outstandingAsOfCents(item, settlements, todayIso, bookCurrency);
        if (outstanding === 0) return;
        aging[keyOf[agingBucket(overdueDaysOf(item, outstanding, todayIso))]] += outstanding;
        aging.total += outstanding;
      });

      res.json(aging);
    } catch (error) {
      reportError(res, error, 'Failed to generate aging report');
    }
  });

  reportRouter.get("/inventory-details", async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
    const parsed = z.object({ workspaceId: id200, startDate: day, endDate: day }).safeParse(req.query);
    if (!parsed.success || parsed.data.startDate > parsed.data.endDate) return sendError(res, "Say the workspace and the period (from before to)", 400);
    const q = parsed.data;
    try {
      await authorizeWorkspace(authReq, q.workspaceId);
      if (!(await stockMovesReady(db))) return sendError(res, "Stock history is not set up in this database yet", 503);
      const moves = (await db.collection('stockMoves').where('workspaceId', '==', q.workspaceId).where('date', '<=', q.endDate).get()).docs.map(d => ({ ...d.data(), id: d.id }) as StockMove);
      res.json({ startDate: q.startDate, endDate: q.endDate, items: itemDetailsWithPlaces(moves, q.startDate, q.endDate) });
    } catch (error) {
      if (/not a member|Unauthorized|FORBIDDEN/i.test(errorMessage(error))) return sendError(res, "Forbidden", 403);
      if (isWorkspaceNotFoundError(errorMessage(error))) return sendError(res, "Workspace not found", 404);
      sendError(res, "Could not read the stock history", 500, errorMessage(error));
    }
  });

  reportRouter.get("/stock-aging", async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const parsed = z.object({ workspaceId: id200, asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).safeParse(req.query);
    if (!parsed.success) return sendError(res, "Say the workspace and the day (YYYY-MM-DD)", 400);
    const q = parsed.data;
    try {
      await authorizeWorkspace(authReq, q.workspaceId);
      if (!(await stockMovesReady(db))) return sendError(res, "Stock history is not set up in this database yet", 503);
      const moves = (await db.collection('stockMoves').where('workspaceId', '==', q.workspaceId).where('date', '<=', q.asOf).get()).docs.map(d => ({ ...d.data(), id: d.id }) as StockMove);
      res.json({ asOf: q.asOf, items: stockAging(moves, q.asOf) });
    } catch (error) {
      if (/not a member|Unauthorized|FORBIDDEN/i.test(errorMessage(error))) return sendError(res, "Forbidden", 403);
      if (isWorkspaceNotFoundError(errorMessage(error))) return sendError(res, "Workspace not found", 404);
      sendError(res, "Could not read the stock history", 500, errorMessage(error));
    }
  });

  const explainDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  const explainFilters = { startDate: explainDay.optional(), endDate: explainDay.optional(), labelDimension: z.string().max(100).optional(), labelValue: z.string().max(200).optional(), labels: z.string().max(2000).optional() };
  type ExplainQuery = { workspaceId: string; accountIds: string[]; startDate?: string; endDate?: string; labelDimension?: string; labelValue?: string; labels?: string };

  async function sendExplanation(authReq: AuthenticatedRequest, res: express.Response, q: ExplainQuery) {
    const labelled = requestLabels(res, { ...(q.labels !== undefined ? { labels: q.labels } : {}), ...(q.labelDimension !== undefined ? { labelDimension: q.labelDimension } : {}), ...(q.labelValue !== undefined ? { labelValue: q.labelValue } : {}) });
    if (!labelled) return;
    try {
      const { accounts, transactions, baseCurrency, workspaceData } = await getReportContext(authReq, q.workspaceId, undefined, q.endDate);
      const labels = await labelsOf(q.workspaceId, workspaceData, labelled.expr);
      const explanation = explainFigure(accounts, transactions, {
        homeCurrency: baseCurrency,
        accountIds: q.accountIds, ...(q.startDate ? { startDate: q.startDate } : {}), ...(q.endDate ? { endDate: q.endDate } : {}),
        ...(q.labelDimension && q.labelValue ? { label: { dimensionId: q.labelDimension, value: q.labelValue } } : {}),
      }, labels);
      const documentIds = [...new Set(explanation.lines.map(l => l.document?.type !== 'transaction' ? l.document?.id : undefined).filter((x): x is string => Boolean(x)))];
      if (documentIds.length > 0) {
        const rows = await db.readRows<{ id: string; n: number }>(
          `select data->>'linkedId' as id, count(*)::int as n from ${db.tableSource('documents')}
            where workspace_id = $1 and data->>'linkedId' = any($2) group by 1`, [q.workspaceId, documentIds],
        );
        const counts = new Map(rows.map(r => [r.id, r.n]));
        for (const line of explanation.lines) if (line.document) line.attachments = counts.get(line.document.id) || 0;
      }
      res.json(explanation);
    } catch (error) {
      reportError(res, error, 'Could not explain this number');
    }
  }

  reportRouter.get("/explain", async (req, res) => {
    const parsed = z.object({ workspaceId: nonempty, accountIds: nonempty.max(4000), ...explainFilters, _read: z.string().max(200).optional() }).strict().safeParse(req.query);
    if (!parsed.success) return sendError(res, "Say which accounts and which period", 400, parsed.error.issues);
    await sendExplanation(req as AuthenticatedRequest, res, { ...parsed.data, accountIds: parsed.data.accountIds.split(',').filter(Boolean) });
  });

  reportRouter.post("/explain", async (req, res) => {
    const parsed = z.object({ workspaceId: id200, accountIds: z.array(id200).min(1).max(5000), ...explainFilters }).strict().safeParse(req.body);
    if (!parsed.success) return sendError(res, "Say which accounts and which period", 400, parsed.error.issues);
    await sendExplanation(req as AuthenticatedRequest, res, parsed.data);
  });

  reportRouter.get("/by-label", async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
    const parsed = z.object({ workspaceId: id200, dimensionId: nonempty.max(100), startDate: day, endDate: day }).safeParse(req.query);
    if (!parsed.success || parsed.data.startDate > parsed.data.endDate) return sendError(res, "Choose a label and the period (from before to)", 400);
    const q = parsed.data;
    try {
      const { accounts, transactions, baseCurrency } = await getReportContext(authReq, q.workspaceId, q.startDate, q.endDate);
      res.json(profitByLabel(accounts, transactions, q.dimensionId, q.startDate, q.endDate, baseCurrency, await loadLabelValues(db, q.workspaceId)));
    } catch (error) {
      reportError(res, error, 'Could not make the report by label');
    }
  });

  reportRouter.get("/balance-sheet-by-label", async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const parsed = z.object({ workspaceId: id200, dimensionId: nonempty.max(100), value: id200, endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).safeParse(req.query);
    if (!parsed.success) return sendError(res, "Choose a label, one of its values and the date", 400);
    const q = parsed.data;
    try {
      // L-123: the opening by label from balancesAsOf, then the entries of the day
      const day = await getReportContext(authReq, q.workspaceId, q.endDate, q.endDate);
      const values = await loadLabelValues(db, q.workspaceId);
      const opening = await openingBefore(db, q.workspaceId, day.accounts, q.endDate, { byLabel: true, gross: true });
      if (opening) return res.json(balanceSheetByLabel(day.accounts, day.transactions, q.dimensionId, q.value, q.endDate, labelOpeningOf(opening, q.dimensionId, stableLabelValue(q.value, q.dimensionId, values)), day.baseCurrency, values));
      const { accounts, transactions, baseCurrency } = await getReportContext(authReq, q.workspaceId, undefined, q.endDate);
      res.json(balanceSheetByLabel(accounts, transactions, q.dimensionId, q.value, q.endDate, undefined, baseCurrency, values));
    } catch (error) {
      reportError(res, error, 'Could not make the balance sheet by label');
    }
  });

  reportRouter.get("/group-summary", async (req, res) => {
    if (db.sandboxId) return sendError(res, "Group reports span multiple workspaces and are not available in a sandbox", 403);
    const parsed = z.object({
      groupId: nonempty.max(100), startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      // Z-17: translate into one currency, with rates as JSON { "EUR": { "closing": 1.1, "average": 1.08, "historical": 1.05 } }
      reportCurrency: z.string().regex(/^[A-Z]{3}$/).optional(), rates: z.string().max(5000).optional(),
      // Z-20: account by account as well
      detail: z.enum(['accounts']).optional(),
    }).safeParse(req.query);
    if (!parsed.success) return sendError(res, "Choose a group and the period (YYYY-MM-DD)", 400, parsed.error.issues);
    let rates: Record<string, { closing: number; average: number; historical: number }> | undefined;
    try {
      rates = parsed.data.rates ? z.record(z.string().regex(/^[A-Z]{3}$/), z.object({ closing: z.number(), average: z.number(), historical: z.number() })).parse(JSON.parse(parsed.data.rates)) : undefined;
    } catch {
      return sendError(res, "The rates could not be read", 400);
    }
    const user = requestUser(req);
    // an API key belongs to one workspace: a group report is for people
    if (user.developerWorkspaceId) return sendError(res, "Group reports are not available with an API key", 403);
    try {
      res.json(await groupSummary(db, { uid: user.uid, ...parsed.data, rates }));
    } catch (error) {
      if (error instanceof GroupReportError) return sendError(res, error.message, error.status);
      sendError(res, "Could not make the group summary", 500, errorMessage(error));
    }
  });

  reportRouter.get("/trial-balance", async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const result = WorkspaceIdSchema.safeParse(req.query);
    if (!result.success) return sendError(res, "Invalid parameters", 400, result.error.issues);
    const { workspaceId } = result.data;

    // RCC-1: endDate is the same date; two different dates are refused rather than one silently winning
    if (typeof req.query.asOfDate === 'string' && typeof req.query.endDate === 'string' && req.query.asOfDate && req.query.endDate && req.query.asOfDate !== req.query.endDate) {
      return sendError(res, "asOfDate and endDate name different dates; give one", 400);
    }
    if (req.query.includeMigrationControls !== undefined && req.query.includeMigrationControls !== '1' && req.query.includeMigrationControls !== '0') {
      return sendError(res, "includeMigrationControls must be 1 or 0", 400);
    }
    const labelled = requestLabels(res, req.query);
    if (!labelled) return;
    const rawAsOfDate = req.query.asOfDate || req.query.endDate;
    if (rawAsOfDate !== undefined && typeof rawAsOfDate !== 'string') {
      return sendError(res, "Invalid parameters", 400, [{ path: ['asOfDate'], message: "Must be a single date string" }]);
    }
    const asOfDate = rawAsOfDate;
    if (asOfDate && !/^\d{4}-\d{2}-\d{2}$/.test(asOfDate)) {
      return sendError(res, "Invalid parameters", 400, [{ path: ['asOfDate'], message: "Use YYYY-MM-DD" }]);
    }

    const includeMigrationControls = req.query.includeMigrationControls === '1';

    try {
      if (labelled.expr) {
        // RCC-1: gross debits and credits of every labelled line since the beginning, without the accounts' own
        // opening balances (they carry no label); the migration controls are about whole books, so not with labels
        if (includeMigrationControls) return sendError(res, "The migration controls cover the whole books; they cannot be combined with a label filter", 400);
        const { accounts, transactions, baseCurrency, workspaceData } = await getReportContext(authReq, workspaceId, undefined, asOfDate);
        const labels = await labelsOf(workspaceId, workspaceData, labelled.expr);
        const chart = chartWithoutOpenings(accounts);
        const tb = computeTrialBalance(chart.accounts, scopeTransactionsToExpression(transactions, labels), asOfDate, undefined, baseCurrency);
        return res.json(withProvenance({ ...tb, ...(labels ? { labelScope: historyNote(labels, chart.excluded) } : {}) }));
      }
      // L-123: the opening (gross debits and credits) from balancesAsOf, then the entries of the day
      if (asOfDate) {
        const day = await getReportContext(authReq, workspaceId, asOfDate, asOfDate);
        const opening = await openingBefore(db, workspaceId, day.accounts, asOfDate, { gross: true });
        if (opening) {
          const tb = computeTrialBalance(day.accounts, day.transactions, asOfDate, grossOf(opening), day.baseCurrency);
          if (includeMigrationControls) {
            const migrationControls = await buildServerMigrationControls(
              db,
              workspaceId,
              day.accounts,
              tb.accounts,
              day.baseCurrency,
              asOfDate,
              day.defaultAccountMappings,
            );
            return res.json(withProvenance({ ...tb, migrationControls }));
          }
          return res.json(withProvenance(tb));
        }
      }
      const { accounts, transactions, baseCurrency, defaultAccountMappings } = await getReportContext(authReq, workspaceId, undefined, asOfDate);
      const tb = computeTrialBalance(accounts, transactions, asOfDate, undefined, baseCurrency);
      if (includeMigrationControls) {
        const migrationControls = await buildServerMigrationControls(
          db,
          workspaceId,
          accounts,
          tb.accounts,
          baseCurrency,
          asOfDate,
          defaultAccountMappings,
        );
        return res.json(withProvenance({ ...tb, migrationControls }));
      }
      res.json(withProvenance(tb));
    } catch (error) {
      reportError(res, error, 'Trial Balance Failure');
    }
  });

  reportRouter.get("/cash-flow", async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const result = ReportRangeSchema.safeParse(req.query);
    if (!result.success) return sendError(res, "Invalid parameters", 400, result.error.issues);
    const { workspaceId, startDate, endDate } = result.data;
    const labelled = requestLabels(res, req.query);
    if (!labelled) return;

    try {
      if (labelled.expr) {
        // RCC-1: the period's labelled cash movements; the opening cash is the labelled cash lines before the
        // period (the whole history is read), without the cash accounts' own opening balances (they carry no label)
        const { accounts, transactions, baseCurrency, workspaceData } = await getReportContext(authReq, workspaceId, undefined, endDate);
        const labels = await labelsOf(workspaceId, workspaceData, labelled.expr);
        const scoped = scopeCashFlowEntries(accounts, transactions, labels, baseCurrency, { startDate, endDate });
        const cf = computeCashFlow(accounts, scoped, startDate, endDate, baseCurrency);
        const cashIds = new Set(accounts.filter(isCashFlowCashAccount).map(a => a.id));
        const openingCashCents = startDate ? scoped.filter(t => isPostable(t) && String(t.date || '').slice(0, 10) < startDate)
          .reduce((sum, t) => sum + (t.lines || []).reduce((s2, l) => s2 + (cashIds.has(l.accountId) ? lineAmount(l, t, baseCurrency) : 0), 0), 0) : 0;
        const excluded = chartWithoutOpenings(accounts, isCashFlowCashAccount).excluded;
        const labelScope: LabelScopeNote | undefined = labels ? historyNote(labels, excluded) : undefined;
        return res.json(withProvenance({ ...cf, openingCashCents, closingCashCents: openingCashCents + cf.netChange, ...(labelScope ? { labelScope } : {}) }));
      }
      const { accounts, transactions, baseCurrency } = await getReportContext(authReq, workspaceId, startDate, endDate);
      const cf = computeCashFlow(accounts, transactions, startDate, endDate, baseCurrency);
      // L-123: the cash at the start (the accounts' opening balances and every entry before the period, from
      // balancesAsOf) and at the end (the start plus the net change)
      let before: Record<string, number> = {};
      if (startDate) {
        const opening = await openingBefore(db, workspaceId, accounts, startDate);
        if (opening) before = opening.accounts;
        else {
          // RCC-1: no usable snapshot means "read every entry" (reportOpening.ts), not "nothing before the period":
          // the opening cash used to leave out every earlier entry in that case
          const earlier = await getReportContext(authReq, workspaceId, undefined, addDaysYMD(startDate, -1));
          for (const t of earlier.transactions) {
            if (!isPostable(t) || String(t.date || '').slice(0, 10) >= startDate) continue;
            for (const l of t.lines || []) before[l.accountId] = (before[l.accountId] || 0) + lineAmount(l, t, baseCurrency);
          }
        }
      }
      const openingCashCents = accounts.filter(isCashFlowCashAccount).reduce((sum, acc) => sum + openingDebitCents(acc) + (before[acc.id] || 0), 0);
      res.json(withProvenance({ ...cf, openingCashCents, closingCashCents: openingCashCents + cf.netChange }));
    } catch (error) {
      reportError(res, error, 'Failed to generate cash flow statement');
    }
  });

  function calculateMonthDateRange(monthStr: string): { startDate: string; endDate: string } {
    const [yearStr, monthNumStr] = monthStr.split('-');
    const year = Number.parseInt(yearStr, 10);
    const month = Number.parseInt(monthNumStr, 10);
    if (!year || !month || month < 1 || month > 12) {
      return { startDate: `${monthStr}-01`, endDate: `${monthStr}-31` };
    }
    const lastDay = new Date(year, month, 0).getDate();
    const mPadded = String(month).padStart(2, '0');
    const dPadded = String(lastDay).padStart(2, '0');
    return {
      startDate: `${year}-${mPadded}-01`,
      endDate: `${year}-${mPadded}-${dPadded}`
    };
  }

  async function loadBudgetMonth(authReq: AuthenticatedRequest, workspaceId: string, month?: string) {
    const { data: wsData } = await authorizeWorkspace(authReq, workspaceId);
    const wsTimezone = typeof wsData?.timezone === 'string' ? wsData.timezone : undefined;
    const targetMonth = month ? String(month) : getDateInTimezoneISO(new Date(), wsTimezone).substring(0, 7);
    const { startDate: mStart, endDate: mEnd } = calculateMonthDateRange(targetMonth);
    const [budgetsSnap, context] = await Promise.all([
      db.collection("budgets").where("workspaceId", "==", workspaceId).get(),
      getReportContext(authReq, workspaceId, mStart, mEnd),
    ]);
    return {
      targetMonth,
      // a budget kept for one label value (a job, a branch) is compared in Profit by Label, never with the whole company
      budgets: budgetsSnap.docs.map((doc) => doc.data() as Budget & { accountId?: string }).filter(b => !budgetLabel(b)),
      accounts: context.accounts,
      transactions: context.transactions,
      bookCurrency: context.baseCurrency,
      workspaceData: context.workspaceData,
    };
  }

  reportRouter.get("/budget-vs-actual", async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const result = WorkspaceIdSchema.extend({ month: optionalText }).safeParse(req.query);
    if (!result.success) return sendError(res, "Invalid parameters", 400, result.error.issues);
    const { workspaceId, month } = result.data;

    try {
      const loaded = await loadBudgetMonth(authReq, workspaceId, month);
      res.json(legacyBudgetReport(computeBudgetActual({
        budgets: loaded.budgets, accounts: loaded.accounts, transactions: loaded.transactions,
        month: loaded.targetMonth, bookCurrency: loaded.bookCurrency,
      })));
    } catch (error) {
      reportError(res, error, 'Failed to generate budget vs actual report');
    }
  });

  // #1470 G01-G03/G06: the same budget reader with the period, basis, currency, exact source
  // lines and authorized links. Evidence is paged; totals always cover the full month.
  reportRouter.get("/budget-vs-actual/explain", async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const result = WorkspaceIdSchema.extend({
      month: optionalText, dimensionId: optionalText200, value: optionalText200, page: optionalText, pageSize: optionalText,
    }).safeParse(req.query);
    if (!result.success) return sendError(res, "Invalid parameters", 400, result.error.issues);
    const { workspaceId, month, dimensionId, value, page: pageText, pageSize: pageSizeText } = result.data;
    if (month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return sendError(res, "month must be YYYY-MM", 400);
    if (value !== undefined && dimensionId === undefined) return sendError(res, "value needs dimensionId", 400);
    const parsePositive = (raw: string | undefined, fallback: number, max?: number) => {
      if (raw === undefined) return fallback;
      if (!/^\d+$/.test(raw)) return null;
      const n = Number(raw);
      if (!Number.isSafeInteger(n) || n < 1 || (max !== undefined && n > max)) return null;
      return n;
    };
    const page = parsePositive(pageText, 1);
    const pageSize = parsePositive(pageSizeText, 100, 200);
    if (page === null) return sendError(res, "page must be a positive whole number", 400);
    if (pageSize === null) return sendError(res, "pageSize must be 1 to 200", 400);

    try {
      const loaded = await loadBudgetMonth(authReq, workspaceId, month);
      // `entity` is a friendly name for the workspace's Company / World / Entity axis.
      const resolvedDimensionId = dimensionId === 'entity' ? statementEntityDimension(loaded.workspaceData) : dimensionId;
      const explanation = explainBudgetActual({
        budgets: loaded.budgets, accounts: loaded.accounts, transactions: loaded.transactions,
        month: loaded.targetMonth, bookCurrency: loaded.bookCurrency,
        ...(resolvedDimensionId ? { dimension: { dimensionId: resolvedDimensionId, ...(value ? { value } : {}) } } : {}),
      }, resolvedDimensionId ? await loadLabelValues(db, workspaceId) : []);
      // Paged evidence covers every reported activity line: budgeted account rows and accounts
      // with activity but no saved budget (their lines are kept out of budgeted rows/variance).
      const allLines = [
        ...explanation.lines,
        ...explanation.missingBudgets.accounts.flatMap(account => account.lines),
      ].sort((a, b) =>
        a.date.localeCompare(b.date) || a.transactionId.localeCompare(b.transactionId)
        || a.lineIndex - b.lineIndex || a.key.localeCompare(b.key));
      const totalLines = allLines.length;
      const totalPages = Math.max(1, Math.ceil(totalLines / pageSize));
      const pageLines = allLines.slice((page - 1) * pageSize, page * pageSize);
      const sourceLinks = pageLines.map((line: BudgetActualSourceLine) => ({
        lineKey: line.key, transactionId: line.transactionId, lineIndex: line.lineIndex,
        ...(line.document ? { document: line.document } : {}),
        openEntries: `#${recordHash({ type: 'transaction', id: line.transactionId })}`,
        ...(line.document ? { openSource: `#${recordHash({ type: line.document.type, id: line.document.id })}` } : {}),
      }));
      const rows = explanation.rows.map(row => ({
        accountId: row.accountId, accountCode: row.accountCode, accountName: row.accountName,
        kind: row.kind, budget: row.budget, actual: row.actual, variance: row.variance, percent: row.percent,
        lineCount: row.lines.length,
        ...(row.dimensions ? {
          dimensions: row.dimensions.map(share => ({ value: share.value, actualCents: share.actualCents, lineCount: share.lines.length })),
          unassignedCents: row.unassignedCents || 0,
        } : {}),
      }));
      const missingBudgets = {
        ...explanation.missingBudgets,
        accounts: explanation.missingBudgets.accounts.map(account => ({
          accountId: account.accountId, accountName: account.accountName, type: account.type, actualCents: account.actualCents,
          lineCount: account.lines.length, note: account.note,
          ...(account.dimensions ? {
            dimensions: account.dimensions.map(share => ({ value: share.value, actualCents: share.actualCents, lineCount: share.lines.length })),
            unassignedCents: account.unassignedCents || 0,
          } : {}),
        })),
      };
      res.json({
        workspaceId, month: explanation.month,
        period: { month: explanation.month, startDate: explanation.startDate, endDate: explanation.endDate },
        basis: explanation.basis, currency: explanation.currency,
        budget: explanation.totalBudget, actual: explanation.totalActual, variance: explanation.totalVariance,
        totals: {
          budget: explanation.totalBudget, actual: explanation.totalActual, variance: explanation.totalVariance,
          income: explanation.income,
          unbudgetedCosts: explanation.missingBudgets.costCents,
          unbudgetedIncome: explanation.missingBudgets.incomeCents,
        },
        // Same rule as /budget-vs-actual; said here because Flo quotes these figures.
        actualNote: 'Actual is the net for the month: refunds and credits lower it. Budget, actual and variance add up the cost accounts; income is given apart in totals.income.',
        rows, missingBudgets,
        lines: pageLines,
        sourceLinks,
        page: { page, pageSize, totalLines, totalPages, hasMore: page < totalPages },
        filter: { ...explanation.filter, workspaceId, ...(dimensionId === 'entity' ? { entityDimension: true, dimensionId: resolvedDimensionId } : {}) },
        completeness: explanation.completeness,
        totalCents: explanation.totalCents, entries: explanation.entries,
        ...(explanation.dimensionScope ? {
          dimensionScope: {
            dimensionId: explanation.dimensionScope.dimensionId, value: explanation.dimensionScope.value,
            actualCents: explanation.dimensionScope.actualCents, incomeCents: explanation.dimensionScope.incomeCents, lineCount: explanation.dimensionScope.lines.length,
            note: explanation.dimensionScope.note,
          },
        } : {}),
      });
    } catch (error) {
      reportError(res, error, 'Failed to explain budget vs actual');
    }
  });

  reportRouter.get("/general-ledger", async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const result = ReportRangeSchema.extend({ accountId: optionalText }).safeParse(req.query);
    if (!result.success) return sendError(res, "Invalid parameters", 400, result.error.issues);
    const { workspaceId, startDate, endDate, accountId } = result.data;
    const labelled = requestLabels(res, req.query);
    if (!labelled) return;

    try {
      if (labelled.expr) {
        // RCC-1: the opening line is the labelled entries before the period (whole history), without the accounts' own openings
        const { accounts, transactions, baseCurrency, workspaceData } = await getReportContext(authReq, workspaceId, undefined, endDate);
        const labels = await labelsOf(workspaceId, workspaceData, labelled.expr);
        const chart = chartWithoutOpenings(accounts, a => !accountId || a.id === accountId);
        const gl = computeGeneralLedger(chart.accounts, scopeTransactionsToExpression(transactions, labels), startDate, endDate, accountId, undefined, baseCurrency);
        return res.json(withProvenance({ ...gl, ...(labels ? { labelScope: historyNote(labels, chart.excluded) } : {}) }));
      }
      // L-123: the opening line from balancesAsOf (the day before the period), then the period's entries
      if (startDate) {
        const period = await getReportContext(authReq, workspaceId, startDate, endDate);
        const opening = await openingBefore(db, workspaceId, period.accounts, startDate);
        if (opening) return res.json(withProvenance(computeGeneralLedger(period.accounts, period.transactions, startDate, endDate, accountId, opening.accounts, period.baseCurrency)));
      }
      const { accounts, transactions, baseCurrency } = await getReportContext(authReq, workspaceId, undefined, endDate);
      const gl = computeGeneralLedger(accounts, transactions, startDate, endDate, accountId, undefined, baseCurrency);
      res.json(withProvenance(gl));
    } catch (error) {
      reportError(res, error, 'Failed to generate General Ledger report');
    }
  });

  reportRouter.get("/statement", async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const result = WorkspaceIdSchema.extend({
      type: z.enum(['customer', 'vendor']),
      contactId: nonempty,
      startDate: optionalText,
      endDate: optionalText,
      // C-78: one entity label (statementByEntity.ts); left out = the whole account
      entity: optionalText200
    }).safeParse(req.query);
    if (!result.success) return sendError(res, "Invalid parameters", 400, result.error.issues);
    const { workspaceId, type, contactId, startDate, endDate, entity } = result.data;

    try {
      await authorizeWorkspace(authReq, workspaceId);
      // another workspace's contact answers like a missing one
      const loaded = await loadStatement(db, workspaceId, contactId, { startDate, endDate, entity }, type);
      if (!loaded) return sendError(res, "Contact not found", 404);
      // C-78: a by-entity statement also says which entity and what posted money it leaves out (as the screen's note)
      res.json(loaded.entity ? { ...loaded.statement, entity: loaded.entity } : loaded.statement);
    } catch (error) {
      if (error instanceof StatementScopeError) return sendError(res, error.message, 400);
      reportError(res, error, "Failed to generate Statement");
    }
  });
  return reportRouter;
}

export const reportRouter = createReportRouter();
