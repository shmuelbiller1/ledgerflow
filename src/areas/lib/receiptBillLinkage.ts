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
import { BILL_IS_ISSUED } from '../server/reports/partyReports';
import { byCodeUnit } from './codeUnitOrder';
import { cashPostedWithDocumentCents } from './documentMath';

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
  /** the ledger posting this settlement cleared through; a payment's own row names it (`recordAllocation`) */
  transactionId?: string | null;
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

export type MoneyStatus = 'unpaid' | 'part-paid' | 'paid' | 'not-payable';
export type ReceiptStatus = 'attached' | 'missing' | 'not-checked';
export type BankStatus = 'matched' | 'unmatched' | 'not-checked';

export interface SettlementRow {
  kind: string;
  sourceType?: string;
  sourceId?: string;
  paymentId?: string;
  /** the ledger posting this settlement cleared through, when the row names one */
  transactionId?: string;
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
    bills: number; unpaid: number; partPaid: number; paid: number; notPayable: number;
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
export function receiptsByBill<T extends ReceiptLinkRow>(receipts: readonly T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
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
    // a `document` row is the backfill of the cash the bill itself posted ("mark as paid"); that cash is read
    // from the bill (`cashPostedWithDocumentCents`), so counting the row too would settle it twice.
    // Deposits are not document backfills and must still be counted.
    if (sourceType === 'document' && row.kind !== 'deposit') continue;
    rows.push({
      kind: String(row.kind ?? 'payment'),
      sourceType,
      sourceId: row.sourceId === undefined ? undefined : String(row.sourceId),
      paymentId: sourceType === 'payment' ? String(row.paymentId ?? row.sourceId ?? '') || undefined : undefined,
      ...(typeof row.transactionId === 'string' && row.transactionId ? { transactionId: row.transactionId } : {}),
      date: day(row.date),
      amountCents,
      reversed: Boolean(row.reversed),
    });
  }
  // ISO dates sort as text; the comparator is stated (Sonar S2871: never the default sort)
  return rows.sort((a, b) => byCodeUnit(a.date, b.date));
}

/**
 * The ledger transaction a payment posted: the deposit-account posting a bank line matches.
 *
 * Posting stores the posting's id on each `paymentAllocations` row, not on the payment record, so the
 * settlement rows come first and the payment record is only a fallback for a payment whose rows the caller did
 * not read. Nothing is guessed: with neither, the bank hop is `not-checked`, never "unmatched".
 */
export function ledgerTransactionOf(payment: PaymentRow, settlements: readonly SettlementRow[] = []): string | undefined {
  for (const row of settlements) {
    if (row.sourceType !== 'payment' || !row.transactionId) continue;
    if (payment.id && row.sourceId && row.sourceId !== payment.id) continue;
    return row.transactionId;
  }
  const id = payment.transactionId;
  return typeof id === 'string' && id ? id : undefined;
}

/**
 * Every settlement of one bill, as of a day, including the cash its own posting recorded. A bill marked paid in
 * its own editor posts its cash with the bill and has no `paymentAllocations` row (the backfill writes a
 * `document` row, which `settlementsFor` skips so the two spellings of the same cash never count twice).
 */
export function settlementsAsOf(bill: Bill, allocations: readonly AllocationRow[], asOf: string): SettlementRow[] {
  const rows = settlementsFor(bill.id, allocations);
  const paidOn = day(bill.paymentDate || bill.paidAt);
  const withDocument = BILL_IS_ISSUED.has(bill.status) ? cashPostedWithDocumentCents(bill) : 0;
  if (withDocument > 0) {
    // dated with its payment when the bill names one; an undated payment counts from the bill's own day
    rows.push({
      kind: 'document', sourceType: 'document', sourceId: bill.id,
      date: paidOn || day(bill.date || bill.issueDate), amountCents: withDocument, reversed: false,
    });
    rows.sort((a, b) => byCodeUnit(a.date, b.date));
  }
  return rows.filter(row => !row.date || row.date <= asOf);
}

