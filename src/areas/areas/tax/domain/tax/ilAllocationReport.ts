/**
 * C-62: Pure working-paper builder for Israeli allocation numbers ("חשבוניות ישראל" / מספר הקצאה).
 * Lists counted sales invoices in `[startDate, endDate]` issued by an Israeli seller whose
 * `assessAllocationNumber` status is `required`, `unknown`, or `review` (or that carry a malformed
 * recorded number), with their 9-digit validation state, ILS threshold on the invoice date, and
 * masked buyer VAT identifier.
 * Read-only; manual entry happens on the invoice itself in Sales (no live ITA API).
 */
import { calculateDocumentNet, calculateDocumentTax, type DocumentTaxInput } from '../../../../lib/documentMath';
import { COUNTED_SALES } from '../taxCodes';
import {
  allocationNumberProblem,
  allocationThresholdCents,
  assessAllocationNumber,
  type AllocationAssessment,
  type AllocationStatus,
} from './ilAllocation';
import { documentEntityLabels } from './ilVatReturn';
import { registrationsOn, resolveSellerProfile, type TaxProfiles } from './profile';

export interface IlAllocationInvoiceDoc extends DocumentTaxInput {
  id: string;
  invoiceNumber?: string;
  number?: string;
  customerId?: string;
  customerName?: string;
  status?: string;
  date?: string;
  issueDate?: string;
  currency?: string;
  exchangeRate?: number;
  dimensions?: Record<string, string>;
  items?: unknown;
  allocationNumber?: string;
  metadata?: {
    ilAllocationNumber?: string;
    allocationNumber?: string;
  } & Record<string, unknown>;
}

export interface IlAllocationCustomerDoc {
  id: string;
  name?: string;
  taxId?: string;
  vatNumber?: string;
  metadata?: {
    vatNumber?: string;
    taxId?: string;
  } & Record<string, unknown>;
}

export type AllocationRowState = 'missing' | 'invalid' | 'recorded' | 'unknown' | 'review';

export interface IlAllocationReportRow {
  invoiceId: string;
  invoiceNumber: string;
  customerName: string;
  maskedBuyerVat: string;
  date: string;
  currency: string;
  netCents: number;
  taxCents: number;
  thresholdIlsCents: number;
  assessmentStatus: AllocationStatus;
  reason: AllocationAssessment['reason'];
  recordedNumber: string;
  rowState: AllocationRowState;
}

export interface IlAllocationReportResult {
  rows: IlAllocationReportRow[];
  counts: {
    missingOrInvalid: number;
    unknownOrReview: number;
    complete: number;
  };
}

function readBuyerVat(customer: IlAllocationCustomerDoc | undefined): string {
  if (!customer) return '';
  const cand = customer.metadata?.vatNumber || customer.vatNumber || customer.taxId || customer.metadata?.taxId || '';
  return String(cand).trim();
}

function maskVat(vat: string): string {
  if (!vat) return '';
  const digits = vat.replace(/\s+/g, '');
  if (digits.length <= 4) return digits;
  return `•••${digits.slice(-4)}`;
}

function readRecordedAllocation(doc: IlAllocationInvoiceDoc): string {
  const raw = doc.metadata?.ilAllocationNumber ?? doc.metadata?.allocationNumber ?? doc.allocationNumber ?? '';
  return String(raw).trim();
}

function hasAnyTaxProfiles(profiles: TaxProfiles | null | undefined): boolean {
  if (!profiles) return false;
  if (profiles.books && (profiles.books.place?.country || (profiles.books.registrations || []).length > 0)) {
    return true;
  }
  return Object.keys(profiles.labels || {}).length > 0;
}

function isIsraeliSellerInvoice(
  inv: IlAllocationInvoiceDoc,
  date: string,
  profiles: TaxProfiles | null | undefined,
  order: string[],
  bookCurrency: string,
  recordedNumber: string,
): boolean {
  if (hasAnyTaxProfiles(profiles)) {
    const seller = resolveSellerProfile(profiles, documentEntityLabels(inv), order);
    const sellerCountry = String(seller.place?.country || '').trim().toUpperCase();
    if (sellerCountry === 'IL') return true;
    const hasIlVat = registrationsOn(seller, 'vat', date).some(
      r => String(r.place?.country || '').trim().toUpperCase() === 'IL',
    );
    return hasIlVat;
  }
  const bookCur = String(bookCurrency || '').trim().toUpperCase();
  const invCur = String(inv.currency || '').trim().toUpperCase();
  return bookCur === 'ILS' || invCur === 'ILS' || Boolean(recordedNumber);
}

