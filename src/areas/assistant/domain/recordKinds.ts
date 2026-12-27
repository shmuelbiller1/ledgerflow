/**
 * What `record.save` needs for each kind of record, for an assistant that prepares one. The command itself takes any fields, as
 * the screens send complete records; a schedule without `isActive` or an asset without its accounts was saved and then never did
 * anything. A new record is checked whole, a change only in what it sends.
 */
import { z } from '../../../lib/validation';
import { PLAIN_RECORD_SERVER_KEYS } from '../../../lib/plainRecords';
import type { Loan } from '../../../lib/loans';
import type { FixedAsset, PurchaseOrder, RecurringTransaction, TaxRate } from '../../../types';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a day is written 2026-03-31');
const cents = z.number().int().min(0).describe('whole number in the smallest unit of the currency');
const text = z.string().trim().min(1).max(500);
const id = z.string().trim().min(1).max(200);
const currency = z.string().regex(/^[A-Z]{3}$/, 'a currency is three capital letters');
const dimensions = z.record(z.string(), z.string());
const extra = z.record(z.string(), z.unknown());
const entryLine = z.object({ accountId: id, amountCents: z.number().int(), description: z.string().max(500).optional(), dimensions: dimensions.optional() }).passthrough();
const copied = { amountCents: cents, currency: currency.optional(), dueDays: z.number().int().min(0).max(365).describe('days until it is due') };

/** The fields of a record as the program knows them; a name that is not in its type does not compile. */
type FieldsOf<T> = Partial<Record<keyof T, z.ZodType>>;
type Schedule = RecurringTransaction & { billTemplate?: unknown; estimateTemplate?: unknown; sourceInvoiceId?: string };

const recurring = z.object({
  description: text, amountCents: cents, isActive: z.boolean().describe('true, or it never runs'),
  frequency: z.enum(['daily', 'weekly', 'monthly', 'quarterly', 'yearly']),
  nextOccurrence: day.describe('the first day it runs'), endDate: day.optional().describe('its last day; without one it goes on'),
  type: z.enum(['invoice', 'bill', 'estimate', 'entry']).optional(), status: z.enum(['active', 'paused', 'completed']).optional(),
  anchorDay: z.number().int().min(1).max(31).optional(), payee: z.string().max(200).optional(), sourceInvoiceId: id.optional(),
  invoiceTemplate: z.object({ customerId: id, customerName: text, items: z.array(extra).min(1), ...copied }).passthrough().optional().describe('for an invoice: what each draft copies'),
  billTemplate: z.object({ vendorId: id, vendorName: text, splits: z.array(extra).min(1), ...copied }).passthrough().optional().describe('for a bill'),
  estimateTemplate: extra.optional(),
  template: z.object({ lines: z.array(entryLine).optional() }).passthrough().optional().describe('for an entry: at least two lines that add up to zero'),
} satisfies FieldsOf<Schedule>).strict();

const purchaseOrders = z.object({
  poNumber: text, vendorId: id, vendorName: text, issueDate: day, expectedDeliveryDate: day.optional(), status: z.enum(['draft', 'pending_approval', 'approved', 'partially_received', 'received', 'billed', 'closed', 'cancelled']),
  items: z.array(z.object({ id, description: text, quantity: z.number().positive(), unitPriceCents: cents, totalCents: cents, accountId: id.optional(), itemId: id.optional() }).passthrough()).min(1),
  totalAmountCents: cents.describe('the total of the items'), currency, notes: z.string().max(5000).optional(), approvalStatus: z.enum(['pending', 'approved', 'rejected']).optional(),
  blanket: z.object({ validUntil: day, capCents: cents.optional() }).optional(), receipts: z.array(extra).optional(), metadata: extra.optional(),
} satisfies FieldsOf<PurchaseOrder>).strict();

const taxRates = z.object({
  name: text, rate: z.number().min(0).max(1, 'the rate is a fraction: 0.2 is 20%').describe('a fraction: 0.2 is 20%'), type: z.enum(['Sales', 'Income', 'Payroll']),
  treatment: z.enum(['standard', 'zero_rated', 'exempt', 'reverse_charge', 'out_of_scope']).optional(), appliesTo: z.enum(['sales', 'purchases', 'both']).optional(),
  components: z.array(z.object({ name: text, rate: z.number().min(0).max(100).describe('a percent: 20 is 20%') }).passthrough()).optional().describe('its parts, such as a federal and a state one; their rates are percents'),
  jurisdiction: z.string().max(200).optional(), timeSeries: z.array(extra).optional(),
} satisfies FieldsOf<TaxRate>).strict();

const assets = z.object({
  name: text, purchaseDate: day, purchasePriceCents: cents, salvageValueCents: cents, usefulLifeYears: z.number().positive().max(100), depreciationMethod: z.enum(['straight-line', 'declining-balance']),
  accumulatedDepreciationCents: cents, status: z.enum(['active', 'in_progress']), expenseAccountId: id.describe('where its monthly depreciation is a cost'), accumulatedAccountId: id.describe('where its depreciation adds up'),
  assetAccountId: id.optional().describe('the account its cost is in'), dimensions: dimensions.optional(), assetTag: z.string().max(100).optional(), location: z.string().max(200).optional(),
  warrantyExpires: day.optional(), insuranceRenews: day.optional(), nextServiceDue: day.optional(), maintenance: z.array(extra).optional(), sourceBillId: id.optional(), sourceBillLine: z.number().int().optional(),
} satisfies FieldsOf<FixedAsset>).strict();

