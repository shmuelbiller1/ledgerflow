import { taxWords } from '../../../../locales/areas/tax-words';
/**
 * A-53 (PLAN): the UK's VAT special schemes — the Flat Rate Scheme percentages by business type and
 * the scheme turnover thresholds — as dated rows with GOV.UK sources.
 *
 * What this is: the FRS percentage list a scheme user picks their own business category from (the
 * percentages have stood since 1 April 2017, when the limited-cost-trader rate was introduced), and
 * the entry/exit figures GOV.UK gives for the flat rate, cash accounting and annual accounting
 * schemes. What it is not: the whole GOV.UK table. The rows below are the categories this file
 * states with confidence; a business whose category is not here must read the official page before
 * choosing a percentage — this table never guesses one. FRS is an HMRC approval and the business's
 * own declaration of its category; nothing here registers anyone or files anything.
 */

export interface UkFrsCategoryRow {
  /** the slug a `schemeCategory` fact carries (facts.ts, A-53) */
  category: string;
  /** the GOV.UK table's own words for the category */
  categoryName: string;
  /** percent of VAT-inclusive turnover paid to HMRC (14.5 means 14.5%) */
  percent: number;
  validFrom: string;
  validTo?: string;
  source: string;
  checked: string;
  note?: string;
}

const CHECKED = '2026-10-13';
const FRS_RATES = 'https://www.gov.uk/vat-flat-rate-scheme/rates-for-your-type-of-business';
const FRS = 'https://www.gov.uk/vat-flat-rate-scheme';
const CASH = 'https://www.gov.uk/vat-cash-accounting-scheme';
const ANNUAL = 'https://www.gov.uk/vat-annual-accounting-scheme';
const FROM = '2017-04-01';

const frs = (category: string, categoryName: () => string, percent: number, note?: () => string): UkFrsCategoryRow =>
  ({ category, get categoryName() { return categoryName(); }, percent, validFrom: FROM, source: FRS_RATES, checked: CHECKED, get note() { return note?.(); } });

