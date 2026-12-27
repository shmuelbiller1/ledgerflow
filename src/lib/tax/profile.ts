import { labelIn } from '../canonicalLineDimensions';
import { labelChain, type LabelFamily } from '../../areas/accounting/domain/labelFamily';
import { taxShared } from '../../locales/areas/tax-shared';
import { withholdingRatesProblem, type WithholdingRate } from '../../areas/purchases/domain/withholdingRates';
/**
 * Tax profiles (docs/PLAN.md §6): tax follows the entity, not only the workspace. A profile belongs to
 * the books, or to a label value (an entity, a location, a branch, or another label). It says where that
 * organisation sits and what it is registered for. A label value without its own profile, or without
 * some field, inherits from its parent value (`homes/maui` → `homes`), then from the books.
 * Inheritance stops at a country border (#628): a level in another country gives its name and accounting
 * basis only, never its place, registrations or advance-tax settings, so one country's tax number or
 * city never lands on another country's entity.
 *
 * An invoice line's seller profile comes from the line's labels; with the buyer's place, the item's
 * tax code and any exemption certificate it decides the tax (the rate tables plug in later). Each
 * tax return is built per registration, from the lines whose seller profile carries it.
 * Pure: no store or I/O. Stored on the workspace as `taxProfiles` (server-written; not yet).
 */

/** A place, from the widest to the narrowest. Country is ISO 3166-1 alpha-2; state is the subdivision code (TX, CA). */
export interface TaxPlace {
  country: string;
  state?: string;
  /** Legacy alias for `state` used in seeded/imported records (F-01). */
  region?: string;
  county?: string;
  city?: string;
  /** a special taxing district (transit, stadium) or a special area (Eilat) */
  district?: string;
  postalCode?: string;
}

/** Normalized subdivision code from either `state` or legacy `region` (F-01). */
export function placeState(place: Partial<TaxPlace> | { state?: string; region?: string } | null | undefined): string {
  return String(place?.state || place?.region || '').trim().toUpperCase();
}

export type RegistrationKind =
  | 'vat'             // VAT / GST number (Israel: dealer number, עוסק מורשה)
  | 'sales_tax'       // a US state sales tax permit (or a local one)
  | 'employer'        // an employer number: US EIN or state employer account; Israel withholding file (תיק ניכויים)
  | 'income_tax'      // the company's income tax file
  | 'withholding';    // a certificate for tax withheld at source (Israel ניכוי במקור)

export type FilingFrequency = 'monthly' | 'bimonthly' | 'quarterly' | 'yearly';

export interface TaxRegistration {
  kind: RegistrationKind;
  number: string;
  /** where it is registered: the country, and the state or city for a state or local permit */
  place: TaxPlace;
  filing?: FilingFrequency;
  /** YYYY-MM-DD; none means from the start / no end */
  validFrom?: string;
  validTo?: string;
}

export interface TaxProfile {
  /** shown in lists, e.g. "Acme Texas LLC" */
  name?: string;
  place?: TaxPlace;
  registrations?: TaxRegistration[];
  basis?: 'accrual' | 'cash';
  /** Israel: advance income-tax payment (mikdamot) rate on turnover, as a percentage (e.g. 3.5 for 3.5%) */
  advanceTaxRatePercent?: number;
  /** Israel: advance income-tax payment (mikdamot) filing frequency */
  advanceTaxFrequency?: 'monthly' | 'bimonthly';
}

/** Where profiles are kept: the books' own and one per label value, keyed `dimensionId:nodeId`. */
export interface TaxProfiles {
  books?: TaxProfile;
  labels?: Record<string, TaxProfile>;
  /** the parents and other names of the label values that have something of their own; only the server writes it */
  family?: LabelFamily;
  /** CA-18: named rates of tax withheld at source that many vendors use; saved by themselves, never with the profiles */
  withholdingRates?: WithholdingRate[];
}

export { nodeAncestry } from '../../areas/accounting/domain/labelFamily';

export const labelKey = (dimensionId: string, nodeId: string) => `${dimensionId}:${nodeId}`;

