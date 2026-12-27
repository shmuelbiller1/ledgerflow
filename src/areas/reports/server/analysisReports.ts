/**
 * Four reports that only their own screens had, as registered reports: profit by project, customer or item, the depreciation
 * of the fixed assets, tax held back from vendors, and which vendors are ready for a US 1099. Connected apps, a person's own pages and the exports read
 * the same calculation as the screens.
 */
import { registeredReportsRows } from '../../../locales/both/registered-reports';
import { addDaysYMD, getDateInTimezoneISO } from '../../../lib/calendarDate';
import { getFiscalYearBounds } from '../../../lib/fiscalCalendar';
import { PROFITABILITY_BY } from '../../../lib/profitabilityLines';
import { z } from '../../../lib/validation';
import { taxIdOf, vendorsPaid1099, type ReadinessPayment, type ReadinessVendor } from '../domain/vendorsPaid1099';
import { withheldFromVendors, type WithholdingPayment } from '../domain/withheldFromVendors';
import type { ReportRow, ReportScope } from '../../../server/reports/registry';
import { depreciationLedgerOver } from '../../../server/services/assetRegisterService';
import { profitabilityOver } from '../../../server/services/balanceService';
import { asOfParams, dateRangeParams, dayParam, defineReport, loadWorkspaceCollection, reportColsFromRows } from '../../../server/services/registeredReportCore';

const words = (id: string) => {
  const row = (registeredReportsRows as Record<string, { en: string; he: string; es: string }>)[`analysisReports.${id}.title`];
  return { title: row.en, titleHe: row.he, titleEs: row.es };
};
const cols = (specs: Parameters<typeof reportColsFromRows>[2]) => reportColsFromRows(registeredReportsRows, 'analysisReports', specs);

/** The days asked for; without them, the financial year so far. */
function days(scope: ReportScope, workspace: Record<string, unknown>, params: { startDate?: string; endDate?: string }): { startDate: string; endDate: string } {
  const endDate = params.endDate ?? getDateInTimezoneISO(new Date(), scope.timezone);
  const firstDay = typeof workspace.fiscalYearStartDay === 'number' && workspace.fiscalYearStartDay > 0 ? workspace.fiscalYearStartDay : 1;
  return { startDate: params.startDate ?? getFiscalYearBounds(endDate, scope.fiscalYearStartMonth, firstDay).startDate, endDate };
}

/** Percent with two decimals to whole basis points. */
const bps = (percent: number | null | undefined): number | null => (typeof percent === 'number' ? Math.round(percent * 100) : null);
const sumOf = (rows: ReportRow[], key: string): number => rows.reduce((sum, row) => sum + (Number(row.cells[key]) || 0), 0);

export const profitabilityReport = defineReport({
  id: 'profitability',
  ...words('profitability'),
  category: 'financial_statement',
  description: 'What each project, customer or item brought in, cost and left over, with a project’s cost budget. by is project (when not given), customer or item. Without dates: the financial year so far.',
  paramsSchema: z.object({ by: z.enum(PROFITABILITY_BY as [string, ...string[]]).optional(), startDate: dayParam.optional(), endDate: dayParam.optional() }).strict()
    .refine(p => !p.startDate || !p.endDate || p.startDate <= p.endDate, { message: 'startDate must be on or before endDate', path: ['endDate'] }),
  contract: {
    dates: 'period', basis: ['accrual'], currency: 'workspace-base', figures: 'activity', openingBalances: 'not-applicable', labels: false,
    notes: 'By project it reads every entry that carries a project, by customer and item the invoices and what their goods cost. costIs says "estimate" where no cost was posted for an item sold. For another label, by-label puts its values side by side.',
  },
  columns: cols([['name', 'name', 'text'], ['revenueCents', 'revenue', 'money_cents'], ['costCents', 'cost', 'money_cents'], ['marginCents', 'profit', 'money_cents'],
    ['marginBps', 'margin', 'percent_bps'], ['budgetCents', 'budget', 'money_cents'], ['budgetLeftCents', 'budgetLeft', 'money_cents'], ['costIs', 'costIs', 'text']]),
  emptyMessage: 'Nothing was earned or spent in this period.',
  async compute(ctx, params) {
    const period = days(ctx.scope, ctx.workspaceData, params);
    const by = (params.by ?? 'project') as (typeof PROFITABILITY_BY)[number];
    const { lines } = await profitabilityOver(ctx.db, ctx.scope.workspaceId, by, period.startDate, period.endDate);
    const rows = lines.map((line, i): ReportRow => ({
      id: `${by}:${i}`,
      cells: {
        name: line.label, revenueCents: line.revenueCents, costCents: line.costCents, marginCents: line.marginCents, marginBps: bps(line.marginPct),
        budgetCents: line.budgetCents ?? null, budgetLeftCents: line.budgetRemainingCents ?? null, costIs: line.estimate ? 'estimate' : 'posted',
      },
    }));
    const revenueCents = sumOf(rows, 'revenueCents'), costCents = sumOf(rows, 'costCents'), marginCents = sumOf(rows, 'marginCents');
    return {
      rows, metadata: { by, revenueCents, costCents, marginCents }, scope: { period },
      totals: { name: 'Total', revenueCents, costCents, marginCents, marginBps: revenueCents ? Math.round(marginCents * 10_000 / revenueCents) : null },
    };
  },
});

