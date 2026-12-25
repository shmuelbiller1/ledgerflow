/**
 * C-44 & C-59: One return row and box breakdown per tax registration in force for the period.
 * Uses `israelVatReturnWithBoxes` for Israeli VAT registrations and `usSalesTaxReturn` +
 * `usSalesTaxReturnBoxes` for US state sales-tax permits, and compares against any filed copy via
 * `filedRegistrationChanges`. Pure and read-only.
 */
import { COUNTED_PURCHASES, COUNTED_SALES, type TaxReturnBox } from '../taxCodes';
import { filedRegistrationChanges, type FiledReturnChange } from './filedReturns';
import { belongsTo, documentEntityLabels, israelVatReturnWithBoxes, type IlVatDocument, type IlVatReturn } from './ilVatReturn';
import {
  placeState,
  registrationKey,
  registrationsOn,
  withSellersOfCredits,
  resolveSellerProfile,
  type FilingFrequency,
  type RegistrationKind,
  type TaxPlace,
  type TaxProfiles,
  type TaxRegistration,
} from './profile';
import {
  usSaleDestination,
  usSalesTaxReturn,
  usSalesTaxReturnBoxes,
  type UsSalesDocument,
  type UsSalesTaxReturn,
} from './usSalesTaxReturn';

export type RegistrationReturnStatus = 'open' | 'ready' | 'filed';
export type RegistrationReturnEngine = 'il_vat' | 'us_sales_tax' | 'schedule_only';

export interface FiledTaxReturnRecord {
  id?: string;
  startDate: string;
  endDate: string;
  registration?: string;
  kind?: string;
  filedAt?: string;
  reference?: string;
  boxes?: TaxReturnBox[];
}

export interface RegistrationReturnRow {
  key: string;
  holderLabel: string;
  kind: RegistrationKind;
  number: string;
  place: TaxPlace;
  filing?: FilingFrequency;
  engine: RegistrationReturnEngine;
  /** The currency in which `netPayableCents`, `boxes`, and return breakdown amounts are expressed. */
  outputCurrency: string;
  status: RegistrationReturnStatus;
  documentCount: number;
  netPayableCents: number | null;
  boxes: TaxReturnBox[];
  ilVat?: IlVatReturn;
  usSales?: UsSalesTaxReturn;
  /** Non-USD documents on a US state permit with no USD exchange rate recorded yet. */
  unconvertedCount: number;
  filedCopy?: FiledTaxReturnRecord;
  changesSinceFiling: FiledReturnChange[] | null;
}

export interface BuildRegistrationReturnsInput {
  profiles: TaxProfiles | null | undefined;
  order: string[];
  startDate: string;
  endDate: string;
  baseCurrency: string;
  invoices: IlVatDocument[];
  creditNotes: IlVatDocument[];
  bills: IlVatDocument[];
  vendorCredits: IlVatDocument[];
  usInvoices: UsSalesDocument[];
  usCreditNotes: UsSalesDocument[];
  customers: Array<{ id: string; metadata?: unknown }>;
  filedReturns?: FiledTaxReturnRecord[] | null;
  /** True when required collections are capped/failed or filed-return status could not be loaded. */
  provisional?: boolean;
}

function inForceInPeriod(reg: TaxRegistration, startDate: string, endDate: string): boolean {
  return (!reg.validFrom || reg.validFrom <= endDate) && (!reg.validTo || startDate <= reg.validTo);
}

export function listActiveRegistrations(
  profiles: TaxProfiles | null | undefined,
  startDate: string,
  endDate: string,
): Array<{ key: string; holderLabel: string; registration: TaxRegistration }> {
  if (!profiles) return [];
  const seen = new Set<string>();
  const out: Array<{ key: string; holderLabel: string; registration: TaxRegistration }> = [];

  const visit = (holderLabel: string, regs: TaxRegistration[] | undefined) => {
    for (const reg of regs || []) {
      if (!inForceInPeriod(reg, startDate, endDate)) continue;
      const key = registrationKey(reg);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ key, holderLabel, registration: reg });
    }
  };

  if (profiles.books) visit(profiles.books.name || 'Books', profiles.books.registrations);
  for (const [label, profile] of Object.entries(profiles.labels || {}).sort(([a], [b]) => a.localeCompare(b))) {
    visit(profile.name || label, profile.registrations);
  }
  return out;
}

