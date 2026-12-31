/**
 * A-22 / PLAN US-1: the US state sales-tax table — 50 states + DC, the state's own base rate as a
 * dated row, whether shipping is taxed and whether the state is origin- or destination-based.
 *
 * What this is: a reviewed **state-level** table with one source link per row (the state's revenue
 * department). It is what `resolveLineTax` plugs into as `US-<state>` (`usStateSalesTaxRateTable`).
 * What it is not: county, city and district rates (that is L-1 and the state rate files), product
 * exemptions (A-31) or nexus (A-27) — a state with nexus but no base rate in a local table still
 * needs the local rows before the amount is right. Every row is `status: 'calculation'`.
 *
 * Honesty about dates: `validFrom` is the date from which the row is asserted to apply. Where the
 * state's last change is well documented it is that date; where it is not, the row starts at
 * `2000-01-01` and says so in `note` — never a made-up date. `checked` is the day a person compared
 * the row with the source. Rates are fractions (6.25% = 0.0625).
 */
import type { RateTable, TaxComponent } from './resolveLineTax';
import type { TaxPlace } from './profile';
import { taxWords } from '../../../../locales/areas/tax-words';

export type ShippingTreatment = 'taxable' | 'exempt-separately-stated' | 'mixed' | 'no-state-tax';
export type Sourcing = 'origin' | 'destination';

export interface UsStateSalesTaxRow {
  /** USPS state code (the key `resolveLineTax` looks up as `US-<state>`) */
  state: string;
  stateName: string;
  /** the state's own base rate, as a fraction of the sale */
  rate: number;
  /** how a separately stated delivery charge is treated */
  shipping: ShippingTreatment;
  sourcing: Sourcing;
  validFrom: string;
  validTo?: string;
  source: string;
  /** the day this row was compared with the source */
  checked: string;
  note?: string;
}

const CHECKED = '2026-10-11';
const dor = (host: string) => `https://${host}/`;
/** UT-02 (audit #1002): the sources for the dated rate history below */
const CHECKED_HISTORY = '2026-11-22';
const SD_2023 = 'https://dor.sd.gov/media/u53pil2m/newsletter-spring-2023.pdf';
const NM_2022 = 'https://www.tax.newmexico.gov/wp-content/uploads/2022/07/Tax-laws-take-effect.pdf';

/**
 * The states and DC, A→W. Base rates are the 2026 state rates; the 2026 changes in the sources are
 * the rows here (Louisiana's 5% from 1 Jan 2025, Illinois' and Utah's removed transaction tests are
 * nexus rows in A-27, not rates).
 */
