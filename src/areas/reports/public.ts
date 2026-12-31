/**
 * What other areas and screens may use of reports: browser-safe rules and reads only.
 */
export {
  isWithholdingPayment, withheldFromVendors, YMD,
  type WithheldFromVendor, type WithholdingPayment,
} from './domain/withheldFromVendors';
export { viewPicks, type ViewSettings } from './domain/savedViewEntries';
