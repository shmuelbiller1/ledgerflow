/**
 * Canonical party, aging, and general-ledger report definitions for `ReportRegistry`
 * (`#1073 §6 RPT-1` Phase 2).
 */
import { z, trimmedNonempty } from '../../lib/validation';
import { allocations } from '../../accounting';
import { outstandingAsOfCents } from '../../lib/aging';
import { getDateInTimezoneISO } from '../../lib/calendarDate';
import type { Bill, CreditNote, Customer, Invoice, Vendor, VendorCredit } from '../../types';
import { loadAgingSettlements } from '../reports/agingSettlements';
import { computeGeneralLedger } from '../reports/computeReports';
import { documentVoidDates } from '../reports/documentVoidDates';
import { BILL_IS_ISSUED, INVOICE_IS_ISSUED, toBaseCents } from '../reports/partyReports';
import type { ReportRow } from '../reports/registry';
import { openingBefore } from '../reports/reportOpening';
import {
  asOfParams,
  dateRangeParams,
  dayParam,
  defineReport,
  inOptionalDateRange,
  loadWorkspaceAccountsAndTransactions,
  labelsParam,
  loadWorkspaceCollection,
  reportCol,
  ReportRegistryError,
} from './registeredReportCore';
import { FULL_LABEL_SUPPORT, scopeTransactionsToExpression } from '../../lib/labelExpression';
import { chartWithoutOpenings, historyNote, LabelFilterRefusal, labelExpressionFromParams, resolveRequestLabels, type LabelScopeNote } from '../reports/labelledReports';

const { agingBucket, daysOverdue } = allocations;

function effectiveDocDate(doc: unknown): string | undefined {
  const rec = (doc ?? {}) as { date?: unknown; issueDate?: unknown };
  const raw = (typeof rec.date === 'string' && rec.date.trim()) || (typeof rec.issueDate === 'string' && rec.issueDate.trim()) || '';
  return raw ? raw.slice(0, 10) : undefined;
}

const BUCKET_COLS = {
  current: 'currentCents',
  d1_30: 'd1_30Cents',
  d31_60: 'd31_60Cents',
  d61_90: 'd61_90Cents',
  d90plus: 'd90PlusCents',
} as const;

function buildAgingReportDefinition(side: 'ar' | 'ap') {
  const isAr = side === 'ar';
  const docType: 'invoice' | 'bill' = isAr ? 'invoice' : 'bill';
  return defineReport({
    id: isAr ? 'ar-aging-summary' : 'ap-aging-summary',
    title: isAr ? 'Accounts Receivable Aging Summary' : 'Accounts Payable Aging Summary',
    titleHe: isAr ? 'גיול חובות לקוחות' : 'גיול חובות ספקים',
    category: isAr ? 'receivables' : 'payables',
    description: isAr
      ? 'Open customer invoice balances grouped into Current, 1–30, 31–60, 61–90, and 90+ days overdue.'
      : 'Open vendor bill balances grouped into Current, 1–30, 31–60, 61–90, and 90+ days overdue.',
    paramsSchema: asOfParams,
    contract: {
      dates: 'as-of', basis: ['accrual'], currency: 'workspace-base', figures: 'documents', openingBalances: 'not-applicable', labels: false,
      notes: 'Open documents as of the date, by days overdue. Label filters are refused here; the aging screens filter documents by label in the browser.',
    },
    columns: [
      reportCol('party', isAr ? 'Customer' : 'Vendor', isAr ? 'לקוח' : 'ספק', 'text'),
      reportCol('currentCents', 'Current', 'שוטף', 'money_cents'),
      reportCol('d1_30Cents', '1–30 Days', '1–30 יום', 'money_cents'),
      reportCol('d31_60Cents', '31–60 Days', '31–60 יום', 'money_cents'),
      reportCol('d61_90Cents', '61–90 Days', '61–90 יום', 'money_cents'),
      reportCol('d90PlusCents', '90+ Days', '90+ יום', 'money_cents'),
      reportCol('totalCents', 'Total', 'סה״כ', 'money_cents'),
    ],
    emptyMessage: isAr ? 'No open customer receivables.' : 'No open vendor payables.',
    async compute(ctx, params) {
      const { workspaceId, baseCurrency, timezone } = ctx.scope;
      const asOfIso = params.asOfDate ?? getDateInTimezoneISO(new Date(), timezone);
      const [docs, parties, settlements, voidDates] = await Promise.all([
        loadWorkspaceCollection<Invoice | Bill>(ctx.db, isAr ? 'invoices' : 'bills', workspaceId),
        loadWorkspaceCollection<Customer | Vendor>(ctx.db, isAr ? 'customers' : 'vendors', workspaceId),
        loadAgingSettlements(ctx.db, workspaceId, docType, baseCurrency),
        documentVoidDates(ctx.db, workspaceId, docType),
      ]);
      const names = new Map(parties.map(p => [p.id, p.name || p.id]));
      const zero = () => ({ currentCents: 0, d1_30Cents: 0, d31_60Cents: 0, d61_90Cents: 0, d90PlusCents: 0, totalCents: 0 });
      const byParty = new Map<string, ReturnType<typeof zero> & { partyId: string; partyName: string }>();
      const summary = zero();

      for (const doc of docs) {
        const docDate = effectiveDocDate(doc);
        if (!docDate || docDate > asOfIso) continue;
        const rec = doc as unknown as Record<string, unknown>;
        const pid = String(rec[isAr ? 'customerId' : 'vendorId'] || 'unassigned');
        const norm = { ...doc, date: docDate, ...(isAr ? { customerId: pid } : { vendorId: pid }) } as Invoice | Bill;
        const out = outstandingAsOfCents(norm, settlements, asOfIso, baseCurrency, voidDates);
        if (out <= 0) continue;
        let entry = byParty.get(pid);
        if (!entry) {
          entry = {
            partyId: pid,
            partyName: names.get(pid) || String(rec[isAr ? 'customerName' : 'vendorName'] || rec.entityName || pid),
            ...zero(),
          };
          byParty.set(pid, entry);
        }
        const k = BUCKET_COLS[agingBucket(daysOverdue(norm, asOfIso))];
        entry[k] += out;
        entry.totalCents += out;
        summary[k] += out;
        summary.totalCents += out;
      }

      const rows: ReportRow[] = [...byParty.values()]
        .sort((a, b) => b.totalCents - a.totalCents || a.partyName.localeCompare(b.partyName))
        .map(({ partyId, partyName, ...b }) => ({
          id: `party:${partyId}`,
          cells: { party: partyName, ...b },
          drilldown: { kind: 'party', targetId: partyId, endDate: asOfIso },
        }));

      return {
        rows,
        totals: { party: 'Total', ...summary },
        metadata: { asOfDate: asOfIso, partyCount: rows.length, ...summary },
        scope: { period: { asOfDate: asOfIso, endDate: asOfIso } },
      };
    },
  });
}