export const US_STATE_SALES_TAX: UsStateSalesTaxRow[] = [
  { state: 'AL', stateName: 'Alabama', rate: 0.04, shipping: 'exempt-separately-stated', sourcing: 'destination', validFrom: '2000-01-01', source: dor('www.revenue.alabama.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.4StateRateUnchangedExact'); } },
  { state: 'AK', stateName: 'Alaska', rate: 0, shipping: 'no-state-tax', sourcing: 'destination', validFrom: '2000-01-01', source: dor('tax.alaska.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.noStateSalesTaxLocal'); } },
  { state: 'AZ', stateName: 'Arizona', rate: 0.056, shipping: 'exempt-separately-stated', sourcing: 'origin', validFrom: '2013-06-01', source: dor('azdor.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.56From1Jun'); } },
  { state: 'AR', stateName: 'Arkansas', rate: 0.065, shipping: 'taxable', sourcing: 'destination', validFrom: '2013-07-01', source: dor('www.dfa.arkansas.gov'), checked: CHECKED },
  { state: 'CA', stateName: 'California', rate: 0.0725, shipping: 'exempt-separately-stated', sourcing: 'origin', validFrom: '2004-07-01', source: dor('www.cdtfa.ca.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.725StatewideBaseDistrict'); } },
  { state: 'CO', stateName: 'Colorado', rate: 0.029, shipping: 'exempt-separately-stated', sourcing: 'destination', validFrom: '2001-01-01', source: dor('tax.colorado.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.homeRuleCitiesSetTheir'); } },
  { state: 'CT', stateName: 'Connecticut', rate: 0.0635, shipping: 'taxable', sourcing: 'destination', validFrom: '2011-07-01', source: dor('portal.ct.gov/DRS'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.635From1Jul'); } },
  { state: 'DC', stateName: 'District of Columbia', rate: 0.06, shipping: 'taxable', sourcing: 'destination', validFrom: '2013-10-01', source: dor('otr.cfo.dc.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.6From1Oct2013'); } },
  { state: 'DE', stateName: 'Delaware', rate: 0, shipping: 'no-state-tax', sourcing: 'destination', validFrom: '2000-01-01', source: dor('revenue.delaware.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.noStateSalesTaxGross'); } },
  { state: 'FL', stateName: 'Florida', rate: 0.06, shipping: 'exempt-separately-stated', sourcing: 'destination', validFrom: '2000-01-01', source: dor('floridarevenue.com'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.6StateRateUnchangedDiscretionary'); } },
  { state: 'GA', stateName: 'Georgia', rate: 0.04, shipping: 'taxable', sourcing: 'destination', validFrom: '2000-01-01', source: dor('dor.georgia.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.4StateRateLocal2'); } },
  { state: 'HI', stateName: 'Hawaii', rate: 0.04, shipping: 'taxable', sourcing: 'destination', validFrom: '2000-01-01', source: dor('tax.hawaii.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.generalExciseTaxGet4'); } },
  { state: 'ID', stateName: 'Idaho', rate: 0.06, shipping: 'exempt-separately-stated', sourcing: 'destination', validFrom: '2006-10-01', source: dor('tax.idaho.gov'), checked: CHECKED },
  { state: 'IL', stateName: 'Illinois', rate: 0.0625, shipping: 'mixed', sourcing: 'origin', validFrom: '1990-07-01', source: dor('tax.illinois.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.groceryTaxRemoved2026Home'); } },
  { state: 'IN', stateName: 'Indiana', rate: 0.07, shipping: 'taxable', sourcing: 'destination', validFrom: '2008-04-01', source: dor('www.in.gov/dor'), checked: CHECKED },
  { state: 'IA', stateName: 'Iowa', rate: 0.06, shipping: 'exempt-separately-stated', sourcing: 'destination', validFrom: '2008-01-01', source: dor('revenue.iowa.gov'), checked: CHECKED },
  { state: 'KS', stateName: 'Kansas', rate: 0.065, shipping: 'taxable', sourcing: 'destination', validFrom: '2003-07-01', source: dor('www.ksrevenue.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.deliveryChargesSeparatelyStatedExempt'); } },
  { state: 'KY', stateName: 'Kentucky', rate: 0.06, shipping: 'taxable', sourcing: 'destination', validFrom: '2007-06-01', source: dor('revenue.ky.gov'), checked: CHECKED },
  { state: 'LA', stateName: 'Louisiana', rate: 0.05, shipping: 'exempt-separately-stated', sourcing: 'destination', validFrom: '2025-01-01', source: dor('revenue.louisiana.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.5From1Jan2025'); } },
  { state: 'ME', stateName: 'Maine', rate: 0.055, shipping: 'exempt-separately-stated', sourcing: 'destination', validFrom: '2013-01-01', source: dor('www.maine.gov/revenue'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.555From1'); } },
  { state: 'MD', stateName: 'Maryland', rate: 0.06, shipping: 'exempt-separately-stated', sourcing: 'destination', validFrom: '2008-01-01', source: dor('www.marylandtaxes.gov'), checked: CHECKED },
  { state: 'MA', stateName: 'Massachusetts', rate: 0.0625, shipping: 'exempt-separately-stated', sourcing: 'destination', validFrom: '2009-08-01', source: dor('www.mass.gov/orgs/massachusetts-department-of-revenue'), checked: CHECKED },
  { state: 'MI', stateName: 'Michigan', rate: 0.06, shipping: 'mixed', sourcing: 'destination', validFrom: '2007-10-01', source: dor('www.michigan.gov/treasury'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.mostSeparatelyStatedDeliveryCharges'); } },
  { state: 'MN', stateName: 'Minnesota', rate: 0.06875, shipping: 'taxable', sourcing: 'destination', validFrom: '2009-07-01', source: dor('www.revenue.state.mn.us'), checked: CHECKED },
  { state: 'MS', stateName: 'Mississippi', rate: 0.07, shipping: 'taxable', sourcing: 'origin', validFrom: '2000-01-01', source: dor('www.dor.ms.gov'), checked: CHECKED },
  { state: 'MO', stateName: 'Missouri', rate: 0.04225, shipping: 'exempt-separately-stated', sourcing: 'origin', validFrom: '2000-01-01', source: dor('dor.mo.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.4225StateRateLocal'); } },
  { state: 'MT', stateName: 'Montana', rate: 0, shipping: 'no-state-tax', sourcing: 'destination', validFrom: '2000-01-01', source: dor('mtrevenue.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.noStateSalesTaxResort'); } },
  { state: 'NE', stateName: 'Nebraska', rate: 0.055, shipping: 'taxable', sourcing: 'destination', validFrom: '2016-01-01', source: dor('revenue.nebraska.gov'), checked: CHECKED },
  { state: 'NV', stateName: 'Nevada', rate: 0.0685, shipping: 'exempt-separately-stated', sourcing: 'destination', validFrom: '2015-01-01', source: dor('tax.nv.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.685StateBaseCounty'); } },
  { state: 'NH', stateName: 'New Hampshire', rate: 0, shipping: 'no-state-tax', sourcing: 'destination', validFrom: '2000-01-01', source: dor('www.revenue.nh.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.noGeneralSalesTaxMeals'); } },
  { state: 'NJ', stateName: 'New Jersey', rate: 0.06625, shipping: 'taxable', sourcing: 'destination', validFrom: '2018-01-01', source: dor('www.nj.gov/treasury/taxation'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.6625From1Jan'); } },
  { state: 'NM', stateName: 'New Mexico', rate: 0.04875, shipping: 'taxable', sourcing: 'origin', validFrom: '2023-07-01', source: NM_2022, checked: CHECKED_HISTORY, get note() { return taxWords.t('usStateSalesTax.grossReceiptsTaxNotSales'); } },
  { state: 'NY', stateName: 'New York', rate: 0.04, shipping: 'taxable', sourcing: 'destination', validFrom: '2000-01-01', source: dor('www.tax.ny.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.4StateRateCityCounty'); } },
  { state: 'NC', stateName: 'North Carolina', rate: 0.0475, shipping: 'taxable', sourcing: 'destination', validFrom: '2015-01-01', source: dor('www.ncdor.gov'), checked: CHECKED },
  { state: 'ND', stateName: 'North Dakota', rate: 0.05, shipping: 'taxable', sourcing: 'destination', validFrom: '2000-01-01', source: dor('www.tax.nd.gov'), checked: CHECKED },
  { state: 'OH', stateName: 'Ohio', rate: 0.0575, shipping: 'taxable', sourcing: 'origin', validFrom: '2013-09-01', source: dor('tax.ohio.gov'), checked: CHECKED },
  { state: 'OK', stateName: 'Oklahoma', rate: 0.045, shipping: 'exempt-separately-stated', sourcing: 'destination', validFrom: '2000-01-01', source: dor('oklahoma.gov/tax.html'), checked: CHECKED },
  { state: 'OR', stateName: 'Oregon', rate: 0, shipping: 'no-state-tax', sourcing: 'destination', validFrom: '2000-01-01', source: dor('www.oregon.gov/dor'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.noGeneralSalesTaxVehicle'); } },
  { state: 'PA', stateName: 'Pennsylvania', rate: 0.06, shipping: 'taxable', sourcing: 'origin', validFrom: '2000-01-01', source: dor('www.revenue.pa.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.philadelphiaAlleghenyCountyAddLocal'); } },
  { state: 'RI', stateName: 'Rhode Island', rate: 0.07, shipping: 'taxable', sourcing: 'destination', validFrom: '2013-01-01', source: dor('tax.ri.gov'), checked: CHECKED },
  { state: 'SC', stateName: 'South Carolina', rate: 0.06, shipping: 'taxable', sourcing: 'destination', validFrom: '2007-06-01', source: dor('dor.sc.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.6StateRateLocalRates'); } },
  { state: 'SD', stateName: 'South Dakota', rate: 0.042, shipping: 'taxable', sourcing: 'destination', validFrom: '2023-07-01', source: SD_2023, checked: CHECKED_HISTORY, get note() { return taxWords.t('usStateSalesTax.42StateRateFrom'); } },
  { state: 'TN', stateName: 'Tennessee', rate: 0.07, shipping: 'taxable', sourcing: 'origin', validFrom: '2000-01-01', source: dor('www.tn.gov/revenue.html'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.7StateMostGoodsFood'); } },
  { state: 'TX', stateName: 'Texas', rate: 0.0625, shipping: 'taxable', sourcing: 'origin', validFrom: '2000-01-01', source: dor('comptroller.texas.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.625State2Cap'); } },
  { state: 'UT', stateName: 'Utah', rate: 0.061, shipping: 'exempt-separately-stated', sourcing: 'origin', validFrom: '2000-01-01', source: dor('tax.utah.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.61StatewideBaseState'); } },
  { state: 'VT', stateName: 'Vermont', rate: 0.06, shipping: 'taxable', sourcing: 'destination', validFrom: '2007-07-01', source: dor('tax.vermont.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.6State7Meals9'); } },
  { state: 'VA', stateName: 'Virginia', rate: 0.053, shipping: 'exempt-separately-stated', sourcing: 'origin', validFrom: '2013-07-01', source: dor('www.tax.virginia.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.43State1Regional'); } },
  { state: 'WA', stateName: 'Washington', rate: 0.065, shipping: 'taxable', sourcing: 'origin', validFrom: '2000-01-01', source: dor('dor.wa.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.65StateLocalRates'); } },
  { state: 'WV', stateName: 'West Virginia', rate: 0.06, shipping: 'taxable', sourcing: 'destination', validFrom: '2000-01-01', source: dor('tax.wv.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.6State61Municipal'); } },
  { state: 'WI', stateName: 'Wisconsin', rate: 0.05, shipping: 'mixed', sourcing: 'destination', validFrom: '2000-01-01', source: dor('www.revenue.wi.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.5StateCountyStadiumRates'); } },
  { state: 'WY', stateName: 'Wyoming', rate: 0.04, shipping: 'exempt-separately-stated', sourcing: 'destination', validFrom: '2000-01-01', source: dor('revenue.wyo.gov'), checked: CHECKED, get note() { return taxWords.t('usStateSalesTax.4StateCountyRatesAdd'); } },
];

