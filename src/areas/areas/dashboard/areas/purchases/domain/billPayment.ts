/**
 * Paying vendor bills: when two open bills of one vendor could be the same bill, a payment must
 * not settle both. The screen stops and asks a person which one is the real bill; nothing here
 * merges, voids, edits or pays a bill.
 *
 * The rule is the one the duplicate bill review uses (src/lib/duplicateBills.ts): one vendor, one
 * currency, the same exact amount, and either the same document number or at most three calendar
 * days apart. It is a prompt to check, not proof: two real deliveries can look like this.
 */
import { calculateAmountDue } from '../../../lib/documentMath';
import { DATE_WINDOW_DAYS, sameBillNumber } from '../../../lib/duplicateBills';

export interface PayableBillLike {
  id: string;
  vendorId?: string;
  number?: string;
  date?: string;
  amountCents?: number;
  amountPaidCents?: number;
  depositCents?: number;
  currency?: string;
  status?: string;
  metadata?: { poId?: unknown; poNumber?: unknown } & Record<string, unknown>;
}

/** Not a payable any more: a payment never applies to one of these. */
const NOT_PAYABLE = new Set(['draft', 'void', 'cancelled', 'canceled', 'rejected', 'paid']);

const clean = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function dayNumber(ymd: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const time = Date.parse(`${ymd}T00:00:00Z`);
  return Number.isFinite(time) ? Math.round(time / 86400000) : null;
}

/** Open bills that still owe something: the only entries a payment can be applied to. */
export function openBillsWithDue<T extends PayableBillLike>(bills: readonly T[]): T[] {
  return bills.filter(bill => !NOT_PAYABLE.has(clean(bill.status).toLowerCase()) && calculateAmountDue(bill) > 0);
}

/**
 * Whether two bills could be one bill entered twice: the same vendor, the same currency (a bill
 * that names none is in `homeCurrency`) and the same total, and either the same document number or
 * at most three days apart. `false` when either bill is not a payable.
 */
export function couldBeSameBill(a: PayableBillLike, b: PayableBillLike, homeCurrency?: string): boolean {
  if (a.id === b.id) return false;
  if (NOT_PAYABLE.has(clean(a.status).toLowerCase()) || NOT_PAYABLE.has(clean(b.status).toLowerCase())) return false;
  const vendor = (bill: PayableBillLike) => clean(bill.vendorId);
  if (!vendor(a) || vendor(a) !== vendor(b)) return false;
  const currency = (bill: PayableBillLike) => (clean(bill.currency) || clean(homeCurrency)).toUpperCase();
  if (!currency(a) || currency(a) !== currency(b)) return false;
  if (!Number.isSafeInteger(a.amountCents) || a.amountCents !== b.amountCents) return false;
  if (sameBillNumber(a, b)) return true;
  const [da, db] = [dayNumber(clean(a.date).slice(0, 10)), dayNumber(clean(b.date).slice(0, 10))];
  return da !== null && db !== null && Math.abs(da - db) <= DATE_WINDOW_DAYS;
}

/**
 * The pairs among `bills` (the bills a payment would settle) that could be the same bill. Empty
 * when no two of them look alike. The caller stops and asks the person; it never picks one.
 */
export function possibleDuplicateBillPairs<T extends PayableBillLike>(bills: readonly T[], homeCurrency?: string): Array<[T, T]> {
  const open = openBillsWithDue(bills);
  const pairs: Array<[T, T]> = [];
  for (let i = 0; i < open.length; i++) {
    for (let j = i + 1; j < open.length; j++) {
      if (couldBeSameBill(open[i], open[j], homeCurrency)) pairs.push([open[i], open[j]]);
    }
  }
  return pairs;
}
