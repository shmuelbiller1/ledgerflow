import { taxWords } from '../../../../locales/areas/tax-words';
/**
 * A-30 (PLAN US-1/US-3, L-1): the item tax categories — the small shared vocabulary that lets a
 * state rule (A-31) treat clothing, groceries, digital goods, SaaS and services differently.
 *
 * What this is: labels a person puts on an item (`InventoryItem.productTaxCategory`). What it is
 * not: a rate, a calc, or a claim that an item is exempt — the state table (A-31) and the engine
 * decide that from the seller's place, the buyer's state and the date. Pure data and lookups.
 */

export type TaxCategoryId =
  | 'general'
  | 'clothing'
  | 'groceries'
  | 'prepared-food'
  | 'prescription-medicine'
  | 'books'
  | 'digital-goods'
  | 'saas'
  | 'services';

export interface TaxCategory {
  id: TaxCategoryId;
  /** English label; menus stay English (the owner's rule) */
  label: string;
  description: string;
  /** true when the category is about a service rather than a good */
  service?: boolean;
}

export const TAX_CATEGORIES: TaxCategory[] = [
  { id: 'general', get label() { return taxWords.t('taxCategories.generalGoods'); }, get description() { return taxWords.t('taxCategories.tangibleGoodsNoSpecialCategory'); } },
  { id: 'clothing', get label() { return taxWords.t('taxCategories.clothing'); }, get description() { return taxWords.t('taxCategories.clothingFootwearSeveralStatesExempt'); } },
  { id: 'groceries', get label() { return taxWords.t('taxCategories.groceriesFoodHome'); }, get description() { return taxWords.t('taxCategories.foodBoughtTakeAwayMost'); } },
  { id: 'prepared-food', get label() { return taxWords.t('taxCategories.preparedFoodRestaurants'); }, get description() { return taxWords.t('taxCategories.foodSoldReadyEatUsually'); } },
  { id: 'prescription-medicine', get label() { return taxWords.t('taxCategories.prescriptionMedicine'); }, get description() { return taxWords.t('taxCategories.prescriptionDrugsExemptMostStates'); } },
  { id: 'books', get label() { return taxWords.t('taxCategories.booksPrintedMatter'); }, get description() { return taxWords.t('taxCategories.booksNewspapersPrintedMatterSeveral'); } },
  { id: 'digital-goods', get label() { return taxWords.t('taxCategories.digitalGoods'); }, get description() { return taxWords.t('taxCategories.downloadsStreamingSoftwareDeliveredElectronically'); } },
  { id: 'saas', get label() { return taxWords.t('taxCategories.softwareAsServiceSaas'); }, get description() { return taxWords.t('taxCategories.cloudSoftwareSomeStatesTax'); } },
  { id: 'services', get label() { return taxWords.t('taxCategories.services'); }, get description() { return taxWords.t('taxCategories.servicesGeneralTaxedSomeStates'); }, service: true },
];

const BY_ID = new Map(TAX_CATEGORIES.map(c => [c.id, c]));

/** The category for an id, or undefined when an item carries something this table does not know. */
export function taxCategory(id: string | null | undefined): TaxCategory | undefined {
  return id ? BY_ID.get(id as TaxCategoryId) : undefined;
}

/** The plain label for an id; an unknown id is shown as-is rather than hidden. */
export function taxCategoryLabel(id: string | null | undefined): string {
  if (!id) return '';
  return taxCategory(id)?.label ?? id;
}

/** The id a stored value means, or `general` for an item with none — never a guess for an unknown id. */
export function effectiveTaxCategory(id: string | null | undefined): TaxCategoryId | undefined {
  if (!id) return 'general';
  return taxCategory(id)?.id;
}

/** The ids a filter offers (in the table's order). */
export const TAX_CATEGORY_IDS: TaxCategoryId[] = TAX_CATEGORIES.map(c => c.id);

export interface CategorizedItem {
  productTaxCategory?: string;
}

/**
 * The items in one tax category, for a list filter. `all` returns everything; an unknown id returns
 * nothing and is the caller's to report (this function does not silently treat it as `general`).
 */
export function filterItemsByTaxCategory<T extends CategorizedItem>(items: T[], category: TaxCategoryId | 'all' | ''): T[] {
  if (!category || category === 'all') return items;
  if (!taxCategory(category)) return [];
  return items.filter(i => effectiveTaxCategory(i.productTaxCategory) === category);
}
