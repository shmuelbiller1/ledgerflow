/**
 * What `record.save` needs for each kind of record, for an assistant that prepares one. The command itself takes any fields, as
 * the screens send complete records; a schedule without `isActive` or with a mistyped interval was saved and then never did
 * anything. A new record is checked whole, a change only in what it sends.
 */
import { addDaysYMD } from '../../../lib/calendarDate';
import { PLAIN_RECORD_SERVER_KEYS } from '../../../lib/plainRecords';
import { effectiveRate, type TaxComponent } from '../../tax/public';
import { z } from '../../../lib/validation';
import type { Loan } from '../../../lib/loans';
import type { FixedAsset, PurchaseOrder, RecurringTransaction, TaxRate } from '../../../types';

const realDay = (value: string) => { try { return addDaysYMD(value, 0) === value; } catch { return false; } };
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a day is written 2026-03-31').refine(realDay, 'there is no such day');
const cents = z.number().int().min(0).describe('whole number in the smallest unit of the currency');
const text = z.string().trim().min(1).max(500);
const id = z.string().trim().min(1).max(200);
const currency = z.string().regex(/^[A-Z]{3}$/, 'a currency is three capital letters');
const dimensions = z.record(z.string(), z.string());
const extra = z.record(z.string(), z.unknown());
const entryLine = z.object({ accountId: id, amountCents: z.number().int(), description: z.string().max(500).optional(), dimensions: dimensions.optional() }).passthrough();
const invoiceLine = z.object({ description: z.string().max(5000), quantity: z.number(), rateCents: z.number().describe('the price of one'), amountCents: z.number().int().describe('quantity × rateCents'), accountId: z.string().optional(), dimensions: dimensions.optional() }).passthrough();
const billLine = z.object({ accountId: id, amountCents: z.number().int(), description: z.string().max(5000).optional(), dimensions: dimensions.optional() }).passthrough();
const copied = { amountCents: cents.describe('the total of each one, tax included'), currency: currency.optional(), dueDays: z.number().int().min(0).max(3650).optional().describe('days until it is due') };

/** The fields of a record as the program knows them; a name that is not in its type does not compile. */
type FieldsOf<T> = Partial<Record<keyof T, z.ZodType>>;
type Schedule = RecurringTransaction & { billTemplate?: unknown; estimateTemplate?: unknown; sourceInvoiceId?: string; sourceEstimateId?: string };
type Order = PurchaseOrder & { requestedBy?: string };

const recurring = z.object({
  description: text, amountCents: cents.describe('the same as the amount of what it copies'), isActive: z.boolean().describe('true, or it never runs; false pauses it'),
  frequency: z.enum(['daily', 'weekly', 'monthly', 'quarterly', 'yearly']),
  nextOccurrence: day.describe('the first day it runs'), endDate: day.optional().describe('its last day; without one it goes on'),
  type: z.enum(['invoice', 'bill', 'estimate', 'entry']).optional(), status: z.enum(['active', 'paused', 'completed']).optional(),
  anchorDay: z.number().int().min(1).max(31).optional(), payee: z.string().max(200).optional(), sourceInvoiceId: id.optional(), sourceEstimateId: id.optional(), exchangeRate: z.number().positive().optional(),
  invoiceTemplate: z.object({ customerId: id, customerName: text, items: z.array(invoiceLine).min(1), ...copied }).passthrough().optional().describe('for an invoice: what each draft copies'),
  billTemplate: z.object({ vendorId: id, vendorName: text, splits: z.array(billLine).min(1), ...copied }).passthrough().optional().describe('for a bill'),
  estimateTemplate: z.object({ customerId: id, lines: z.array(extra).min(1) }).passthrough().optional().describe('for an estimate'),
  template: z.object({ lines: z.array(entryLine).optional() }).passthrough().optional().describe('for an entry: at least two lines that add up to zero'),
} satisfies FieldsOf<Schedule>);

const purchaseOrders = z.object({
  poNumber: text, vendorId: id, vendorName: text, issueDate: day, expectedDeliveryDate: day.optional(), status: z.enum(['draft', 'pending_approval', 'approved', 'partially_received', 'received', 'billed', 'closed', 'cancelled']),
  items: z.array(z.object({ id, description: text, quantity: z.number().positive(), unitPriceCents: cents, totalCents: cents, accountId: id.optional(), itemId: id.optional() }).passthrough()).min(1),
  totalAmountCents: cents.describe('the total of the items'), currency, notes: z.string().max(5000).optional(), approvalStatus: z.enum(['pending', 'approved', 'rejected']).optional(),
  blanket: z.object({ validUntil: day, capCents: cents.optional() }).optional(), receipts: z.array(extra).optional(), metadata: extra.optional(),
} satisfies FieldsOf<Order>);