/** The FRS percentages this file states with confidence; GOV.UK's own table governs. */
export const UK_FRS_CATEGORIES: UkFrsCategoryRow[] = [
  frs('accountancy', () => taxWords.t('ukVatSchemes.accountancyBookKeeping'), 14.5),
  frs('advertising', () => taxWords.t('ukVatSchemes.advertising'), 11),
  frs('agricultural-services', () => taxWords.t('ukVatSchemes.agriculturalServices'), 11),
  frs('air-transport', () => taxWords.t('ukVatSchemes.airTransport'), 6.5),
  frs('architecture-surveying-engineering', () => taxWords.t('ukVatSchemes.architecturalSurveyingEngineeringServices'), 11),
  frs('arts-culture', () => taxWords.t('ukVatSchemes.artsCulture'), 6.5),
  frs('automotive-repair', () => taxWords.t('ukVatSchemes.automotiveRepairServices'), 10.5),
  frs('animal-boarding', () => taxWords.t('ukVatSchemes.boardingCareAnimals'), 12),
  frs('building-fabric', () => taxWords.t('ukVatSchemes.buildingFabricModificationsRepairs'), 9.5),
  frs('business-services-other', () => taxWords.t('ukVatSchemes.businessServicesNotListedElsewhere'), 12),
  frs('catering', () => taxWords.t('ukVatSchemes.cateringIncludingRestaurantsTakeaways'), 12.5),
  frs('computer-it-consultancy', () => taxWords.t('ukVatSchemes.computerConsultancy'), 14.5),
  frs('computer-repair', () => taxWords.t('ukVatSchemes.computerRepairServices'), 10.5),
  frs('couriers-freight-transport', () => taxWords.t('ukVatSchemes.couriersFreightOtherTransport'), 10.5),
  frs('electrical-engineering', () => taxWords.t('ukVatSchemes.electricalElectronicComputerEngineering'), 10.5),
  frs('employment-agency', () => taxWords.t('ukVatSchemes.employmentAgencyBusiness'), 11),
  frs('entertainment-sport-recreation', () => taxWords.t('ukVatSchemes.entertainmentSportRecreation'), 6.5),
  frs('estate-agency', () => taxWords.t('ukVatSchemes.estateAgencyPropertyManagementServices'), 12),
  frs('farming-food-processing', () => taxWords.t('ukVatSchemes.farmingFoodProcessing'), 6.5),
  frs('film-radio-tv', () => taxWords.t('ukVatSchemes.filmRadioTelevisionVideoProduction'), 12.5),
  frs('forestry-fishing', () => taxWords.t('ukVatSchemes.forestryFishing'), 6.5),
  frs('health-social-services', () => taxWords.t('ukVatSchemes.healthSocialServices'), 10),
  frs('hiring-renting-goods', () => taxWords.t('ukVatSchemes.hiringRentingGoods'), 10.5),
  frs('investigation-security', () => taxWords.t('ukVatSchemes.investigationSecurity'), 12),
  frs('journalist', () => taxWords.t('ukVatSchemes.journalist'), 12.5),
  frs('laundrette-dry-cleaning', () => taxWords.t('ukVatSchemes.laundretteDryCleaning'), 12),
  frs('lawyers-legal', () => taxWords.t('ukVatSchemes.lawyersLegalServices'), 14.5),
  frs('library-archive-museum', () => taxWords.t('ukVatSchemes.libraryArchiveMuseum'), 6.5),
  frs('management-consultancy', () => taxWords.t('ukVatSchemes.managementConsultancy'), 14),
  frs('mining-quarrying', () => taxWords.t('ukVatSchemes.miningQuarrying'), 10),
  frs('photographers', () => taxWords.t('ukVatSchemes.photographers'), 10.5),
  frs('pubs', () => taxWords.t('ukVatSchemes.pubs'), 6.5),
  frs('real-estate', () => taxWords.t('ukVatSchemes.realEstateActivity'), 12),
  frs('repair-maintenance', () => taxWords.t('ukVatSchemes.repairMaintenance'), 10.5),
  frs('research-development', () => taxWords.t('ukVatSchemes.researchDevelopment'), 14),
  frs('retail-food', () => taxWords.t('ukVatSchemes.retailFoodConfectioneryTobaccoNewspapers'), 4),
  frs('retail-pharmacy', () => taxWords.t('ukVatSchemes.retailPharmacyDispensingOpticianOptometrist'), 8),
  frs('retail-other', () => taxWords.t('ukVatSchemes.retailOther'), 7.5),
  frs('social-work', () => taxWords.t('ukVatSchemes.socialWork'), 10),
  frs('transport-storage', () => taxWords.t('ukVatSchemes.transportStorage'), 10.5),
  frs('travel-agency', () => taxWords.t('ukVatSchemes.travelAgencyTourOperator'), 10),
  frs('wholesale', () => taxWords.t('ukVatSchemes.wholesale'), 7.5),
  frs('limited-cost-trader', () => taxWords.t('ukVatSchemes.limitedCostTrader'), 16.5,
    () => taxWords.t('ukVatSchemes.businessWhoseSpendingRelevantGoods')),
];

/** The first year of FRS registration takes 1 percentage point off the category rate (GOV.UK). */
export const UK_FRS_FIRST_YEAR_DISCOUNT_POINTS = 1;

export type UkSchemeThresholdId = 'uk-flat-rate-entry' | 'uk-flat-rate-exit' | 'uk-cash-accounting' | 'uk-annual-accounting';

export interface UkSchemeThresholdRow {
  id: UkSchemeThresholdId;
  name: string;
  thresholdCents: number;
  currency: 'GBP';
  /** what is measured, in GOV.UK's words */
  measure: string;
  validFrom: string;
  source: string;
  checked: string;
  note?: string;
}

const ESTIMATED = () => taxWords.t('ukVatSchemes.estimatedVatTaxableTurnoverNext');

