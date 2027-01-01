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
 * What settles a document: a payment applied to it, what was marked paid on the document itself (its `invoice-payment` or
 * `bill-payment` entry), and a deposit used on it (`invoice-deposit`). Each brings in its share from its own day, and takes it
 * back on the day it is undone or the document's posting is reversed, so every month can be read alone and they add up.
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
/** what a document's own entries settled of it: money marked paid on the document, and a deposit used on it */
const SETTLES_ITSELF = { 'invoice-payment': 'invoiceId', 'bill-payment': 'billId', 'invoice-deposit': 'invoiceId' } as const;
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
  const metaOf = (tx: Transaction | undefined) => (tx?.metadata || {}) as Record<string, unknown>;
  const dayOf = (value: unknown) => String(value || '').slice(0, 10);
  const documentOf = (tx: Transaction | undefined, types: Readonly<Record<string, 'invoiceId' | 'billId'>>): { kind: 'invoice' | 'bill'; key: string } | null => {
    const key = Object.hasOwn(types, String(metaOf(tx).type)) ? types[String(metaOf(tx).type)] : undefined;
    const id = key && metaOf(tx)[key];
    return key && id ? { kind: key === 'invoiceId' ? 'invoice' : 'bill', key: `${key === 'invoiceId' ? 'invoice' : 'bill'}:${String(id)}` } : null;
  };
  const byTxId = new Map(transactions.map(tx => [tx.id, tx]));
  const undoneBy = (tx: Transaction) => byTxId.get(String(metaOf(tx).reversesTxId || metaOf(tx).reversedTransactionId || ''));
  // the day each entry was taken back, as far as these transactions go
  const takenBack = new Map<string, string>();
  for (const tx of transactions) { const original = isPostable(tx) ? undoneBy(tx) : undefined; if (original) takenBack.set(original.id, dayOf(tx.date)); }
  /** the lines in the books' cents at rate 1: the entry's own baseAmountCents is dropped, or a share of a line would be read at the whole line's value */
  const inBooks = (tx: Transaction, sign: 1 | -1 = 1) => (tx.lines || []).map(l => ({ ...l, amountCents: sign * lineAmount(l, tx, baseCurrency), baseAmountCents: undefined, exchangeRate: 1 }));
  /**
   * Cash in the posting itself counts on the posting's own date: its cash lines stay (the balance sheet's bank balance), with
   * the paid share of the rest. `sign` -1 reads an entry that takes such a posting back.
   */
  const cashInPosting = (tx: Transaction, kind: 'invoice' | 'bill', sign: 1 | -1) => {
    const lines = inBooks(tx, sign);
    const cash = lines.filter(isCash).reduce((s, l) => s + (kind === 'invoice' ? Math.max(0, l.amountCents) : Math.max(0, -l.amountCents)), 0);
    if (cash <= 0) return;
    const counted = [...lines.filter(isCash), ...shareOfLines(lines.filter(l => !onArAp(l) && !isCash(l)), cash / (cash + owedOn(lines, kind)))];
    entries.push({ ...tx, id: `${tx.id}:cash`, exchangeRate: 1, lines: counted.map(l => ({ ...l, amountCents: sign * l.amountCents })) } as Transaction);
  };

  /** each document's postings: a corrected document has several, one after the other */
  const accruals = new Map<string, Array<{ tx: Transaction; until?: string }>>();
  interface Settlement { document: string; kind: 'invoice' | 'bill'; date: string; until?: string; baseCents: number }
  const settlements: Settlement[] = [];
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    const meta = metaOf(tx), original = undoneBy(tx);
    const posting = documentOf(tx, ACCRUAL);
    if (posting) {
      const until = takenBack.get(tx.id);
      // marked as reversed while the reversal is not among these entries: taken as reversed, as before
      if (until !== undefined || !reversed.has(tx.id)) accruals.set(posting.key, [...(accruals.get(posting.key) || []), { tx, ...(until !== undefined ? { until } : {}) }]);
      cashInPosting(tx, posting.kind, 1);
      continue;
    }
    const undone = documentOf(original, ACCRUAL);
    if (undone) { cashInPosting(tx, undone.kind, -1); continue; }
    const settles = documentOf(tx, SETTLES_ITSELF);
    if (settles) {
      const baseCents = inBooks(tx).filter(onArAp).reduce((s, l) => s + (settles.kind === 'invoice' ? -l.amountCents : l.amountCents), 0);
      const until = takenBack.get(tx.id);
      if (baseCents > 0) settlements.push({ document: settles.key, kind: settles.kind, date: dayOf(tx.date), ...(until !== undefined ? { until } : {}), baseCents });
    }
    // a deposit used on an invoice moves no cash, but the money is no longer owed back to the customer
    if (settles || documentOf(original, SETTLES_ITSELF)) { entries.push(tx); continue; }
    // RP-08: an accrual-only deferral schedule (revenue spread, prepaid recognition) is not a cash
    // movement. The cash-basis engine's rule is that a document counts when it is paid; the
    // schedule's installments move no cash and must not silently override it, so they are excluded
    // from the cash-basis entries (the payment-dated share is the recognition).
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

  // RP-05: a void counts from its own day, and only when that day is within the report. A void dated after the report's end
  // must not rewrite an earlier period. Without a report end the current status alone decides.
  const cutoff = asOf ? dayOf(asOf) : undefined;
  for (const p of payments) {
    const voidedOn = p.status === 'void' ? dayOf(p.voidDate) : undefined;
    if (p.status === 'void' && (!cutoff || !voidedOn)) continue;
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
      list.push(dayOf(x.date));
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
      if (!(a.amountCents > 0)) continue;
      settlements.push({
        document: docKey(a), kind: a.documentType,
        // RP-07: an advance applied to this document later is dated with the application, not with the original payment
        date: applicationDateOf.get(allocationIndex) ?? dayOf(p.paymentDate || p.date),
        ...(voidedOn && voidedOn <= cutoff! ? { until: voidedOn } : {}),
        // BM-04 (#651): both sides of a share must be in the books' cents: the allocation is in the payment's minor units, so it
        // is converted with the rate AND the minor-unit shift; what the document owed is already in the books' cents
        baseCents: convertMinorUnits(a.amountCents, rate, p.currency || baseCurrency, baseCurrency),
      });
    }
  }

  // For each posting: how much of it was settled on each day while it stood, all settlements together and never more than it
  // was for. What counts on a day is the difference with the day before, so many small payments add up to the whole to the cent.
  const settledOf = new Map<string, Settlement[]>();
  for (const settled of settlements) settledOf.set(settled.document, [...(settledOf.get(settled.document) || []), settled]);
  for (const [document, versions] of accruals) {
    const paid = settledOf.get(document);
    if (!paid) continue;
    for (const { tx: accrual, until: end } of versions) {
      const lines = inBooks(accrual), start = dayOf(accrual.date);
      const owed = owedOn(lines, paid[0].kind);
      if (owed === 0) continue;
      const counted = lines.filter(l => !onArAp(l) && !isCash(l));
      const stands = (day: string) => day >= start && (end === undefined || day < end);
      // money settled before the posting's day counts from that day: there was nothing to count it for yet
      const days = [...new Set([start, ...paid.flatMap(p => [p.date, ...(p.until !== undefined ? [p.until] : [])])])].filter(stands).sort((x, y) => x.localeCompare(y));
      if (end !== undefined && end > start) days.push(end);
      let before = 0, shown = counted.map(() => 0);
      for (const day of days) {
        const now = stands(day) ? Math.min(owed, paid.reduce((sum, p) => sum + (p.date <= day && (p.until === undefined || p.until > day) ? p.baseCents : 0), 0)) : 0;
        if (now === before) continue;
        const share = shareOfLines(counted, now / owed).map(l => l.amountCents);
        entries.push({
          ...accrual, id: `${accrual.id}:${now > before ? 'paid' : 'undone'}:${day}`, date: day, exchangeRate: 1,
          description: `${accrual.description || ''} (${now > before ? 'paid' : 'voided'}${now > before ? ` ${day}` : ''})`,
          lines: counted.map((l, i) => ({ ...l, amountCents: share[i] - shown[i] })),
        } as Transaction);
        before = now; shown = share;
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
  const { entries, leftOut } = cashBasisEntries(accounts, transactions, payments, baseCurrency, endDate);
  const trade = tradeAccountIds(accounts);
  const kept = accounts.filter(a => !trade.has(a.id));
  const without = entries.map(t => ({ ...t, lines: (t.lines || []).filter(l => !trade.has(l.accountId)) }));
  const bs = computeBalanceSheet(kept, without, endDate, undefined, baseCurrency);
  const notApplied = accrual.isBalanced ? bs.totalAssets - bs.totalClaims : 0;
  return {
    ...bs, ...(endDate ? { asOf: endDate } : {}), orphanedLines: [], basis: 'cash' as const, leftOut, notApplied,
    totalLiabilities: bs.totalLiabilities + notApplied, totalClaims: bs.totalClaims + notApplied,
    isBalanced: bs.isBalanced || (accrual.isBalanced && bs.totalAssets === bs.totalClaims + notApplied),
  };
}
