/**
 * Canonical party, aging, and general-ledger report definitions for `ReportRegistry`
 * (`#1073 §6 RPT-1` Phase 2).
 */
import { registeredReportsRows } from '../../locales/both/registered-reports';
import { z, trimmedNonempty } from '../../lib/validation';
import { allocations } from '../../accounting';
import type { Bill, CreditNote, Customer, Invoice, Vendor, VendorCredit } from '../../types';
import { computeGeneralLedger } from '../reports/computeReports';
import { cashBasisEntries } from '../reports/cashBasis';
import { BILL_IS_ISSUED, INVOICE_IS_ISSUED, toBaseCents } from '../reports/partyReports';
import { calculateDocumentNet, CREDIT_NOTE_IS_ISSUED, invoiceLineNets } from '../reports/itemReports';
import { isOpeningBalanceDocument } from '../../lib/partyOpeningBalance';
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
} from './registeredReportCore';
import { FULL_LABEL_SUPPORT, scopeTransactionsToExpression } from '../../lib/labelExpression';
import { isExpenseAccount, isPostable, lineAmount } from '../../lib/txFilters';
import { isManualJournal } from '../../lib/manualJournalMarker';
import { documentLabelShares, type LabelledDocuments } from '../../areas/reports/server/documentLabelShares';
import { openByDocument } from '../../areas/reports/server/openByDocument';
import { effectiveDocDate, documentLabelsOrRefusal, labelsOrRefusal } from '../../areas/reports/server/reportLabels';
import { loadCashBasisPayments } from '../../areas/reports/server/cashBasisPayments';
import { activityNote, chartWithoutOpenings, historyNote, type LabelScopeNote } from '../reports/labelledReports';