export const depreciationLedgerReport = defineReport({
  id: 'depreciation-ledger',
  ...words('depreciation-ledger'),
  category: 'ledger',
  description: 'Each fixed asset: what it cost, its depreciation before, in and by the end of the period, and what it is still worth in the books. Without dates: the financial year so far.',
  paramsSchema: dateRangeParams,
  contract: {
    dates: 'period', basis: ['accrual'], currency: 'workspace-base', figures: 'activity-and-balance', openingBalances: 'included', labels: false,
    notes: 'Depreciation counts on the day it was posted. An asset sold or scrapped by the end says when; sold holds the depreciation that left with it.',
  },
  columns: cols([['asset', 'asset', 'text'], ['costCents', 'cost', 'money_cents'], ['openingCents', 'before', 'money_cents'], ['periodCents', 'inPeriod', 'money_cents'],
    ['soldCents', 'sold', 'money_cents'], ['closingCents', 'atEnd', 'money_cents'], ['bookValueCents', 'bookValue', 'money_cents'], ['disposedOn', 'disposedOn', 'date']]),
  emptyMessage: 'These books have no fixed assets in this period.',
  async compute(ctx, params) {
    const period = days(ctx.scope, ctx.workspaceData, params);
    const { rows: assets } = await depreciationLedgerOver(ctx.db, ctx.scope.workspaceId, period.startDate, period.endDate);
    const rows = assets.map(({ assetId, name, disposedOn, months: _months, partlyDisposed: _part, ...cents }): ReportRow => ({ id: `asset:${assetId}`, cells: { asset: name, ...cents, disposedOn: disposedOn ?? '' } }));
    const totals = Object.fromEntries(['costCents', 'openingCents', 'periodCents', 'soldCents', 'closingCents', 'bookValueCents'].map(key => [key, sumOf(rows, key)]));
    return { rows, metadata: { assetCount: rows.length, ...totals }, totals: { asset: 'Total', ...totals }, scope: { period } };
  },
});

export const vendor1099Report = defineReport<typeof asOfParams>({
  id: 'vendor-1099-readiness',
  ...words('vendor-1099-readiness'),
  category: 'tax_and_compliance',
  description: 'For books in US dollars: what each vendor was paid in a tax year, whether that reaches the limit for a 1099-NEC, and what is not on their record yet. The year is the one that holds asOfDate; without it, the last year that ended.',
  paramsSchema: asOfParams,
  contract: {
    dates: 'as-of', basis: ['cash'], currency: 'workspace-base', figures: 'documents', openingBalances: 'not-applicable', labels: false,
    notes: 'The whole tax year that holds asOfDate. It counts posted payments in the books’ currency; paymentsInOtherCurrencies says how many were left out. It never shows a tax number, only if one is recorded. Not tax advice: whether a vendor needs a form is for a person to decide.',
  },
  columns: cols([['vendor', 'vendor', 'text'], ['paidCents', 'paid', 'money_cents'], ['overLimit', 'overLimit', 'text'], ['hasTaxNumber', 'taxNumber', 'text'], ['address', 'address', 'text'], ['marked', 'marked', 'text']]),
  emptyMessage: 'No vendor payments in US dollars for this year.',
  async compute(ctx, params) {
    const { workspaceId, baseCurrency, timezone } = ctx.scope;
    const thisYear = getDateInTimezoneISO(new Date(), timezone).slice(0, 4);
    const taxYear = Number((params.asOfDate ?? addDaysYMD(`${thisYear}-01-01`, -1)).slice(0, 4));
    const period = { startDate: `${taxYear}-01-01`, endDate: `${taxYear}-12-31` };
    if (baseCurrency !== 'USD') return { rows: [], metadata: { taxYear, onlyForBooksIn: 'USD' }, scope: { period, basis: 'cash' } };
    const [vendors, payments] = await Promise.all([
      loadWorkspaceCollection<ReadinessVendor>(ctx.db, 'vendors', workspaceId), loadWorkspaceCollection<ReadinessPayment>(ctx.db, 'payments', workspaceId),
    ]);
    const report = vendorsPaid1099({ vendors, payments, taxYear, homeCurrency: baseCurrency });
    const has = (yes: boolean) => (yes ? 'recorded' : 'missing');
    const rows = report.rows.map((row): ReportRow => ({
      id: `vendor:${row.vendorId}`,
      cells: {
        vendor: row.name, paidCents: row.paidCents, overLimit: row.overThreshold ? 'yes' : 'no', hasTaxNumber: has(Boolean(row.taxId)), address: has(row.addressRecorded),
        marked: row.vendor?.isForeign ? 'foreign vendor' : row.vendor?.is1099 ? '1099 vendor' : 'not marked',
      },
    }));
    return {
      rows, scope: { period, basis: 'cash' }, totals: { vendor: 'Total', paidCents: sumOf(rows, 'paidCents') },
      metadata: { taxYear, limitCents: report.thresholdCents, overLimitCount: report.rows.filter(row => row.overThreshold).length, paymentsInOtherCurrencies: report.skippedForeignCurrencyPayments },
    };
  },
});

