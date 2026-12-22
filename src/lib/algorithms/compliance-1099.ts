import type { AlgoResultRow } from './types';
import { AlgorithmDefinition, AlgoResult } from './types';
import { formatCurrency } from '../../lib/utils';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { threshold1099CentsFor } from '../../lib/tax/us1099Thresholds';

/** Whether the text holds the supplier's whole name, on word boundaries ("Acme Ltd." matches "Acme Ltd"). */
export function namesSupplier(text: string | undefined, name: string): boolean {
  let wanted = name.trim().toLowerCase();
  while (wanted.endsWith('.')) wanted = wanted.slice(0, -1);
  if (!wanted || !text) return false;
  const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(text.toLowerCase());
}

export const COMPLIANCE_1099_ALGO: AlgorithmDefinition = {
  id: '1099-totals',
  name: '1099-NEC Contractor Totals',
  domain: 'planning', // This maps to "Tax time"
  tags: ['Compliance', 'Tax', 'Reporting'],
  description: 'Calculates total payments to 1099-eligible vendors within a calendar year, filtering by IRS reporting thresholds.',
  requires: ['transactions', 'bills'],
  inputs: [
    {
      kind: 'select',
      key: 'year',
      label: 'Tax Year',
      options: [
        { value: '2027', label: '2027' },
        { value: '2026', label: '2026' },
        { value: '2025', label: '2025' },
        { value: '2024', label: '2024' }
      ],
      defaultValue: '2026'
    },
    {
      kind: 'number',
      key: 'threshold',
      label: 'Reporting Threshold ($)',
      min: 0,
      max: 5000,
      step: 100,
      defaultValue: 2000
    }
  ],
  compute: (ctx, inputs: { "year": string; "threshold": number; [key: string]: unknown }): AlgoResult => {
    const { transactions, accounting } = ctx;
    const vendors = ctx.entities?.vendors || [];
    const bills = ctx.entities?.bills || [];
    
    const year = inputs['year'] || '2026';
    const yearNum = Number(year);
    const baseCurrency = ctx.reportingCurrency || 'USD';
    // The threshold comes from the product's own dated 1099 table for the year, never a hard-coded
    // $600. A year the IRS has not yet published (after 2026) falls back to the figure entered.
    let thresholdCents: number;
    let thresholdNote: string;
    try {
      thresholdCents = threshold1099CentsFor('1099-NEC', yearNum);
      thresholdNote = `the IRS ${year} threshold`;
    } catch {
      thresholdCents = (inputs['threshold'] ?? 600) * 100;
      thresholdNote = `the threshold you entered (no IRS ${year} threshold is published yet)`;
    }

    // Filter to 1099 vendors
    const eligibleVendors = vendors.filter((v) => v.is1099);

    if (eligibleVendors.length === 0) {
      return {
        metrics: [],
        charts: [],
        insights: ["No vendors are marked as 'is1099' in this workspace."],
        rows: []
      };
    }

    const rows: AlgoResultRow[] = [];
    const sourceTransactionIds = new Set<string>();
    let totalEligiblePayments = 0;
    let qualifyingVendorCount = 0;

    // one payment, one supplier: the recorded one, else the longest whole name the text holds
    // ("Acme Supplies" is not also "Acme"), among every supplier, on the 1099 list or not
    const longestFirst = [...vendors].sort((a, b) => String(b.name || '').trim().length - String(a.name || '').trim().length || Number(Boolean(b.is1099)) - Number(Boolean(a.is1099)));
    // worked out once per payment, not once per payment for every supplier: this runs while the screen draws
    const supplierOf = new Map<object, string | undefined>();
    const paidTo = (tx: { vendorId?: string; payee?: string; description?: string }): string | undefined => {
      if (tx.vendorId) return tx.vendorId;
      // the payee says who was paid; the description is read only when the payee names no supplier
      const named = (text?: string) => longestFirst.find(v => namesSupplier(text, v.name || ''))?.id;
      if (!supplierOf.has(tx)) supplierOf.set(tx, named(tx.payee) ?? named(tx.description));
      return supplierOf.get(tx);
    };

    eligibleVendors.forEach((vendor) => {
      let paidCents = 0;

      // 1. Find all paid bills for this vendor paid in the target year (cash basis)
      bills.forEach((bill) => {
        if (bill.vendorId === vendor.id && (bill.status === 'paid' || bill.status === 'partially_paid')) {
          // Check actual payment date (cash basis)
          const paymentDateStr = bill.paidAt || bill.paymentDate || bill.paidDate || bill.date || '';
          if (paymentDateStr.startsWith(year)) {
            // what was actually paid (a part-paid bill counts its payments, not its total)
            paidCents += convertMinorUnits(bill.amountPaidCents ?? (bill.status === 'paid' ? bill.amountCents : 0) ?? 0, bill.exchangeRate && bill.exchangeRate > 0 ? bill.exchangeRate : 1, bill.currency, baseCurrency);
          }
        }
      });
      
      // 2. Also find direct cash expense transactions paid to vendor (not mapped to a bill)
      transactions.forEach(tx => {
        if (!isPostable(tx) || !tx.date.startsWith(year)) return;
        
        const isVendorMatch = paidTo(tx) === vendor.id;

        if (isVendorMatch) {
          // Check if tx is cash-out to expense without a bill
          const isCashOut = tx.lines?.some(e => lineAmount(e, tx, ctx.reportingCurrency) < 0);
          const hasExpense = tx.lines?.some(e => accounting.isExpense(e.accountId) || accounting.isCOGS(e.accountId));

          if (isCashOut && hasExpense) {
            // Avoid double counting if transaction was generated from a bill
            const isBillTx = (tx as typeof tx & { billId?: string }).billId || (tx as typeof tx & { source?: string }).source === 'bill';
            if (!isBillTx) {
              const expCents = tx.lines
                .filter(l => (l.amountCents || 0) > 0)
                .reduce((s, l) => s + lineAmount(l, tx, ctx.reportingCurrency), 0);
              paidCents += expCents;
              sourceTransactionIds.add(tx.id);
            }
          }
        }
      });

      if (paidCents >= thresholdCents) {
        qualifyingVendorCount++;
        totalEligiblePayments += paidCents;
        rows.push({
          id: vendor.id,
          vendor: vendor.name,
          email: vendor.email || '-',
          amount: formatCurrency(paidCents, baseCurrency)
        });
      }
    });

    return {
      metrics: [
        { label: 'Qualifying Vendors', value: qualifyingVendorCount, color: 'text-indigo-400' },
        { label: 'Total 1099-NEC Payments', value: formatCurrency(totalEligiblePayments, baseCurrency), color: 'text-emerald-400' }
      ],
      charts: [],
      insights: [
        `Found ${qualifyingVendorCount} vendors exceeding the ${formatCurrency(thresholdCents, baseCurrency)} threshold (${thresholdNote}) for tax year ${year}.`,
        'Ensure you have valid W-9s on file for these vendors prior to filing 1099-NEC forms.'
      ],
      rows,
      sourceTransactionIds: Array.from(sourceTransactionIds)
    };
  }
};