const taxRates = z.object({
  name: text, rate: z.number().min(0).max(1, 'the rate is a fraction: 0.2 is 20%').describe('a fraction: 0.2 is 20%'), type: z.enum(['Sales', 'Income', 'Payroll']),
  treatment: z.enum(['standard', 'zero_rated', 'exempt', 'reverse_charge', 'out_of_scope']).optional(), appliesTo: z.enum(['sales', 'purchases', 'both']).optional(),
  components: z.array(z.object({ name: text, rate: z.number().min(0).max(100).describe('a percent: 20 is 20%') }).passthrough()).optional().describe('its parts, such as a federal and a state one. Their rates are percents, together the same as rate; where there are parts, they are what is charged'),
  jurisdiction: z.string().max(200).optional(), timeSeries: z.array(extra).optional(),
} satisfies FieldsOf<TaxRate>);

const assets = z.object({
  name: text, purchaseDate: day, purchasePriceCents: cents, salvageValueCents: cents, usefulLifeYears: z.number().positive().max(100), depreciationMethod: z.enum(['straight-line', 'declining-balance']),
  accumulatedDepreciationCents: cents.describe('0 for a new one'), status: z.enum(['active', 'in_progress', 'disposed']).describe('active or in_progress; asset.dispose sells or scraps it'),
  expenseAccountId: id.describe('where its monthly depreciation is a cost'), accumulatedAccountId: id.describe('where its depreciation adds up'),
  assetAccountId: id.optional().describe('the account its cost is in'), dimensions: dimensions.optional(), assetTag: z.string().max(100).optional(), location: z.string().max(200).optional(),
  warrantyExpires: day.optional(), insuranceRenews: day.optional(), nextServiceDue: day.optional(), maintenance: z.array(extra).optional(), sourceBillId: id.optional(), sourceBillLine: z.number().int().optional(),
} satisfies FieldsOf<FixedAsset>);

const loans = z.object({
  lender: text, principalCents: cents.min(1), annualRate: z.number().min(0).max(1, 'the rate is a fraction: 0.065 is 6.5%').describe('a fraction: 0.065 is 6.5%'), termMonths: z.number().int().min(1).max(600),
  startDate: day, firstPaymentDate: day, liabilityAccountId: id, interestAccountId: id, bankAccountId: id, currency, reference: text.describe('what every entry of the loan carries, such as LOAN-0001'), note: z.string().max(2000).optional(),
  payments: z.array(extra).optional().describe('left out: loan.payment records them'),
} satisfies FieldsOf<Loan>);

const KINDS = { recurring, purchaseOrders, taxRates, assets, loans } as const;
export type RecordKind = keyof typeof KINDS;

/** What the books write on a record themselves. In a change they are let through, for a record sent back whole: the command refuses a real change of them. */
const OWN_FIELDS: Record<RecordKind, readonly string[]> = {
  recurring: ['lastOccurrence', 'generatedCount', 'lastErrorCode', 'lastErrorAt', 'cursorVersion'] satisfies Array<keyof Schedule>,
  purchaseOrders: ['approvedBy', 'approvedAt', 'requestedBy', 'billId'] satisfies Array<keyof Order>,
  taxRates: [],
  assets: ['depreciatedThrough', 'lastDepreciationTransactionId', 'disposedOn', 'disposalProceedsCents', 'disposalGainLossCents', 'disposalTransactionId', 'costAdditions', 'placedInService', 'transfers', 'partialDisposals'] satisfies Array<keyof FixedAsset>,
  loans: [],
};
/** Kinds with an action of their own, which knows more about them. */
const OWN_ACTION: Readonly<Record<string, string>> = { projects: 'project.create', inventory: 'inventoryitem.save', estimates: 'estimate.save' };
const isKind = (collection: string): collection is RecordKind => Object.hasOwn(KINDS, collection);

