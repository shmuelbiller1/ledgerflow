/**
 * Canonical party, aging, and general-ledger report definitions for `ReportRegistry`
 * (`#1073 §6 RPT-1` Phase 2).
 */
import { z } from 'zod';
import { allocations } from '../../accounting';
import { getDateInTimezoneISO } from '../../lib/calendarDate';
import { isOpenBill, isOpenInvoice } from '../../lib/txFilters';
import type {
  Bill,
  CreditNote,
  Customer,
  Invoice,
  Vendor,
  VendorCredit,
} from '../../types';
import { computeGeneralLedger } from '../reports/computeReports';
import { BILL_IS_ISSUED, INVOICE_IS_ISSUED, toBaseCents } from '../reports/partyReports';
import type { ReportColumnKind, ReportColumnSpec, ReportRow } from '../reports/registry';
import { openingBefore } from '../reports/reportOpening';
import {
  dayParam,
  defineReport,
  loadWorkspaceAccountsAndTransactions,
  loadWorkspaceCollection,
} from './registeredReportCore';

const { agingBucket, daysOverdue, outstandingBaseCents } = allocations;

const col = (
  id: string,
  header: string,
  headerHe: string,
  kind: ReportColumnKind,
  align: 'left' | 'right' = kind === 'text' || kind === 'date' ? 'left' : 'right',
): ReportColumnSpec => ({ id, header, headerHe, kind, align });

const agingParams = z.object({ asOfDate: dayParam.optional() }).strict();
const dateRangeParams = z.object({ startDate: dayParam.optional(), endDate: dayParam.optional() }).strict();

function inRange(date: string | undefined, startDate?: string, endDate?: string): boolean {
  if (!date) return !startDate && !endDate;
  return (!startDate || date >= startDate) && (!endDate || date <= endDate);
}