function isBookConverted(doc: IlVatDocument, bookCurrency: string): boolean {
  const docCurrency = String(doc.currency || bookCurrency).trim().toUpperCase();
  if (docCurrency === bookCurrency) return true;
  return typeof doc.exchangeRate === 'number' && Number.isFinite(doc.exchangeRate) && doc.exchangeRate > 0;
}

function countUnconvertedIlDocs(
  registration: string,
  input: BuildRegistrationReturnsInput,
  bookCurrency: string,
): number {
  let count = 0;
  const check = (docs: IlVatDocument[], countedStatuses: ReadonlySet<string>) => {
    for (const doc of docs) {
      const date = String(doc.date || doc.issueDate || '').slice(0, 10);
      if (!countedStatuses.has(String(doc.status)) || date < input.startDate || date > input.endDate) continue;
      if (!belongsTo(doc, input.profiles, input.order, registration)) continue;
      if (!isBookConverted(doc, bookCurrency)) {
        count++;
      }
    }
  };
  check(input.invoices, COUNTED_SALES);
  check(input.creditNotes, COUNTED_SALES);
  check(input.bills, COUNTED_PURCHASES);
  check(input.vendorCredits, COUNTED_PURCHASES);
  return count;
}

function normalizeUsSalesDoc(doc: UsSalesDocument, bookCurrency: string): UsSalesDocument | null {
  const docCurrency = String(doc.currency || bookCurrency).trim().toUpperCase();
  if (docCurrency === 'USD') {
    // Document figures are already in USD cents; strip any USD -> bookCurrency exchangeRate so
    // usSalesTaxReturn never re-applies a non-USD book rate (e.g. USD -> JPY 150) as if converting to USD.
    return { ...doc, currency: 'USD', exchangeRate: undefined };
  }
  if (bookCurrency === 'USD' && typeof doc.exchangeRate === 'number' && Number.isFinite(doc.exchangeRate) && doc.exchangeRate > 0) {
    // On USD books, doc.exchangeRate converts docCurrency -> USD directly.
    return { ...doc, currency: docCurrency, exchangeRate: doc.exchangeRate };
  }
  // On non-USD books, doc.exchangeRate targets bookCurrency rather than USD, so USD conversion is unavailable.
  return null;
}

function effectiveEntityLabels(
  doc: (UsSalesDocument & { items?: unknown; splits?: unknown }) | undefined,
): Record<string, string> | undefined {
  if (!doc) return undefined;
  const labels = documentEntityLabels(doc);
  return labels && Object.keys(labels).length > 0 ? labels : undefined;
}

function resolveFiledCopyForRegistration(
  filedList: FiledTaxReturnRecord[],
  key: string,
  kind: RegistrationKind,
  startDate: string,
  endDate: string,
  counts: { vat: number; salesTax: number; indirect: number },
): FiledTaxReturnRecord | undefined {
  const exact = filedList.find(r => r.registration === key && r.startDate === startDate && r.endDate === endDate);
  if (exact) return exact;
  if (kind !== 'vat' && kind !== 'sales_tax') return undefined;
  return filedList.find(r => {
    if (r.registration || r.startDate !== startDate || r.endDate !== endDate) return false;
    if (r.kind === 'vat') return kind === 'vat' && counts.vat === 1;
    if (r.kind === 'sales_tax') return kind === 'sales_tax' && counts.salesTax === 1;
    return !r.kind && counts.indirect === 1;
  });
}

