import { nonnegativeSafeInteger as cents, optionalBool, positiveNumber, trimmedLabel120, trimmedText, z } from '../../lib/validation';

/** What a line and a milestone of a quote may hold (`estimate.save`). */
const text = (max: number) => trimmedText.max(max);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date is YYYY-MM-DD');

export const lineSchema = z.object({
  itemId: text(200).optional(),
  /** W-08: the vendor buys the units and ships them straight to the customer (no stock moves) */
  dropShip: optionalBool,
  description: text(300).min(1),
  quantity: positiveNumber.max(1_000_000),
  unitPriceCents: cents,
  amountCents: cents,
  /** CRM labels carried from the deal (section 3, step 4 of docs/design/CRM.md): section and location */
  dimensions: z.record(z.string(), z.string()).optional(),
}).strict();

/** A milestone is a share of the order with an optional date; invoicing one writes `invoicedAt`. */
export const milestoneSchema = z.object({
  id: trimmedLabel120,
  label: text(80).min(1),
  percent: positiveNumber.max(100),
  due: day.optional(),
  invoicedAt: trimmedText.max(40).optional(),
}).strict();