/** The scheme turnover thresholds (entry and exit), as dated rows. */
export const UK_VAT_SCHEME_THRESHOLDS: UkSchemeThresholdRow[] = [
  {
    id: 'uk-flat-rate-entry', get name() { return taxWords.t('ukVatSchemes.flatRateSchemeEntry'); }, thresholdCents: 15_000_000, currency: 'GBP',
    get measure() { return taxWords.t('ukVatSchemes.expectedVatTaxableTurnoverNext'); },
    validFrom: FROM, source: FRS, checked: CHECKED,
    get note() { return taxWords.t('ukVatSchemes.150000FigureGovUk'); },
  },
  {
    id: 'uk-flat-rate-exit', get name() { return taxWords.t('ukVatSchemes.flatRateSchemeExit'); }, thresholdCents: 23_000_000, currency: 'GBP',
    get measure() { return taxWords.t('ukVatSchemes.totalIncomeIncludingVatExempt'); },
    validFrom: FROM, source: FRS, checked: CHECKED,
    get note() { return taxWords.t('ukVatSchemes.230000LeavingSchemeTested'); },
  },
  {
    id: 'uk-cash-accounting', get name() { return taxWords.t('ukVatSchemes.cashAccountingScheme'); }, thresholdCents: 135_000_000, currency: 'GBP',
    get measure() { return ESTIMATED(); },
    validFrom: '2022-04-01', source: CASH, checked: CHECKED,
    get note() { return taxWords.t('ukVatSchemes.raisedFrom1500001'); },
  },
  {
    id: 'uk-annual-accounting', get name() { return taxWords.t('ukVatSchemes.annualAccountingScheme'); }, thresholdCents: 135_000_000, currency: 'GBP',
    get measure() { return ESTIMATED(); },
    validFrom: '2022-04-01', source: ANNUAL, checked: CHECKED,
    get note() { return taxWords.t('ukVatSchemes.raisedFrom1500001'); },
  },
];

/** The category row for a slug, on a date (the percentages have one dated generation today). */
export function ukFrsCategory(slug: string, date: string, rows: UkFrsCategoryRow[] = UK_FRS_CATEGORIES): UkFrsCategoryRow | undefined {
  return rows.find(row => row.category === slug && row.validFrom <= date && (!row.validTo || date <= row.validTo));
}

/** The percent a scheme user pays on a date, with the first-year discount when asked for. */
export function ukFrsPercent(slug: string, date: string, firstYear = false): number | undefined {
  const row = ukFrsCategory(slug, date);
  if (!row) return undefined;
  return firstYear ? Math.max(0, row.percent - UK_FRS_FIRST_YEAR_DISCOUNT_POINTS) : row.percent;
}

/**
 * Structural problems in the table (a bug in this file, not a tax opinion): never empty on the real table.
 * The rows can be passed in, so each problem's own message can be checked (D-36).
 */
export function ukSchemeProblems(categories: UkFrsCategoryRow[] = UK_FRS_CATEGORIES, thresholds: UkSchemeThresholdRow[] = UK_VAT_SCHEME_THRESHOLDS): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const row of categories) {
    if (seen.has(row.category)) problems.push(`${row.category}: duplicate category`);
    seen.add(row.category);
    if (!(row.percent > 0 && row.percent <= 16.5)) problems.push(`${row.category}: ${row.percent}% is outside the FRS range GOV.UK publishes (up to the 16.5% limited-cost-trader rate)`);
    if (!/^https:\/\/www\.gov\.uk\//.test(row.source)) problems.push(`${row.category}: the source must be a GOV.UK page`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.validFrom)) problems.push(`${row.category}: validFrom is not a date`);
  }
  for (const row of thresholds) {
    if (!(row.thresholdCents > 0)) problems.push(`${row.id}: the threshold must be positive`);
    if (row.currency !== 'GBP') problems.push(`${row.id}: a UK scheme threshold is in GBP`);
    if (!/^https:\/\/www\.gov\.uk\//.test(row.source)) problems.push(`${row.id}: the source must be a GOV.UK page`);
  }
  if (!seen.has('limited-cost-trader')) problems.push('the limited-cost-trader rate is missing');
  return problems;
}
