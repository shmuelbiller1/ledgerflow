import React from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { resolveSellerProfile, type TaxPlace } from '../../lib/tax/profile';
import { resolveLineTax, type LineTaxReason, type TaxJurisdictionPart } from '../../lib/tax/resolveLineTax';
import { ruleRateTable } from '../../lib/tax/ruleRateTable';
import { categoriesInWords, usInvoiceTax, US_SUPPORTED_STATES, type UsInvoiceTax } from '../../lib/tax/usInvoiceTax';
import { useAddressRate } from '../../hooks/useAddressRate';
import { IlForeignResidentServiceCheck } from './IlForeignResidentServiceCheck';

// every rule pack, built once, so each place with a pack gets its rate (PLAN §10)
const packRates = ruleRateTable();
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../../lib/dimensionUtils';

import { BRAND_NAME } from '../../config/brand';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';
const SAYS: Record<Exclude<LineTaxReason, 'taxed'>, string> = {
  get 'exempt-certificate'() { return salesWords.t('taxPlaceSuggestion.noTaxCustomerHasExemption'); },
  get export() { return salesWords.t('taxPlaceSuggestion.noTaxSoldAnotherCountry'); },
  get 'intra-eu'() { return salesWords.t('taxPlaceSuggestion.saleAnotherEuCountryNot'); },
  get 'zero-area'() { return salesWords.t('taxPlaceSuggestion.noTaxZeroRatedArea'); },
  get 'exempt-area'() { return salesWords.t('taxPlaceSuggestion.eilatDealerSellingEilatSale'); },
  get 'not-registered'() { return salesWords.t('taxPlaceSuggestion.noTaxSellerHasNo'); },
  get 'no-rate-table'() { return salesWords.t('taxPlaceSuggestion.hasNoRatesPlaceYet', { product: BRAND_NAME }); },
};

// CON-3: the Israeli special areas say which of the two a 0% sale is, and the VAT report needs a code of that kind
const TREATMENT_NAME = { zero_rated: 'zero-rated', exempt: 'exempt' } as const;

// 44px touch targets on phones (UI_GUIDE), still reading as inline links
const ACTION = 'inline-flex min-h-11 items-center px-1 underline font-semibold text-[var(--text)]';

/** States with no state sales tax whose local governments still charge one. */
const LOCAL_ONLY_STATES = new Set(['AK']);

const pct = (rate: number) => `${Math.round(rate * 100000) / 1000}%`;

/**
 * On an invoice (PLAN §6): the tax this sale should carry, from the selling entity's tax profile (the
 * first line's entity label, else the books), the customer's tax place and the date, with a button
 * to use it when the invoice charges something else. Shown only once tax profiles are set up.
 */
