import type { AlgoResultRow } from './types';
import { AlgorithmDefinition, AlgoResult } from './types';
import { formatCurrency } from '../../lib/utils';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { isCashFlowCashAccount } from '../../areas/accounting/domain/accountClassification';
import { isManualJournal } from '../../lib/manualJournalMarker';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { threshold1099CentsFor } from '../../areas/tax/domain/tax/us1099Thresholds';
import { insightWords } from '../../locales/areas/insight-words';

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
  get name() { return insightWords.t('compliance1099.1099NecContractorTotals'); },
  domain: 'planning', // This maps to "Tax time"
  tags: ['Compliance', 'Tax', 'Reporting'],
  get description() { return insightWords.t('compliance1099.calculatesTotalPayments1099Eligible'); },
  requires: ['transactions', 'bills'],
  inputs: [
    {
      kind: 'select',
      key: 'year',
      get label() { return insightWords.t('compliance1099.taxYear'); },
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
      get label() { return insightWords.t('compliance1099.reportingThreshold'); },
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
    const baseCurrency = ctx.reportingCurrency;
    const accountsById = new Map((ctx.accounts || []).map(account => [account.id, account]));
    // The threshold comes from the product's own dated 1099 table for the year, never a hard-coded
    // $600. A year the IRS has not yet published (after 2026) falls back to the figure entered.
    let thresholdCents: number;
    let thresholdNote: string;
    try {
      thresholdCents = threshold1099CentsFor('1099-NEC', yearNum);
      thresholdNote = insightWords.t('compliance1099.irsThreshold', { year });
    } catch {
      thresholdCents = (inputs['threshold'] ?? 600) * 100;
      thresholdNote = insightWords.t('compliance1099.thresholdYouEnteredNoIrs', { year });
    }

    // Filter to 1099 vendors
    const eligibleVendors = vendors.filter((v) => v.is1099);

    if (eligibleVendors.length === 0) {
      return {
        metrics: [],
        charts: [],
        insights: [insightWords.t('compliance1099.noVendorsMarkedAsIs1099')],
        rows: []
      };
    }

    // Cash basis: money counts in the year it was paid, which the payment records know. A voided or draft
    // payment paid nothing. What a bill says was paid beyond what records settled it (payments, applied advances,
    // credits) is counted by the bill's own date, and said so.
    const paidOut = (ctx.entities?.payments || []).filter(p => p.status !== 'void' && p.status !== 'draft' && p.direction !== 'received');
    const allocatedTo = new Map<string, number>();
    const billVendor = new Map(bills.map(b => [b.id, b.vendorId]));
    const paymentsOf = new Map<string, typeof paidOut>();
    for (const payment of paidOut) {
      const toBills = (payment.allocations || []).filter(a => a.documentType === 'bill');
      for (const a of toBills) allocatedTo.set(a.documentId, (allocatedTo.get(a.documentId) || 0) + (a.amountCents || 0));
      const named = (payment as { vendorId?: string | null }).vendorId || payment.contactId;
      // a payment saved without a vendor: each bill's share goes to that bill's own vendor
      const shares: Array<[string | undefined, number]> = named ? [[named, payment.amountCents || 0]] : toBills.map(a => [billVendor.get(a.documentId), a.amountCents || 0]);
      for (const [vendorId, amountCents] of shares) {
        if (vendorId) paymentsOf.set(vendorId, [...(paymentsOf.get(vendorId) || []), { ...payment, amountCents }]);
      }
    }
    let undatedBills = 0;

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

      // 1. What the payment records say was paid to this vendor in the year, at the payment day's rate
      for (const payment of paymentsOf.get(vendor.id) || []) {
        if (!String(payment.date || '').startsWith(year)) continue;
        const rate = (payment as { paymentExchangeRate?: number }).paymentExchangeRate || payment.exchangeRate;
        paidCents += convertMinorUnits(payment.amountCents || 0, rate && rate > 0 ? rate : 1, payment.currency, baseCurrency);
      }

      // Bills marked paid beyond what any record settled (entered as already paid, or older than the records)
      bills.forEach((bill) => {
        if (bill.vendorId !== vendor.id || (bill.status !== 'paid' && bill.status !== 'partially_paid')) return;
        const recordedDate = bill.paidAt || bill.paymentDate || bill.paidDate;
        if (!(recordedDate || bill.date || '').startsWith(year)) return;
        const paid = bill.amountPaidCents ?? (bill.status === 'paid' ? bill.amountCents : 0) ?? 0;
        // older rows: the field can cover fewer payments than the records on file, so the larger of the two
        const unrecorded = paid - Math.max(bill.settledByRecordsCents || 0, allocatedTo.get(bill.id) || 0);
        if (unrecorded <= 0) return;
        if (!recordedDate) undatedBills++;
        paidCents += convertMinorUnits(unrecorded, bill.exchangeRate && bill.exchangeRate > 0 ? bill.exchangeRate : 1, bill.currency, baseCurrency);
      });

      // 2. Also find direct cash expense transactions paid to vendor (not mapped to a bill)
      transactions.forEach(tx => {
        if (!isPostable(tx) || !tx.date.startsWith(year)) return;

        const meta = (tx as { metadata?: { billId?: string; paymentId?: string; vendorCreditId?: string; invoiceId?: string; creditNoteId?: string; isReversal?: boolean; reversesTxId?: string } }).metadata;
        const isJournal = tx.type === 'journal' || tx.type === 'reversal' || isManualJournal(tx)
          || Boolean((tx as { reversalEventId?: string }).reversalEventId) || Boolean(meta?.isReversal || meta?.reversesTxId);
        if (isJournal) {
          // F-7 (#2086): a journal expense counts for the vendor named on its expense line, never by a guess from
          // the payee or the description. A journal line with no vendor counts for no one, and a document's own
          // entry is already counted above.
          const documentEntry = meta?.billId || meta?.paymentId || meta?.vendorCreditId || meta?.invoiceId || meta?.creditNoteId
            || (tx as typeof tx & { billId?: string }).billId || (tx as typeof tx & { source?: string }).source === 'bill';
          if (documentEntry) return;
          // money must have moved through a real cash or bank account, not just a credit to a loan or other
          // non-payable account (the same cash account rule as the cash flow statement)
          const hasCashLine = tx.lines?.some(l => {
            const account = accountsById.get(l.accountId);
            return Boolean(account && isCashFlowCashAccount(account));
          });
          if (!hasCashLine) return;
          const named = tx.lines || [];
          // signed: a reversal's negative expense line takes back the payment it reverses, so a payment and its
          // reversal in the same year net to zero
          const expCents = named
            .filter(l => l.vendorId === vendor.id && (accounting.isExpense(l.accountId) || accounting.isCOGS(l.accountId)))
            .reduce((s, l) => s + lineAmount(l, tx, ctx.reportingCurrency), 0);
          if (expCents !== 0) {
            paidCents += expCents;
            sourceTransactionIds.add(tx.id);
          }
          return;
        }

        const isVendorMatch = paidTo(tx) === vendor.id;

        if (isVendorMatch) {
          // Check if tx is cash-out to expense without a bill
          // money left the business: a credit to payables only records a debt
          const isCashOut = tx.lines?.some(e => lineAmount(e, tx, ctx.reportingCurrency) < 0 && !accounting.isAP?.(e.accountId));
          const hasExpense = tx.lines?.some(e => accounting.isExpense(e.accountId) || accounting.isCOGS(e.accountId));

          if (isCashOut && hasExpense) {
            // Avoid double counting: a bill's own entry, and a payment's (with its exchange difference), are counted above
            // a vendor credit's entry moves no money at all
            const isBillTx = meta?.billId || meta?.paymentId || meta?.vendorCreditId || (tx as typeof tx & { billId?: string }).billId || (tx as typeof tx & { source?: string }).source === 'bill';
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
        { label: insightWords.t('compliance1099.qualifyingVendors'), value: qualifyingVendorCount, color: 'text-indigo-400' },
        { label: insightWords.t('compliance1099.total1099NecPayments'), value: formatCurrency(totalEligiblePayments, baseCurrency), color: 'text-emerald-400' }
      ],
      charts: [],
      insights: [
        insightWords.t('compliance1099.foundVendorsExceedingThresholdTax', { qualifyingVendorCount, amount: formatCurrency(thresholdCents, baseCurrency), thresholdNote, year }),
        insightWords.t('compliance1099.ensureYouHaveValidW'),
        ...(undatedBills ? [insightWords.t('compliance1099.paidBillSHaveNo', { undatedBills })] : []),
      ],
      rows,
      sourceTransactionIds: Array.from(sourceTransactionIds)
    };
  }
};