function buildAgingReportDefinition(side: 'ar' | 'ap') {
  const isAr = side === 'ar';
  return defineReport({
    id: isAr ? 'ar-aging-summary' : 'ap-aging-summary',
    title: isAr ? 'Accounts Receivable Aging Summary' : 'Accounts Payable Aging Summary',
    titleHe: isAr ? 'גיול חובות לקוחות' : 'גיול חובות ספקים',
    category: isAr ? 'receivables' : 'payables',
    description: isAr
      ? 'Open customer invoice balances grouped into Current, 1–30, 31–60, 61–90, and 90+ days overdue.'
      : 'Open vendor bill balances grouped into Current, 1–30, 31–60, 61–90, and 90+ days overdue.',
    paramsSchema: agingParams,
    columns: [
      col('party', isAr ? 'Customer' : 'Vendor', isAr ? 'לקוח' : 'ספק', 'text'),
      col('currentCents', 'Current', 'שוטף', 'money_cents'),
      col('d1_30Cents', '1–30 Days', '1–30 יום', 'money_cents'),
      col('d31_60Cents', '31–60 Days', '31–60 יום', 'money_cents'),
      col('d61_90Cents', '61–90 Days', '61–90 יום', 'money_cents'),
      col('d90PlusCents', '90+ Days', '90+ יום', 'money_cents'),
      col('totalCents', 'Total', 'סה״כ', 'money_cents'),
    ],
    emptyMessage: isAr ? 'No open customer receivables.' : 'No open vendor payables.',
    async compute(ctx, params) {
      const { workspaceId, baseCurrency, timezone } = ctx.scope;
      const asOfIso = params.asOfDate ?? getDateInTimezoneISO(new Date(), timezone);
      const docs = (
        await loadWorkspaceCollection<Invoice | Bill>(ctx.db, isAr ? 'invoices' : 'bills', workspaceId)
      ).filter(item => (isAr ? isOpenInvoice(item as Invoice) : isOpenBill(item as Bill)));

      type Buckets = {
        partyId: string;
        partyName: string;
        currentCents: number;
        d1_30Cents: number;
        d31_60Cents: number;
        d61_90Cents: number;
        d90PlusCents: number;
        totalCents: number;
      };
      const byParty = new Map<string, Buckets>();
      const summary = {
        currentCents: 0,
        d1_30Cents: 0,
        d31_60Cents: 0,
        d61_90Cents: 0,
        d90PlusCents: 0,
        totalCents: 0,
      };
      const colKeyMap = {
        current: 'currentCents',
        d1_30: 'd1_30Cents',
        d31_60: 'd31_60Cents',
        d61_90: 'd61_90Cents',
        d90plus: 'd90PlusCents',
      } as const;

      for (const doc of docs) {
        const outstanding = outstandingBaseCents(doc, isAr ? 'customer' : 'vendor', baseCurrency);
        if (outstanding <= 0) continue;
        const rec = doc as unknown as Record<string, unknown>;
        const partyId = String(rec[isAr ? 'customerId' : 'vendorId'] || 'unassigned');
        const partyName = String(rec[isAr ? 'customerName' : 'vendorName'] || rec.entityName || partyId);
        let entry = byParty.get(partyId);
        if (!entry) {
          entry = {
            partyId,
            partyName,
            currentCents: 0,
            d1_30Cents: 0,
            d31_60Cents: 0,
            d61_90Cents: 0,
            d90PlusCents: 0,
            totalCents: 0,
          };
          byParty.set(partyId, entry);
        }
        const k = colKeyMap[agingBucket(daysOverdue(doc, asOfIso))];
        entry[k] += outstanding;
        entry.totalCents += outstanding;
        summary[k] += outstanding;
        summary.totalCents += outstanding;
      }

      const rows: ReportRow[] = [...byParty.values()]
        .sort((a, b) => b.totalCents - a.totalCents || a.partyName.localeCompare(b.partyName))
        .map(e => ({
          id: `party:${e.partyId}`,
          cells: {
            party: e.partyName,
            currentCents: e.currentCents,
            d1_30Cents: e.d1_30Cents,
            d31_60Cents: e.d31_60Cents,
            d61_90Cents: e.d61_90Cents,
            d90PlusCents: e.d90PlusCents,
            totalCents: e.totalCents,
          },
          drilldown: { kind: 'party', targetId: e.partyId, endDate: asOfIso },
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
      accountId: z.string().trim().min(1).max(160).optional(),
    })
    .strict(),
  columns: [
    col('date', 'Date', 'תאריך', 'date'),
    col('account', 'Account', 'חשבון', 'text'),
    col('description', 'Description', 'תיאור', 'text'),
    col('reference', 'Reference', 'אסמכתא', 'text'),
    col('debitCents', 'Debit', 'חובה', 'money_cents'),
    col('creditCents', 'Credit', 'זכות', 'money_cents'),
    col('runningBalanceCents', 'Running Balance', 'יתרה מצטברת', 'money_cents'),
  ],
  emptyMessage: 'No posted general ledger entries in the selected period.',
  async compute(ctx, params) {
    const { workspaceId, baseCurrency } = ctx.scope;
    const { startDate, endDate, accountId } = params;
    let gl: ReturnType<typeof computeGeneralLedger>;
    if (startDate) {
      const period = await loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, startDate, endDate);
      const opening = await openingBefore(ctx.db, workspaceId, period.accounts, startDate);
      if (opening) {
        gl = computeGeneralLedger(
          period.accounts,
          period.transactions,
          startDate,
          endDate,
          accountId,
          opening.accounts,
          baseCurrency,
        );
      } else {
        const full = await loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, undefined, endDate);
        gl = computeGeneralLedger(full.accounts, full.transactions, startDate, endDate, accountId, undefined, baseCurrency);
      }
    } else {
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

      acc.entries.forEach((entry, idx) => {
        totalDebitsCents += entry.debitCents;
        totalCreditsCents += entry.creditCents;
        rows.push({
          id: `gl:entry:${acc.accountId}:${entry.transactionId}:${idx}`,
          depth: 1,
          cells: {
            date: entry.date,
            account: label,
            description: entry.description,
            reference: entry.reference,
            debitCents: entry.debitCents,
            creditCents: entry.creditCents,
            runningBalanceCents: entry.runningBalanceCents,
          },
          ...(entry.transactionId ? { drilldown: { kind: 'transaction', targetId: entry.transactionId } } : {}),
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
      scope: { period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) } },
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
    columns: [
      col(partyCol, isCust ? 'Customer' : 'Vendor', isCust ? 'לקוח' : 'ספק', 'text'),
      col(countCol, isCust ? 'Invoices' : 'Bills', isCust ? 'חשבוניות' : 'חשבוניות ספק', 'integer'),
      col(grossCol, isCust ? 'Gross Invoiced' : 'Gross Billed', 'חיובים ברוטו', 'money_cents'),
      col(creditCol, isCust ? 'Credit Notes' : 'Vendor Credits', isCust ? 'זיכויים' : 'זיכויי ספק', 'money_cents'),
      col(netCol, isCust ? 'Net Sales' : 'Net Spend', isCust ? 'מכירות נטו' : 'הוצאות נטו', 'money_cents'),
      col('shareBps', 'Share', 'נתח', 'percent_bps'),
    ],
    emptyMessage: isCust
      ? 'No issued customer invoices or credit notes in the selected period.'
      : 'No issued vendor bills or vendor credits in the selected period.',
    async compute(ctx, params) {
      const { workspaceId, baseCurrency } = ctx.scope;
      const { startDate, endDate } = params;
      const [parties, docs, credits] = await Promise.all([
        loadWorkspaceCollection<Customer | Vendor>(ctx.db, isCust ? 'customers' : 'vendors', workspaceId),
        loadWorkspaceCollection<Invoice | Bill>(ctx.db, isCust ? 'invoices' : 'bills', workspaceId),
        loadWorkspaceCollection<CreditNote | VendorCredit>(
          ctx.db,
          isCust ? 'creditNotes' : 'vendorCredits',
          workspaceId,
        ),
      ]);

      const names = new Map(parties.map(p => [p.id, p.name || p.id]));
      const byId = new Map<string, { id: string; name: string; count: number; gross: number; creds: number }>();
      const ensure = (id: string, fallback?: string) => {
        let item = byId.get(id);
        if (!item) {
          item = { id, name: names.get(id) || fallback || id, count: 0, gross: 0, creds: 0 };
          byId.set(id, item);
        }
        return item;
      };

      const issuedSet: ReadonlySet<string> = isCust ? INVOICE_IS_ISSUED : BILL_IS_ISSUED;
      for (const doc of docs) {
        if (!issuedSet.has(doc.status) || !inRange(doc.date, startDate, endDate)) continue;
        const rec = doc as unknown as Record<string, unknown>;
        const pid = String(rec[isCust ? 'customerId' : 'vendorId'] || 'unassigned');
        const agg = ensure(pid, String(rec[isCust ? 'customerName' : 'vendorName'] || ''));
        agg.count += 1;
        agg.gross += toBaseCents(doc.amountCents || 0, doc.exchangeRate, doc.currency, baseCurrency);
      }

      for (const cr of credits) {
        if (cr.status === 'void' || cr.status === 'draft' || !inRange(cr.date, startDate, endDate)) continue;
        const rec = cr as unknown as Record<string, unknown>;
        const pid = String(rec[isCust ? 'customerId' : 'vendorId'] || 'unassigned');
        const agg = ensure(pid, String(rec[isCust ? 'customerName' : 'vendorName'] || ''));
        agg.creds += toBaseCents(cr.amountCents || 0, cr.exchangeRate, cr.currency, baseCurrency);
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

      const rows: ReportRow[] = list.map(r => ({
        id: `${partyCol}:${r.id}`,
        cells: {
          [partyCol]: r.name,
          [countCol]: r.count,
          [grossCol]: r.gross,
          [creditCol]: r.creds,
          [netCol]: r.net,
          shareBps: denom > 0 && r.net > 0 ? Math.round((r.net / denom) * 10000) : 0,
        },
        drilldown: { kind: 'party', targetId: r.id, startDate, endDate },
      }));

      return {
        rows,
        totals: {
          [partyCol]: 'Total',
          [countCol]: totalCount,
          [grossCol]: totalGrossCents,
          [creditCol]: totalCreditsCents,
          [netCol]: totalNetCents,
          shareBps: rows.length > 0 ? 10000 : 0,
        },
        metadata: {
          [isCust ? 'customerCount' : 'vendorCount']: rows.length,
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