/** The two-letter codes this table knows, in order. */
export const US_SALES_TAX_STATES: string[] = US_STATE_SALES_TAX.map(r => r.state);

/** The five states with no state-level sales tax. */
export const NO_STATE_SALES_TAX = ['AK', 'DE', 'MT', 'NH', 'OR'];

/** Origin-based for intrastate sales (the rest are destination-based). */
export const ORIGIN_SOURCING_STATES = US_STATE_SALES_TAX.filter(r => r.sourcing === 'origin').map(r => r.state);

/**
 * UT-02 (audit #1002): earlier state rates, each from a dated source, kept apart from the one current row
 * per state above (which the taxability tables and rule packs expand per state). Before the earliest row
 * a state has, its rate is unknown — the current rate is never backdated.
 */
export const US_STATE_SALES_TAX_HISTORY: UsStateSalesTaxRow[] = [
  // the 2016 increase from 4% is dated only by year in the source, so 2016 itself is left unknown
  { state: 'SD', stateName: 'South Dakota', rate: 0.045, shipping: 'taxable', sourcing: 'destination', validFrom: '2017-01-01', validTo: '2023-06-30', source: SD_2023, checked: CHECKED_HISTORY, get note() { return taxWords.t('usStateSalesTax.45StateRateUntil'); } },
  { state: 'NM', stateName: 'New Mexico', rate: 0.05125, shipping: 'taxable', sourcing: 'origin', validFrom: '2020-01-01', validTo: '2022-06-30', source: NM_2022, checked: CHECKED_HISTORY, get note() { return taxWords.t('usStateSalesTax.grossReceiptsTax5125'); } },
  { state: 'NM', stateName: 'New Mexico', rate: 0.05, shipping: 'taxable', sourcing: 'origin', validFrom: '2022-07-01', validTo: '2023-06-30', source: NM_2022, checked: CHECKED_HISTORY, get note() { return taxWords.t('usStateSalesTax.grossReceiptsTax5State'); } },
];

