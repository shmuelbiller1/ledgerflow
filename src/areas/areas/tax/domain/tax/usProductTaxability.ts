/**
 * A-31 (PLAN US-1/US-3): which of A-30's item tax categories are taxable, exempt or reduced in each
 * US state, as dated rows with a source per row.
 *
 * How to read it: this is a **calculation-stage** table. A row is written where the state's published
 * answer is well known; where the state's treatment genuinely varies by product and price (SaaS,
 * services, digital goods, clothing below a price cap) the row is `unclear` and the tool must ask a
 * person instead of guessing. `reduced` means the state taxes the category at less than its own
 * general rate — the rate shown is the state part and local taxes may still apply.
 *
 * A-42 (12 Oct) extended the digital side: SaaS, downloads and streaming are answered per form in
 * `usDigitalTaxability.ts`, and this table's `saas` rows read that one (the `digital-goods` rows keep
 * the list both tables share — `DIGITAL_GOODS_TAXABLE_STATES`). A state that answers a download and a
 * stream differently is therefore `unclear` at the category level, and `digitalFormMismatches()`
 * names those states for a person.
 *
 * Every row carries the state's revenue-department link and the date the table was checked. Before a
 * filing position is taken, a person confirms the row against that source (PLAN §5: an accountant
 * checks one real period).
 */
import { US_STATE_SALES_TAX, stateSalesTaxKnownFrom } from './usStateSalesTax';
import { TAX_CATEGORIES, TAX_CATEGORY_IDS, type TaxCategoryId } from './taxCategories';
import { DIGITAL_GOODS_TAXABLE_STATES, digitalTreatment } from './usDigitalTaxability';
import { taxWords } from '../../../../locales/areas/tax-words';

export type TaxTreatment = 'taxable' | 'exempt' | 'reduced' | 'unclear';

export const TAX_TREATMENT_LABELS: Record<TaxTreatment, string> = {
  get taxable() { return taxWords.t('usProductTaxability.taxable'); },
  get exempt() { return taxWords.t('usProductTaxability.exempt'); },
  get reduced() { return taxWords.t('usProductTaxability.reducedRate'); },
  get unclear() { return taxWords.t('usProductTaxability.notEstablishedHereConfirmState'); },
};

export interface UsProductTaxabilityRow {
  state: string;
  category: TaxCategoryId;
  treatment: TaxTreatment;
  /** for 'reduced': the state part of the rate, as a fraction (e.g. Illinois food 1% = 0.01) */
  rate?: number;
  /** where the answer was read */
  source: string;
  validFrom: string;
  validTo?: string;
  checked: string;
  note?: string;
}

const CHECKED = '2026-10-11';
/** The table starts here: these answers are the ones a person checked in the 2026 session. */
const VALID_FROM = '2026-01-01';

/** Clothing exempt with no cap in this table. */
const CLOTHING_EXEMPT = ['MN', 'NJ', 'PA', 'RI'];
/** Clothing exempt only below a price cap: the answer depends on the item price, so it is not a yes/no. */
const CLOTHING_CAPPED: Partial<Record<string, string>> = {
  get CT() { return taxWords.t('usProductTaxability.exemptUp50Item'); }, get MA() { return taxWords.t('usProductTaxability.exemptUp175Item'); }, get NY() { return taxWords.t('usProductTaxability.exemptUp110Item'); },
};
/** Groceries not taxed at all. */
// #258 review: Illinois (state 1% repealed 1 Jan 2026, Public Act 103-0781) and Arkansas (state 0.125% repealed 1 Jan
// 2026, Act 1008 of 2025) no longer tax groceries at state level; local grocery taxes may remain (GROCERY_NOTE)
const GROCERY_EXEMPT = ['AZ', 'AR', 'CA', 'CO', 'FL', 'GA', 'IL', 'IN', 'IA', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'NE', 'NV', 'NJ', 'NM', 'NC', 'ND', 'OH', 'PA', 'RI', 'SC', 'TX', 'VT', 'VA', 'WA', 'WI', 'WY'];
/** Groceries taxed at a lower state rate (the rate is in the table below). */
const GROCERY_REDUCED: Partial<Record<string, number>> = {
  // #258 review: Alabama 2% from 1 Sep 2025 (Act 2025-305); Utah's state part is 1.75% (3% with the 1% local and
  // 0.25% county options); Virginia left the list (its state part is 0 since 2023, see GROCERY_NOTE)
  AL: 0.02, KS: 0, MO: 0.01225, MS: 0.05, SD: 0.042, TN: 0.04, UT: 0.0175,
};
/** #258 review: the local grocery taxes that remain where the state part is exempt or reduced. */
const GROCERY_NOTE: Partial<Record<string, string>> = {
  get IL() { return taxWords.t('usProductTaxability.state1Ended1Jan'); },
  get AR() { return taxWords.t('usProductTaxability.state0125Ended1'); },
  get VA() { return taxWords.t('usProductTaxability.statePartEnded1Jan'); },
  get UT() { return taxWords.t('usProductTaxability.1Local025County'); },
  get AL() { return taxWords.t('usProductTaxability.localFoodRatesSetEach'); },
};
/** Groceries taxed at the full state rate (the states that do, and are not in either list above). */
const GROCERY_TAXABLE = ['HI', 'ID', 'OK'];
/** Prescription medicine: exempt unless listed here. */
const RX_REDUCED: Partial<Record<string, number>> = { IL: 0.01 };