export interface ResolvedProfile extends TaxProfile {
  /** where each field came from, nearest first: label keys, then 'books' */
  from: string[];
  /** levels in another country than this entity: their place, registrations and advance-tax settings were not inherited */
  otherCountry?: string[];
}

/**
 * The seller's profile for a line with these labels. Labels are tried in `order` (put the World /
 * Entity label first); the first label value (or a parent of it) that has a profile wins, and its
 * missing fields come from its parents and then the books. Registrations are not merged across
 * levels: the nearest level that lists any is the one that counts (a Texas LLC files its own
 * returns, not the parent's).
 * The entity's country is the nearest level's that names one. A farther level in a different country
 * (its own, or the one it inherits) passes down only its name and accounting basis.
 */
export function resolveSellerProfile(profiles: TaxProfiles | null | undefined, dimensions: Record<string, string> | null | undefined, order: string[]): ResolvedProfile {
  const chain: Array<[string, TaxProfile]> = [];
  const labels = profiles?.labels || {};
  for (const dimensionId of order) {
    const nodeId = labelIn(dimensions, dimensionId);
    if (!nodeId) continue;
    const found = labelChain(dimensionId, nodeId, profiles?.family).map(id => labelKey(dimensionId, id)).filter(key => labels[key]);
    if (found.length) { found.forEach(key => chain.push([key, labels[key]])); break; }
  }
  if (profiles?.books) chain.push(['books', profiles.books]);
  const out: ResolvedProfile = { from: chain.map(([key]) => key) };
  // each level's country: its own, else the one it would itself inherit from the next level out
  const countries: Array<string | undefined> = [];
  for (let i = chain.length - 1; i >= 0; i--) countries[i] = chain[i][1].place?.country?.trim().toUpperCase() || countries[i + 1];
  const home = countries[0];
  for (const [i, [key, profile]] of chain.entries()) {
    if (out.name === undefined && profile.name) out.name = profile.name;
    if (out.basis === undefined && profile.basis) out.basis = profile.basis;
    if (home && countries[i] && countries[i] !== home) { (out.otherCountry ??= []).push(key); continue; }
    if (out.advanceTaxRatePercent === undefined && profile.advanceTaxRatePercent !== undefined) out.advanceTaxRatePercent = profile.advanceTaxRatePercent;
    if (out.advanceTaxFrequency === undefined && profile.advanceTaxFrequency !== undefined) out.advanceTaxFrequency = profile.advanceTaxFrequency;
    if (out.registrations === undefined && profile.registrations?.length) out.registrations = profile.registrations;
    if (profile.place) {
      const current = out.place;
      // A locality field (county, city, district, postalCode) describes where within a state. It is
      // inherited from a less specific profile only when that profile is in the same state (or
      // region) as the place already resolved, so a Texas branch never picks up a California city
      // or postal code from the books. When neither place names a state there is no mismatch to
      // guard against and the inheritance proceeds as before.
      const localityFields: Array<'county' | 'city' | 'district' | 'postalCode'> = ['county', 'city', 'district', 'postalCode'];
      const currentState = current ? placeState(current) : '';
      const lessState = placeState(profile.place);
      const base: TaxPlace = { ...profile.place };
      if (current) {
        for (const field of localityFields) {
          const currentVal = current[field];
          if (currentVal !== undefined && currentVal !== '') continue; // the nearer place wins below
          const lessVal = profile.place[field];
          if (lessVal === undefined || lessVal === '') continue;
          if (currentState && lessState && currentState !== lessState) delete base[field];
        }
      }
      out.place = { ...base, ...stripEmpty(current) };
    }
  }
  return out;
}

function stripEmpty(place: TaxPlace | undefined): Partial<TaxPlace> {
  if (!place) return {};
  return Object.fromEntries(Object.entries(place).filter(([, v]) => v !== undefined && v !== '')) as Partial<TaxPlace>;
}

