/**
 * Cash basis (N-08): the entries the profit and loss reads when income counts when invoices are paid
 * and costs when bills are paid. As in the usual accounting software, only what goes through
 * receivables and payables changes:
 *
 * - An invoice's or bill's posting (its accrual) is left out; each payment applied to it brings in
 *   the posting's lines (other than the receivable or payable) in proportion to what was paid, on the
 *   payment's date. A partly paid invoice counts in part; an unpaid one not at all. Cash already in
 *   the posting itself (a document marked paid) counts on the document's date.
 * - Other entries on receivables or payables without cash (credit notes, write-offs, bad debts) are
 *   left out, and counted, so the report can say so. Payments not yet applied to an invoice or bill
 *   are not income or costs.
 * - Everything else (bank entries, cash sales, journals, depreciation) counts as entered.
 *
 * An entry that reverses a document's posting goes out with that posting, whatever account the posting used: of an unpaid
 * invoice nothing counted, so its void takes nothing back. The cash that was in the posting itself came in on the document's
 * date and goes back on the reversal's, each in its own period.
 *
 * Receivables and payables are the trade accounts (accounts receivable and payable), not tax, wages
 * or loans that happen to be called "payable". An invoice's share paid is the payment over its
 * receivable (the posting's debits there); a bill's, over its payable (the credits there).
 *
 * Each proportion is in whole cents: the lines are rounded one by one and the rounding goes on the
 * largest line, so they add up to the paid share of the document's lines.
 */
import type { ChartAccount, Transaction } from '../../types';
import { resolveAccountRole } from '../../lib/accountUtils';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { reversedTransactionIds } from '../../lib/postingCheck';
import { computeBalanceSheet, isCashFlowCashAccount } from './computeReports';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';

export interface CashBasisPayment {
  id: string;
  status?: string;
  paymentDate?: string;
  date?: string;
  /** RP-05: the effective date of a void; a payment is settled as of the report end only while its void (if any) is after it */
  voidDate?: string;
  /**
   * RP-07: advance applications made from this payment, as the allocation ledger records them
   * ({ documentId, documentType, date }): the application is dated, and the cash-basis share of the
   * document's posting belongs to the application date, not to the original payment date.
   */
  applications?: Array<{ documentId: string; documentType: 'invoice' | 'bill'; date: string }>;
  /** Books' major units per payment-currency major unit; matches p.currency and the document's booked rate. */
  exchangeRate?: number;
  /** BM-04: the payment's own currency (¥ has no decimals, KWD three); missing legacy data is the books' currency */
  currency?: string;
  allocations?: Array<{ documentId: string; documentType: 'invoice' | 'bill'; amountCents: number }>;
}

export interface CashBasisEntries {
  entries: Transaction[];
  /** entries on receivables or payables without cash, left out (credit notes, write-offs…) */
  leftOut: number;
}

const ACCRUAL = { 'invoice-accrual': 'invoiceId', 'bill-accrual': 'billId' } as const;
/** accounts the books call receivable or payable that are not trade accounts */
const NOT_TRADE = /tax|vat|gst|withholding|wage|salar|payroll|pension|social|interest|loan|note|dividend|employee|מס|מע"?מ|שכר|הלוואה/i;

/** These lines × share, in whole cents, adding up to the share of their sum (the rounding on the largest). */
export function shareOfLines<L extends { amountCents: number }>(lines: L[], share: number): L[] {
  if (lines.length === 0) return [];
  const out = lines.map(l => ({ ...l, amountCents: Math.round(l.amountCents * share) }));
  const target = Math.round(lines.reduce((s, l) => s + l.amountCents, 0) * share);
  const diff = target - out.reduce((s, l) => s + l.amountCents, 0);
  if (diff !== 0) {
    const largest = out.reduce((best, l, i) => (Math.abs(l.amountCents) > Math.abs(out[best].amountCents) ? i : best), 0);
    out[largest] = { ...out[largest], amountCents: out[largest].amountCents + diff };
  }
  return out;
}