function countUnconvertedUsDocs(
  registration: string,
  input: Pick<BuildRegistrationReturnsInput, 'profiles' | 'order' | 'startDate' | 'endDate' | 'usInvoices' | 'usCreditNotes' | 'customers'>,
  bookCurrency: string,
): number {
  const permitState = /^sales_tax:US-([A-Z0-9]{1,3})[:-]/.exec(registration)?.[1] || '';
  const invoicesById = new Map(input.usInvoices.filter(i => i.id).map(i => [i.id, i]));
  const customersById = new Map(input.customers.map(c => [c.id, c]));
  let count = 0;
  const check = (docs: UsSalesDocument[], isCredit: boolean) => {
    for (const doc of docs) {
      const date = String(doc.date || doc.issueDate || '').slice(0, 10);
      if (!COUNTED_SALES.has(String(doc.status)) || date < input.startDate || date > input.endDate) continue;
      const parent = isCredit && doc.invoiceId ? invoicesById.get(doc.invoiceId) : undefined;
      const seller = resolveSellerProfile(
        input.profiles,
        effectiveEntityLabels(doc) || effectiveEntityLabels(parent),
        input.order,
      );
      if (!registrationsOn(seller, 'sales_tax', date).some(r => registrationKey(r) === registration)) continue;
      const customer = doc.customerId ? customersById.get(doc.customerId) : undefined;
      const destination = usSaleDestination(doc, parent, customer, placeState(seller.place));
      if (destination.abroad) continue;
      if (destination.state && destination.state !== permitState) continue;
      if (normalizeUsSalesDoc(doc, bookCurrency) === null) {
        count++;
      }
    }
  };
  check(input.usInvoices, false);
  check(input.usCreditNotes, true);
  return count;
}

/**
 * A US state return in dollars, the way both the Tax returns screen and filing (`tax.file`, taxReturnService)
 * build it: each document is put in USD (a USD document as it is, another currency only with its rate to USD
 * on USD books), a credit note takes its invoice's place and seller, and the documents that cannot be put in
 * USD are counted, not filed as if they were dollars (AI #2's note, 2 Dec: filing used the raw documents).
 */
export function prepareUsSalesTaxReturn(
  registration: string,
  input: Pick<BuildRegistrationReturnsInput, 'profiles' | 'order' | 'startDate' | 'endDate' | 'usInvoices' | 'usCreditNotes' | 'customers'>,
  bookCurrency: string,
): { usSales: UsSalesTaxReturn; unconvertedCount: number } {
  const unconvertedCount = countUnconvertedUsDocs(registration, input, bookCurrency);
  const rawInvoicesById = new Map(input.usInvoices.filter(i => i.id).map(i => [i.id, i]));
  const usdInvoices = input.usInvoices
    .map(doc => normalizeUsSalesDoc(doc, bookCurrency))
    .filter((doc): doc is UsSalesDocument => doc !== null);
  const usdInvoiceIds = new Set(usdInvoices.map(i => i.id));
  const usdCreditNotes = input.usCreditNotes
    .map(doc => {
      const normalized = normalizeUsSalesDoc(doc, bookCurrency);
      if (!normalized) return null;
      if (!normalized.invoiceId || usdInvoiceIds.has(normalized.invoiceId)) return normalized;
      const parent = rawInvoicesById.get(normalized.invoiceId);
      if (!parent) return normalized;
      const ownLabels = effectiveEntityLabels(normalized);
      const inheritedLabels = ownLabels ?? effectiveEntityLabels(parent) ?? normalized.dimensions ?? parent.dimensions;
      return {
        ...normalized,
        customerId: normalized.customerId ?? parent.customerId,
        dimensions: inheritedLabels,
        shippingAddress: normalized.shippingAddress ?? parent.shippingAddress,
        metadata: normalized.metadata?.taxPlace || !parent.metadata?.taxPlace
          ? normalized.metadata
          : { ...(normalized.metadata || {}), taxPlace: parent.metadata.taxPlace },
      };
    })
    .filter((doc): doc is UsSalesDocument => doc !== null);
  const usSales = usSalesTaxReturn({
    registration,
    profiles: input.profiles,
    order: input.order,
    invoices: usdInvoices,
    creditNotes: usdCreditNotes,
    customers: input.customers,
    startDate: input.startDate,
    endDate: input.endDate,
  });
  return { usSales, unconvertedCount };
}