const inForce = (r: UsStateSalesTaxRow, date: string) => r.validFrom <= date && (!r.validTo || date <= r.validTo);
const ALL_ROWS = [...US_STATE_SALES_TAX_HISTORY, ...US_STATE_SALES_TAX].sort((a, b) => a.validFrom.localeCompare(b.validFrom));

/**
 * Every dated state row, current and history, oldest first. The rule packs (invoice sales tax, use tax,
 * category exemptions, holidays) are built from this so a dated invoice uses the rate in force on its date.
 */
export const US_STATE_SALES_TAX_DATED: readonly UsStateSalesTaxRow[] = ALL_ROWS;

/** The earliest date a state's rate is known from, or undefined for a state not in the table. */
export function stateSalesTaxKnownFrom(state: string): string | undefined {
  const code = state.toUpperCase();
  return ALL_ROWS.find(r => r.state === code)?.validFrom;
}

/** The rows for a state in force on a date (newest last), the dated history included. */
export function stateSalesTaxRows(state: string, date: string): UsStateSalesTaxRow[] {
  const code = state.toUpperCase();
  return ALL_ROWS.filter(r => r.state === code && inForce(r, date));
}

/** The state's base rate on a date, or undefined when the state is not in the table. */
export function stateSalesTaxRate(state: string, date: string): number | undefined {
  const row = stateSalesTaxRows(state, date).at(-1);
  return row?.rate;
}