/** A short, honest note for the categories where the state's answer depends on the product. */
const UNCLEAR_NOTE: Partial<Record<TaxCategoryId, string>> = {
  get saas() { return taxWords.t('usProductTaxability.whetherCloudSoftwareSaleSoftware'); },
  get services() { return taxWords.t('usProductTaxability.servicesTaxedOnlyWhereState'); },
  get 'digital-goods'() { return taxWords.t('usProductTaxability.statesAnswerHereNotEstablished'); },
  get clothing() { return taxWords.t('usProductTaxability.priceCapsItemRulesApply'); },
  get books() { return taxWords.t('usProductTaxability.booksPrintedMatterHaveTheir'); },
};

const sourceFor = (state: string) => US_STATE_SALES_TAX.find(r => r.state === state)?.source || '';

function treatmentFor(state: string, category: TaxCategoryId, noStateTax: boolean): { treatment: TaxTreatment; rate?: number; note?: string } {
  // A-42: the SaaS answer is kept per form in usDigitalTaxability; this row reads it, never a guess
  if (category === 'saas' && !noStateTax) {
    const row = digitalTreatment(state, 'saas');
    return { treatment: row?.treatment ?? 'unclear', ...(row?.rate !== undefined ? { rate: row.rate } : {}), ...(row?.note ? { note: row.note } : {}) };
  }
  if (noStateTax) return { treatment: category === 'general' ? 'exempt' : 'unclear' };
  switch (category) {
    case 'general':
    case 'prepared-food':
      return { treatment: 'taxable' };
    case 'clothing':
      if (CLOTHING_EXEMPT.includes(state)) return { treatment: 'exempt' };
      if (state in CLOTHING_CAPPED) return { treatment: 'unclear' };
      return { treatment: 'taxable' };
    case 'groceries': {
      const note = GROCERY_NOTE[state] ? { note: GROCERY_NOTE[state] } : {};
      if (GROCERY_EXEMPT.includes(state)) return { treatment: 'exempt', ...note };
      if (state in GROCERY_REDUCED) return { treatment: 'reduced', rate: GROCERY_REDUCED[state], ...note };
      if (GROCERY_TAXABLE.includes(state)) return { treatment: 'taxable' };
      return { treatment: 'unclear' };
    }
    case 'prescription-medicine':
      if (state in RX_REDUCED) return { treatment: 'reduced', rate: RX_REDUCED[state] };
      return { treatment: 'exempt' };
    case 'digital-goods':
      return DIGITAL_GOODS_TAXABLE_STATES.includes(state) ? { treatment: 'taxable' } : { treatment: 'exempt' };
    case 'saas':
    case 'services':
    case 'books':
      return { treatment: 'unclear' };
  }
}

