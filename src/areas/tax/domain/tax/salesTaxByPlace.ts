/**
 * C-45: Sales tax by place — taxable, exempt, and tax collected per country / state / county / city.
 *
 * Destination precedence matches AF-004 (`usSalesTaxReturn.ts`):
 * 1. `doc.metadata.taxPlace` (the destination snapshot recorded on the sale)
 * 2. `doc.shippingAddress` (`country`, `state`, `county`, `city`)
 * 3. (credit note) `invoice.metadata.taxPlace`, then `invoice.shippingAddress`
 * 4. `customer.metadata.taxPlace`
 * 5. Seller profile place when no destination is recorded anywhere (over-the-counter sale);
 *    an incomplete US place with no state is never guessed and lands in `unplaced`.
 *
 * Amounts are converted to `baseCurrency` via `convertMinorUnits` when a positive `exchangeRate`
 * is recorded; foreign-currency documents with no `exchangeRate` are isolated in `unconvertedForeign`
 * rather than mixed into `baseCurrency`. Pure and read-only.
 */
import { convertMinorUnits } from '../../../../lib/currencyMinorUnits';
import { COUNTED_SALES } from '../taxCodes';
import { exemptionOn } from '../taxExemption';
import { taxReturnDocument, type TaxableDocument } from '../../../../lib/taxReturnDocs';
import { documentEntityLabels } from './ilVatReturn';
import { placeState, resolveSellerProfile, type TaxPlace, type TaxProfiles } from './profile';

export interface SalesTaxPlaceAddress {
  country?: string;
  state?: string;
  region?: string;
  county?: string;
  city?: string;
}

export interface SalesTaxByPlaceDocument extends TaxableDocument {
  customerId?: string;
  dimensions?: Record<string, string>;
  items?: unknown;
  invoiceId?: string;
  metadata?: { taxPlace?: TaxPlace | null } & Record<string, unknown>;
  shippingAddress?: SalesTaxPlaceAddress | null;
}

export interface SalesTaxPlaceRow {
  key: string;
  country: string;
  state: string;
  county: string;
  city: string;
  grossSalesCents: number;
  taxableSalesCents: number;
  exemptSalesCents: number;
  taxCollectedCents: number;
  documentCount: number;
  sampleInvoiceId: string | null;
}

export interface SalesTaxByPlaceResult {
  rows: SalesTaxPlaceRow[];
  totals: {
    grossSalesCents: number;
    taxableSalesCents: number;
    exemptSalesCents: number;
    taxCollectedCents: number;
    documentCount: number;
  };
  unplaced: {
    documentCount: number;
    netCents: number;
    taxCents: number;
  };
  unconvertedForeign: {
    documentCount: number;
    currencies: string[];
  };
}

function cleanText(value: string | undefined): string {
  return String(value || '').trim();
}

function normalizeAddress(addr: SalesTaxPlaceAddress | TaxPlace | null | undefined): TaxPlace | undefined {
  if (!addr || typeof addr !== 'object') return undefined;
  const country = cleanText(addr.country).toUpperCase();
  const state = placeState(addr);
  const county = cleanText(addr.county);
  const city = cleanText(addr.city);
  if (!country && !state && !county && !city) return undefined;
  return {
    country: country || (state ? 'US' : ''),
    ...(state ? { state } : {}),
    ...(county ? { county } : {}),
    ...(city ? { city } : {}),
  };
}

function resolveSalePlace(
  doc: SalesTaxByPlaceDocument,
  invoice: SalesTaxByPlaceDocument | undefined,
  customer: { metadata?: unknown } | undefined,
  sellerPlace: TaxPlace | undefined,
): TaxPlace | null {
  const custPlace = (customer?.metadata as { taxPlace?: TaxPlace | null } | undefined)?.taxPlace;
  const candidates = [
    normalizeAddress(doc.metadata?.taxPlace),
    normalizeAddress(doc.shippingAddress),
    normalizeAddress(invoice?.metadata?.taxPlace),
    normalizeAddress(invoice?.shippingAddress),
    normalizeAddress(custPlace),
  ].filter((p): p is TaxPlace => Boolean(p));

  if (candidates.length === 0) {
    const fallback = normalizeAddress(sellerPlace);
    if (!fallback || !fallback.country) return null;
    if (fallback.country === 'US' && !placeState(fallback)) return null;
    return fallback;
  }

  // Prefer the first candidate that is either non-US with a country, or US with a concrete state.
  const usable = candidates.find(p => p.country && (p.country !== 'US' || Boolean(placeState(p))));
  return usable || null;
}

function convertToBook(
  cents: number,
  docCurrency: string | undefined,
  exchangeRate: number | undefined,
  baseCurrency: string,
): number | null {
  const from = cleanText(docCurrency).toUpperCase() || baseCurrency.toUpperCase();
  const to = baseCurrency.toUpperCase();
  if (from === to) return Math.round(cents);
  if (exchangeRate && exchangeRate > 0) return convertMinorUnits(cents, exchangeRate, from, to);
  return null;
}