export function buildReturnsByRegistration(given: BuildRegistrationReturnsInput): RegistrationReturnRow[] {
  const input = withSellersOfCredits(given);
  const active = listActiveRegistrations(input.profiles, input.startDate, input.endDate);
  const filedList = input.filedReturns || [];
  const bookCurrency = input.baseCurrency.trim().toUpperCase();
  const vatCount = active.filter(a => a.registration.kind === 'vat').length;
  const salesTaxCount = active.filter(a => a.registration.kind === 'sales_tax').length;
  const regCounts = { vat: vatCount, salesTax: salesTaxCount, indirect: vatCount + salesTaxCount };

  return active.map(({ key, holderLabel, registration }) => {
    const filedCopy = resolveFiledCopyForRegistration(
      filedList,
      key,
      registration.kind,
      input.startDate,
      input.endDate,
      regCounts,
    );
    const country = String(registration.place?.country || '').toUpperCase();
    const state = placeState(registration.place);

    if (registration.kind === 'vat' && country === 'IL') {
      const unconvertedCount = countUnconvertedIlDocs(key, input, bookCurrency);
      const computed = israelVatReturnWithBoxes({
        registration: key,
        profiles: input.profiles,
        order: input.order,
        invoices: input.invoices.filter(doc => isBookConverted(doc, bookCurrency)),
        creditNotes: input.creditNotes.filter(doc => isBookConverted(doc, bookCurrency)),
        bills: input.bills.filter(doc => isBookConverted(doc, bookCurrency)),
        vendorCredits: input.vendorCredits.filter(doc => isBookConverted(doc, bookCurrency)),
        startDate: input.startDate,
        endDate: input.endDate,
        baseCurrency: bookCurrency,
      });
      const incomplete = Boolean(input.provisional) || unconvertedCount > 0;
      const changesSinceFiling = incomplete
        ? null
        : filedRegistrationChanges(filedList, input.startDate, input.endDate, key, computed.boxes);
      const status: RegistrationReturnStatus = filedCopy ? 'filed' : incomplete ? 'open' : 'ready';
      return {
        key,
        holderLabel,
        kind: registration.kind,
        number: registration.number,
        place: registration.place,
        filing: registration.filing,
        engine: 'il_vat',
        outputCurrency: bookCurrency,
        status,
        documentCount: computed.return.documentCount,
        netPayableCents: computed.return.toPayCents,
        boxes: computed.boxes,
        ilVat: computed.return,
        unconvertedCount,
        filedCopy,
        changesSinceFiling,
      };
    }

    if (registration.kind === 'sales_tax' && country === 'US' && Boolean(state)) {
      const { usSales, unconvertedCount } = prepareUsSalesTaxReturn(key, input, bookCurrency);
      const boxes = usSalesTaxReturnBoxes(usSales);
      const hasUnplaced = usSales.unplaced.documentCount > 0;
      const incomplete = Boolean(input.provisional) || unconvertedCount > 0 || hasUnplaced;
      const changesSinceFiling = incomplete
        ? null
        : filedRegistrationChanges(filedList, input.startDate, input.endDate, key, boxes);
      const status: RegistrationReturnStatus = filedCopy
        ? 'filed'
        : incomplete
          ? 'open'
          : 'ready';
      return {
        key,
        holderLabel,
        kind: registration.kind,
        number: registration.number,
        place: registration.place,
        filing: registration.filing,
        engine: 'us_sales_tax',
        outputCurrency: 'USD',
        status,
        documentCount: usSales.documentCount,
        netPayableCents: usSales.taxCollectedCents,
        boxes,
        usSales,
        unconvertedCount,
        filedCopy,
        changesSinceFiling,
      };
    }

    return {
      key,
      holderLabel,
      kind: registration.kind,
      number: registration.number,
      place: registration.place,
      filing: registration.filing,
      engine: 'schedule_only',
      outputCurrency: bookCurrency,
      status: filedCopy ? 'filed' : 'open',
      documentCount: 0,
      netPayableCents: null,
      boxes: [],
      unconvertedCount: 0,
      filedCopy,
      changesSinceFiling: null,
    };
  });
}
