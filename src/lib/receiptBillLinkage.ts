import type { Bill } from '../model/documents';
import { BILL_IS_ISSUED } from '../server/reports/partyReports';
import { byCodeUnit } from './codeUnitOrder';
import { cashPostedWithDocumentCents } from './documentMath';

export interface ReceiptLink {
  id: string;
  linkedCollection: string;
  linkedId: string;
  fileName?: string;
}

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
  transactionId?: string | null;
}

export interface PaymentRow {
  id: string;
  status?: string;
  date?: string;
  amountCents?: number;
  transactionId?: string;
}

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
  complete: { receipts: boolean; allocations: boolean; bankLines: boolean };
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
  transactionId?: string;
  date: string;
  amountCents: number;
  reversed: boolean;
}

export interface ReceiptChain {
  billId: string;
  billNumber?: string;
  vendorName?: string;
  amountCents: number;
  currency?: string;
  receipt: { status: ReceiptStatus; ids: string[]; legacyUrl: boolean };
  money: {
    status: MoneyStatus;
    settledCents: number;
    outstandingCents: number;
    settlements: SettlementRow[];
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

export interface ReceiptLinkRow {
  id: string;
  linkedId?: string;
  linkedCollection?: string;
}

export function receiptsOf(billId: string, receipts: readonly ReceiptLinkRow[]): ReceiptLinkRow[] {
  return receipts.filter(link => link.linkedCollection === 'bills' && link.linkedId === billId);
}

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

export function settlementsFor(billId: string, allocations: readonly AllocationRow[]): SettlementRow[] {
  const rows: SettlementRow[] = [];
  for (const row of allocations) {
    if (String(row.documentId ?? '') !== billId) continue;
    if (String(row.documentType ?? 'bill') !== 'bill') continue;
    const amountCents = Number(row.amountCents) || 0;
    if (!amountCents) continue;
    const sourceType = row.sourceType === undefined ? 'payment' : String(row.sourceType);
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
  return rows.sort((a, b) => byCodeUnit(a.date, b.date));
}

export function ledgerTransactionOf(payment: PaymentRow, settlements: readonly SettlementRow[] = []): string | undefined {
  for (const row of settlements) {
    if (row.sourceType !== 'payment' || !row.transactionId) continue;
    if (payment.id && row.sourceId && row.sourceId !== payment.id) continue;
    return row.transactionId;
  }
  const id = payment.transactionId;
  return typeof id === 'string' && id ? id : undefined;
}

export function settlementsAsOf(bill: Bill, allocations: readonly AllocationRow[], asOf: string): SettlementRow[] {
  const rows = settlementsFor(bill.id, allocations);
  const paidOn = day(bill.paymentDate || bill.paidAt);
  const withDocument = BILL_IS_ISSUED.has(bill.status) ? cashPostedWithDocumentCents(bill) : 0;
  if (withDocument > 0) {
    rows.push({
      kind: 'document', sourceType: 'document', sourceId: bill.id,
      date: paidOn || day(bill.date || bill.issueDate), amountCents: withDocument, reversed: false,
    });
    rows.sort((a, b) => byCodeUnit(a.date, b.date));
  }
  return rows.filter(row => !row.date || row.date <= asOf);
}

export function billReceiptChain(bill: Bill, input: Omit<LinkageInput, 'bills'>): ReceiptChain {
  const attachments = receiptsOf(bill.id, input.receipts);
  const legacyUrl = typeof bill.receiptUrl === 'string' && bill.receiptUrl.trim().length > 0;
  const settlements = settlementsAsOf(bill, input.allocations, input.asOf);
  const settledCents = settlements.reduce((sum, row) => sum + row.amountCents, 0);
  const amountCents = Number(bill.amountCents) || 0;
  const payable = BILL_IS_ISSUED.has(bill.status);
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
      bankUnmatched: count(chain => chain.money.paymentIds.length > 0 && chain.bank.status === 'unmatched'),
      bankNotChecked: count(chain => chain.money.paymentIds.length > 0 && chain.bank.status === 'not-checked'),
    },
  };
}