/** The registrations of a kind that are in force on `date` (YYYY-MM-DD). */
export function registrationsOn(profile: TaxProfile, kind: RegistrationKind, date: string): TaxRegistration[] {
  return (profile.registrations || []).filter(r => r.kind === kind && (!r.validFrom || r.validFrom <= date) && (!r.validTo || date <= r.validTo));
}

/** A stable key for a registration, to group a return's lines: `vat:IL:514000000`, `sales_tax:US-TX:3200…`. */
export function registrationKey(r: TaxRegistration): string {
  const st = placeState(r.place);
  return `${r.kind}:${r.place.country}${st ? `-${st}` : ''}${r.place.city ? `-${r.place.city}` : ''}:${r.number}`;
}

const KINDS: RegistrationKind[] = ['vat', 'sales_tax', 'employer', 'income_tax', 'withholding'];
const FREQUENCIES: FilingFrequency[] = ['monthly', 'bimonthly', 'quarterly', 'yearly'];
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const text = (v: unknown, max: number) => v === undefined || (typeof v === 'string' && v.trim().length > 0 && v.length <= max);

function placeProblem(place: unknown, where: string): string | null {
  if (place === undefined) return null;
  const p = place as Partial<TaxPlace> | null;
  if (!p || typeof p !== 'object') return taxShared.t('profile.placeNotReadable', { where });
  if (typeof p.country !== 'string' || !/^[A-Z]{2}$/.test(p.country)) return taxShared.t('profile.countryTwoLetterCodeUs', { where });
  if (p.state !== undefined && !/^[A-Z0-9]{1,3}$/.test(String(p.state))) return taxShared.t('profile.stateShortCodeTxCa', { where });
  if (p.region !== undefined && !/^[A-Z0-9]{1,3}$/.test(String(p.region))) return taxShared.t('profile.regionShortCodeTxCa', { where });
  for (const k of ['county', 'city', 'district', 'postalCode'] as const) if (!text(p[k], 80)) return k === 'postalCode' ? taxShared.t('profile.postalCode180Characters', { where }) : taxShared.t('profile.180Characters', { where, k });
  return null;
}

function profileProblem(profile: unknown, where: string): string | null {
  const p = profile as TaxProfile | null;
  if (!p || typeof p !== 'object' || Array.isArray(p)) return taxShared.t('profile.notReadable', { where });
  if (!text(p.name, 120)) return taxShared.t('profile.name1120Characters', { where });
  if (p.basis !== undefined && p.basis !== 'accrual' && p.basis !== 'cash') return taxShared.t('profile.basisAccrualCash', { where });
  if (p.advanceTaxRatePercent !== undefined) {
    if (typeof p.advanceTaxRatePercent !== 'number' || !Number.isFinite(p.advanceTaxRatePercent) || p.advanceTaxRatePercent < 0 || p.advanceTaxRatePercent > 100) {
      return taxShared.t('profile.advanceTaxRatePercentageBetween', { where });
    }
  }
  if (p.advanceTaxFrequency !== undefined && p.advanceTaxFrequency !== 'monthly' && p.advanceTaxFrequency !== 'bimonthly') {
    return taxShared.t('profile.advanceTaxFrequencyMonthlyBimonthly', { where });
  }
  const place = placeProblem(p.place, where);
  if (place) return place;
  if (p.registrations !== undefined) {
    if (!Array.isArray(p.registrations) || p.registrations.length > 30) return taxShared.t('profile.up30Registrations', { where });
    for (const r of p.registrations) {
      if (!r || !KINDS.includes(r.kind)) return taxShared.t('profile.registrationsKindNotKnown', { where });
      if (typeof r.number !== 'string' || !/^[A-Za-z0-9 .\-/]{1,40}$/.test(r.number.trim())) return taxShared.t('profile.registrationNumber140Letters', { where });
      const rp = placeProblem(r.place, `${where}, registration ${r.number}`);
      if (rp || !r.place) return rp || taxShared.t('profile.registrationNeedsItsPlace', { where, number: r.number });
      if (r.filing !== undefined && !FREQUENCIES.includes(r.filing)) return taxShared.t('profile.registrationHasUnknownFilingFrequency', { where, number: r.number });
      for (const d of [r.validFrom, r.validTo]) if (d !== undefined && !YMD.test(String(d))) return taxShared.t('profile.registrationHasDateNotYyyy', { where, number: r.number });
      if (r.validFrom && r.validTo && r.validFrom > r.validTo) return taxShared.t('profile.registrationEndsBeforeStarts', { where, number: r.number });
    }
  }
  return null;
}

