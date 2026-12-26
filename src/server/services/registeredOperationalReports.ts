/**
 * Canonical party, aging, and general-ledger report definitions for `ReportRegistry`
 * (`#1073 §6 RPT-1` Phase 2).
 */
import { registeredReportsRows } from '../../locales/both/registered-reports';
import { z, trimmedNonempty } from '../../lib/validation';
import { allocations } from '../../accounting';
import { agingParts, outstandingAsOfCents } from '../../lib/aging';
import { getDateInTimezoneISO } from '../../lib/calendarDate';
import type { Bill, CreditNote, Customer, Invoice, Vendor, VendorCredit } from '../../types';
import { loadAgingSettlements, loadCreditOpenSettlements } from '../reports/agingSettlements';
import { computeGeneralLedger } from '../reports/computeReports';
import { documentVoidDates } from '../reports/documentVoidDates';
import { BILL_IS_ISSUED, INVOICE_IS_ISSUED, toBaseCents } from '../reports/partyReports';
import type { ReportRow } from '../reports/registry';
import { openingBefore } from '../reports/reportOpening';
import {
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
import { documentLabelShares, type LabelledDocuments } from '../../areas/reports/server/documentLabelShares';
import { settledLabels } from '../../areas/reports/server/settledLabels';
import { shareOverLines } from '../../kernel/templates/TransactionTemplates';
import type { Firestore } from '../db/firestore';
import { activityNote, chartWithoutOpenings, historyNote, LabelFilterRefusal, labelExpressionFromParams, resolveRequestLabels, type LabelScopeNote } from '../reports/labelledReports';

const { agingBucket } = allocations;

/** The label filter of a request, resolved; a filter that cannot be read or honoured is a 400, never left out. */
async function labelsOrRefusal(ctx: { db: Firestore; scope: { workspaceId: string }; workspaceData: Record<string, unknown> }, text: string | undefined) {
  if (text === undefined) return null;
  try {
    return await resolveRequestLabels(ctx.db, ctx.scope.workspaceId, ctx.workspaceData, labelExpressionFromParams({ labels: text }), FULL_LABEL_SUPPORT);
  } catch (err) {
    throw err instanceof LabelFilterRefusal ? new ReportRegistryError(400, err.code, err.message, err.details) : err;
  }
}

function effectiveDocDate(doc: unknown): string | undefined {
  const rec = (doc ?? {}) as { date?: unknown; issueDate?: unknown };
  const raw = (typeof rec.date === 'string' && rec.date.trim()) || (typeof rec.issueDate === 'string' && rec.issueDate.trim()) || '';
  return raw ? raw.slice(0, 10) : undefined;
}

/** The same for a report of documents: a document is in no category of account, only the lines of its entry are. */
async function documentLabelsOrRefusal(ctx: Parameters<typeof labelsOrRefusal>[0], text: string | undefined) {
  const labels = await labelsOrRefusal(ctx, text);
  if (labels?.clauses.some(clause => clause.dimensionId === 'category')) throw new ReportRegistryError(400, 'LABEL_UNSUPPORTED', 'This report cannot filter by category; use profit-and-loss');
  return labels;
}

const BUCKET_COLS = {
  current: 'currentCents',
  d1_30: 'd1_30Cents',
  d31_60: 'd31_60Cents',
  d61_90: 'd61_90Cents',
  d90plus: 'd90PlusCents',
} as const;

const labelledAsOfParams = z.object({ asOfDate: dayParam.optional(), labels: labelsParam.optional() }).strict();

function buildAgingReportDefinition(side: 'ar' | 'ap') {
  const isAr = side === 'ar';
  const docType: 'invoice' | 'bill' = isAr ? 'invoice' : 'bill';
  return defineReport({
    id: isAr ? 'ar-aging-summary' : 'ap-aging-summary',
    title: isAr ? registeredReportsRows['registeredOperationalReports.title'].en : registeredReportsRows['registeredOperationalReports.title2'].en,
    titleHe: isAr ? registeredReportsRows['registeredOperationalReports.title'].he : registeredReportsRows['registeredOperationalReports.title2'].he,
    titleEs: isAr ? registeredReportsRows['registeredOperationalReports.title'].es : registeredReportsRows['registeredOperationalReports.title2'].es,
    category: isAr ? 'receivables' : 'payables',
    description: isAr
      ? 'Open customer invoice balances grouped into Current, 1–30, 31–60, 61–90, and 90+ days overdue, less open credit notes shown on their own line.'
      : 'Open vendor bill balances grouped into Current, 1–30, 31–60, 61–90, and 90+ days overdue, less open vendor credits shown on their own line.',
    paramsSchema: labelledAsOfParams,
    contract: {
      dates: 'as-of', basis: ['accrual'], currency: 'workspace-base', figures: 'documents', openingBalances: 'not-applicable',
      labels: { support: FULL_LABEL_SUPPORT, openingBalancesWithLabels: 'not-applicable' },
      notes: 'Open documents as of the date, by days overdue, less open credits as a negative line in Current, so the total agrees with the receivables (payables) control account. With a label filter: the part of each open document under those labels, less what its settlements say they took there; a settlement from before they said so is shared as the document is.',
    },
    columns: [
      reportCol('party', isAr ? registeredReportsRows['registeredOperationalReports.customer'].en : registeredReportsRows['registeredOperationalReports.vendor'].en, isAr ? registeredReportsRows['registeredOperationalReports.customer'].he : registeredReportsRows['registeredOperationalReports.vendor'].he, 'text', undefined, isAr ? registeredReportsRows['registeredOperationalReports.customer'].es : registeredReportsRows['registeredOperationalReports.vendor'].es),
      reportCol('currentCents', registeredReportsRows['registeredOperationalReports.current'].en, registeredReportsRows['registeredOperationalReports.current'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.current'].es),
      reportCol('d1_30Cents', registeredReportsRows['registeredOperationalReports.130Days'].en, registeredReportsRows['registeredOperationalReports.130Days'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.130Days'].es),
      reportCol('d31_60Cents', registeredReportsRows['registeredOperationalReports.3160Days'].en, registeredReportsRows['registeredOperationalReports.3160Days'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.3160Days'].es),
      reportCol('d61_90Cents', registeredReportsRows['registeredOperationalReports.6190Days'].en, registeredReportsRows['registeredOperationalReports.6190Days'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.6190Days'].es),
      reportCol('d90PlusCents', registeredReportsRows['registeredOperationalReports.90Days'].en, registeredReportsRows['registeredOperationalReports.90Days'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.90Days'].es),
      reportCol('totalCents', registeredReportsRows['registeredOperationalReports.total'].en, registeredReportsRows['registeredOperationalReports.total'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.total'].es),
    ],
    emptyMessage: isAr ? 'No open customer receivables.' : 'No open vendor payables.',
    async compute(ctx, params) {
      const { workspaceId, baseCurrency, timezone } = ctx.scope;
      const asOfIso = params.asOfDate ?? getDateInTimezoneISO(new Date(), timezone);
      const [docs, parties, settlements, voidDates, credits] = await Promise.all([
        loadWorkspaceCollection<Invoice | Bill>(ctx.db, isAr ? 'invoices' : 'bills', workspaceId),
        loadWorkspaceCollection<Customer | Vendor>(ctx.db, isAr ? 'customers' : 'vendors', workspaceId),
        loadAgingSettlements(ctx.db, workspaceId, docType, baseCurrency),
        documentVoidDates(ctx.db, workspaceId, docType),
        loadWorkspaceCollection<CreditNote | VendorCredit>(ctx.db, isAr ? 'creditNotes' : 'vendorCredits', workspaceId),
      ]);
      const creditEvents = await loadCreditOpenSettlements(ctx.db, workspaceId, isAr ? 'customer' : 'vendor', credits);
      const labels = await documentLabelsOrRefusal(ctx, params.labels);
      const [shares, taken] = labels ? await Promise.all([documentLabelShares(ctx.db, workspaceId, { currency: baseCurrency, mappings: ctx.workspaceData.defaultAccountMappings as Record<string, string> | undefined }, labels), settledLabels(ctx.db, workspaceId, asOfIso)]) : [];
      const inBooks = (doc: Invoice | Bill | CreditNote | VendorCredit) => toBaseCents(doc.amountCents || 0, doc.exchangeRate, doc.currency, baseCurrency);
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
        const open = outstandingAsOfCents(norm, settlements, asOfIso, baseCurrency, voidDates);
        if (open === 0) continue;
        const out = shares && taken ? shares.ofOpen(isAr ? 'invoices' : 'bills', doc, inBooks(doc), open, taken.offDocument(docType, doc.id)) ?? 0 : open;
        if (out === 0) continue;
        let entry = byParty.get(pid);
        if (!entry) {
          entry = {
            partyId: pid,
            partyName: names.get(pid) || String(rec[isAr ? 'customerName' : 'vendorName'] || rec.entityName || pid),
            ...zero(),
          };
          byParty.set(pid, entry);
        }
        // how late each part is, is the document's; a label's share of it is spread over the same days
        const late = agingParts(norm, open, asOfIso, baseCurrency);
        const spread = late.length === 1 ? [out] : shareOverLines(Math.abs(out), late.map(part => Math.abs(part.cents))).map(cents => Math.sign(out) * cents);
        late.forEach((part, i) => {
          const k = BUCKET_COLS[agingBucket(part.days)];
          entry[k] += spread[i];
          summary[k] += spread[i];
        });
        entry.totalCents += out;
        summary.totalCents += out;
      }

      // SF-13: open credits (issued, not void or draft) not yet used or paid back by the cutoff; a credit
      // has no due date, so it is shown as its own negative line in Current and the total agrees with A/R (A/P).
      const ISSUED_CREDITS = new Set(['open', 'applied', 'partially_applied']);
      let openCreditsCents = 0;
      let openCreditsCount = 0;
      for (const credit of credits) {
        if (!ISSUED_CREDITS.has(String(credit.status || ''))) continue;
        const issuedOn = effectiveDocDate(credit);
        if (!issuedOn || issuedOn > asOfIso) continue;
        const rec = credit as unknown as Record<string, unknown>;
        const mine = creditEvents.refunds.filter(r => r.creditId === credit.id);
        const undated = Math.max(0, (Number(rec.refundedCents) || 0) - mine.reduce((sum, r) => sum + r.cents, 0));
        const issuedBase = toBaseCents(
          (Number(rec.amountCents) || 0) - undated,
          typeof rec.exchangeRate === 'number' ? rec.exchangeRate : undefined,
          typeof rec.currency === 'string' ? rec.currency : undefined,
          baseCurrency,
        );
        const usedAsOf = creditEvents.uses.filter(u => u.creditId === credit.id && u.date <= asOfIso).reduce((sum, u) => sum + u.baseSettledCents, 0);
        const refundedAsOf = mine.filter(r => r.date <= asOfIso).reduce((sum, r) => sum + r.baseTakenCents, 0);
        const left = issuedBase - usedAsOf - refundedAsOf;
        const creditType = isAr ? 'creditNote' : 'vendorCredit';
        const open = left !== 0 && shares && taken ? shares.ofOpen(`${creditType}s`, credit, inBooks(credit), left, taken.offCredit(creditType, credit.id)) ?? 0 : left;
        if (open === 0) continue;
        openCreditsCents += open;
        openCreditsCount += 1;
      }
      if (openCreditsCents !== 0) {
        summary.currentCents -= openCreditsCents;
        summary.totalCents -= openCreditsCents;
      }

      const partyRows: ReportRow[] = [...byParty.values()]
        .sort((a, b) => b.totalCents - a.totalCents || a.partyName.localeCompare(b.partyName))
        .map(({ partyId, partyName, ...b }) => ({
          id: `party:${partyId}`,
          cells: { party: partyName, ...b },
          drilldown: { kind: 'party', targetId: partyId, endDate: asOfIso },
        }));
      const rows: ReportRow[] = [...partyRows];
      if (openCreditsCents !== 0) {
        rows.push({
          id: 'open-credits',
          cells: {
            party: isAr ? 'Less: open credit notes' : 'Less: open vendor credits',
            ...zero(),
            currentCents: -openCreditsCents,
            totalCents: -openCreditsCents,
          },
          emphasis: 'subtotal',
        });
      }

      return {
        rows,
        totals: { party: 'Total', ...summary },
        metadata: { asOfDate: asOfIso, partyCount: partyRows.length, openCreditsCents, openCreditsCount, ...summary },
        scope: { period: { asOfDate: asOfIso, endDate: asOfIso }, ...(labels ? { labelFilter: { ...activityNote(labels), note: `Only the part of each open document where ${labels.description}, as it stood on ${asOfIso}.` } } : {}) },
      };
    },
  });
}

export const arAgingSummaryReport = buildAgingReportDefinition('ar');
export const apAgingSummaryReport = buildAgingReportDefinition('ap');

export const generalLedgerReport = defineReport({
  id: 'general-ledger',
  title: registeredReportsRows['registeredOperationalReports.general-ledger.title'].en,
  titleHe: registeredReportsRows['registeredOperationalReports.general-ledger.title'].he,
  titleEs: registeredReportsRows['registeredOperationalReports.general-ledger.title'].es,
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
    reportCol('date', registeredReportsRows['registeredOperationalReports.date'].en, registeredReportsRows['registeredOperationalReports.date'].he, 'date', undefined, registeredReportsRows['registeredOperationalReports.date'].es),
    reportCol('account', registeredReportsRows['registeredOperationalReports.account'].en, registeredReportsRows['registeredOperationalReports.account'].he, 'text', undefined, registeredReportsRows['registeredOperationalReports.account'].es),
    reportCol('description', registeredReportsRows['registeredOperationalReports.description'].en, registeredReportsRows['registeredOperationalReports.description'].he, 'text', undefined, registeredReportsRows['registeredOperationalReports.description'].es),
    reportCol('reference', registeredReportsRows['registeredOperationalReports.reference'].en, registeredReportsRows['registeredOperationalReports.reference'].he, 'text', undefined, registeredReportsRows['registeredOperationalReports.reference'].es),
    reportCol('debitCents', registeredReportsRows['registeredOperationalReports.debit'].en, registeredReportsRows['registeredOperationalReports.debit'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.debit'].es),
    reportCol('creditCents', registeredReportsRows['registeredOperationalReports.credit'].en, registeredReportsRows['registeredOperationalReports.credit'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.credit'].es),
    reportCol('runningBalanceCents', registeredReportsRows['registeredOperationalReports.runningBalance'].en, registeredReportsRows['registeredOperationalReports.runningBalance'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.runningBalance'].es),
  ],
  emptyMessage: 'No posted general ledger entries in the selected period.',
  async compute(ctx, { startDate, endDate, accountId, labels: labelText }) {
    const { workspaceId, baseCurrency } = ctx.scope;
    let gl: ReturnType<typeof computeGeneralLedger> | undefined;
    const labels = await labelsOrRefusal(ctx, labelText);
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

const labelledDateRangeParams = z.object({ startDate: dayParam.optional(), endDate: dayParam.optional(), labels: labelsParam.optional() }).strict()
  .refine(p => !p.startDate || !p.endDate || p.startDate <= p.endDate, { message: 'startDate must be on or before endDate', path: ['endDate'] });

function buildPartyVolumeReport(side: 'customer' | 'vendor') {
  const isCust = side === 'customer';
  const partyCol = isCust ? 'customer' : 'vendor';
  const countCol = isCust ? 'invoiceCount' : 'billCount';
  const grossCol = isCust ? 'grossSalesCents' : 'grossBilledCents';
  const creditCol = isCust ? 'creditNotesCents' : 'vendorCreditsCents';
  const netCol = isCust ? 'netSalesCents' : 'netExpensesCents';

  return defineReport({
    id: isCust ? 'sales-by-customer' : 'expenses-by-vendor',
    title: isCust ? registeredReportsRows['registeredOperationalReports.title3'].en : registeredReportsRows['registeredOperationalReports.title4'].en,
    titleHe: isCust ? registeredReportsRows['registeredOperationalReports.title3'].he : registeredReportsRows['registeredOperationalReports.title4'].he,
    titleEs: isCust ? registeredReportsRows['registeredOperationalReports.title3'].es : registeredReportsRows['registeredOperationalReports.title4'].es,
    category: isCust ? 'receivables' : 'payables',
    description: isCust
      ? 'Issued invoice volume, credit notes, net sales in workspace base currency, and revenue share by customer.'
      : 'Issued vendor bills, vendor credits, net spend in workspace base currency, and spend share by vendor.',
    paramsSchema: labelledDateRangeParams,
    contract: {
      dates: 'period', basis: ['accrual'], currency: 'workspace-base', figures: 'documents', openingBalances: 'not-applicable',
      labels: { support: FULL_LABEL_SUPPORT, openingBalancesWithLabels: 'not-applicable' },
      notes: 'Issued documents dated in the period, converted per document. With a label filter: the part of each document under those labels, tax included, as the receivable (payable) side of its own entry divides it, so a label changed later on the income (cost) line alone shows in profit-and-loss and not here; the count is of the documents with such a part.',
    },
    columns: [
      reportCol(partyCol, isCust ? registeredReportsRows['registeredOperationalReports.customer'].en : registeredReportsRows['registeredOperationalReports.vendor'].en, isCust ? registeredReportsRows['registeredOperationalReports.customer'].he : registeredReportsRows['registeredOperationalReports.vendor'].he, 'text', undefined, isCust ? registeredReportsRows['registeredOperationalReports.customer'].es : registeredReportsRows['registeredOperationalReports.vendor'].es),
      reportCol(countCol, isCust ? registeredReportsRows['registeredOperationalReports.invoices'].en : registeredReportsRows['registeredOperationalReports.bills'].en, isCust ? registeredReportsRows['registeredOperationalReports.invoices'].he : registeredReportsRows['registeredOperationalReports.bills'].he, 'integer', undefined, isCust ? registeredReportsRows['registeredOperationalReports.invoices'].es : registeredReportsRows['registeredOperationalReports.bills'].es),
      reportCol(grossCol, isCust ? registeredReportsRows['registeredOperationalReports.grossInvoiced'].en : registeredReportsRows['registeredOperationalReports.grossBilled'].en, registeredReportsRows['registeredOperationalReports.grossInvoiced'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.grossInvoiced'].es),
      reportCol(creditCol, isCust ? registeredReportsRows['registeredOperationalReports.creditNotes'].en : registeredReportsRows['registeredOperationalReports.vendorCredits'].en, isCust ? registeredReportsRows['registeredOperationalReports.creditNotes'].he : registeredReportsRows['registeredOperationalReports.vendorCredits'].he, 'money_cents', undefined, isCust ? registeredReportsRows['registeredOperationalReports.creditNotes'].es : registeredReportsRows['registeredOperationalReports.vendorCredits'].es),
      reportCol(netCol, isCust ? registeredReportsRows['registeredOperationalReports.netSales'].en : registeredReportsRows['registeredOperationalReports.netSpend'].en, isCust ? registeredReportsRows['registeredOperationalReports.netSales'].he : registeredReportsRows['registeredOperationalReports.netSpend'].he, 'money_cents', undefined, isCust ? registeredReportsRows['registeredOperationalReports.netSales'].es : registeredReportsRows['registeredOperationalReports.netSpend'].es),
      reportCol('shareBps', registeredReportsRows['registeredOperationalReports.share'].en, registeredReportsRows['registeredOperationalReports.share'].he, 'percent_bps', undefined, registeredReportsRows['registeredOperationalReports.share'].es),
    ],
    emptyMessage: isCust
      ? 'No issued customer invoices or credit notes in the selected period.'
      : 'No issued vendor bills or vendor credits in the selected period.',
    async compute(ctx, { startDate, endDate, labels: labelText }) {
      const { workspaceId, baseCurrency } = ctx.scope;
      const labels = await documentLabelsOrRefusal(ctx, labelText);
      /** the whole document, or its part under the labels asked for; undefined when it has none */
      const partOf = labels && await documentLabelShares(ctx.db, workspaceId, { currency: baseCurrency, mappings: ctx.workspaceData.defaultAccountMappings as Record<string, string> | undefined }, labels);
      const counted = (kind: LabelledDocuments, doc: Invoice | Bill | CreditNote | VendorCredit, cents: number) => (partOf ? partOf.ofTotal(kind, doc, cents) : cents);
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
          const cents = counted(isCust ? 'invoices' : 'bills', doc, toBaseCents(doc.amountCents || 0, doc.exchangeRate, doc.currency, baseCurrency));
          if (cents === undefined) continue;
          const agg = ensure(doc as unknown as Record<string, unknown>);
          agg.count += 1;
          agg.gross += cents;
        }
      }
      for (const cr of credits) {
        if (cr.status !== 'void' && cr.status !== 'draft' && inOptionalDateRange(effectiveDocDate(cr), startDate, endDate)) {
          const cents = counted(isCust ? 'creditNotes' : 'vendorCredits', cr, toBaseCents(cr.amountCents || 0, cr.exchangeRate, cr.currency, baseCurrency));
          if (cents !== undefined) ensure(cr as unknown as Record<string, unknown>).creds += cents;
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
        scope: { period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) }, ...(labels ? { labelFilter: activityNote(labels) } : {}) },
      };
    },
  });
}

export const salesByCustomerReport = buildPartyVolumeReport('customer');
export const expensesByVendorReport = buildPartyVolumeReport('vendor');
