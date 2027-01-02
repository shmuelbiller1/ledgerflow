import type { Invoice, Bill, Payment, CreditNote, VendorCredit, Customer, Vendor } from "../../types";
import { getDateInTimezoneISO, getLocalDateISO } from "../../lib/calendarDate";
import { convertMinorUnits } from "../../lib/currencyMinorUnits";
import { calculateAmountDue, depositAppliedCents, documentPaidCents, documentSettledByRecordsCents, writtenOffBaseCents, writtenOffFoldedIntoPaid } from "../../lib/documentMath";
import { creditsTaken, paymentCounted, paymentsTaken, type PartySettlements, type SettledPaymentRow } from "../../lib/partySettlements";
import { partyTitles } from '../../areas/reports/domain/partyOfEntry';

/** Invoice statuses treated as issued for customer balance and party statement reporting. */
export const INVOICE_IS_ISSUED = new Set<Invoice['status']>([
  'sent', 'approved', 'invoiced', 'pending', 'overdue', 'partially_paid', 'paid'
]);

/** Bill statuses treated as issued for vendor balance and party statement reporting. */
export const BILL_IS_ISSUED = new Set<Bill['status']>([
  'pending', 'approved', 'unpaid', 'overdue', 'partially_paid', 'paid'
]);

/**
 * What one payment took off what is owed, in the books' currency. A payment in another currency clears what its
 * allocations settled at each document's rate, and counts the rest (unapplied cash) at the payment day's rate or
 * its stored base figure. This is the same split the customer statement and the ledger use (TB-24), so the stored
 * customer balance and the balance report do not drift a cent or more when the day rate differs from the invoice rate.
 */
type PaymentForBalance = Payment & {
  paymentExchangeRate?: number;
  unappliedCents?: number;
  unappliedBaseCents?: number;
  allocations?: Array<{ amountCents?: number }>;
};

function paymentTakenInBooks(payment: PaymentForBalance, own: readonly SettledPaymentRow[] | undefined, base: string): number {
  const amount = payment.amountCents || 0;
  const bookedRate = typeof payment.exchangeRate === 'number' && payment.exchangeRate > 0 ? payment.exchangeRate : 1;
  const dayRate = typeof payment.paymentExchangeRate === 'number' && payment.paymentExchangeRate > 0 ? payment.paymentExchangeRate : bookedRate;
  if (own && own.length > 0) {
    const settledCents = own.reduce((sum, row) => sum + row.cents, 0);
    const clearedCents = own.reduce((sum, row) => sum + row.cleared, 0);
    return clearedCents + toBaseCents(Math.max(0, amount - settledCents), dayRate, payment.currency, base);
  }
  const allocations = Array.isArray(payment.allocations) ? payment.allocations : [];
  const allocationCents = allocations.reduce((sum, part) => sum + Math.max(0, Number(part?.amountCents) || 0), 0);
  const statedUnapplied = typeof payment.unappliedCents === 'number' && Number.isFinite(payment.unappliedCents)
    ? Math.max(0, Math.min(amount, Math.trunc(payment.unappliedCents))) : undefined;
  const clearedCents = allocations.length > 0
    ? Math.min(amount, allocationCents)
    : Math.max(0, amount - (statedUnapplied ?? 0));
  const unappliedCents = Math.max(0, amount - clearedCents);
  const storedUnapplied = typeof payment.unappliedBaseCents === 'number' && Number.isSafeInteger(payment.unappliedBaseCents) && payment.unappliedBaseCents >= 0
    ? payment.unappliedBaseCents : undefined;
  const unappliedBase = storedUnapplied !== undefined && (statedUnapplied ?? unappliedCents) === unappliedCents
    ? storedUnapplied
    : toBaseCents(unappliedCents, dayRate, payment.currency, base);
  return toBaseCents(clearedCents, bookedRate, payment.currency, base) + unappliedBase;
}

/** The currency a party report is stated in. Required: a report must not assume the book keeps dollars. */
export function requireBaseCurrency(baseCurrency?: string | null): string {
  const base = String(baseCurrency || '').trim().toUpperCase();
  if (!base) throw new Error("A party report needs the books' currency; it cannot be assumed to be USD.");
  return base;
}

