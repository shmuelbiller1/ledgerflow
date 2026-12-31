import en from '../en/purchases.json';
import { defineArea } from '../area';

/**
 * Purchases & AP: bills, supplier records, and the approval decision on a held bill.
 *
 * The English column is imported here, so it travels in the chunk of the screens that show it. Another
 * language is downloaded per area by `useArea` — nothing here names it.
 */
export const purchases = defineArea('purchases', en);
