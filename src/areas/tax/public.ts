/**
 * What other areas and screens may use of tax: browser-safe rules and reads only.
 * This file continues the old `src/accounting/tax` entry point.
 */
export * from './domain/taxCodes';
export * from './domain/taxExemption';
export * from './domain/taxRecompute';
export type { TaxProfiles } from './domain/tax/profile';
export { threshold1099CentsFor } from './domain/tax/us1099Thresholds';
export {
  calculateFederalIncomeTaxWithholding, calculateFicaTax, calculateFutaTax,
  type UsPayFrequency, type UsPayrollFilingStatus,
} from './domain/tax/usFederalPayroll';
export { taxCapabilityPdfLine } from '../../lib/tax/capability';
export { claimableTaxCents, type PurchaseTaxBooks } from '../../lib/tax/purchaseTax';
export { TAX_CATEGORIES } from './domain/tax/taxCategories';
export { splitMinorUnits } from './domain/tax/euTradeReports';