const { agingBucket } = allocations;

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
      notes: 'Open documents as of the date, by days overdue, less open credits as a negative line in Current, so the total agrees with the receivables (payables) control account. With a label filter: the part of each open document under those labels, less what its settlements say they took there; what none of them says is shared over what is left. The aging screens filter whole documents by label in the browser.',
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
      const { asOfIso, labels, documents, credits, unappliedCredits, partyName: names } = await openByDocument(ctx, side, params);
      const zero = () => ({ currentCents: 0, d1_30Cents: 0, d31_60Cents: 0, d61_90Cents: 0, d90PlusCents: 0, totalCents: 0 });
      const byParty = new Map<string, ReturnType<typeof zero> & { partyId: string; partyName: string }>();
      const summary = zero();

      for (const { doc, partyId: pid, parts, openCents: out } of documents) {
        const rec = doc as unknown as Record<string, unknown>;
        let entry = byParty.get(pid);
        if (!entry) {
          entry = {
            partyId: pid,
            partyName: names(pid, rec),
            ...zero(),
          };
          byParty.set(pid, entry);
        }
        for (const part of parts) {
          const k = BUCKET_COLS[agingBucket(part.days)];
          entry[k] += part.cents;
          summary[k] += part.cents;
        }
        entry.totalCents += out;
        summary.totalCents += out;
      }

      // TB-3 + TB-24: unapplied payments held on the control accounts are a credit per customer (supplier), in Current.
      for (const credit of unappliedCredits) {
        let entry = byParty.get(credit.partyId);
        if (!entry) {
          entry = { partyId: credit.partyId, partyName: credit.partyName, ...zero() };
          byParty.set(credit.partyId, entry);
        }
        entry.currentCents -= credit.cents;
        entry.totalCents -= credit.cents;
        summary.currentCents -= credit.cents;
        summary.totalCents -= credit.cents;
      }

      // SF-13: open credits (issued, not void or draft) not yet used or paid back by the cutoff; a credit
      // has no due date, so it is shown as its own negative line in Current and the total agrees with A/R (A/P).
      const openCreditsCents = credits.reduce((sum, credit) => sum + credit.openCents, 0), openCreditsCount = credits.length;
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
      basis: z.enum(['accrual', 'cash']).default('accrual'),
      labels: labelsParam.optional(),
    })
    .strict()
    .refine(p => !p.startDate || !p.endDate || p.startDate <= p.endDate, {
      message: 'startDate must be on or before endDate',
      path: ['endDate'],
    }),
  contract: {
    dates: 'period', basis: ['accrual', 'cash'], currency: 'workspace-base', figures: 'activity-and-balance', openingBalances: 'included',
    labels: { support: FULL_LABEL_SUPPORT, openingBalancesWithLabels: 'excluded-unattributable' },
    notes: 'Opening and running balances: with a label filter they are built from labelled entries since the beginning, without the accounts\' own opening balances (they carry no label). On cash basis the entries are the cash-basis settlement entries of the profit and loss.',
  },
  columns: [
    reportCol('date', registeredReportsRows['registeredOperationalReports.date'].en, registeredReportsRows['registeredOperationalReports.date'].he, 'date', undefined, registeredReportsRows['registeredOperationalReports.date'].es),
    reportCol('account', registeredReportsRows['registeredOperationalReports.account'].en, registeredReportsRows['registeredOperationalReports.account'].he, 'text', undefined, registeredReportsRows['registeredOperationalReports.account'].es),
    reportCol('description', registeredReportsRows['registeredOperationalReports.description'].en, registeredReportsRows['registeredOperationalReports.description'].he, 'text', undefined, registeredReportsRows['registeredOperationalReports.description'].es),
    reportCol('reference', registeredReportsRows['registeredOperationalReports.reference'].en, registeredReportsRows['registeredOperationalReports.reference'].he, 'text', undefined, registeredReportsRows['registeredOperationalReports.reference'].es),
    reportCol('openingBalanceCents', registeredReportsRows['registeredOperationalReports.openingBalance'].en, registeredReportsRows['registeredOperationalReports.openingBalance'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.openingBalance'].es),
    reportCol('debitCents', registeredReportsRows['registeredOperationalReports.debit'].en, registeredReportsRows['registeredOperationalReports.debit'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.debit'].es),
    reportCol('creditCents', registeredReportsRows['registeredOperationalReports.credit'].en, registeredReportsRows['registeredOperationalReports.credit'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.credit'].es),
    reportCol('runningBalanceCents', registeredReportsRows['registeredOperationalReports.runningBalance'].en, registeredReportsRows['registeredOperationalReports.runningBalance'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.runningBalance'].es),
  ],
  emptyMessage: 'No posted general ledger entries in the selected period.',
  async compute(ctx, { startDate, endDate, accountId, basis, labels: labelText }) {
    const { workspaceId, baseCurrency } = ctx.scope;
    let gl: ReturnType<typeof computeGeneralLedger> | undefined;
    const labels = await labelsOrRefusal(ctx, labelText);
    let labelFilter: LabelScopeNote | undefined;
    if (basis === 'cash') {
      const [{ accounts, transactions }, payments] = await Promise.all([
        loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, undefined, endDate),
        loadCashBasisPayments(ctx.db, workspaceId),
      ]);
      const conv = cashBasisEntries(accounts, transactions, payments, baseCurrency, endDate);
      // computeGeneralLedger needs the entries before the period for opening and running balances; it picks the days itself
      const cashEntries = conv.entries;
      if (labels) {
        const chart = chartWithoutOpenings(accounts, a => !accountId || a.id === accountId);
        gl = computeGeneralLedger(chart.accounts, scopeTransactionsToExpression(cashEntries, labels), startDate, endDate, accountId, undefined, baseCurrency);
        labelFilter = historyNote(labels, chart.excluded);
      } else {
        gl = computeGeneralLedger(accounts, cashEntries, startDate, endDate, accountId, undefined, baseCurrency);
      }
    } else if (labels) {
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
          openingBalanceCents: acc.openingBalanceCents,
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
        openingBalanceCents: null,
        debitCents: totalDebitsCents,
        creditCents: totalCreditsCents,
        runningBalanceCents: null,
      },
      metadata: { accountCount, totalDebitsCents, totalCreditsCents },
      scope: { ...(basis === 'cash' ? { basis: 'cash' as const } : {}), period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) }, ...(labelFilter ? { labelFilter } : {}) },
    };
  },
});

export const labelledDateRangeParams = z.object({ startDate: dayParam.optional(), endDate: dayParam.optional(), labels: labelsParam.optional() }).strict()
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
      : 'Issued vendor bills, vendor credits, journal expense lines with a vendor, net spend in workspace base currency, and spend share by vendor. Journal expenses without a vendor are kept apart as unassigned.',
    paramsSchema: labelledDateRangeParams,
    contract: {
      dates: 'period', basis: ['accrual'], currency: 'workspace-base', figures: 'documents', openingBalances: 'not-applicable',
      labels: { support: FULL_LABEL_SUPPORT, openingBalancesWithLabels: 'not-applicable' },
      notes: isCust
        ? 'Issued documents dated in the period, converted per document; sales are before tax, as in sales by product and profit-and-loss. With a label filter: the part of each document under those labels, before tax, as the receivable side of its own entry divides it, so a label changed later on the income line alone shows in profit-and-loss and not here; the count is of the documents with such a part.'
        : 'Issued documents dated in the period, converted per document, plus posted journal entries dated in the period whose expense-account lines name a vendor. A journal expense without a vendor is never guessed onto a vendor: it shows as unassigned. With a label filter: the part of each document under those labels, tax included, as the payable side of its own entry divides it, and only journal entry lines under those labels count; the document count is of the documents with such a part.',
    },
    columns: [
      reportCol(partyCol, isCust ? registeredReportsRows['registeredOperationalReports.customer'].en : registeredReportsRows['registeredOperationalReports.vendor'].en, isCust ? registeredReportsRows['registeredOperationalReports.customer'].he : registeredReportsRows['registeredOperationalReports.vendor'].he, 'text', undefined, isCust ? registeredReportsRows['registeredOperationalReports.customer'].es : registeredReportsRows['registeredOperationalReports.vendor'].es),
      reportCol(countCol, isCust ? registeredReportsRows['registeredOperationalReports.invoices'].en : registeredReportsRows['registeredOperationalReports.bills'].en, isCust ? registeredReportsRows['registeredOperationalReports.invoices'].he : registeredReportsRows['registeredOperationalReports.bills'].he, 'integer', undefined, isCust ? registeredReportsRows['registeredOperationalReports.invoices'].es : registeredReportsRows['registeredOperationalReports.bills'].es),
      reportCol(grossCol, isCust ? registeredReportsRows['registeredOperationalReports.grossInvoiced'].en : registeredReportsRows['registeredOperationalReports.grossBilled'].en, registeredReportsRows['registeredOperationalReports.grossInvoiced'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.grossInvoiced'].es),
      reportCol(creditCol, isCust ? registeredReportsRows['registeredOperationalReports.creditNotes'].en : registeredReportsRows['registeredOperationalReports.vendorCredits'].en, isCust ? registeredReportsRows['registeredOperationalReports.creditNotes'].he : registeredReportsRows['registeredOperationalReports.vendorCredits'].he, 'money_cents', undefined, isCust ? registeredReportsRows['registeredOperationalReports.creditNotes'].es : registeredReportsRows['registeredOperationalReports.vendorCredits'].es),
      ...(isCust ? [] : [
        reportCol('journalExpenseCount', registeredReportsRows['registeredOperationalReports.journalEntries'].en, registeredReportsRows['registeredOperationalReports.journalEntries'].he, 'integer', undefined, registeredReportsRows['registeredOperationalReports.journalEntries'].es),
        reportCol('journalExpensesCents', registeredReportsRows['registeredOperationalReports.journalExpenses'].en, registeredReportsRows['registeredOperationalReports.journalExpenses'].he, 'money_cents', undefined, registeredReportsRows['registeredOperationalReports.journalExpenses'].es),
      ]),
      reportCol(netCol, isCust ? registeredReportsRows['registeredOperationalReports.netSales'].en : registeredReportsRows['registeredOperationalReports.netSpend'].en, isCust ? registeredReportsRows['registeredOperationalReports.netSales'].he : registeredReportsRows['registeredOperationalReports.netSpend'].he, 'money_cents', undefined, isCust ? registeredReportsRows['registeredOperationalReports.netSales'].es : registeredReportsRows['registeredOperationalReports.netSpend'].es),
      reportCol('shareBps', registeredReportsRows['registeredOperationalReports.share'].en, registeredReportsRows['registeredOperationalReports.share'].he, 'percent_bps', undefined, registeredReportsRows['registeredOperationalReports.share'].es),
    ],
    emptyMessage: isCust
      ? 'No issued customer invoices or credit notes in the selected period.'
      : 'No issued vendor bills, vendor credits or journal expenses in the selected period.',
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
      const byId = new Map<string, { id: string; name: string; count: number; gross: number; creds: number; jcount: number; jcents: number }>();
      const ensure = (rec: Record<string, unknown>) => {
        const raw = String(rec[isCust ? 'customerId' : 'vendorId'] || '');
        const id = raw || 'unassigned';
        let item = byId.get(id);
        if (!item) {
          item = { id, name: names.get(id) || String(rec[isCust ? 'customerName' : 'vendorName'] || '') || id, count: 0, gross: 0, creds: 0, jcount: 0, jcents: 0 };
          byId.set(id, item);
        }
        return item;
      };

      const issued: ReadonlySet<string> = isCust ? INVOICE_IS_ISSUED : BILL_IS_ISSUED;
      const netDocumentCents = (doc: Invoice | Bill | CreditNote | VendorCredit): number => {
        if (isCust && 'items' in doc && Array.isArray(doc.items) && doc.items.length > 0) {
          return invoiceLineNets(doc as Invoice, baseCurrency).reduce((sum, amount) => sum + amount, 0);
        }
        const net = calculateDocumentNet({
          amountCents: doc.amountCents,
          taxAmountCents: doc.taxAmountCents,
          taxInclusive: doc.taxInclusive,
          taxVersion: doc.taxVersion,
        });
        return toBaseCents(net, doc.exchangeRate, doc.currency, baseCurrency);
      };
      for (const doc of docs) {
        if (!issued.has(doc.status) || !inOptionalDateRange(effectiveDocDate(doc), startDate, endDate)) continue;
        if (isCust && isOpeningBalanceDocument(doc as Invoice)) continue;
        const gross = isCust ? netDocumentCents(doc) : toBaseCents(doc.amountCents || 0, doc.exchangeRate, doc.currency, baseCurrency);
        const cents = counted(isCust ? 'invoices' : 'bills', doc, gross);
        if (cents === undefined) continue;
        const agg = ensure(doc as unknown as Record<string, unknown>);
        agg.count += 1;
        agg.gross += cents;
      }
      for (const cr of credits) {
        if (isCust) {
          if (!CREDIT_NOTE_IS_ISSUED.has(cr.status) || !inOptionalDateRange(effectiveDocDate(cr), startDate, endDate) || isOpeningBalanceDocument(cr as CreditNote)) continue;
        } else if (cr.status === 'void' || cr.status === 'draft' || !inOptionalDateRange(effectiveDocDate(cr), startDate, endDate)) continue;
        const credit = isCust ? netDocumentCents(cr) : toBaseCents(cr.amountCents || 0, cr.exchangeRate, cr.currency, baseCurrency);
        const cents = counted(isCust ? 'creditNotes' : 'vendorCredits', cr, credit);
        if (cents !== undefined) ensure(cr as unknown as Record<string, unknown>).creds += cents;
      }

      if (!isCust) {
        // F-7 (#2086): a posted journal expense line names its vendor; no vendor stays unassigned, never guessed.
        const { accounts, transactions } = await loadWorkspaceAccountsAndTransactions(ctx.db, workspaceId, startDate, endDate);
        const accountById = new Map(accounts.map(a => [a.id, a]));
        const scoped = labels ? scopeTransactionsToExpression(transactions, labels) : transactions;
        const linkedToDocument = (tx: Record<string, unknown>) => {
          const meta = (tx.metadata || {}) as Record<string, unknown>;
          const keys = ['invoiceId', 'billId', 'paymentId', 'creditNoteId', 'vendorCreditId', 'estimateId', 'purchaseOrderId', 'stockMoveId', 'assetId', 'loanId', 'payrollRunId'];
          return Boolean(tx.billId) || tx.source === 'bill' || keys.some(key => Boolean(meta[key]));
        };
        for (const tx of scoped) {
          if (!isPostable(tx)) continue;
          if (!(tx.type === 'journal' || isManualJournal(tx) || Boolean((tx as { reversalEventId?: string }).reversalEventId))) continue;
          if (linkedToDocument(tx as unknown as Record<string, unknown>)) continue;
          const perVendor = new Map<string, number>();
          for (const line of tx.lines || []) {
            if (!isExpenseAccount(accountById.get(line.accountId))) continue;
            const cents = lineAmount(line, tx, baseCurrency);
            if (!cents) continue;
            const named = typeof line.vendorId === 'string' ? line.vendorId.trim() : '';
            const id = named || 'unassigned';
            perVendor.set(id, (perVendor.get(id) || 0) + cents);
          }
          for (const [id, cents] of perVendor) {
            const agg = ensure(id === 'unassigned' ? {} : { vendorId: id });
            if (id === 'unassigned') agg.name = 'unassigned';
            agg.jcount += 1;
            agg.jcents += cents;
          }
        }
      }

      const list = [...byId.values()]
        .map(a => ({ ...a, net: a.gross - a.creds + a.jcents }))
        .filter(a => a.count > 0 || a.creds !== 0 || a.jcount > 0 || a.jcents !== 0)
        .sort((a, b) => b.net - a.net || a.name.localeCompare(b.name));

      const totalCount = list.reduce((s, r) => s + r.count, 0);
      const totalGrossCents = list.reduce((s, r) => s + r.gross, 0);
      const totalCreditsCents = list.reduce((s, r) => s + r.creds, 0);
      const totalJournalCount = list.reduce((s, r) => s + r.jcount, 0);
      const totalJournalCents = list.reduce((s, r) => s + r.jcents, 0);
      const totalNetCents = totalGrossCents - totalCreditsCents + totalJournalCents;
      const denom = list.reduce((s, r) => s + Math.max(0, r.net), 0);

      return {
        rows: list.map(r => ({
          id: `${partyCol}:${r.id}`,
          cells: {
            [partyCol]: r.name,
            [countCol]: r.count,
            [grossCol]: r.gross,
            [creditCol]: r.creds,
            ...(isCust ? {} : { journalExpenseCount: r.jcount, journalExpensesCents: r.jcents }),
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
          ...(isCust ? {} : { journalExpenseCount: totalJournalCount, journalExpensesCents: totalJournalCents }),
          [netCol]: totalNetCents,
          shareBps: denom > 0 ? 10000 : null,
        },
        metadata: {
          [isCust ? 'customerCount' : 'vendorCount']: list.length,
          [isCust ? 'totalInvoices' : 'totalBills']: totalCount,
          totalGrossCents,
          totalCreditsCents,
          ...(isCust ? {} : { journalExpenseCount: totalJournalCount, journalExpensesCents: totalJournalCents }),
          totalNetCents,
        },
        scope: { period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) }, ...(labels ? { labelFilter: activityNote(labels) } : {}) },
      };
    },
  });
}

export const salesByCustomerReport = buildPartyVolumeReport('customer');
export const expensesByVendorReport = buildPartyVolumeReport('vendor');