export function toBaseCents(
  amountCents: number = 0,
  exchangeRate?: number,
  fromCurrency?: string | null,
  baseCurrency?: string | null,
): number {
  const rate = typeof exchangeRate === 'number' && exchangeRate > 0 ? exchangeRate : 1;
  // A missing currency is legacy data: treat it as the currency the report is stated in, which the
  // caller has to give. When both currencies are present, use the shared ISO minor-unit conversion
  // (JPY/KWD are not cents). A report that cannot say what its figures are in is not produced.
  const base = requireBaseCurrency(baseCurrency);
  const from = String(fromCurrency || base).trim().toUpperCase();
  return convertMinorUnits(amountCents, rate, from, base);
}

/**
 * What is open on a document, in the books' currency, as the books hold it: a payment takes its converted part off the
 * converted total, so the rest is the total less the settled part and not the rest converted by itself (a cent apart).
 * When the document says what its payment records cleared in the books (`settledByRecordsBaseCents`), that figure is
 * used, so a foreign document paid in several parts agrees with the books to the cent instead of one per extra part.
 * `openCents` is the open amount in the document's own currency, when it is another than today's; `clearedBaseCents`
 * is what the books cleared of it for that open amount, when the caller has the settlement rows (a pack on a past day).
 */
export function openBaseCents(
  doc: {
    amountCents?: number; amountPaidCents?: number; depositCents?: number; exchangeRate?: number; currency?: string | null;
    settledByRecordsCents?: number; settledByRecordsBaseCents?: number;
    writtenOffCents?: number; paidExcludesWriteOff?: boolean; writtenOffBaseCents?: number;
  },
  baseCurrency: string | null | undefined,
  openCents = calculateAmountDue(doc),
  clearedBaseCents?: number,
): number {
  const total = doc.amountCents || 0;
  // nothing is open in the document's own currency: never a smallest unit left over from rounding
  if (openCents === 0 && clearedBaseCents === undefined) return 0;
  const totalBase = toBaseCents(total, doc.exchangeRate, doc.currency, baseCurrency);
  if (clearedBaseCents !== undefined) return totalBase - clearedBaseCents;
  if (openCents === calculateAmountDue(doc) && typeof doc.settledByRecordsBaseCents === 'number' && Number.isFinite(doc.settledByRecordsBaseCents)) {
    // paid and settled-by-records with any folded write-off part taken back out (documentMath):
    // a write-off written before the two were kept apart sits inside both stored figures.
    const paid = documentPaidCents(doc);
    const records = Math.max(0, Math.min(paid, documentSettledByRecordsCents(doc)));
    const withDocument = Math.max(0, paid - records);
    // A separate write-off is not in settledByRecordsBaseCents, so its own base figure comes off
    // here too — the stored one the write-off saved, else the written-off part at the document's
    // rate. A folded one is already inside the stored settled base and must not come off twice.
    const writeOffBase = writtenOffFoldedIntoPaid(doc) ? 0 : writtenOffBaseCents(doc, requireBaseCurrency(baseCurrency));
    const cleared = toBaseCents(depositAppliedCents(doc), doc.exchangeRate, doc.currency, baseCurrency)
      + toBaseCents(withDocument, doc.exchangeRate, doc.currency, baseCurrency)
      + Math.max(0, doc.settledByRecordsBaseCents)
      + writeOffBase;
    return totalBase - cleared;
  }
  return totalBase - toBaseCents(total - openCents, doc.exchangeRate, doc.currency, baseCurrency);
}

export interface CustomerBalanceSummaryRow {
  customerId: string;
  name: string;
  email?: string;
  phone?: string;
  openInvoicesCount: number;
  totalInvoicedCents: number;
  totalCreditNotesCents: number;
  totalPaidCents: number;
  balanceCents: number;
}

export interface CustomerBalanceJournal {
  customerId: string;
  date?: string;
  amountCents: number;
}