const REPEATS = /\b(recurring|repeat\w*|schedules?|every (day|week|month|quarter|year)|(dai|week|month|quarter|year)ly)\b/i;
const DOCUMENT = /\b(invoices?|bills?|estimates?|quotes?|entr(y|ies)|journals?)\b/i;
const SAID: ReadonlyArray<readonly [RecordKind, RegExp]> = [
  ['purchaseOrders', /\b(purchase orders?|p\.?o\.?s?)\b/i], ['taxRates', /\b(tax|vat|gst) (rates?|codes?)\b/i], ['loans', /\b(loans?|mortgages?)\b/i], ['assets', /\b(fixed )?assets?\b|\bequipment\b/i],
];
/** The kind of record a person's words are about. A document that repeats is a schedule, whatever it is for. */
export const kindIn = (words: string): RecordKind | undefined => {
  if (DOCUMENT.test(words)) return REPEATS.test(words) ? 'recurring' : undefined;
  return SAID.find(([, said]) => said.test(words))?.[0] ?? (/\brecurring\b/i.test(words) ? 'recurring' : undefined);
};

/** What the kind takes, as JSON Schema. Nothing is `required` in it, as a change sends only what changes: `neededByKind` says what a new one needs. */
export function fieldsOfKind(kind: RecordKind): Record<string, unknown> {
  const { $schema: _which, required, additionalProperties: _more, ...schema } = z.toJSONSchema(KINDS[kind], { io: 'input', unrepresentable: 'any' }) as Record<string, unknown> & { required?: string[] };
  return { ...schema, description: `A new one needs ${(required ?? []).join(', ')}. A change (with id) sends only the fields that change; "field.inner" sets one field inside another.` };
}
/** Each kind with the fields a new one must have. */
export const neededByKind = (): Record<string, string[]> => Object.fromEntries(Object.entries(KINDS).map(([kind, schema]) => [kind, (z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as { required?: string[] }).required ?? []]));

type Data = Record<string, unknown>;
type Lines = Array<{ amountCents: number }>;
const total = (lines: Lines) => lines.reduce((sum, line) => sum + line.amountCents, 0);
/** Tax or a discount stands between the lines and the total of a document. */
const onlyLines = (document: Data) => !['taxAmountCents', 'taxCents', 'salesTaxCents', 'taxRate', 'taxCodeId', 'discountCents', 'selfAssessedTaxCents', 'depositCents', 'retainageCents'].some(name => document[name]);

function scheduleProblem(data: Data, isNew: boolean): string | undefined {
  if ((data.status === 'paused' || data.status === 'completed') && data.isActive !== false) return `status: ${data.status} by itself does not stop it, send isActive false too`;
  // the last run moves a schedule past its last day: that is a finished one, not a mistake
  if (data.status !== 'completed' && typeof data.endDate === 'string' && typeof data.nextOccurrence === 'string' && data.endDate && data.endDate < data.nextOccurrence) return 'endDate: it is before the first day';
  for (const [name, own] of [['invoiceTemplate', 'items'], ['billTemplate', 'splits']] as const) {
    const copy = data[name] as Data | undefined;
    if (!copy) continue;
    if (onlyLines(copy) && total(copy[own] as Lines) !== copy.amountCents) return `${name}.amountCents: the ${own} add up to ${total(copy[own] as Lines)}`;
    if (data.amountCents !== undefined && data.amountCents !== copy.amountCents) return `amountCents: ${name} says ${String(copy.amountCents)}`;
    // APW-14: recurring invoice lines follow the same quantity rule as the invoice screen and server command.
    if (name === 'invoiceTemplate') {
      for (const [index, line] of ((copy.items as Array<{ quantity?: unknown }> | undefined) ?? []).entries()) {
        if (line.quantity === undefined || line.quantity === null || line.quantity === '') continue;
        const quantity = Number(line.quantity);
        if (quantity === 0) return `invoiceTemplate.items.${index}.quantity: each invoice line needs a quantity greater than zero, because a line with quantity 0 adds 0.00 to the invoice`;
        if (quantity < 0) return `invoiceTemplate.items.${index}.quantity: an invoice line cannot have a negative quantity; a negative quantity goes to a credit note`;
      }
    }
  }
  if (!isNew) return undefined;
  for (const type of ['invoice', 'bill', 'estimate']) if (data.type === type && !data[`${type}Template`]) return `${type}Template: what repeats is missing`;
  if (data.invoiceTemplate || data.billTemplate || data.estimateTemplate) return undefined;
  const lines = (data.template as { lines?: Lines } | undefined)?.lines;
  if (!lines || lines.length < 2) return 'template.lines: an entry that repeats needs at least two lines (for an invoice, a bill or an estimate give type and its template)';
  return total(lines) === 0 ? undefined : 'template.lines: they must add up to zero';
}