/** What is wrong with profiles sent to be saved, or null. */
export function taxProfilesProblem(value: unknown): string | null {
  const v = value as TaxProfiles | null;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return taxShared.t('profile.taxProfilesNotReadable');
  if (v.books !== undefined) { const p = profileProblem(v.books, 'The books\' profile'); if (p) return p; }
  if (v.labels !== undefined) {
    if (!v.labels || typeof v.labels !== 'object' || Array.isArray(v.labels)) return taxShared.t('profile.labelProfilesNotReadable');
    const keys = Object.keys(v.labels);
    if (keys.length > 500) return taxShared.t('profile.up500LabelProfiles');
    for (const key of keys) {
      if (!/^[A-Za-z0-9_-]{1,40}:[^:\s][^:]{0,199}$/.test(key)) return taxShared.t('profile.notLabelLabelValue', { key });
      const p = profileProblem(v.labels[key], `The profile of ${key}`);
      if (p) return p;
    }
  }
  return v.withholdingRates === undefined ? null : withholdingRatesProblem(v.withholdingRates);
}

/**
 * CON-4b review: the entity labels of a document as the invoice and bill screens save them — the first line's
 * (items[0] on invoices, splits[0] on bills); labels on the document itself only when its first line has none.
 */
export function documentEntityLabels(doc: { dimensions?: Record<string, string>; items?: unknown; splits?: unknown; sellerLabels?: Record<string, string> }): Record<string, string> | undefined {
  // a document narrowed to one label's lines keeps the seller of the whole document (src/lib/reportLabelScope.ts)
  if (doc.sellerLabels && Object.keys(doc.sellerLabels).length > 0) return doc.sellerLabels;
  const firstLine = (lines: unknown) => {
    const line: unknown = Array.isArray(lines) ? lines[0] : undefined;
    const labels = line && typeof line === 'object' ? (line as { dimensions?: unknown }).dimensions : undefined;
    // an empty label set is no label: the document's own labels then apply
    return labels && typeof labels === 'object' && Object.keys(labels).length > 0 ? labels as Record<string, string> : undefined;
  };
  const documentLabels = doc.dimensions && Object.keys(doc.dimensions).length > 0 ? doc.dimensions : undefined;
  return firstLine(doc.items) || firstLine(doc.splits) || documentLabels;
}

type Labelled = Parameters<typeof documentEntityLabels>[0];
type Credit = Labelled & { invoiceId?: string; billId?: string };

/** Credits that name no label of their own, each with those of the invoice or bill it is for: it belongs to that seller, as its entry does. */
export function creditsOfSellers<C extends Credit>(credits: readonly C[] | undefined, documents: ReadonlyArray<Labelled & { id?: string }> | undefined): C[] {
  if (!credits?.length) return [];
  const byId = new Map((documents ?? []).map(doc => [doc.id, doc]));
  return credits.map(credit => {
    const credited = documentEntityLabels(credit) ? undefined : byId.get(credit.invoiceId || credit.billId);
    const sellerLabels = credited && documentEntityLabels(credited);
    return sellerLabels ? { ...credit, sellerLabels } : credit;
  });
}

/** The documents of a tax return, its credits with the seller of what they credit. */
export function withSellersOfCredits<I extends Labelled & { id?: string }, B extends Labelled & { id?: string }, N extends Credit, V extends Credit, R extends { invoices?: I[]; bills?: B[]; creditNotes?: N[]; vendorCredits?: V[] }>(documents: R): R & { creditNotes: N[]; vendorCredits: V[] } {
  return { ...documents, creditNotes: creditsOfSellers(documents.creditNotes, documents.invoices), vendorCredits: creditsOfSellers(documents.vendorCredits, documents.bills) };
}