export function computeCustomerBalanceSummary(
  customers: Customer[] = [],
  invoices: Invoice[] = [],
  payments: Payment[] = [],
  creditNotes: CreditNote[] = [],
  baseCurrency: string,
  asOfDateOrStartDate?: string,
  endDate?: string,
  timezone?: string,
  settled?: PartySettlements,
  journals?: ReadonlyArray<CustomerBalanceJournal>,
): CustomerBalanceSummaryRow[] {
  const base = requireBaseCurrency(baseCurrency);
  const inBooks = (cents: number, of: { exchangeRate?: number; currency?: string }) => toBaseCents(cents, of.exchangeRate, of.currency, base);
  const end = endDate || asOfDateOrStartDate || (timezone ? getDateInTimezoneISO(new Date(), timezone) : getLocalDateISO());

  return customers.map(cust => {
    const custId = cust.id;
    const custInvoices = invoices.filter(inv => {
      if (inv.customerId !== custId) return false;
      if (!INVOICE_IS_ISSUED.has(inv.status)) return false;
      const docDate = inv.date || '';
      if (docDate && docDate > end) return false;
      return true;
    });

    const totalInvoicedCents = custInvoices.reduce((sum, inv) => {
      return sum + toBaseCents(inv.amountCents || 0, inv.exchangeRate, inv.currency, base);
    }, 0);

    const custCreditNotes = creditNotes.filter(cn => {
      if (cn.customerId !== custId) return false;
      if (cn.status === 'void' || cn.status === 'draft') return false;
      const docDate = cn.date || '';
      if (docDate && docDate > end) return false;
      return true;
    });

    const totalCreditNotesCents = creditsTaken(custCreditNotes, end, inBooks, settled);

    const custPayments = payments.filter(p => {
      const matchesContact = p.contactId === custId || p.allocations?.some((a: { documentId: string }) => custInvoices.some(inv => inv.id === a.documentId));
      if (!matchesContact) return false;
      if (p.direction === 'made') return false;
      return paymentCounted(p, end);
    });

    const totalPaidCents = paymentsTaken(custPayments, end, inBooks, settled, (payment, own) => paymentTakenInBooks(payment as PaymentForBalance, own, base));

    const openInvoicesCount = custInvoices.filter(inv => inv.status !== 'paid').length;
    // A written-off invoice is no longer owed, as the ledger already says.
    const totalWrittenOffCents = custInvoices.reduce((sum, inv) => {
      const offDate = typeof inv.writtenOffAt === 'string' ? inv.writtenOffAt.slice(0, 10) : '';
      if (offDate && offDate > end) return sum;
      return sum + writtenOffBaseCents(inv, base);
    }, 0);
    // A hand-made journal line on Accounts Receivable that names the customer moves what they owe too.
    const totalJournalCents = (journals || []).filter(row => row.customerId === custId && (!row.date || row.date <= end))
      .reduce((sum, row) => sum + (Number(row.amountCents) || 0), 0);
    // Allow negative balance (credit balances for customers)
    const balanceCents = totalInvoicedCents - totalCreditNotesCents - totalPaidCents - totalWrittenOffCents + totalJournalCents;

    return {
      customerId: custId,
      name: cust.name || 'Unnamed Customer',
      email: cust.email,
      phone: cust.phone,
      openInvoicesCount,
      totalInvoicedCents,
      totalCreditNotesCents,
      totalPaidCents,
      balanceCents
    };
  }).sort((a, b) => b.balanceCents - a.balanceCents);
}

export interface VendorBalanceSummaryRow {
  vendorId: string;
  name: string;
  email?: string;
  phone?: string;
  openBillsCount: number;
  totalBilledCents: number;
  totalVendorCreditsCents: number;
  totalPaidCents: number;
  balanceCents: number;
}

export function computeVendorBalanceSummary(
  vendors: Vendor[] = [],
  bills: Bill[] = [],
  payments: Payment[] = [],
  vendorCredits: VendorCredit[] = [],
  baseCurrency: string,
  asOfDateOrStartDate?: string,
  endDate?: string,
  timezone?: string,
  settled?: PartySettlements,
): VendorBalanceSummaryRow[] {
  const base = requireBaseCurrency(baseCurrency);
  const inBooks = (cents: number, of: { exchangeRate?: number; currency?: string }) => toBaseCents(cents, of.exchangeRate, of.currency, base);
  const end = endDate || asOfDateOrStartDate || (timezone ? getDateInTimezoneISO(new Date(), timezone) : getLocalDateISO());

  return vendors.map(vendor => {
    const vendorId = vendor.id;
    const vendorBills = bills.filter(b => {
      if (b.vendorId !== vendorId) return false;
      if (!BILL_IS_ISSUED.has(b.status)) return false;
      const docDate = b.date || '';
      if (docDate && docDate > end) return false;
      return true;
    });

    const totalBilledCents = vendorBills.reduce((sum, b) => {
      return sum + toBaseCents(b.amountCents || 0, b.exchangeRate, b.currency, base);
    }, 0);

    const custVendorCredits = vendorCredits.filter(vc => {
      if (vc.vendorId !== vendorId) return false;
      if (vc.status === 'void' || vc.status === 'draft') return false;
      const docDate = vc.date || '';
      if (docDate && docDate > end) return false;
      return true;
    });

    const totalVendorCreditsCents = creditsTaken(custVendorCredits, end, inBooks, settled);

    const vendorPayments = payments.filter(p => {
      if (p.contactId !== vendorId) return false;
      if (p.direction === 'received') return false;
      return paymentCounted(p, end);
    });

    const totalPaidCents = paymentsTaken(vendorPayments, end, inBooks, settled, (payment, own) => paymentTakenInBooks(payment as PaymentForBalance, own, base));

    const openBillsCount = vendorBills.filter(b => b.status !== 'paid').length;
    const balanceCents = totalBilledCents - totalVendorCreditsCents - totalPaidCents;

    return {
      vendorId,
      name: vendor.name || 'Unnamed Vendor',
      email: vendor.email,
      phone: vendor.phone,
      openBillsCount,
      totalBilledCents,
      totalVendorCreditsCents,
      totalPaidCents,
      balanceCents
    };
  }).sort((a, b) => b.balanceCents - a.balanceCents);
}