/** Drafts were not paid; a payment in another currency carries its tax in the books' own, so the two are counted and never added. */
export const vendorWithholdingReport = defineReport({
  id: 'vendor-withholding',
  ...words('vendor-withholding'),
  category: 'tax_and_compliance',
  description: 'Tax held back from payments to vendors: what each was paid, what was held back, the rate that makes, and the certificate numbers saved with the payments. Without dates: the financial year so far.',
  paramsSchema: dateRangeParams,
  contract: {
    dates: 'period', basis: ['cash'], currency: 'workspace-base', figures: 'documents', openingBalances: 'not-applicable', labels: false,
    notes: 'Posted payments in the books’ currency with tax held back, or made under a 0% certificate; paymentsInOtherCurrencies and draftPayments say how many were left out. It never shows a tax number, only if one is recorded. A worksheet for a person, not a filing.',
  },
  columns: cols([['vendor', 'vendor', 'text'], ['payments', 'payments', 'integer'], ['paidCents', 'gross', 'money_cents'], ['withheldCents', 'withheld', 'money_cents'], ['rateBps', 'rate', 'percent_bps'],
    ['certificates', 'certificates', 'text'], ['withoutCertificate', 'withoutCertificate', 'integer'], ['hasTaxNumber', 'taxNumber', 'text']]),
  emptyMessage: 'No tax was held back from vendor payments in this period.',
  async compute(ctx, params) {
    const { workspaceId, baseCurrency } = ctx.scope;
    const period = days(ctx.scope, ctx.workspaceData, params);
    const inPeriod = (date: string) => { const day = String(date).slice(0, 10); return day >= period.startDate && day <= period.endDate; };
    const [vendors, all] = await Promise.all([
      loadWorkspaceCollection<ReadinessVendor>(ctx.db, 'vendors', workspaceId), loadWorkspaceCollection<WithholdingPayment & { currency?: string }>(ctx.db, 'payments', workspaceId),
    ]);
    const numbered = new Set(vendors.filter(vendor => taxIdOf(vendor)).map(vendor => vendor.id));
    const posted = all.filter(payment => payment.status === 'posted');
    const ours = posted.filter(payment => String(payment.currency || baseCurrency).toUpperCase() === baseCurrency);
    const count = (payments: WithholdingPayment[]) => withheldFromVendors(payments, inPeriod).reduce((sum, row) => sum + row.payments, 0);
    const rows = withheldFromVendors(ours, inPeriod).map((row): ReportRow => ({
      id: `vendor:${row.contactId}`,
      cells: {
        vendor: row.name, payments: row.payments, paidCents: row.paidCents, withheldCents: row.withheldCents, rateBps: bps(row.effectiveRatePercent),
        certificates: row.certificates.join(', '), withoutCertificate: row.missingCertificates, hasTaxNumber: row.taxId || numbered.has(row.contactId) ? 'recorded' : 'missing',
      },
    }));
    return {
      rows, scope: { period, basis: 'cash' }, totals: { vendor: 'Total', payments: sumOf(rows, 'payments'), paidCents: sumOf(rows, 'paidCents'), withheldCents: sumOf(rows, 'withheldCents'), withoutCertificate: sumOf(rows, 'withoutCertificate') },
      metadata: { paymentsInOtherCurrencies: count(posted) - count(ours), draftPayments: count(all) - count(posted) },
    };
  },
});