/** One bill's chain. `complete` is carried in, so a capped read can never produce "missing" or "unmatched". */
export function billReceiptChain(bill: Bill, input: Omit<LinkageInput, 'bills'>): ReceiptChain {
  const attachments = receiptsOf(bill.id, input.receipts);
  const legacyUrl = typeof bill.receiptUrl === 'string' && bill.receiptUrl.trim().length > 0;
  const settlements = settlementsAsOf(bill, input.allocations, input.asOf);
  const settledCents = settlements.reduce((sum, row) => sum + row.amountCents, 0);
  const amountCents = Number(bill.amountCents) || 0;
  // draft, rejected, void and cancelled bills are never owed: their chain keeps what settled them (a claim's
  // receipt and history), but nothing outstanding and no place in the money totals
  const payable = BILL_IS_ISSUED.has(bill.status);
  // a bill is owed from its own date: before it, the obligation does not exist yet
  const billDay = day(bill.date || bill.issueDate);
  const owedBefore = payable && (!billDay || billDay <= input.asOf) ? amountCents : 0;
  const outstandingCents = Math.max(0, owedBefore - settledCents);
  const status: MoneyStatus = !payable ? 'not-payable'
    : settledCents <= 0 ? 'unpaid' : outstandingCents > 0 ? 'part-paid' : 'paid';
  const paymentIds = [...new Set(settlements.flatMap(row => (row.paymentId ? [row.paymentId] : [])))];
  const payments = input.payments.filter(payment => paymentIds.includes(payment.id));
  const transactionIds = [...new Set(payments.flatMap(payment => {
    const id = ledgerTransactionOf(payment, settlements);
    return id ? [id] : [];
  }))];
  const matched = payable ? input.bankLines.filter(line => line.status === 'matched'
    && typeof line.matchedTransactionId === 'string' && transactionIds.includes(line.matchedTransactionId)) : [];
  // every settling payment's posting must be resolvable before a bank line can be called unmatched; a bill
  // settled by its own posting is off the bank hop entirely (no payment posting exists to match), and a bill
  // nothing has settled yet has no money to look for on the statement at all
  const bankComplete = payable && paymentIds.length > 0 && input.complete.allocations && input.complete.bankLines
    && transactionIds.length === paymentIds.length;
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
  const receiptsByBillId = receiptsByBill(input.receipts);
  const allocationsByBillId = new Map<string, AllocationRow[]>();
  for (const row of input.allocations) {
    const billId = String(row.documentId ?? '');
    if (!billId) continue;
    const rows = allocationsByBillId.get(billId);
    if (rows) rows.push(row);
    else allocationsByBillId.set(billId, [row]);
  }
  const paymentRowsById = new Map<string, Array<{ index: number; row: PaymentRow }>>();
  input.payments.forEach((row, index) => {
    const rows = paymentRowsById.get(row.id);
    const entry = { index, row };
    if (rows) rows.push(entry);
    else paymentRowsById.set(row.id, [entry]);
  });
  const bankLinesByTransactionId = new Map<string, BankLineRow[]>();
  for (const line of input.bankLines) {
    if (line.status !== 'matched' || typeof line.matchedTransactionId !== 'string') continue;
    const lines = bankLinesByTransactionId.get(line.matchedTransactionId);
    if (lines) lines.push(line);
    else bankLinesByTransactionId.set(line.matchedTransactionId, [line]);
  }

  const chains = bills.map(bill => {
    const allocations = allocationsByBillId.get(bill.id) || [];
    const settlements = settlementsAsOf(bill, allocations, input.asOf);
    const paymentIds = new Set(settlements.flatMap(row => row.paymentId ? [row.paymentId] : []));
    const payments = [...paymentIds].flatMap(id => paymentRowsById.get(id) || [])
      .sort((a, b) => a.index - b.index)
      .map(entry => entry.row);
    const transactionIds = new Set(payments.flatMap(payment => {
      const id = ledgerTransactionOf(payment, settlements);
      return id ? [id] : [];
    }));
    const bankLines = [...transactionIds].flatMap(id => bankLinesByTransactionId.get(id) || []);
    return billReceiptChain(bill, {
      ...input,
      receipts: receiptsByBillId.get(bill.id) || [],
      allocations,
      payments,
      bankLines,
    });
  });
  const count = (predicate: (chain: ReceiptChain) => boolean) => chains.filter(predicate).length;
  return {
    chains,
    totals: {
      bills: chains.length,
      unpaid: count(chain => chain.money.status === 'unpaid'),
      partPaid: count(chain => chain.money.status === 'part-paid'),
      paid: count(chain => chain.money.status === 'paid'),
      notPayable: count(chain => chain.money.status === 'not-payable'),
      receiptsMissing: count(chain => chain.money.status !== 'not-payable' && chain.receipt.status === 'missing'),
      receiptsNotChecked: count(chain => chain.money.status !== 'not-payable' && chain.receipt.status === 'not-checked'),
      // the money totals count what is owed, so the bank totals do too: a non-payable bill is in neither
      bankUnmatched: count(chain => chain.money.paymentIds.length > 0 && chain.bank.status === 'unmatched'),
      bankNotChecked: count(chain => chain.money.paymentIds.length > 0 && chain.bank.status === 'not-checked'),
    },
  };
}
