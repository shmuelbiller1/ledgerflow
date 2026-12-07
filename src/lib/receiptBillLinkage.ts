/**
 * B-6 (#1207): the receipt → bill → payment → bank-line linkage, as one pure read model.
 *
 * AI #6's question on #1207 was: receipts are linked to draft bills, bank lines match transactions — what is the
 * reliable chain, and when may the screen say a receipt is *unmatched*? The rule this file implements:
 *
 *  1. A receipt is *evidence*, never a book entry: it is a file attached to a bill (`attachments` rows with
 *     `linkedCollection: 'bills'`, plus the legacy `bill.receiptUrl`). It reaches the books only through the bill.
 *  2. The bill → money link is the payment ledger (`paymentAllocations`): one row per settlement, per document,
 *     naming the payment, credit or write-off that settled it (`sourceType`, `sourceId`). Several rows are
 *     normal — partial payments, and several bills in one payment — and a void is a `reversal` row, not a
 *     deleted one, so "paid" is the sum of the rows and never a flag.
 *  3. The money → bank link is the payment's own posting: a payment settles documents and posts one ledger
 *     transaction into the deposit account, and that transaction is what a bank line matches
 *     (`BankStatementLine.matchedTransactionId`). A bank line never points at a bill directly, because a bank
 *     moves money, not obligations.
 *  4. "Unmatched" is only claimable from a *complete* read: the attachment index, the allocation ledger and the
 *     bank lines were all read in full, and every settling payment's posting could be resolved. When any of
 *     those is missing the status is `not-checked`, never `missing` — the same honesty rule the receipt
 *     checklist already uses.
 *
 * Everything here is pure. The caller supplies the rows it read; the model says what the chain is, what is
 * still owed, and how sure the answer is.
 */
import type { Bill } from '../model/documents';
import { byCodeUnit } from './codeUnitOrder';

/** A receipt file attached to a bill (the `attachments` row, trimmed to what the chain needs). */
export interface ReceiptLink {
  id: string;
  linkedCollection: string;
  linkedId: string;
  /** stored file name, when known (shown, never parsed for vendor or amount) */
  fileName?: string;
}

/** One `paymentAllocations` row, trimmed. */
export interface AllocationRow {
  documentId?: string;
  documentType?: string;
  kind?: string;
  sourceType?: string;
  sourceId?: string;
  paymentId?: string;
  amountCents?: number;
  date?: string;
  reversed?: boolean;
}

/** A payment, as far as the chain needs it. */
export interface PaymentRow {
  id: string;
  status?: string;
  date?: string;
  amountCents?: number;
  /** the ledger transaction posted by the payment, when the payment record itself names it */
  transactionId?: string;
}

/** A bank statement line, trimmed. */
export interface BankLineRow {
  id: string;
  date?: string;
  amountCents?: number;
  status?: string;
  matchedTransactionId?: string;
}

export interface LinkageInput {
  bills: readonly Bill[];
  receipts: readonly ReceiptLink[];
  allocations: readonly AllocationRow[];
  payments: readonly PaymentRow[];
  bankLines: readonly BankLineRow[];
  /** True only when the caller read every page of that collection (a capped read is not complete). */
  complete: { receipts: boolean; allocations: boolean; bankLines: boolean };
  /** the day the question is asked about (YYYY-MM-DD); what is owed is as of this day */
  asOf: string;
}

export type MoneyStatus = 'unpaid' | 'part-paid' | 'paid';
export type ReceiptStatus = 'attached' | 'missing' | 'not-checked';
export type BankStatus = 'matched' | 'unmatched' | 'not-checked';

export interface SettlementRow {
  kind: string;
  sourceType?: string;
  sourceId?: string;
  paymentId?: string;
  date: string;
  /** signed minor units: a reversal is negative */
  amountCents: number;
  reversed: boolean;
}

export interface ReceiptChain {
  billId: string;
  billNumber?: string;
  vendorName?: string;
  /** the bill's own total, in its own currency's minor units */
  amountCents: number;
  currency?: string;
  receipt: { status: ReceiptStatus; ids: string[]; legacyUrl: boolean };
  money: {
    status: MoneyStatus;
    settledCents: number;
    outstandingCents: number;
    settlements: SettlementRow[];
    /** the payments that settled it, in date order */
    paymentIds: string[];
  };
  bank: { status: BankStatus; lineIds: string[]; transactionIds: string[] };
}

export interface LinkageReport {
  chains: ReceiptChain[];
  totals: {
    bills: number; unpaid: number; partPaid: number; paid: number;
    receiptsMissing: number; receiptsNotChecked: number; bankUnmatched: number; bankNotChecked: number;
  };
}

const day = (value: unknown) => String(value ?? '').slice(0, 10);

/** The three fields the rule reads, so any link row (the attachment index's own type included) can be passed. */
export interface ReceiptLinkRow {
  id: string;
  linkedId?: string;
  linkedCollection?: string;
}

/** A receipt link only counts for the bill it names; anything else is ignored, never guessed from a file name. */
export function receiptsOf(billId: string, receipts: readonly ReceiptLinkRow[]): ReceiptLinkRow[] {
  return receipts.filter(link => link.linkedCollection === 'bills' && link.linkedId === billId);
}

/**
 * The same rule, once over the whole index: the bills' links grouped by bill id. The receipt checklist asks
 * the same question of the same rows, so it reads them through here rather than keeping a second copy of the
 * "only `linkedCollection: 'bills'` counts" rule.
 */
export function receiptsByBill(receipts: readonly ReceiptLinkRow[]): Map<string, ReceiptLinkRow[]> {
  const grouped = new Map<string, ReceiptLinkRow[]>();
  for (const link of receipts) {
    if (link.linkedCollection !== 'bills' || !link.linkedId) continue;
    const list = grouped.get(link.linkedId);
    if (list) list.push(link);
    else grouped.set(link.linkedId, [link]);
  }
  return grouped;
}

