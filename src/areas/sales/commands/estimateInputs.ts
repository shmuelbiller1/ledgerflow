/** What `estimate.save` and `estimate.status` accept (`src/server/commands/estimates.ts` runs them). */
import { trimmedText, optionalDict, recordId, nonnegativeSafeInteger, trimmedLabel120, z } from '../../../lib/validation';
import { lineSchema, milestoneSchema } from '../../../server/commands/estimateLineSchemas';
import { MAX_EXTRAS } from '../domain/quoteExtras';

const idSchema = recordId;
const cents = nonnegativeSafeInteger;
const text = (max: number) => trimmedText.max(max);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date is YYYY-MM-DD');

const STATUSES = ['draft', 'sent', 'accepted', 'declined', 'converted', 'expired'] as const;

export const estimateSaveInput = z.object({
  /** absent when a new quote is written; present when its terms or milestones change */
  id: idSchema.optional(),
  /** the number the estimate series gave it; required for a new quote, never re-chosen for an existing one */
  number: text(40).optional(),
  /** required when the quote is written (no `id`); a change may name only what it touches */
  customerId: text(200).min(1).optional(),
  customerName: text(200).min(1).optional(),
  date: day.optional(),
  expiryDate: day.optional(),
  amountCents: cents.optional(),
  currency: text(8).min(3).max(8).optional(),
  description: text(400).optional(),
  status: z.enum(STATUSES).optional(),
  lines: z.array(lineSchema).max(500).optional(),
  /** extras the customer may take, outside the total */
  optionalLines: z.array(lineSchema).max(MAX_EXTRAS).optional(),
  coverLetter: text(4000).optional(),
  milestones: z.array(milestoneSchema).max(20).optional(),
  /** the milestone an invoice was just made for: only that one is marked, whatever happened to the others meanwhile */
  invoicedMilestoneId: trimmedLabel120.optional(),
  /** the record as the screen showed it, with its `updatedAt`: a colleague's later change is then not put back unseen */
  opened: optionalDict,
}).strict();

export const estimateStatusInput = z.object({
  id: idSchema,
  status: z.enum(['accepted', 'declined', 'converted']),
  /** the customer's own reference, for an accepted order */
  customerReference: text(100).optional(),
  /** the optional extras the customer takes, for an accepted order: `extra-1` is the first one offered */
  extras: z.array(trimmedLabel120).max(MAX_EXTRAS).optional(),
  /** the invoice that took the order over, for `converted` */
  convertedInvoiceId: idSchema.optional(),
}).strict();
