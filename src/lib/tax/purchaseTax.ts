/**
 * Whether the tax a supplier charged can be claimed back (#1319 ANY-10). Where there is VAT or GST a business claims it back,
 * so it is kept apart from the cost. Sales tax in the United States cannot be claimed back: it is part of what the thing
 * cost, and it never lowers the sales tax the business collected and owes. One rule for posting, tax reports and checks.
 * Pure. The place comes from the tax profile of the document's company or branch, then the books'.
 */
import { calculateDocumentTax, type DocumentTaxInput } from '../documentMath';
import { documentEntityLabels, registrationsOn, resolveSellerProfile, type TaxProfile, type TaxProfiles } from '../../areas/tax/domain/tax/profile';

export interface PurchaseTaxBooks {
  taxProfiles?: unknown;
  dimensions?: unknown;
  currency?: unknown;
  timezone?: unknown;
  country?: unknown;
}
export type PurchaseTaxDocument = Parameters<typeof documentEntityLabels>[0] & {
  date?: string; issueDate?: string; taxBreakdown?: unknown; taxRecoverable?: boolean;
  amountCents?: number; taxAmountCents?: number; taxRate?: number; taxCodeId?: string; taxRateName?: string;
};

/** The type of an entry that corrects the tax of a document, and how a bill's entry names its tax line. */
export const TAX_ADJUSTMENT_TYPE = 'tax-adjustment';
export const isBillTaxLine = (description: string | null | undefined) => /^Input tax (?:recoverable on|—) Bill /.test(description || '');

const US_TIME_ZONE = /^(?:US\/|America\/(?:New_York|Detroit|Chicago|Menominee|Denver|Boise|Phoenix|Los_Angeles|Anchorage|Juneau|Sitka|Nome|Adak|Indiana\/|Kentucky\/|North_Dakota\/)|Pacific\/Honolulu$)/;
const SUBNATIONAL = new Set(['state', 'county', 'city', 'district']);
const upper = (value: unknown) => (typeof value === 'string' ? value.trim().toUpperCase() : '');

/** The seller profile of the document's company or branch, else the books'. */
function buyerOf(books: PurchaseTaxBooks, doc: PurchaseTaxDocument): TaxProfile {
  const axes = Array.isArray(books.dimensions) ? books.dimensions as Array<{ id?: string; isWorld?: boolean }> : [];
  return resolveSellerProfile(books.taxProfiles as TaxProfiles | undefined, documentEntityLabels(doc), [axes.find(axis => axis.isWorld)?.id || 'world']);
}

/** The country the buyer lives under; '' when the books never say and nothing shows it. */
function countryOf(books: PurchaseTaxBooks, buyer: TaxProfile): string {
  const registered = buyer.registrations?.find(r => r.kind === 'vat' || r.kind === 'sales_tax')?.place.country;
  const said = upper(buyer.place?.country) || upper(registered) || upper(books.country);
  if (said) return said;
  // books in dollars, kept on a United States clock, that never filled in a tax profile
  return upper(books.currency) === 'USD' && typeof books.timezone === 'string' && US_TIME_ZONE.test(books.timezone) ? 'US' : '';
}

/** The bill itself says its tax is a state's or a city's sales tax. */
const saysSalesTax = (doc: PurchaseTaxDocument) => Array.isArray(doc.taxBreakdown)
  && (doc.taxBreakdown as Array<{ name?: unknown; level?: unknown }>).some(part => /sales\s+tax/i.test(String(part?.name ?? '')) || SUBNATIONAL.has(String(part?.level)));

/**
 * False only where the tax is known to be part of the cost; books that say nothing keep it apart, as before. A United
 * States business that is also registered for VAT abroad claims its bills' tax back, except where the bill says it is
 * sales tax.
 */
export function purchaseTaxClaimable(books: PurchaseTaxBooks | null | undefined, doc: PurchaseTaxDocument): boolean {
  // F-11: a bill may say for itself whether its tax is recoverable; old bills without it keep the rule below.
  if (typeof doc.taxRecoverable === 'boolean') return doc.taxRecoverable;
  const known = books ?? {};
  const buyer = buyerOf(known, doc);
  if (countryOf(known, buyer) !== 'US') return true;
  const day = String(doc.date || doc.issueDate || '').slice(0, 10) || '9999-12-31';
  return registrationsOn(buyer, 'vat', day).length > 0 && !saysSalesTax(doc);
}

/** The part of a purchase's tax that is not cost, in the document's own currency. */
export function claimableTaxCents(books: PurchaseTaxBooks | null | undefined, doc: PurchaseTaxDocument & DocumentTaxInput): number {
  return purchaseTaxClaimable(books, doc) ? calculateDocumentTax(doc) : 0;
}