export const arAgingSummaryReport = buildAgingReportDefinition('ar');
export const apAgingSummaryReport = buildAgingReportDefinition('ap');

export const generalLedgerReport = defineReport({
  id: 'general-ledger',
  title: 'General Ledger',
  titleHe: 'כרטסת חשבונות (ספר ראשי)',
  category: 'ledger',
  description: 'Posted journal activity by account with opening balances, debits, credits, and running balances.',
  paramsSchema: z
    .object({
      startDate: dayParam.optional(),
      endDate: dayParam.optional(),
      accountId: trimmedNonempty.max(160).optional(),
      labels: labelsParam.optional(),
    })
    .strict()
    .refine(p => !p.startDate || !p.endDate || p.startDate <= p.endDate, {
      message: 'startDate must be on or before endDate',
      path: ['endDate'],
    }),
  contract: {
    dates: 'period', basis: ['accrual'], currency: 'workspace-base', figures: 'activity-and-balance', openingBalances: 'included',
    labels: { support: FULL_LABEL_SUPPORT, openingBalancesWithLabels: 'excluded-unattributable' },
    notes: 'Opening and running balances: with a label filter they are built from labelled entries since the beginning, without the accounts\' own opening balances (they carry no label).',
  },
  columns: [
    reportCol('date', 'Date', 'תאריך', 'date'),
    reportCol('account', 'Account', 'חשבון', 'text'),
    reportCol('description', 'Description', 'תיאור', 'text'),
    reportCol('reference', 'Reference', 'אסמכתא', 'text'),
    reportCol('debitCents', 'Debit', 'חובה', 'money_cents'),
    reportCol('creditCents', 'Credit', 'זכות', 'money_cents'),
    reportCol('runningBalanceCents', 'Running Balance', 'יתרה מצטברת', 'money_cents'),
  ],
  emptyMessage: 'No posted general ledger entries in the selected period.',
  async compute(ctx, { startDate, endDate, accountId, labels: labelText }) {
    const { workspaceId, baseCurrency } = ctx.scope;
    let gl: ReturnType<typeof computeGeneralLedger> | undefined;
    const labels = labelText === undefined ? null : await resolveRequestLabels(ctx.db, workspaceId, ctx.workspaceData, labelExpressionFromParams({ labels: labelText }), FULL_LABEL_SUPPORT)
      .catch((err: unknown) => { throw err instanceof LabelFilterRefusal ? new ReportRegistryError(400, err.code, err.message, err.details) : err; });
    let labelFilter: LabelScopeNote | undefined;
    if (labels) {
      // every labelled line since the beginning: the opening line is the labelled entries before the period
      const full = await loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, undefined, endDate);
      const chart = chartWithoutOpenings(full.accounts, a => !accountId || a.id === accountId);
      gl = computeGeneralLedger(chart.accounts, scopeTransactionsToExpression(full.transactions, labels), startDate, endDate, accountId, undefined, baseCurrency);
      labelFilter = historyNote(labels, chart.excluded);
    } else if (startDate) {
      const period = await loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, startDate, endDate);
      const opening = await openingBefore(ctx.db, workspaceId, period.accounts, startDate);
      if (opening) {
        gl = computeGeneralLedger(period.accounts, period.transactions, startDate, endDate, accountId, opening.accounts, baseCurrency);
      }
    }
    if (!gl) {
      const full = await loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, undefined, endDate);
      gl = computeGeneralLedger(full.accounts, full.transactions, startDate, endDate, accountId, undefined, baseCurrency);
    }

    const rows: ReportRow[] = [];
    let totalDebitsCents = 0;
    let totalCreditsCents = 0;
    let accountCount = 0;

    for (const acc of gl.accounts) {
      if (acc.entries.length === 0 && acc.openingBalanceCents === 0 && acc.endingBalanceCents === 0) continue;
      accountCount += 1;
      const label = acc.accountCode ? `${acc.accountCode} — ${acc.accountName}` : acc.accountName;
      rows.push({
        id: `gl:account:${acc.accountId}`,
        emphasis: 'subtotal',
        cells: {
          date: startDate ?? '',
          account: label,
          description: 'Opening / Closing Summary',
          reference: '',
          debitCents: acc.periodDebitsCents,
          creditCents: acc.periodCreditsCents,
          runningBalanceCents: acc.endingBalanceCents,
        },
        drilldown: { kind: 'account', targetId: acc.accountId, startDate, endDate },
      });

      acc.entries.forEach((e, idx) => {
        totalDebitsCents += e.debitCents;
        totalCreditsCents += e.creditCents;
        rows.push({
          id: `gl:entry:${acc.accountId}:${e.transactionId}:${idx}`,
          depth: 1,
          cells: {
            date: e.date,
            account: label,
            description: e.description,
            reference: e.reference,
            debitCents: e.debitCents,
            creditCents: e.creditCents,
            runningBalanceCents: e.runningBalanceCents,
          },
          ...(e.transactionId ? { drilldown: { kind: 'transaction', targetId: e.transactionId } } : {}),
        });
      });
    }

    return {
      rows,
      totals: {
        date: '',
        account: 'Total Period Activity',
        description: '',
        reference: '',
        debitCents: totalDebitsCents,
        creditCents: totalCreditsCents,
        runningBalanceCents: null,
      },
      metadata: { accountCount, totalDebitsCents, totalCreditsCents },
      scope: { period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) }, ...(labelFilter ? { labelFilter } : {}) },
    };
  },
});