const loans = z.object({
  lender: text, principalCents: cents, annualRate: z.number().min(0).max(1, 'the rate is a fraction: 0.065 is 6.5%').describe('a fraction: 0.065 is 6.5%'), termMonths: z.number().int().min(1).max(600),
  startDate: day, firstPaymentDate: day, liabilityAccountId: id, interestAccountId: id, bankAccountId: id, currency, reference: text.describe('what every entry of the loan carries, such as LOAN-0001'), note: z.string().max(2000).optional(),
  payments: z.array(extra).max(0, 'payments are recorded with loan.payment').optional(),
} satisfies FieldsOf<Loan>).strict();

const KINDS = { recurring, purchaseOrders, taxRates, assets, loans } as const;
export type RecordKind = keyof typeof KINDS;
/** Kinds with an action of their own, which knows more about them. */
const OWN_ACTION: Readonly<Record<string, string>> = { projects: 'project.create', inventory: 'inventoryitem.save', estimates: 'estimate.save' };
const isKind = (collection: string): collection is RecordKind => Object.hasOwn(KINDS, collection);

const SAID: ReadonlyArray<readonly [RecordKind, RegExp]> = [
  ['purchaseOrders', /\b(purchase orders?|p\.?o\.?s?)\b/i], ['taxRates', /\b(tax|vat|gst) (rates?|codes?)\b/i], ['loans', /\b(loans?|mortgages?)\b/i],
  ['recurring', /\b(recurring|repeat\w*|every (day|week|month|quarter|year)|(dai|week|month|quarter|year)ly)\b/i], ['assets', /\b(fixed )?assets?\b|\bequipment\b/i],
];
/** The kind of record a person's words are about. */
export const kindIn = (words: string): RecordKind | undefined => SAID.find(([, said]) => said.test(words))?.[0];

/** What the kind takes, as JSON Schema. */
export const fieldsOfKind = (kind: RecordKind): Record<string, unknown> => z.toJSONSchema(KINDS[kind], { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
/** Each kind with the fields a new one must have. */
export const neededByKind = (): Record<string, string[]> => Object.fromEntries((Object.keys(KINDS) as RecordKind[]).map(kind => [kind, (fieldsOfKind(kind).required as string[] | undefined) ?? []]));

function unfinishedSchedule(data: Record<string, unknown>): string | undefined {
  const lines = (data.template as { lines?: Array<{ amountCents: number }> } | undefined)?.lines;
  if (data.type === 'invoice') return data.invoiceTemplate ? undefined : 'invoiceTemplate: an invoice that repeats needs it';
  if (data.type === 'bill') return data.billTemplate ? undefined : 'billTemplate: a bill that repeats needs it';
  if (data.type === 'estimate' || data.invoiceTemplate || data.billTemplate || data.estimateTemplate) return undefined;
  if (!lines || lines.length < 2) return 'template.lines: an entry that repeats needs at least two lines (for an invoice or a bill give type and its template)';
  return lines.reduce((sum, line) => sum + line.amountCents, 0) === 0 ? undefined : 'template.lines: they must add up to zero';
}

const MOST_NAMED = 6;
/** What is wrong with a record an assistant wants to save, or undefined. */
export function recordProblem(input: { collection: string; id?: string; create?: boolean; data: Record<string, unknown>; unset?: string[] }): string | undefined {
  const { collection, data } = input, isNew = input.create ?? !input.id;
  if (!isKind(collection)) return isNew && OWN_ACTION[collection] ? `use ${OWN_ACTION[collection]} to make a new one` : undefined;
  const needed = neededByKind()[collection]!.filter(name => input.unset?.includes(name));
  if (needed.length) return `${needed.join(', ')}: it cannot be without it`;
  // the books keep these themselves, so a record sent back whole is not wrong for having them; a dotted name sets one field inside another, which only the record itself can be checked for
  const plain = Object.fromEntries(Object.entries(data).filter(([name]) => !(PLAIN_RECORD_SERVER_KEYS as readonly string[]).includes(name) && (isNew || !name.includes('.'))));
  const read = (isNew ? KINDS[collection] : KINDS[collection].partial()).safeParse(plain);
  if (!read.success) {
    const known = Object.keys(KINDS[collection].shape);
    const said = read.error.issues.map(issue => (issue.code === 'unrecognized_keys' ? `${issue.keys.join(', ')}: not a field of it (its fields: ${known.join(', ')})`
      : `${issue.path.join('.')}: ${issue.code === 'invalid_type' && issue.input === undefined && !(String(issue.path[0]) in plain) ? 'is missing' : issue.message}`));
    return said.slice(0, MOST_NAMED).join('; ') + (said.length > MOST_NAMED ? `; and ${said.length - MOST_NAMED} more` : '');
  }
  return collection === 'recurring' && isNew ? unfinishedSchedule(plain) : undefined;
}