export interface PartyTransactionRow {
  id: string;
  date: string;
  partyName: string;
  type: string;
  reference: string;
  status: string;
  amountCents: number;
}

export function computeTransactionsByCustomer(
  customers: Customer[] = [],
  invoices: Invoice[] = [],
  payments: Payment[] = [],
  creditNotes: CreditNote[] = [],
  baseCurrency: string,
  startDate?: string,
  endDate?: string,
): PartyTransactionRow[] {
  const base = requireBaseCurrency(baseCurrency);
  const start = startDate || "1970-01-01";
  const end = endDate || "2099-12-31";
  const customerMap = partyTitles(customers);
  const list: PartyTransactionRow[] = [];

  // 1. Invoices (issued only, non-draft, non-void)
  for (const inv of invoices) {
    if (!INVOICE_IS_ISSUED.has(inv.status)) continue;
    const docDate = inv.date || '';
    if (docDate && (docDate < start || docDate > end)) continue;
    const customerName = customerMap.get(inv.customerId) || inv.customerName || 'Unknown Customer';
    list.push({
      id: inv.id,
      date: docDate,
      partyName: customerName,
      type: 'Invoice',
      reference: inv.number || inv.id,
      status: inv.status || 'pending',
      amountCents: toBaseCents(inv.amountCents || 0, inv.exchangeRate, inv.currency, base)
    });
  }

  // 2. Credit Notes
  for (const cn of creditNotes) {
    if (cn.status === 'void' || cn.status === 'draft') continue;
    const docDate = cn.date || '';
    if (docDate && (docDate < start || docDate > end)) continue;
    const customerName = customerMap.get(cn.customerId) || cn.customerName || 'Unknown Customer';
    list.push({
      id: cn.id,
      date: docDate,
      partyName: customerName,
      type: 'Credit Note',
      reference: cn.number || cn.id,
      status: cn.status || 'applied',
      amountCents: -toBaseCents(cn.amountCents || 0, cn.exchangeRate, cn.currency, base)
    });
  }

  // 3. Payments (received)
  for (const pay of payments) {
    if (pay.status === 'void' || pay.status === 'draft' || pay.direction === 'made') continue;
    const docDate = pay.date || '';
    if (docDate && (docDate < start || docDate > end)) continue;
    const customerName = customerMap.get(pay.contactId) || pay.contactName || 'Customer Payment';
    list.push({
      id: pay.id,
      date: docDate,
      partyName: customerName,
      type: 'Payment',
      reference: pay.reference || pay.number || pay.id,
      status: pay.status || 'posted',
      amountCents: -toBaseCents(pay.amountCents || 0, pay.exchangeRate, pay.currency, base)
    });
  }

  return list.sort((a, b) => b.date.localeCompare(a.date));
}