function buildPartyVolumeReport(side: 'customer' | 'vendor') {
  const isCust = side === 'customer';
  const partyCol = isCust ? 'customer' : 'vendor';
  const countCol = isCust ? 'invoiceCount' : 'billCount';
  const grossCol = isCust ? 'grossSalesCents' : 'grossBilledCents';
  const creditCol = isCust ? 'creditNotesCents' : 'vendorCreditsCents';
  const netCol = isCust ? 'netSalesCents' : 'netExpensesCents';

  return defineReport({
    id: isCust ? 'sales-by-customer' : 'expenses-by-vendor',
    title: isCust ? 'Sales by Customer' : 'Expenses by Vendor',
    titleHe: isCust ? 'מכירות לפי לקוח' : 'הוצאות לפי ספק',
    category: isCust ? 'receivables' : 'payables',
    description: isCust
      ? 'Issued invoice volume, credit notes, net sales in workspace base currency, and revenue share by customer.'
      : 'Issued vendor bills, vendor credits, net spend in workspace base currency, and spend share by vendor.',
    paramsSchema: dateRangeParams,
    contract: {
      dates: 'period', basis: ['accrual'], currency: 'workspace-base', figures: 'documents', openingBalances: 'not-applicable', labels: false,
      notes: 'Issued documents dated in the period, converted per document. Label filters are refused.',
    },
    columns: [
      reportCol(partyCol, isCust ? 'Customer' : 'Vendor', isCust ? 'לקוח' : 'ספק', 'text'),
      reportCol(countCol, isCust ? 'Invoices' : 'Bills', isCust ? 'חשבוניות' : 'חשבוניות ספק', 'integer'),
      reportCol(grossCol, isCust ? 'Gross Invoiced' : 'Gross Billed', 'חיובים ברוטו', 'money_cents'),
      reportCol(creditCol, isCust ? 'Credit Notes' : 'Vendor Credits', isCust ? 'זיכויים' : 'זיכויי ספק', 'money_cents'),
      reportCol(netCol, isCust ? 'Net Sales' : 'Net Spend', isCust ? 'מכירות נטו' : 'הוצאות נטו', 'money_cents'),
      reportCol('shareBps', 'Share', 'נתח', 'percent_bps'),
    ],
    emptyMessage: isCust
      ? 'No issued customer invoices or credit notes in the selected period.'
      : 'No issued vendor bills or vendor credits in the selected period.',
    async compute(ctx, { startDate, endDate }) {
      const { workspaceId, baseCurrency } = ctx.scope;
      const [parties, docs, credits] = await Promise.all([
        loadWorkspaceCollection<Customer | Vendor>(ctx.db, isCust ? 'customers' : 'vendors', workspaceId),
        loadWorkspaceCollection<Invoice | Bill>(ctx.db, isCust ? 'invoices' : 'bills', workspaceId),
        loadWorkspaceCollection<CreditNote | VendorCredit>(ctx.db, isCust ? 'creditNotes' : 'vendorCredits', workspaceId),
      ]);

      const names = new Map(parties.map(p => [p.id, p.name || p.id]));
      const byId = new Map<string, { id: string; name: string; count: number; gross: number; creds: number }>();
      const ensure = (rec: Record<string, unknown>) => {
        const id = String(rec[isCust ? 'customerId' : 'vendorId'] || 'unassigned');
        let item = byId.get(id);
        if (!item) {
          item = { id, name: names.get(id) || String(rec[isCust ? 'customerName' : 'vendorName'] || '') || id, count: 0, gross: 0, creds: 0 };
          byId.set(id, item);
        }
        return item;
      };

      const issued: ReadonlySet<string> = isCust ? INVOICE_IS_ISSUED : BILL_IS_ISSUED;
      for (const doc of docs) {
        if (issued.has(doc.status) && inOptionalDateRange(effectiveDocDate(doc), startDate, endDate)) {
          const agg = ensure(doc as unknown as Record<string, unknown>);
          agg.count += 1;
          agg.gross += toBaseCents(doc.amountCents || 0, doc.exchangeRate, doc.currency, baseCurrency);
        }
      }
      for (const cr of credits) {
        if (cr.status !== 'void' && cr.status !== 'draft' && inOptionalDateRange(effectiveDocDate(cr), startDate, endDate)) {
          ensure(cr as unknown as Record<string, unknown>).creds += toBaseCents(cr.amountCents || 0, cr.exchangeRate, cr.currency, baseCurrency);
        }
      }

      const list = [...byId.values()]
        .map(a => ({ ...a, net: a.gross - a.creds }))
        .filter(a => a.count > 0 || a.creds !== 0)
        .sort((a, b) => b.net - a.net || a.name.localeCompare(b.name));

      const totalCount = list.reduce((s, r) => s + r.count, 0);
      const totalGrossCents = list.reduce((s, r) => s + r.gross, 0);
      const totalCreditsCents = list.reduce((s, r) => s + r.creds, 0);
      const totalNetCents = totalGrossCents - totalCreditsCents;
      const denom = list.reduce((s, r) => s + Math.max(0, r.net), 0);

      return {
        rows: list.map(r => ({
          id: `${partyCol}:${r.id}`,
          cells: {
            [partyCol]: r.name,
            [countCol]: r.count,
            [grossCol]: r.gross,
            [creditCol]: r.creds,
            [netCol]: r.net,
            shareBps: denom > 0 ? (r.net > 0 ? Math.round((r.net / denom) * 10000) : 0) : null,
          },
          drilldown: { kind: 'party', targetId: r.id, startDate, endDate },
        })),
        totals: {
          [partyCol]: 'Total',
          [countCol]: totalCount,
          [grossCol]: totalGrossCents,
          [creditCol]: totalCreditsCents,
          [netCol]: totalNetCents,
          shareBps: denom > 0 ? 10000 : null,
        },
        metadata: {
          [isCust ? 'customerCount' : 'vendorCount']: list.length,
          [isCust ? 'totalInvoices' : 'totalBills']: totalCount,
          totalGrossCents,
          totalCreditsCents,
          totalNetCents,
        },
        scope: { period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) } },
      };
    },
  });
}

export const salesByCustomerReport = buildPartyVolumeReport('customer');
export const expensesByVendorReport = buildPartyVolumeReport('vendor');