function expand(): UsProductTaxabilityRow[] {
  const rows: UsProductTaxabilityRow[] = [];
  for (const state of US_STATE_SALES_TAX) {
    const source = sourceFor(state.state);
    const noStateTax = state.rate === 0;
    for (const category of TAX_CATEGORY_IDS) {
      const { treatment, rate, note: own } = treatmentFor(state.state, category, noStateTax);
      const note = () => [
        treatment === 'unclear' ? UNCLEAR_NOTE[category] : undefined,
        own,
        category === 'clothing' && state.state in CLOTHING_CAPPED ? CLOTHING_CAPPED[state.state] : undefined,
        treatment === 'reduced' ? taxWords.t('usProductTaxability.stateLocalPartMayStill') : undefined,
        noStateTax && category !== 'general' ? taxWords.t('usProductTaxability.noStateSalesTaxLocal') : undefined,
      ].filter(Boolean).join('; ');
      // UT-01 (audit #1002): the category answers were examined as of 2026 and are dated from then. The
      // 'general' category is the state's general rate itself, so it holds as far back as that rate is known.
      const validFrom = category === 'general' ? (stateSalesTaxKnownFrom(state.state) ?? VALID_FROM) : VALID_FROM;
      const row: UsProductTaxabilityRow = {
        state: state.state, category, treatment, ...(rate !== undefined ? { rate } : {}),
        source, validFrom, checked: CHECKED,
      };
      // read each time it is shown, so it follows the language of the screen
      if (note()) Object.defineProperty(row, 'note', { enumerable: true, get: note });
      rows.push(row);
    }
  }
  return rows;
}

/** 51 states + DC × 9 categories, one dated row each. */
export const US_PRODUCT_TAXABILITY: UsProductTaxabilityRow[] = expand();

/**
 * UT-01 (audit #1002): earlier answers that differ from the 2026 row, each from a dated source. A date
 * before every row a state and category has is unknown — a 2026 answer is never backdated.
 */
export const US_PRODUCT_TAXABILITY_HISTORY: UsProductTaxabilityRow[] = [
  {
    // the 1% state rate on qualifying food ended 31 Dec 2025 (Public Act 103-0781); the row starts after the
    // state's grocery-tax holiday so that period stays unknown here
    state: 'IL', category: 'groceries', treatment: 'reduced', rate: 0.01,
    source: 'https://tax.illinois.gov/content/dam/soi/en/web/tax/research/publications/bulletins/documents/2026/fy-2026-03.pdf',
    validFrom: '2023-07-01', validTo: '2025-12-31', checked: '2026-11-22',
    get note() { return taxWords.t('usProductTaxability.qualifyingFood1StateRate'); },
  },
];

/** The rows for one state (and one category, when asked): the current row first, then the dated history. */
export function productTaxabilityRows(state: string, category?: TaxCategoryId): UsProductTaxabilityRow[] {
  const code = state.toUpperCase();
  const own = (r: UsProductTaxabilityRow) => r.state === code && (!category || r.category === category);
  return [...US_PRODUCT_TAXABILITY.filter(own), ...US_PRODUCT_TAXABILITY_HISTORY.filter(own)];
}

/**
 * The treatment of a category in a state. With a date, the row in force on that date (undefined when no
 * row covers it: unknown, never the current answer backdated); without one, the current row.
 */
export function productTreatment(state: string, category: TaxCategoryId, date?: string): UsProductTaxabilityRow | undefined {
  const rows = productTaxabilityRows(state, category);
  if (date === undefined) return rows[0];
  return rows.find(r => r.validFrom <= date && (!r.validTo || date <= r.validTo));
}

/**
 * True only when the state's published answer is that the category is not taxed. With a date (UT-01), the
 * answer in force on that date: a date no row covers is not exempt (unknown is never read as exempt).
 */
export function productIsExempt(state: string, category: TaxCategoryId, date?: string): boolean {
  return productTreatment(state, category, date)?.treatment === 'exempt';
}

/** The categories a state's table leaves for a person to confirm (never shown as a yes/no). */
export function unclearCategories(state: string): TaxCategoryId[] {
  return productTaxabilityRows(state).filter(r => r.treatment === 'unclear').map(r => r.category);
}

export const US_PRODUCT_TAXABILITY_CATEGORIES = TAX_CATEGORIES.map(c => c.id);