const RATE_ROUNDING = 1e-4;
const TOGETHER: Record<RecordKind, (data: Data, isNew: boolean) => string | undefined> = {
  recurring: scheduleProblem,
  purchaseOrders(data) {
    const items = data.items as Array<{ quantity: number; unitPriceCents: number; totalCents: number }> | undefined;
    if (!items) return undefined;
    const wrong = items.findIndex(item => Math.round(item.quantity * item.unitPriceCents) !== item.totalCents);
    if (wrong >= 0) return `items.${wrong}.totalCents: it is not quantity × unitPriceCents`;
    const sum = items.reduce((all, item) => all + item.totalCents, 0);
    return data.totalAmountCents === sum ? undefined : `totalAmountCents: the items add up to ${sum}`;
  },
  taxRates(data, isNew) {
    const components = data.components as TaxComponent[] | undefined;
    if (components?.length && (data.rate === undefined || Math.abs(effectiveRate(components) - (data.rate as number)) > RATE_ROUNDING)) return `components: together they charge ${effectiveRate(components)}, and rate must say the same (a component's rate is a percent: 20 is 20%)`;
    return !isNew && data.rate !== undefined && !components?.length && data.type !== 'Income' && data.type !== 'Payroll' ? 'components: for a sales or purchase tax send them with the new rate, as a rate that has parts charges the parts, such as [{"name":"VAT","rate":20}]; for an income or payroll rate send its type instead' : undefined;
  },
  assets(data, isNew) {
    if (isNew && data.status === 'disposed') return 'status: a new one is active or in_progress';
    if (isNew && data.accumulatedDepreciationCents !== 0) return 'accumulatedDepreciationCents: it is 0 for a new one; the depreciation run posts it';
    return typeof data.salvageValueCents === 'number' && typeof data.purchasePriceCents === 'number' && data.salvageValueCents > data.purchasePriceCents ? 'salvageValueCents: it is more than the price' : undefined;
  },
  loans(data, isNew) {
    if (isNew && (data.payments as unknown[] | undefined)?.length) return 'payments: loan.payment records them';
    if (typeof data.startDate === 'string' && typeof data.firstPaymentDate === 'string' && data.firstPaymentDate <= data.startDate) return 'firstPaymentDate: it must be after startDate';
    const accounts = ['liabilityAccountId', 'interestAccountId', 'bankAccountId'].map(name => data[name]).filter(Boolean);
    return new Set(accounts).size < accounts.length ? 'liabilityAccountId, interestAccountId, bankAccountId: three different accounts' : undefined;
  },
};

const MOST_NAMED = 6;
/** What is wrong with a record an assistant wants to save, or undefined. */
export function recordProblem(input: { collection: string; id?: string; create?: boolean; data: Data; unset?: string[] }): string | undefined {
  const { collection } = input, isNew = input.create ?? !input.id;
  if (!isKind(collection)) return isNew && OWN_ACTION[collection] ? `use ${OWN_ACTION[collection]} to make a new one` : undefined;
  const schema = KINDS[collection], known = Object.keys(schema.shape), needed = neededByKind()[collection]!;
  const removed = needed.filter(name => input.unset?.includes(name));
  if (removed.length) return `${removed.join(', ')}: it cannot be without it`;
  const names = Object.keys(input.data).filter(name => !(PLAIN_RECORD_SERVER_KEYS as readonly string[]).includes(name));
  const strange = names.filter(name => { const root = isNew ? name : name.split('.')[0]!; return !known.includes(root) && !(!isNew && OWN_FIELDS[collection].includes(root)); });
  if (strange.length) return `${strange.slice(0, MOST_NAMED).join(', ')}: not a field to send (its fields: ${known.join(', ')})`;
  // an emptied field is no value to check; a dotted name sets one field inside another, which only the record itself could be checked for
  const plain = Object.fromEntries(names.filter(name => known.includes(name)).map(name => [name, input.data[name]] as const).filter(([name, value]) => needed.includes(name) || (value !== null && value !== '')));
  const read = (isNew ? schema : schema.partial()).safeParse(plain);
  if (read.success) return TOGETHER[collection](plain, isNew);
  const said = read.error.issues.map(issue => `${issue.path.join('.')}: ${issue.path.length === 1 && !(String(issue.path[0]) in plain) ? 'is missing' : issue.message}`);
  return said.slice(0, MOST_NAMED).join('; ') + (said.length > MOST_NAMED ? `; and ${said.length - MOST_NAMED} more` : '');
}