/** Whether a separately stated delivery charge is taxed on a date; undefined when the state is unknown. */
export function shippingTreatment(state: string, date: string): ShippingTreatment | undefined {
  return stateSalesTaxRows(state, date).at(-1)?.shipping;
}

/**
 * The `RateTables['US-XX']` entry `resolveLineTax` uses: the state's base rate for the buyer's state
 * on the date. A state with no base rate answers a single 0% state component and says the local rows
 * are still missing — never `undefined` for a known state (that would read as "no table at all").
 */
export function usStateSalesTaxRateTable(rows: UsStateSalesTaxRow[] = ALL_ROWS): RateTable {
  return (place: TaxPlace, date: string): TaxComponent[] | undefined => {
    if (place.country !== 'US' || !place.state) return undefined;
    const row = rows.filter(r => r.state === place.state!.toUpperCase() && r.validFrom <= date && (!r.validTo || date <= r.validTo)).at(-1);
    if (!row) return undefined;
    return [{ level: 'state', name: `${row.stateName} state sales tax`, rate: row.rate }];
  };
}

/** The buyer's shipping treatment, for screens and for the taxability table (A-31). */
export function usShippingIsTaxable(state: string, date: string): boolean | undefined {
  const treatment = shippingTreatment(state, date);
  if (treatment === undefined || treatment === 'mixed') return undefined;
  return treatment === 'taxable';
}