function resolveIlsExchangeRate(
  currency: string,
  bookCurrency: string,
  rawRate: number | undefined,
): number | undefined {
  if (currency === 'ILS') return undefined;
  // Saved document exchangeRate targets bookCurrency; it is a genuine -> ILS rate only on ILS books.
  if (bookCurrency === 'ILS' && typeof rawRate === 'number' && Number.isFinite(rawRate) && rawRate > 0) {
    return rawRate;
  }
  return undefined;
}

export function buildIlAllocationReport(input: {
  invoices: IlAllocationInvoiceDoc[];
  customers?: IlAllocationCustomerDoc[];
  profiles?: TaxProfiles | null;
  dimensionOrder?: string[];
  startDate: string;
  endDate: string;
  bookCurrency: string;
  includeComplete?: boolean;
}): IlAllocationReportResult {
  const customerMap = new Map((input.customers || []).map(c => [c.id, c]));
  const order = input.dimensionOrder && input.dimensionOrder.length > 0 ? input.dimensionOrder : ['world'];
  const bookCur = String(input.bookCurrency || '').trim().toUpperCase();
  const rows: IlAllocationReportRow[] = [];
  let missingOrInvalid = 0;
  let unknownOrReview = 0;
  let complete = 0;

  for (const inv of input.invoices || []) {
    const date = String(inv.date || inv.issueDate || '').slice(0, 10);
    if (!COUNTED_SALES.has(String(inv.status)) || !date || date < input.startDate || date > input.endDate) continue;

    const recordedNumber = readRecordedAllocation(inv);
    if (!isIsraeliSellerInvoice(inv, date, input.profiles, order, bookCur, recordedNumber)) {
      continue;
    }

    const currency = String(inv.currency || bookCur).trim().toUpperCase();
    const netCents = calculateDocumentNet(inv);
    const taxCents = calculateDocumentTax(inv);
    const customer = inv.customerId ? customerMap.get(inv.customerId) : undefined;
    const buyerVatNumber = readBuyerVat(customer);
    const ilsExchangeRate = resolveIlsExchangeRate(currency, bookCur, inv.exchangeRate);
    const assessment = assessAllocationNumber({
      date,
      netCents,
      taxCents,
      currency,
      exchangeRate: ilsExchangeRate,
      buyerVatNumber,
    });

    const numberInvalid = recordedNumber ? allocationNumberProblem(recordedNumber) !== null : false;
    if (assessment.status === 'not-required' && !numberInvalid) continue;

    let rowState: AllocationRowState;
    if (recordedNumber) {
      if (numberInvalid) {
        rowState = 'invalid';
        missingOrInvalid++;
      } else {
        rowState = 'recorded';
        complete++;
      }
    } else if (assessment.status === 'required') {
      rowState = 'missing';
      missingOrInvalid++;
    } else if (assessment.status === 'unknown') {
      rowState = 'unknown';
      unknownOrReview++;
    } else {
      rowState = 'review';
      unknownOrReview++;
    }

    if (rowState === 'recorded' && !input.includeComplete) continue;

    rows.push({
      invoiceId: inv.id,
      invoiceNumber: inv.number || inv.invoiceNumber || inv.id,
      customerName: inv.customerName || customer?.name || '—',
      maskedBuyerVat: maskVat(buyerVatNumber),
      date,
      currency,
      netCents,
      taxCents,
      thresholdIlsCents: allocationThresholdCents(date) || 0,
      assessmentStatus: assessment.status,
      reason: assessment.reason,
      recordedNumber,
      rowState,
    });
  }

  rows.sort((a, b) => a.date.localeCompare(b.date) || a.invoiceNumber.localeCompare(b.invoiceNumber));

  return {
    rows,
    counts: { missingOrInvalid, unknownOrReview, complete },
  };
}