export default function TaxPlaceSuggestion({ customer, date, lineLabels, lineCategories, currentRate, currentTreatment, salesTreatments, exempt, onUseRate }: {
  customer?: { id?: string; metadata?: unknown; address?: string } | null;
  date: string;
  lineLabels?: Record<string, string>;
  /** CON-1: each line's item tax category ('' for an item with none, null for a line with no item) */
  lineCategories?: Array<string | null | undefined>;
  /** what the invoice charges now, as a fraction */
  currentRate: number;
  /** CON-3: the treatment of the invoice's tax code now, and the treatments the workspace has sales codes for */
  currentTreatment?: string;
  salesTreatments?: string[];
  exempt: boolean;
  onUseRate: (rate: number, treatment?: 'zero_rated' | 'exempt', parts?: TaxJurisdictionPart[], source?: string) => void;
}) {
  const t = useArea(salesWords);
  const profiles = useAuthStore(s => s.getCurrentWorkspace()?.taxProfiles);
  const dimensions = useAuthStore(s => s.getCurrentWorkspace()?.dimensions) || DEFAULT_WORKSPACE_DIMENSIONS;
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  if (!profiles || (!profiles.books && !profiles.labels) || !date) return null;
  const order = [...dimensions]
    .sort((a, b) => Number(Boolean(b.isWorld)) - Number(Boolean(a.isWorld)) || (a.sortOrder ?? 99) - (b.sortOrder ?? 99)).map(d => d.id);
  const seller = resolveSellerProfile(profiles, lineLabels, order);
  const buyer = (customer?.metadata as { taxPlace?: TaxPlace } | undefined)?.taxPlace;
  const tax = resolveLineTax({ seller, buyer, date, exempt, fallback: packRates });
  const who = seller.name ? `${seller.name}: ` : '';
  const us = lineCategories ? usInvoiceTax({ seller, buyer, date, lineCategories, exempt, fallback: packRates }) : undefined;
  if (us && us.kind !== 'none') return <UsSalesTaxSuggestion answer={us} who={who} currentRate={currentRate} onUseRate={onUseRate} customer={{ workspaceId, customerId: customer?.id, hasAddress: (customer?.address || '').trim().length >= 5, revision: JSON.stringify([customer?.address || '', buyer || null]) }} date={date} />;
  if (tax.conditions && tax.treatment && tax.reason !== 'export') {
    // CON-3 review: a special-area relief depends on facts the books do not hold, so it is the user's choice, never the expected tax
    const kind = TREATMENT_NAME[tax.treatment];
    const ordinary = tax.ordinaryRate;
    const noCode = salesTreatments && !salesTreatments.includes(tax.treatment);
    const offerRelief = !noCode && (currentRate > 0 || currentTreatment !== tax.treatment);
    // a non-taxing current code (exempt, zero-rated) charges nothing even when its parts add up to the ordinary rate
    const offerOrdinary = ordinary !== undefined && (Math.abs(ordinary - currentRate) > 1e-6 || (currentTreatment !== undefined && currentTreatment !== 'standard'));
    return (
      <p role="status" className="text-xs text-[var(--muted)]">
        {tax.reason === 'exempt-area' || tax.reason === 'intra-eu' ? t('taxPlaceSuggestion.onlyWhen', { who, says: SAYS[tax.reason], conditions: tax.conditions }) : t('taxPlaceSuggestion.specialVatAreaSaleCan', { who, conditions: tax.conditions })}
        {ordinary !== undefined && <> {t('taxPlaceSuggestion.otherwiseVat', { pct: pct(ordinary) })}</>}
        {tax.treatment === 'exempt' && <> {t('taxPlaceSuggestion.exemptSaleAlsoMeansInput')}</>}
        {noCode && <> {t('taxPlaceSuggestion.recordAddSalesTaxCode', { kind })}</>}
        {offerRelief && <> <button type="button" onClick={() => onUseRate(0, tax.treatment)} className={ACTION}>{t('taxPlaceSuggestion.qualifiesUse', { kind })}</button></>}
        {offerOrdinary && <> <button type="button" onClick={() => onUseRate(ordinary)} className={ACTION}>{t('taxPlaceSuggestion.use', { pct: pct(ordinary) })}</button></>}
      </p>
    );
  }
  if (tax.reason !== 'taxed') {
    const noCode = tax.treatment && salesTreatments && !salesTreatments.includes(tax.treatment);
    // a new invoice's "No tax" has no code (undefined treatment): it still differs from the zero-rated code it needs
    const differs = tax.reason !== 'no-rate-table' && !noCode && (currentRate > 0 || Boolean(tax.treatment && currentTreatment !== tax.treatment));
    const ordinary = tax.reason === 'export' ? tax.ordinaryRate : undefined;
    const offerOrdinary = ordinary !== undefined && (Math.abs(ordinary - currentRate) > 1e-6 || (currentTreatment !== undefined && currentTreatment !== 'standard'));
    const isIlExport = tax.reason === 'export' && seller.place?.country === 'IL';
    return (
      <div>
        <p role="status" className="text-xs text-[var(--muted)]">
          {who}{SAYS[tax.reason]}.
          {tax.reason === 'export' && tax.conditions && <> {t('taxPlaceSuggestion.zeroRatedOnlyWhen', { conditions: tax.conditions })}{ordinary !== undefined && <> {t('taxPlaceSuggestion.otherwiseVat', { pct: pct(ordinary) })}</>}</>}
          {noCode && <> {t('taxPlaceSuggestion.recordAddZeroRatedSales')}</>}
          {differs && <> <button type="button" onClick={() => onUseRate(0, tax.treatment)} className={tax.treatment ? ACTION : 'underline font-semibold text-[var(--text)]'}>{t('taxPlaceSuggestion.useNoTax')}</button></>}
          {offerOrdinary && <> <button type="button" onClick={() => onUseRate(ordinary)} className={ACTION}>{t('taxPlaceSuggestion.use', { pct: pct(ordinary) })}</button></>}
        </p>
        {isIlExport && (
          <IlForeignResidentServiceCheck
            date={date}
            buyerCountry={buyer?.country}
            salesTreatments={salesTreatments}
            onUseRate={(rate, treatment) => onUseRate(rate, treatment)}
          />
        )}
      </div>
    );
  }
  const same = Math.abs(tax.rate - currentRate) < 1e-6;
  return (
    <p role="status" className="text-xs text-[var(--muted)]">
      {t('taxPlaceSuggestion.expectedTax', { who, pct: pct(tax.rate), components: tax.components.map(c => `${c.name} ${pct(c.rate)}`).join(' + ') })}
      {!same && <> <button type="button" onClick={() => onUseRate(tax.rate)} className="underline font-semibold text-[var(--text)]">{t('taxPlaceSuggestion.use', { pct: pct(tax.rate) })}</button></>}
    </p>
  );
}