/** `baseCurrency`: the books' own — the entries are converted into it, so there is no dollar default. */
export function cashBasisEntries(accounts: ChartAccount[], transactions: Transaction[], payments: CashBasisPayment[], baseCurrency: string, asOf?: string): CashBasisEntries {
  const byId = new Map(accounts.map(a => [a.id, a]));
  const role = (id: string) => { const a = byId.get(id); return a ? resolveAccountRole(a) : 'unknown'; };
  const notTrade = (id: string) => NOT_TRADE.test(String(byId.get(id)?.name || ''));
  const onArAp = (line: { accountId: string }) => (role(line.accountId) === 'ar' || role(line.accountId) === 'ap') && !notTrade(line.accountId);
  /** what the document leaves owed on receivables (payables), all its labels together: one that only had a discount is below zero */
  const owedOn = (lines: Array<{ accountId: string; amountCents: number }>, kind: 'invoice' | 'bill') =>
    Math.max(0, lines.filter(onArAp).reduce((s, l) => s + (kind === 'invoice' ? l.amountCents : -l.amountCents), 0));
  const isCash = (line: { accountId: string }) => { const a = byId.get(line.accountId); return Boolean(a && isCashFlowCashAccount(a)); };
  const reversed = reversedTransactionIds(transactions);

  const entries: Transaction[] = [];
  let leftOut = 0;
  const documentKind = (tx: Transaction | undefined): 'invoice' | 'bill' | null => {
    const meta = (tx?.metadata || {}) as Record<string, unknown>;
    const key = ACCRUAL[String(meta.type) as keyof typeof ACCRUAL];
    return key && meta[key] ? (key === 'invoiceId' ? 'invoice' : 'bill') : null;
  };
  const postings = new Map(transactions.filter(tx => documentKind(tx)).map(tx => [tx.id, tx]));
  /**
   * Cash in the posting itself (a document marked paid) counts on the posting's own date: its cash lines stay (the balance
   * sheet's bank balance), with the paid share of the rest. `sign` -1 reads an entry that takes such a posting back.
   */
  const cashInPosting = (tx: Transaction, kind: 'invoice' | 'bill', sign: 1 | -1) => {
    // the lines are now in the books' cents at rate 1, so the accrual's own baseAmountCents is dropped:
    // `lineAmount` prefers it, and a share of these lines would then be read at the whole document's value
    const lines = (tx.lines || []).map(l => ({ ...l, amountCents: sign * lineAmount(l, tx, baseCurrency), baseAmountCents: undefined, exchangeRate: 1 }));
    const cash = lines.filter(isCash).reduce((s, l) => s + (kind === 'invoice' ? Math.max(0, l.amountCents) : Math.max(0, -l.amountCents)), 0);
    if (cash <= 0) return;
    const counted = [...lines.filter(isCash), ...shareOfLines(lines.filter(l => !onArAp(l) && !isCash(l)), cash / (cash + owedOn(lines, kind)))];
    entries.push({ ...tx, id: `${tx.id}:cash`, exchangeRate: 1, lines: counted.map(l => ({ ...l, amountCents: sign * l.amountCents })) } as Transaction);
  };
  // each document's posting in force, to bring in as it is paid
  const accruals = new Map<string, Transaction>();
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    const meta = (tx.metadata || {}) as Record<string, unknown>;
    const key = ACCRUAL[String(meta.type) as keyof typeof ACCRUAL];
    if (key && meta[key]) {
      const kind = key === 'invoiceId' ? 'invoice' : 'bill';
      if (!reversed.has(tx.id)) accruals.set(`${kind}:${String(meta[key])}`, tx);
      cashInPosting(tx, kind, 1);
      continue;
    }
    const undone = postings.get(String(meta.reversesTxId || meta.reversedTransactionId || ''));
    if (undone) {
      cashInPosting(tx, documentKind(undone)!, -1);
      continue;
    }
    // RP-08: an accrual-only deferral schedule (revenue spread, prepaid recognition) is not a cash
    // movement. The cash-basis engine's rule is that a document counts when it is paid; the
    // schedule's installments move no cash and must not silently override it, so they are excluded
    // from the cash-basis entries (the payment-dated share above is the recognition).
    if (meta.spreadOfInvoiceId || meta.spreadOfBillId) continue;
    const lines = tx.lines || [];
    if (lines.some(onArAp) && !lines.some(isCash) && meta.type !== 'payment-application') {
      // on receivables or payables without cash: not income or a cost until paid, which is not tracked
      // here (a reversed entry and its reversal cancel out, and are not counted as left out)
      const reversal = Boolean(meta.isReversal || meta.reversesTxId) || reversed.has(tx.id);
      if (!reversal && lines.some(l => !onArAp(l) && ['revenue', 'expense', 'cogs'].includes(role(l.accountId)))) leftOut += 1;
      continue;
    }
    entries.push(tx);
  }

  // RP-05: a payment settled a document as of the report end only while no void of it was
  // effective by then. The route passes the report end: a void dated after it (a later
  // reversal) must not rewrite the earlier cash-basis period, while a payment voided within
  // the period is not settled there. Without asOf the current status alone decides.
  const cutoff = asOf ? String(asOf).slice(0, 10) : undefined;
  const settledBy = (p: CashBasisPayment) => {
    if (p.status !== 'void') return true;
    if (!cutoff) return false;
    const voided = String(p.voidDate || '').slice(0, 10);
    return voided && voided > cutoff;
  };

  // RP-05: a payment voided on or before the cutoff is a dated settlement event in the opposite
  // direction (the settlement is unwound from its void date on). Its share of the document's
  // posting is brought in negated on the void date; the reversing journal the void service also
  // writes stays out (it is a reversal), so the period of the void carries exactly the unwind.
  const voidedBy = (p: CashBasisPayment) => {
    if (p.status !== 'void') return false;
    if (!cutoff) return false;
    const voided = String(p.voidDate || '').slice(0, 10);
    return Boolean(voided) && voided <= cutoff;
  };

  // each payment applied to a document brings in its share of that document's posting
  for (const p of payments) {
    if (!settledBy(p) && !voidedBy(p)) continue;
    // RP-05: a payment voided by the cutoff is a dated settlement in the opposite direction: its
    // share is brought in negated, dated with the void (so it lands in the void's period), and the
    // payment-posting journal the void service wrote stays out as a reversal. The original positive
    // settlement is ALSO emitted, dated with the payment, so the original period carries its share
    // and the void period carries the unwind — the two are additive and sum to zero over both.
    const voided = voidedBy(p);
    const rate = typeof p.exchangeRate === 'number' && p.exchangeRate > 0 ? p.exchangeRate : 1;
    // RP-07: each advance application is its own dated event. applyUnappliedPayment appends every
    // installment to payment.allocations in the order it happened, so a document's last K allocations
    // are its K applications, matched oldest-first to the application rows by date — a $100 advance
    // applied as $50 in March and $50 in April is dated March and April, not March twice.
    const allocations = p.allocations || [];
    const applicationDateOf = new Map<number, string>();
    const docKey = (x: { documentType: string; documentId: string }) => `${x.documentType}:${x.documentId}`;
    const appsByDoc = new Map<string, string[]>();
    for (const x of p.applications || []) {
      const list = appsByDoc.get(docKey(x)) ?? [];
      list.push(String(x.date).slice(0, 10));
      appsByDoc.set(docKey(x), list);
    }
    for (const [key, dates] of appsByDoc) {
      const indexes = allocations.map((x, i) => (docKey(x) === key ? i : -1)).filter(i => i >= 0);
      const sorted = [...dates].sort((a, b) => a.localeCompare(b));
      const tail = indexes.slice(Math.max(0, indexes.length - sorted.length));
      const offset = sorted.length - tail.length;
      tail.forEach((allocationIndex, n) => applicationDateOf.set(allocationIndex, sorted[offset + n]));
    }
    for (const [allocationIndex, a] of allocations.entries()) {
      const accrual = accruals.get(`${a.documentType}:${a.documentId}`);
      if (!accrual || !(a.amountCents > 0)) continue;
      // RP-07: an advance applied to this document later is dated with the application, not with
      // the original payment. The February report then leaves the March invoice's revenue to March,
      // and the disjoint monthly figures add up to their union.
      const paidDate = String(p.paymentDate || p.date || '').slice(0, 10);
      const settledDate = applicationDateOf.get(allocationIndex) ?? paidDate;
      const lines = (accrual.lines || []).map(l => ({ ...l, amountCents: lineAmount(l, accrual, baseCurrency), baseAmountCents: undefined, exchangeRate: 1 }));
      const owed = owedOn(lines, a.documentType);
      if (owed === 0) continue;
      // BM-04 (#651): both sides of this share must be in the books' cents. The allocation is in the
      // payment's minor units, so it is converted with the rate AND the minor-unit shift; `owed` is the
      // accrual's own posting, which is already base cents. Without the shift a fully paid ¥100,000
      // invoice at 0.0067 recognised 670 of 67,000 (1% of its revenue).
      const paidBaseCents = convertMinorUnits(a.amountCents, rate, p.currency || baseCurrency, baseCurrency);
      const share = Math.min(1, paidBaseCents / owed);
      // the original settlement (positive), dated with the payment
      const settledLines = shareOfLines(lines.filter(l => !onArAp(l) && !isCash(l)), share);
      entries.push({
        ...accrual, id: `${accrual.id}:paid:${p.id}`, date: settledDate, exchangeRate: 1,
        description: `${accrual.description || ''} (paid ${settledDate})`, lines: settledLines,
      } as Transaction);
      // the void reversal (negated), dated with the void
      if (voided) {
        const voidDate = String(p.voidDate || '').slice(0, 10);
        if (voidDate) {
          // the exact negation of the settlement lines: re-allocating a negative share would round
          // half-cent ties the other way and leave a cent behind after the void
          const voidLines = settledLines.map(l => ({ ...l, amountCents: -l.amountCents }));
          entries.push({
            ...accrual, id: `${accrual.id}:voided:${p.id}`, date: voidDate, exchangeRate: 1,
            description: `${accrual.description || ''} (voided)`, lines: voidLines,
          } as Transaction);
        }
      }
    }
  }
  return { entries, leftOut };
}

