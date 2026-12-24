import type { AlgoResultRow } from './types';
import { AlgorithmDefinition, AlgoResult } from './types';
import { currencyChartValue, formatCurrency, parseLocalDate } from '../../lib/utils';
import { lineAmount } from '../../lib/txFilters';
import { calculateDocumentTax, calculateDocumentNet } from '../documentMath';
import { convertMinorUnits } from '../currencyMinorUnits';
import { percentOf } from '../percentBar';
import { insightWords } from '../../locales/areas/insight-words';

/**
 * Normalizes taxRate input into a canonical decimal fraction (e.g. 8.25% -> 0.0825).
 * Accepts percentage numbers (e.g. 5, 8.25, 10, 100) or decimal fractions (0.05, 0.0825, 1.0).
 */
export function normalizeTaxRate(rate: unknown): number {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return 0;
  if (rate > 1) {
    return rate / 100;
  }
  return rate;
}

export const SALES_TAX_LIABILITY_ALGO: AlgorithmDefinition = {
  id: 'sales-tax-liability',
  get name() { return insightWords.t('salesTaxLiability.salesTaxLiability'); },
  domain: 'treasury',
  tags: ['Tax', 'Compliance', 'Reporting'],
  get description() { return insightWords.t('salesTaxLiability.calculatesTaxableSalesTaxCollected'); },
  requires: ['invoices'], 
  inputs: [
    {
      kind: 'select',
      key: 'accountingBasis',
      get label() { return insightWords.t('salesTaxLiability.accountingBasis'); },
      options: [
        { value: 'cash', get label() { return insightWords.t('salesTaxLiability.cashBasisTaxCollectedPayment'); } },
        { value: 'accrual', get label() { return insightWords.t('salesTaxLiability.accrualBasisTaxInvoiced'); } }
      ],
      defaultValue: 'cash'
    },
    {
      kind: 'dateRange',
      key: 'period',
      get label() { return insightWords.t('glDetail.reportingPeriod'); },
      defaultValue: { start: '', end: '' }
    },
    {
      kind: 'select',
      key: 'sourcingRule',
      get label() { return insightWords.t('salesTaxLiability.sourcingRule'); },
      options: [
        { value: 'destination', get label() { return insightWords.t('salesTaxLiability.destinationBasedBuyerShipState'); } },
        { value: 'origin', get label() { return insightWords.t('salesTaxLiability.originBasedSellerState'); } }
      ],
      defaultValue: 'destination'
    },
    {
      kind: 'select',
      key: 'jurisdiction',
      get label() { return insightWords.t('salesTaxLiability.taxJurisdictionOptional'); },
      options: [
        { value: '', get label() { return insightWords.t('salesTaxLiability.allJurisdictions'); } },
        { value: 'NY', label: 'New York (NY)' },
        { value: 'CA', label: 'California (CA)' },
        { value: 'TX', label: 'Texas (TX)' },
        { value: 'FL', label: 'Florida (FL)' }
      ],
      defaultValue: ''
    }
  ],
  compute: (ctx, inputs: { "accountingBasis": string; "period": { start: string; end: string }; "sourcingRule": string; "jurisdiction": string; [key: string]: unknown }): AlgoResult => {
    const invoices = ctx.entities?.invoices || [];
    const customers = ctx.entities?.customers || [];
    
    const basis = inputs['accountingBasis'] || 'cash';
    const sourcingRule = inputs['sourcingRule'] || 'destination';
    const period = inputs['period'];
    const selectedJurisdiction = inputs['jurisdiction'];
    const baseCurrency = ctx.reportingCurrency;

    let startDate: Date | null = null;
    let endDate: Date | null = null;
    
    if (period && period.start && period.end) {
      startDate = parseLocalDate(period.start);
      endDate = parseLocalDate(period.end);
      endDate.setHours(23, 59, 59, 999);
    }

    let relevantInvoices = invoices.filter((i) => {
      if (i.deletedAt || i.status === 'void' || i.status === 'draft' || i.status === 'rejected' || i.status === 'cancelled') {
        return false;
      }
      if (basis === 'cash') {
        return i.status === 'paid' || i.status === 'partially_paid';
      }
      // accrual
      return true;
    });

    if (startDate && endDate) {
      relevantInvoices = relevantInvoices.filter((i) => {
        const dateStr = basis === 'cash' ? (i.paidAt || i.paymentDate || i.paidDate || i.date) : (i.date || i.dueDate);
        if (!dateStr) return false;
        const d = parseLocalDate(dateStr);
        return d >= startDate! && d <= endDate!;
      });
    }

    const chartData: { jurisdiction: string; tax: number }[] = [];
    const rows: (AlgoResultRow & { taxDue: string })[] = [];
    const sourceTransactionIds = new Set<string>();

    let totalSales = 0;
    let totalTaxableSales = 0;
    let totalTaxCollected = 0;

    const jurisdictionTotals: Record<string, { sales: number, taxable: number, tax: number }> = {};

    relevantInvoices.forEach((inv) => {
      const customer = customers.find((c) => c.id === inv.customerId);
      const jurisdiction = sourcingRule === 'origin'
        ? (inv.originState || (ctx as typeof ctx & { workspace?: { state?: string } }).workspace?.state || insightWords.t('salesTaxLiability.originState'))
        : (inv.shippingAddress?.state || 
           inv.taxJurisdiction || 
           customer?.shippingAddress?.state || 
           customer?.state || 
           inv.billingAddress?.state || 
           customer?.billingAddress?.state || 
           (inv.taxRate && inv.taxRate > 0 ? insightWords.t('salesTaxLiability.taxableRegionUnknown') : 'Exempt / Non-Taxable'));

      if (selectedJurisdiction && jurisdiction !== selectedJurisdiction && jurisdiction !== 'Unknown') {
        return;
      }

      const rawAmount = typeof inv.amountCents === 'number' 
        ? inv.amountCents 
        : undefined;
      const totalInvCents = rawAmount !== undefined
        ? convertMinorUnits(rawAmount, inv.exchangeRate && inv.exchangeRate > 0 ? inv.exchangeRate : 1, inv.currency, baseCurrency)
        : lineAmount(inv as unknown as import("../../types").TransactionLine, undefined, baseCurrency);
        
      let salesCents = totalInvCents;
      if (basis === 'cash') {
        const paidCents = typeof inv.amountPaidCents === 'number' 
          ? convertMinorUnits(inv.amountPaidCents, inv.exchangeRate && inv.exchangeRate > 0 ? inv.exchangeRate : 1, inv.currency, baseCurrency)
          : (inv.status === 'paid' ? totalInvCents : 0);
        salesCents = paidCents;
      }

      if (salesCents <= 0) return;

      if (inv.id) sourceTransactionIds.add(inv.id);
      if (inv.transactionId) sourceTransactionIds.add(inv.transactionId);
      if (Array.isArray(inv.paymentTransactionIds)) {
        inv.paymentTransactionIds.forEach((ptId: string) => sourceTransactionIds.add(ptId));
      }

      let taxCents: number;
      let taxableSalesCents: number;

      if (basis === 'cash' && totalInvCents > 0 && typeof inv.taxAmountCents === 'number' && inv.taxAmountCents > 0) {
        taxCents = Math.round((salesCents / totalInvCents) * convertMinorUnits(inv.taxAmountCents, inv.exchangeRate && inv.exchangeRate > 0 ? inv.exchangeRate : 1, inv.currency, baseCurrency));
        taxableSalesCents = inv.taxInclusive ? (salesCents - taxCents) : salesCents;
      } else {
        const invRate = inv.exchangeRate && inv.exchangeRate > 0 ? inv.exchangeRate : 1;
        const docInput = {
          amountCents: salesCents,
          // Preserve undefined explicit-tax fields so calculateDocumentTax can use taxRate.
          // A converted zero is still an explicit zero and must remain authoritative.
          taxAmountCents: typeof inv.taxAmountCents === 'number' ? convertMinorUnits(inv.taxAmountCents, invRate, inv.currency, baseCurrency) : undefined,
          salesTaxCents: typeof inv.salesTaxCents === 'number' ? convertMinorUnits(inv.salesTaxCents, invRate, inv.currency, baseCurrency) : undefined,
          taxRate: inv.taxRate,
          taxInclusive: inv.taxInclusive,
          discountCents: typeof inv.discountCents === 'number' ? convertMinorUnits(inv.discountCents, invRate, inv.currency, baseCurrency) : undefined
        };
        taxCents = calculateDocumentTax(docInput);
        taxableSalesCents = calculateDocumentNet(docInput);
      }

      totalSales += salesCents;
      totalTaxableSales += taxableSalesCents;
      totalTaxCollected += taxCents;

      if (!jurisdictionTotals[jurisdiction]) {
        jurisdictionTotals[jurisdiction] = { sales: 0, taxable: 0, tax: 0 };
      }
      jurisdictionTotals[jurisdiction].sales += salesCents;
      jurisdictionTotals[jurisdiction].taxable += taxableSalesCents;
      jurisdictionTotals[jurisdiction].tax += taxCents;
    });

    Object.entries(jurisdictionTotals).forEach(([jur, totals]) => {
      if (totals.sales === 0) return;
      chartData.push({ jurisdiction: jur, tax: currencyChartValue(totals.tax, baseCurrency) });
      rows.push({
        id: jur,
        jurisdiction: jur,
        grossSales: formatCurrency(totals.sales, baseCurrency),
        taxableSales: formatCurrency(totals.taxable, baseCurrency),
        taxCollected: formatCurrency(totals.tax, baseCurrency),
        taxDue: formatCurrency(totals.tax, baseCurrency)
      });
    });

    return {
      metrics: [
        { label: insightWords.t('salesTaxLiability.grossSales', { basis: basis.toUpperCase() }), value: formatCurrency(totalSales, baseCurrency), color: 'text-[var(--text)]' },
        { label: insightWords.t('salesTaxLiability.taxableSales'), value: formatCurrency(totalTaxableSales, baseCurrency), color: 'text-indigo-400' },
        { label: insightWords.t('salesTaxLiability.taxCollectedDue'), value: formatCurrency(totalTaxCollected, baseCurrency), color: 'text-rose-400' }
      ],
      charts: [
        {
          config: {
            xKey: 'jurisdiction',
            yKeys: [
              { key: 'tax', name: insightWords.t('salesTaxLiability.taxDue'), color: '#f43f5e', type: 'bar' }
            ]
          },
          data: chartData
        }
      ],
      insights: [
        insightWords.t('salesTaxLiability.generatedSalesTaxLiabilityReport', { basis: basis.toUpperCase(), count: rows.length }),
        insightWords.t('salesTaxLiability.effectiveBlendedSalesTaxRate', { percentOf: totalTaxableSales > 0 ? (percentOf(totalTaxCollected, totalTaxableSales)).toFixed(2) : 0 })
      ],
      rows,
      sourceTransactionIds: Array.from(sourceTransactionIds)
    };
  }
};