/**
 * CON-1: the US answer for the whole invoice — one rate when every line is taxed alike, "mixed" or "confirm"
 * otherwise — with what it leaves out: local rates when they are not loaded, and states LedgerFlow has not checked.
 */
function UsSalesTaxSuggestion({ answer, who, currentRate, onUseRate, customer, date }: {
  answer: Exclude<UsInvoiceTax, { kind: 'none' }>;
  who: string;
  currentRate: number;
  onUseRate: (rate: number, treatment?: undefined, parts?: TaxJurisdictionPart[], source?: string) => void;
  /** FLO-6: the saved customer whose address the server reads for the full local rate (OpenTaxRate) */
  customer: { workspaceId?: string | null; customerId?: string; hasAddress: boolean; revision?: string };
  date?: string;
}) {
  const t = useArea(salesWords);
  // only a fully taxed sale at the state's general rate, with no local rates loaded, asks for the address rate:
  // a reduced category (food, clothing) has its own rate that the address service does not know
  // Alaska has no state sales tax but its boroughs and cities charge one, so a 0% state answer there still asks
  const wantsAddress = answer.kind === 'rate' && (answer.rate > 0 || LOCAL_ONLY_STATES.has(answer.state)) && !answer.localIncluded && answer.components.every(c => c.level === 'state');
  const addressRate = useAddressRate(wantsAddress ? answer.state : undefined, customer, date);
  if (answer.kind === 'rate' && addressRate.ok) {
    const same = Math.abs(addressRate.rate - currentRate) < 1e-6;
    return (
      <p role="status" className="text-xs text-[var(--muted)]">
        {answer.linesWithoutItem ? t('taxPlaceSuggestion.expectedSalesTaxCustomersAddress', { who, pct: pct(addressRate.rate), components: addressRate.components.map(c => `${c.name} ${pct(c.rate)}`).join(' + '), linesWithoutItem: answer.linesWithoutItem }) : t('taxPlaceSuggestion.expectedSalesTaxCustomersAddress2', { who, pct: pct(addressRate.rate), components: addressRate.components.map(c => `${c.name} ${pct(c.rate)}`).join(' + ') })}
        {!same && <> <button type="button" onClick={() => onUseRate(addressRate.rate, undefined, addressRate.components.map(c => ({ ...c, rate: Math.round(c.rate * 1e8) / 1e6 })), addressRate.source)} className={ACTION}>{t('taxPlaceSuggestion.use', { pct: pct(addressRate.rate) })}</button></>}
      </p>
    );
  }
  const local = answer.kind !== 'confirm' && answer.localIncluded
    ? ` ${t('taxPlaceSuggestion.cityCountyDistrictRatesIncluded')}`
    : ` ${t('taxPlaceSuggestion.stateRateOnlyCityCounty', { state: answer.state, value: addressRate.note ? ` ${addressRate.note}` : '' })}`;
  const verified = answer.verified ? '' : ` ${t('taxPlaceSuggestion.notVerifiedHasCheckedState', { product: BRAND_NAME, usSupportedStates: US_SUPPORTED_STATES.join(', ') })}`;
  const noItem = answer.linesWithoutItem ? ` ${t('taxPlaceSuggestion.lineSWithoutItemCounted', { linesWithoutItem: answer.linesWithoutItem })}` : '';
  if (answer.kind === 'confirm') {
    return (
      <p role="status" className="text-xs text-[var(--muted)]">
        <>{who}</>
        <>{answer.unclear.length ? answer.unclear.length === 1 ? t('taxPlaceSuggestion.whetherTaxedNotSettledS', { categoriesInWords: categoriesInWords(answer.unclear), state: answer.state, product: BRAND_NAME }) : t('taxPlaceSuggestion.whetherTaxedNotSettledS2', { categoriesInWords: categoriesInWords(answer.unclear), state: answer.state, product: BRAND_NAME }) : ''}</>
        <>{answer.unclear.length && answer.unknown.length ? '; ' : ''}</>
        <>{answer.unknown.length ? t('taxPlaceSuggestion.itemHasTaxCategoryDoes', { product: BRAND_NAME, unknown: answer.unknown.join(', ') }) : ''}</>
        <>{(answer.unclear.length || answer.unknown.length) && answer.unloaded ? '; ' : ''}</>
        <>{answer.unloaded ? t('taxPlaceSuggestion.lineSHaveItemNot', { unloaded: answer.unloaded }) : ''}</>
        <>{t('taxPlaceSuggestion.confirmStateChooseTaxYourself')}</>{verified}{noItem}
      </p>
    );
  }
  if (answer.kind === 'mixed') {
    return (
      <p role="status" className="text-xs text-[var(--muted)]">
        {t('taxPlaceSuggestion.linesTaxedDifferentlyMixedOne', { who, state: answer.state, groups: answer.groups.map(g => `${categoriesInWords([g.category])} ${pct(g.rate)}`).join(', ') })}{local}{verified}{noItem}
      </p>
    );
  }
  const same = Math.abs(answer.rate - currentRate) < 1e-6;
  return (
    <p role="status" className="text-xs text-[var(--muted)]">
      {who}{answer.rate === 0 ? answer.categories.length === 1 ? answer.localIncluded ? t('taxPlaceSuggestion.noStateSalesTaxNot', { categoriesInWords: categoriesInWords(answer.categories), state: answer.state, verified, noItem }) : t('taxPlaceSuggestion.noStateSalesTaxNot2', { categoriesInWords: categoriesInWords(answer.categories), state: answer.state, verified, noItem }) : answer.localIncluded ? t('taxPlaceSuggestion.noStateSalesTaxNot3', { categoriesInWords: categoriesInWords(answer.categories), state: answer.state, verified, noItem }) : t('taxPlaceSuggestion.noStateSalesTaxNot4', { categoriesInWords: categoriesInWords(answer.categories), state: answer.state, verified, noItem }) : t('taxPlaceSuggestion.expectedSalesTax', { pct: pct(answer.rate), components: answer.components.map(c => `${c.name} ${pct(c.rate)}`).join(' + '), local, verified, noItem })}
      {!same && <> <button type="button" onClick={() => onUseRate(answer.rate)} className={ACTION}>{answer.rate === 0 ? t('taxPlaceSuggestion.useNoTax') : t('taxPlaceSuggestion.use', { pct: pct(answer.rate) })}</button></>}
    </p>
  );
}