export function computeTransactionsByVendor(
  vendors: Vendor[] = [],
  bills: Bill[] = [],
  payments: Payment[] = [],
  vendorCredits: VendorCredit[] = [],
  baseCurrency: string,
  startDate?: string,
  endDate?: string,
): PartyTransactionRow[] {
  const base = requireBaseCurrency(baseCurrency);
  const start = startDate || "1970-01-01";
  const end = endDate || "2099-12-31";
  const vendorMap = partyTitles(vendors);
  const list: PartyTransactionRow[] = [];

  // 1. Bills (issued only, non-draft, non-void)
  for (const bill of bills) {
    if (!BILL_IS_ISSUED.has(bill.status)) continue;
    const docDate = bill.date || '';
    if (docDate && (docDate < start || docDate > end)) continue;
    const vendorName = vendorMap.get(bill.vendorId) || bill.vendorName || 'Unknown Vendor';
    list.push({
      id: bill.id,
      date: docDate,
      partyName: vendorName,
      type: 'Bill',
      reference: bill.number || bill.id,
      status: bill.status || 'pending',
      amountCents: toBaseCents(bill.amountCents || 0, bill.exchangeRate, bill.currency, base)
    });
  }

  // 2. Vendor Credits
  for (const vc of vendorCredits) {
    if (vc.status === 'void' || vc.status === 'draft') continue;
    const docDate = vc.date || '';
    if (docDate && (docDate < start || docDate > end)) continue;
    const vendorName = vendorMap.get(vc.vendorId) || vc.vendorName || 'Unknown Vendor';
    list.push({
      id: vc.id,
      date: docDate,
      partyName: vendorName,
      type: 'Vendor Credit',
      reference: vc.number || vc.id,
      status: vc.status || 'applied',
      amountCents: -toBaseCents(vc.amountCents || 0, vc.exchangeRate, vc.currency, base)
    });
  }

  // 3. Payments made
  for (const pay of payments) {
    if (pay.status === 'void' || pay.status === 'draft' || pay.direction === 'received') continue;
    const docDate = pay.date || '';
    if (docDate && (docDate < start || docDate > end)) continue;
    const vendorName = vendorMap.get(pay.contactId) || pay.contactName || 'Supplier Payment';
    list.push({
      id: pay.id,
      date: docDate,
      partyName: vendorName,
      type: 'Vendor Payment',
      reference: pay.reference || pay.number || pay.id,
      status: pay.status || 'posted',
      amountCents: -toBaseCents(pay.amountCents || 0, pay.exchangeRate, pay.currency, base)
    });
  }

  return list.sort((a, b) => b.date.localeCompare(a.date));
}

export interface ContactBalanceSummaryRow {
  key: string;
  name: string;
  email?: string;
  customerId?: string;
  vendorId?: string;
  /** What the contact owes us (customer balance), base currency. */
  receivableCents: number;
  /** What we owe the contact (vendor balance), base currency. */
  payableCents: number;
  /** receivable − payable: positive, they owe us on balance; negative, we owe them. */
  netCents: number;
}

const emailKey = (email?: string) => (email || '').trim().toLowerCase();
const nameKey = (name: string) => name.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Contact Balance Summary (J-03): customers and vendors in one list. A business that is both is one
 * row with both balances and the net: matched by email, or by name (case and spacing ignored, any
 * script) when one of the two has no email. Built from the two balance summaries, so it follows
 * their rules (issued documents, credits, payments, as-of date, base currency).
 */
export function computeContactBalanceSummary(
  customerRows: CustomerBalanceSummaryRow[],
  vendorRows: VendorBalanceSummaryRow[]
): ContactBalanceSummaryRow[] {
  const rows: ContactBalanceSummaryRow[] = customerRows.map(c => ({
    key: `customer:${c.customerId}`, name: c.name, email: c.email, customerId: c.customerId,
    receivableCents: c.balanceCents, payableCents: 0, netCents: 0,
  }));
  for (const v of vendorRows) {
    const open = rows.filter(r => r.customerId && !r.vendorId);
    const match = (emailKey(v.email) && open.find(r => emailKey(r.email) === emailKey(v.email)))
      || open.find(r => nameKey(r.name) === nameKey(v.name) && (!emailKey(r.email) || !emailKey(v.email)));
    if (match) {
      match.vendorId = v.vendorId;
      match.payableCents = v.balanceCents;
      match.email = match.email || v.email;
    } else {
      rows.push({ key: `vendor:${v.vendorId}`, name: v.name, email: v.email, vendorId: v.vendorId, receivableCents: 0, payableCents: v.balanceCents, netCents: 0 });
    }
  }
  return rows
    .map(r => ({ ...r, netCents: r.receivableCents - r.payableCents }))
    .sort((a, b) => Math.abs(b.netCents) - Math.abs(a.netCents) || a.name.localeCompare(b.name));
}