export function computeSalesTaxByPlace(input: {
  invoices: SalesTaxByPlaceDocument[];
  creditNotes?: SalesTaxByPlaceDocument[];
  customers?: Array<{ id: string; metadata?: unknown }>;
  profiles?: TaxProfiles | null;
  order?: string[];
  startDate: string;
  endDate: string;
  baseCurrency: string;
  countryFilter?: string;
}): SalesTaxByPlaceResult {
  const order = input.order && input.order.length > 0 ? input.order : ['world'];
  const customerMap = new Map((input.customers || []).map(c => [c.id, c]));
  const invoiceMap = new Map(input.invoices.filter(i => i.id).map(i => [String(i.id), i]));
  const buckets = new Map<string, SalesTaxPlaceRow>();
  const filterCountry = cleanText(input.countryFilter).toUpperCase();

  const unplaced = { documentCount: 0, netCents: 0, taxCents: 0 };
  const unconvertedCurrencies = new Set<string>();
  let unconvertedCount = 0;

  const visit = (docs: SalesTaxByPlaceDocument[] | undefined, sign: 1 | -1) => {
    for (const doc of docs || []) {
      const date = String(doc.date || doc.issueDate || '').slice(0, 10);
      if (!COUNTED_SALES.has(String(doc.status)) || date < input.startDate || date > input.endDate) continue;

      const figures = taxReturnDocument(doc);
      const netBook = convertToBook(figures.netCents, doc.currency, doc.exchangeRate, input.baseCurrency);
      const taxBook = convertToBook(figures.taxCents, doc.currency, doc.exchangeRate, input.baseCurrency);
      if (netBook === null || taxBook === null) {
        unconvertedCount++;
        unconvertedCurrencies.add(cleanText(doc.currency).toUpperCase() || 'UNKNOWN');
        continue;
      }

      const invoice = sign === -1 && doc.invoiceId ? invoiceMap.get(String(doc.invoiceId)) : undefined;
      const seller = resolveSellerProfile(
        input.profiles,
        documentEntityLabels(doc) || (invoice ? documentEntityLabels(invoice) : undefined),
        order,
      );
      const customer = doc.customerId ? customerMap.get(doc.customerId) : undefined;
      const place = resolveSalePlace(doc, invoice, customer, seller.place);

      const signedNet = sign * netBook;
      const signedTax = sign * taxBook;

      if (!place || !place.country) {
        unplaced.documentCount++;
        unplaced.netCents += signedNet;
        unplaced.taxCents += signedTax;
        continue;
      }

      const country = place.country.toUpperCase();
      if (filterCountry && filterCountry !== 'ALL' && country !== filterCountry) continue;

      const state = placeState(place);
      const county = cleanText(place.county);
      const city = cleanText(place.city);
      const key = `${country}|${state}|${county.toLowerCase()}|${city.toLowerCase()}`;

      const hasTax = figures.taxCents !== 0;
      const savedTreatment = cleanText(doc.taxTreatment);
      let isExempt: boolean;
      if (hasTax) {
        isExempt = false;
      } else if (savedTreatment) {
        isExempt = savedTreatment !== 'standard' && savedTreatment !== 'reduced';
      } else {
        const certified = exemptionOn(customer, date)?.state === 'exempt';
        isExempt = certified || figures.taxCents === 0;
      }

      const existing = buckets.get(key) ?? {
        key,
        country,
        state,
        county,
        city,
        grossSalesCents: 0,
        taxableSalesCents: 0,
        exemptSalesCents: 0,
        taxCollectedCents: 0,
        documentCount: 0,
        sampleInvoiceId: null,
      };
      existing.grossSalesCents += signedNet;
      if (isExempt) existing.exemptSalesCents += signedNet;
      else existing.taxableSalesCents += signedNet;
      existing.taxCollectedCents += signedTax;
      existing.documentCount += 1;
      if (sign === 1 && doc.id && !existing.sampleInvoiceId) existing.sampleInvoiceId = String(doc.id);
      buckets.set(key, existing);
    }
  };

  visit(input.invoices, 1);
  visit(input.creditNotes, -1);

  const rows = [...buckets.values()].sort((a, b) =>
    a.country.localeCompare(b.country) ||
    a.state.localeCompare(b.state) ||
    a.county.localeCompare(b.county) ||
    a.city.localeCompare(b.city),
  );

  const totals = rows.reduce(
    (acc, r) => ({
      grossSalesCents: acc.grossSalesCents + r.grossSalesCents,
      taxableSalesCents: acc.taxableSalesCents + r.taxableSalesCents,
      exemptSalesCents: acc.exemptSalesCents + r.exemptSalesCents,
      taxCollectedCents: acc.taxCollectedCents + r.taxCollectedCents,
      documentCount: acc.documentCount + r.documentCount,
    }),
    { grossSalesCents: 0, taxableSalesCents: 0, exemptSalesCents: 0, taxCollectedCents: 0, documentCount: 0 },
  );

  return {
    rows,
    totals,
    unplaced,
    unconvertedForeign: {
      documentCount: unconvertedCount,
      currencies: [...unconvertedCurrencies].sort((a, b) => a.localeCompare(b)),
    },
  };
}