/** The trade receivable and payable accounts (what cash basis leaves out of the balance sheet). */
export function tradeAccountIds(accounts: ChartAccount[]): Set<string> {
  return new Set(accounts.filter(a => ['ar', 'ap'].includes(resolveAccountRole(a)) && !NOT_TRADE.test(String(a.name || ''))).map(a => a.id));
}

/**
 * N-08: the balance sheet on cash basis, as of a day: the same entries as the cash-basis profit and
 * loss, without the trade receivables and payables (what customers owe and what is owed to vendors is
 * not on it), so its profit to date is the cash-basis profit. What is paid but not yet applied to an
 * invoice or bill has no income or cost to go to: it is said on a line of its own with the
 * liabilities (`notApplied`), so the sheet still balances. Books that don't balance on accrual basis
 * are shown as they are, without that line.
 */
export function cashBasisBalanceSheet(accounts: ChartAccount[], transactions: Transaction[], payments: CashBasisPayment[], endDate: string | undefined, baseCurrency: string) {
  const accrual = computeBalanceSheet(accounts, transactions, endDate, undefined, baseCurrency);
  const { entries, leftOut } = cashBasisEntries(accounts, transactions, payments, baseCurrency);
  const trade = tradeAccountIds(accounts);
  const kept = accounts.filter(a => !trade.has(a.id));
  const without = entries.map(t => ({ ...t, lines: (t.lines || []).filter(l => !trade.has(l.accountId)) }));
  const bs = computeBalanceSheet(kept, without, endDate, undefined, baseCurrency);
  const notApplied = accrual.isBalanced ? bs.totalAssets - bs.totalClaims : 0;
  return {
    ...bs, orphanedLines: [], basis: 'cash' as const, leftOut, notApplied,
    totalLiabilities: bs.totalLiabilities + notApplied, totalClaims: bs.totalClaims + notApplied,
    isBalanced: bs.isBalanced || (accrual.isBalanced && bs.totalAssets === bs.totalClaims + notApplied),
  };
}