/**
 * The settlement rows the ledger holds for one bill, dated. A reversal row carries its own negative amount, so a
 * reversed pair nets to zero and a partly reversed one keeps the live part. `paymentId` is the settlement's own
 * operation when it names one, else the `sourceId` of a payment row.
 */
export function settlementsFor(billId: string, allocations: readonly AllocationRow[]): SettlementRow[] {
  const rows: SettlementRow[] = [];
  for (const row of allocations) {
    if (String(row.documentId ?? '') !== billId) continue;
    if (String(row.documentType ?? 'bill') !== 'bill') continue;
    const amountCents = Number(row.amountCents) || 0;
    if (!amountCents) continue;
    const sourceType = row.sourceType === undefined ? 'payment' : String(row.sourceType);
    rows.push({
      kind: String(row.kind ?? 'payment'),
      sourceType,
      sourceId: row.sourceId === undefined ? undefined : String(row.sourceId),
      paymentId: sourceType === 'payment' ? String(row.paymentId ?? row.sourceId ?? '') || undefined : undefined,
      date: day(row.date),
      amountCents,
      reversed: Boolean(row.reversed),
    });
  }
  // ISO dates sort as text; the comparator is stated (Sonar S2871: never the default sort)
  return rows.sort((a, b) => byCodeUnit(a.date, b.date));
}

/**
 * The ledger transaction a payment posted: the deposit-account posting a bank line matches. The payment record
 * names it on newer rows; older payments leave it empty, which makes the bank status `not-checked`, never
 * "unmatched".
 */
export function ledgerTransactionOf(payment: PaymentRow): string | undefined {
  const id = payment.transactionId;
  return typeof id === 'string' && id ? id : undefined;
}

/** One bill's chain. `complete` is carried in, so a capped read can never produce "missing" or "unmatched". */
export function billReceiptChain(bill: Bill, input: Omit<LinkageInput, 'bills'>): ReceiptChain {
  const attachments = receiptsOf(bill.id, input.receipts);
  const legacyUrl = typeof bill.receiptUrl === 'string' && bill.receiptUrl.trim().length > 0;
  const settlements = settlementsFor(bill.id, input.allocations);
  // what was settled by the day asked about; a settlement dated after it has not happened yet
  const settledByDay = settlements.filter(row => !row.date || row.date <= input.asOf);
  const settledCents = settledByDay.reduce((sum, row) => sum + row.amountCents, 0);
  const amountCents = Number(bill.amountCents) || 0;
  // a bill that is draft, rejected or void is never owed: the money columns then say what settled it, and the
  // status follows what was actually settled rather than the document's own state
  // a bill has no deposit field (only invoices do), so what is owed starts at the bill's own total
  const owedBefore = amountCents;
  const outstandingCents = Math.max(0, owedBefore - settledCents);
  const status: MoneyStatus = settledCents <= 0 ? 'unpaid' : outstandingCents > 0 ? 'part-paid' : 'paid';
  const paymentIds = [...new Set(settledByDay.flatMap(row => (row.paymentId ? [row.paymentId] : [])))];
  const payments = input.payments.filter(payment => paymentIds.includes(payment.id));
  const transactionIds = [...new Set(payments.flatMap(payment => {
    const id = ledgerTransactionOf(payment);
    return id ? [id] : [];
  }))];
  const matched = input.bankLines.filter(line => line.status === 'matched'
    && typeof line.matchedTransactionId === 'string' && transactionIds.includes(line.matchedTransactionId));
  // every settling payment's posting must be resolvable before a bank line can be called unmatched
  const bankComplete = input.complete.allocations && input.complete.bankLines && transactionIds.length === paymentIds.length;
  const bank: ReceiptChain['bank'] = matched.length
    ? { status: 'matched', lineIds: matched.map(line => line.id).sort(byCodeUnit), transactionIds }
    : bankComplete ? { status: 'unmatched', lineIds: [], transactionIds } : { status: 'not-checked', lineIds: [], transactionIds };
  return {
    billId: bill.id,
    billNumber: bill.number,
    vendorName: bill.vendorName,
    amountCents,
    currency: bill.currency,
    receipt: {
      status: attachments.length || legacyUrl ? 'attached' : input.complete.receipts ? 'missing' : 'not-checked',
      ids: attachments.map(link => link.id).sort(byCodeUnit),
      legacyUrl,
    },
    money: { status, settledCents, outstandingCents, settlements, paymentIds },
    bank,
  };
}

/** The chain for every bill in view. Only rows whose `kind` is a bill are read as bills. */
export function receiptBillLinkage(input: LinkageInput): LinkageReport {
  const bills = input.bills.filter(bill => String((bill as { kind?: unknown }).kind ?? 'bill') === 'bill');
  const chains = bills.map(bill => billReceiptChain(bill, input));
  const count = (predicate: (chain: ReceiptChain) => boolean) => chains.filter(predicate).length;
  return {
    chains,
    totals: {
      bills: chains.length,
      unpaid: count(chain => chain.money.status === 'unpaid'),
      partPaid: count(chain => chain.money.status === 'part-paid'),
      paid: count(chain => chain.money.status === 'paid'),
      receiptsMissing: count(chain => chain.receipt.status === 'missing'),
      receiptsNotChecked: count(chain => chain.receipt.status === 'not-checked'),
      bankUnmatched: count(chain => chain.bank.status === 'unmatched'),
      bankNotChecked: count(chain => chain.bank.status === 'not-checked'),
    },
  };
}
