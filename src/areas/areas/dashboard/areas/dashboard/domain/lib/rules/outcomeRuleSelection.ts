/**
 * Pure rule-selection helpers for C-57 (`outcomeViewer.ts`):
 *  - invoice destination / US export filtering (`isUsForeignExport`, `isDomesticUsRule`),
 *  - US sales-tax holiday band & USD-cap eligibility (`selectInvoiceLineRules`),
 *  - US purchase-bill use-tax item-taxability eligibility (`selectBillLineRules`) matching `reviewUseTax`.
 */
import { convertMinorUnits } from '../currencyMinorUnits';
import { placeState, type TaxPlace } from '../../areas/tax/domain/tax/profile';
import { effectiveTaxCategory, taxCategory, type TaxCategoryId } from '../../areas/tax/domain/tax/taxCategories';
import { productTreatment } from '../../areas/tax/domain/tax/usProductTaxability';
import { US_SALES_TAX_HOLIDAYS, type SalesTaxHolidayRow } from '../../areas/tax/domain/tax/usSalesTaxHolidays';
import type { ComposedFacts, FactAttribute } from './facts';
import type { TaxEffect } from './packs';
import type {
  OutcomeBillLineInput,
  OutcomeInvoiceInput,
  OutcomeInvoiceLineInput,
  OutcomePartyInput,
  PartialTaxPlace,
} from './outcomeViewer';
import type { Rule } from './rules';

export interface SelectedLineRules {
  activeRules: Array<Rule<TaxEffect>>;
  conditionalBlocked: Array<{ rule: Rule<TaxEffect>; unverified: FactAttribute[] }>;
}

const HOLIDAY_BY_ID = new Map<string, SalesTaxHolidayRow>(
  US_SALES_TAX_HOLIDAYS.map(row => [row.id, row]),
);

function isFiniteNum(value: unknown): value is number {
  return Number.isFinite(value);
}

export function resolveLineUnitPriceUsdCents(
  line: OutcomeInvoiceLineInput,
  inv: OutcomeInvoiceInput,
  bookCurrency: string,
): number | null {
  let rawUnitMinor: number | null = null;
  if (isFiniteNum(line.rateCents)) rawUnitMinor = line.rateCents;
  else if (isFiniteNum(line.unitPriceCents)) rawUnitMinor = line.unitPriceCents;
  else if (isFiniteNum(line.priceCents)) rawUnitMinor = line.priceCents;
  else if (isFiniteNum(line.amountCents)) {
    const qty = isFiniteNum(line.quantity) && line.quantity > 0 ? line.quantity : 1;
    rawUnitMinor = Math.round(line.amountCents / qty);
  }
  if (rawUnitMinor === null) return null;

  const docCur = String(inv.currency || bookCurrency).trim().toUpperCase();
  if (docCur === 'USD') return Math.round(rawUnitMinor);
  if (bookCurrency === 'USD' && docCur && isFiniteNum(inv.exchangeRate) && inv.exchangeRate > 0) {
    return convertMinorUnits(rawUnitMinor, inv.exchangeRate, docCur, 'USD');
  }
  return null;
}

export function isDomesticUsRule(rule: Rule<TaxEffect>): boolean {
  return rule.when.some(
    cond => cond.attribute === 'country' && cond.op === 'in' && cond.values?.length === 1 && cond.values[0] === 'US',
  );
}

function hasRecordedPlaceFields(p: PartialTaxPlace | null | undefined): p is PartialTaxPlace {
  if (!p) return false;
  return Boolean(
    String(p.country || '').trim()
    || placeState(p)
    || String(p.county || '').trim()
    || String(p.city || '').trim()
    || String(p.district || '').trim(),
  );
}

export function resolveInvoiceDestination(
  inv: OutcomeInvoiceInput,
  customer: OutcomePartyInput | undefined,
): { place: PartialTaxPlace | undefined; buyerCountry: string; effectiveDestCountry: string } {
  const custPlace = (customer?.metadata as { taxPlace?: TaxPlace | null } | undefined)?.taxPlace;
  const place = [inv.metadata?.taxPlace, inv.shippingAddress, custPlace].find(hasRecordedPlaceFields);
  const explicitDestCountry = String(place?.country || '').trim().toUpperCase();
  const fallbackPartyCountry = String(custPlace?.country || customer?.country || '').trim().toUpperCase();
  // a place with no country has a state, county, city or district (hasRecordedPlaceFields): somewhere inside a
  // country it does not name, so the party's country is not taken as the destination
  const effectiveDestCountry = explicitDestCountry || (place ? '' : fallbackPartyCountry);
  const buyerCountry = explicitDestCountry || fallbackPartyCountry;
  return { place, buyerCountry, effectiveDestCountry };
}

export function isUsForeignExport(snapshot: ComposedFacts, effectiveDestCountry: string): boolean {
  return (
    String(snapshot.facts.country?.values[0] || '').trim().toUpperCase() === 'US'
    && Boolean(effectiveDestCountry)
    && effectiveDestCountry !== 'US'
  );
}

function fitsBandCap(band: SalesTaxHolidayRow['bands'][number], unitPriceUsdCents: number): boolean {
  return band.capInclusive ? unitPriceUsdCents <= band.capCents : unitPriceUsdCents < band.capCents;
}

function classifyHolidayRule(
  rule: Rule<TaxEffect> & { effect: { kind: 'sales-tax-holiday'; holiday: string } },
  country: string | undefined,
  state: string | undefined,
  date: string,
  category: string | undefined,
  holidayBandId: string | undefined,
  unitPriceUsdCents: number | null,
): 'active' | 'blocked' | 'skip' {
  const row = HOLIDAY_BY_ID.get(rule.effect.holiday);
  if (!row || country !== 'US' || state !== row.state || date < row.from || date > row.to) return 'skip';
  const matchingBands = holidayBandId
    ? row.bands.filter(b => b.id === holidayBandId)
    : category
      ? row.bands.filter(b => b.taxCategories?.includes(category))
      : [];
  if (matchingBands.length > 0) {
    if (unitPriceUsdCents === null) return 'blocked';
    return matchingBands.some(b => fitsBandCap(b, unitPriceUsdCents)) ? 'active' : 'skip';
  }
  const unmappedBands = row.bands.filter(b => !b.taxCategories || b.taxCategories.length === 0);
  if (!holidayBandId && !category && unmappedBands.length > 0) {
    const couldFit = unitPriceUsdCents === null || unmappedBands.some(b => fitsBandCap(b, unitPriceUsdCents));
    if (couldFit) return 'blocked';
  }
  return 'skip';
}

export function selectInvoiceLineRules(
  allRules: Array<Rule<TaxEffect>>,
  composed: ComposedFacts,
  date: string,
  category: string | undefined,
  holidayBandId: string | undefined,
  unitPriceUsdCents: number | null,
  excludeDomesticUs: boolean,
): SelectedLineRules {
  const country = composed.facts.country?.values[0];
  const state = composed.facts.state?.values[0];
  const activeRules: Array<Rule<TaxEffect>> = [];
  const conditionalBlocked: Array<{ rule: Rule<TaxEffect>; unverified: FactAttribute[] }> = [];

  for (const rule of allRules) {
    if (excludeDomesticUs && isDomesticUsRule(rule)) continue;
    if (rule.effect.kind !== 'sales-tax-holiday') {
      activeRules.push(rule);
      continue;
    }
    const decision = classifyHolidayRule(
      rule as Rule<TaxEffect> & { effect: { kind: 'sales-tax-holiday'; holiday: string } },
      country,
      state,
      date,
      category,
      holidayBandId,
      unitPriceUsdCents,
    );
    if (decision === 'active') activeRules.push(rule);
    else if (decision === 'blocked') conditionalBlocked.push({ rule, unverified: ['productCategory'] });
  }

  return { activeRules, conditionalBlocked };
}

export function resolveBillLineTaxCategory(
  line: OutcomeBillLineInput | undefined,
  itemById: ReadonlyMap<string, { productTaxCategory?: string }>,
): TaxCategoryId | undefined {
  if (!line) return undefined;
  const direct = line.productTaxCategory || line.taxCategory;
  if (direct) return taxCategory(direct)?.id;
  if (!line.itemId) return undefined;
  const item = itemById.get(line.itemId);
  return item ? effectiveTaxCategory(item.productTaxCategory) : undefined;
}

export function selectBillLineRules(
  allRules: Array<Rule<TaxEffect>>,
  composed: ComposedFacts,
  date: string,
  billCategory: TaxCategoryId | undefined,
): SelectedLineRules {
  const country = composed.facts.country?.values[0];
  const state = composed.facts.state?.values[0];
  const collected = composed.facts.taxCollectedBySeller?.values[0];
  const activeRules: Array<Rule<TaxEffect>> = [];
  const conditionalBlocked: Array<{ rule: Rule<TaxEffect>; unverified: FactAttribute[] }> = [];

  for (const rule of allRules) {
    if (rule.effect.kind === 'sales-tax-holiday') continue;
    if (rule.effect.kind !== 'use-tax') {
      activeRules.push(rule);
      continue;
    }
    const inForce = (!rule.validFrom || rule.validFrom <= date) && (!rule.validTo || date <= rule.validTo);
    if (country !== 'US' || collected !== 'no' || state !== rule.effect.state || !inForce) continue;

    const found = billCategory ? productTreatment(state, billCategory, date) : undefined;
    if (found?.treatment === 'exempt') continue;
    if (found?.treatment === 'reduced') {
      if (found.rate !== undefined) activeRules.push({ ...rule, effect: { ...rule.effect, rate: found.rate } });
      else conditionalBlocked.push({ rule, unverified: ['productCategory'] });
      continue;
    }
    if (found?.treatment === 'taxable') {
      activeRules.push(rule);
      continue;
    }
    conditionalBlocked.push({ rule, unverified: ['productCategory'] });
  }

  return { activeRules, conditionalBlocked };
}
