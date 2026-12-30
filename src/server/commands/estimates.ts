import { recordId, nonnegativeSafeInteger, trimmedLabel120, z } from '../../lib/validation';
import { refuseIfChangedSinceOpened } from '../services/documentChangedMeanwhile';
import { HttpError } from '../auth/requestUser';
import { bookCurrencyFrom, BOOK_CURRENCY_MISSING } from '../../lib/bookCurrency';
import { CommandRefusal } from '../utils/commandExecutor';
import { convertEstimateToInvoice } from '../../lib/estimateConverter';
import { todayIn } from '../services/postingContextLoader';
import { hasItemLines, isOrder, nonStockPartLinesProblem, orderLineProgress, orderPartInvoice, orderProgress, partCents as centsOfPart, partLabel, remainingOrderQuantityProblem } from '../../lib/salesOrders';
import { calculateDueDate } from '../../lib/paymentTerms';
import { planNumbersInTransaction } from '../services/numberingService';
import { documentCurrency } from '../../lib/bookCurrency';
import { formatMoney } from '../../lib/moneyFormat';
import { nextPoNumber } from '../../lib/purchaseOrderNumbering';
import { invoiceCreateCommand, invoiceCreateInput } from './documents';
import type { CommandContext, CommandDefinition, CommandPreview } from './types';
import type { Estimate, Invoice } from '../../types';
import { withExtras } from '../../areas/sales/domain/quoteExtras';
import { milestoneInvoiced, type Milestone } from '../../lib/milestones';
import { estimateSaveInput, estimateStatusInput } from '../../areas/sales/commands/estimateInputs';
import { estimateStatusTransitionProblem } from './estimateStatusRules';

const quoteMissing = { code: 'NOT_FOUND', when: 'The quote is not in the selected workspace.', next: 'Reload the quotes and choose one in this workspace.' };

/** The quote a read found, when it belongs to this workspace; otherwise 404 NOT_FOUND (one check for every door here). */
function ownQuote(ctx: Pick<CommandContext, 'workspaceId'>, snapshot: { exists: boolean; data(): unknown }): EstimateRow {
  const existing = snapshot.data() as EstimateRow | undefined;
  if (!snapshot.exists || existing?.workspaceId !== ctx.workspaceId) throw Object.assign(new HttpError('This quote is not in the selected workspace.', 404), { code: 'NOT_FOUND' });
  return existing;
}

/**
 * A quote and its milestones, formerly written by hand in `EstimatesView`.
 *
 * `estimate.save` writes a new quote or changes the terms of an open one. `estimate.status` records accepted,
 * declined, or converted. These replace client-side writes that lacked audit history and workspace checks.
 *
 * Conversion is a one-way door. `estimate.status` links the quote to an invoice; `invoice.create` creates it.
 * This command does not post balances or change reports: an estimate is a promise, not a posting.
 */
const ROLES = ['owner', 'accountant', 'bookkeeper'] as const;
type SaveInput = z.output<typeof estimateSaveInput>;
type StatusInput = z.output<typeof estimateStatusInput>;
type MilestoneRow = { id?: string; label?: string; percent?: number; due?: string; invoicedAt?: string };
type EstimateRow = Record<string, unknown> & { id?: string; status?: string; currency?: string; milestones?: MilestoneRow[] };
export type EstimateSaved = { id: string; created: boolean; status: string };

/** Stages a quote can still be rewritten in: once an order is accepted, its terms are what the customer agreed to. */
const EDITABLE = new Set(['draft', 'sent']);
const EXTRAS_NEED_LINES = 'A quote with optional extras needs lines of its own, not one amount: write the quote as lines first.';

export const estimateSaveCommand: CommandDefinition<typeof estimateSaveInput, EstimateSaved> = {
  name: 'estimate.save', apiKeyScope: 'write:transactions',
  input: estimateSaveInput,
  roles: ROLES,
  async handler(ctx: CommandContext, tx, input: SaveInput) {
    const now = new Date().toISOString();
    if (typeof input.customerId === 'string' && input.customerId.trim()) {
      const cust = (await tx.get(ctx.db.collection('customers').doc(input.customerId.trim()))).data();
      if (cust && cust.workspaceId !== ctx.workspaceId) {
        throw Object.assign(new HttpError('Customer belongs to another workspace', 400), { code: 'INVALID_INPUT' });
      }
    }
    if (!input.id) {
      const missing = ['number', 'customerId', 'customerName', 'date', 'expiryDate', 'amountCents', 'currency']
        .filter(key => input[key as keyof SaveInput] === undefined);
      if (missing.length > 0) {
        throw Object.assign(new HttpError(`A new quote needs the number its series gave it and its terms: ${missing.join(', ')}.`, 400), { code: 'INVALID_INPUT' });
      }
      // the create branch took any stage: `status: 'accepted'` would open an order with no acceptance date, no
      // accepter and no invoice behind it, walking around every rule `estimate.status` keeps. A quote is born a
      // draft (or already sent, if it was issued straight away); the rest is the stage command's.
      if (input.status !== undefined && !EDITABLE.has(input.status)) {
        throw Object.assign(new HttpError('A new quote starts as a draft; accept, decline or convert it with estimate.status.', 409), { code: 'CONFLICT' });
      }
      if (input.optionalLines?.length && !input.lines?.length) commandError(EXTRAS_NEED_LINES, 400, 'INVALID_INPUT');
      const ref = ctx.db.collection('estimates').doc();
      const id = (ref as unknown as { id: string }).id;
      const { id: _id, opened: _opened, invoicedMilestoneId: _invoiced, ...fields } = input;
      tx.set(ref, {
        ...fields,
        id,
        uid: ctx.actor,
        workspaceId: ctx.workspaceId,
        status: input.status || 'draft',
        createdAt: now,
        updatedAt: now,
      });
      return { id, created: true, status: input.status || 'draft' };
    }
    const ref = ctx.db.collection('estimates').doc(input.id);
    const existing = ownQuote(ctx, await tx.get(ref));
    // the stage is `estimate.status`'s to move: a save that wrote `status` would have walked around every rule
    // that command keeps (an accepted order cannot become a quote again, a converted one cannot go back, and the
    // acceptance's date and person are stamped from the session, not from the payload)
    if (input.status !== undefined && input.status !== String(existing.status || 'draft')) {
      throw Object.assign(new HttpError(`This quote is ${String(existing.status || 'draft')}: its stage is changed by accepting, declining or converting it, not by saving its terms.`, 409), { code: 'CONFLICT' });
    }
    if (!EDITABLE.has(String(existing.status || 'draft')) && (input.lines !== undefined || input.amountCents !== undefined || input.optionalLines !== undefined || input.coverLetter !== undefined)) {
      throw Object.assign(new HttpError(`This quote is ${String(existing.status)}, so its letter, lines and total are what the customer agreed to; a change to them is a new quote.`, 409), { code: 'CONFLICT' });
    }
    if (input.optionalLines?.length && !((input.lines ?? existing.lines) as unknown[] | undefined)?.length) commandError(EXTRAS_NEED_LINES, 400, 'INVALID_INPUT');
    const { id: _id, number: _number, opened, invoicedMilestoneId, ...fields } = input;
    refuseIfChangedSinceOpened(opened, existing, fields);
    const milestones = invoicedMilestoneId ? { milestones: milestoneInvoiced(fields.milestones ?? (existing.milestones as Milestone[] | undefined), invoicedMilestoneId, now) } : {};
    tx.update(ref, { ...fields, ...milestones, updatedAt: now });
    return { id: input.id, created: false, status: String(fields.status || existing.status || 'draft') };
  },
  async preview(ctx: CommandContext, input: SaveInput) {
    if (!input.id) return { title: `Write quote ${input.number || ''}`, lines: [input.customerName || 'A new quote', `${input.status || 'draft'}, expires ${input.expiryDate || '—'}`] };
    const existing = ownQuote(ctx, await ctx.db.collection('estimates').doc(input.id).get());
    return {
      title: `Change quote ${String(existing?.number || input.id)}`,
      lines: [input.customerName || String(existing?.customerName || ''), `expires ${input.expiryDate || String(existing?.expiryDate || '—')}`],
    };
  },
  audit(_input: SaveInput, result: EstimateSaved) {
    return {
      action: result.created ? 'ESTIMATE_CREATED' : 'ESTIMATE_UPDATED',
      entityType: 'estimates',
      entityId: result.id,
      description: `${result.created ? 'Wrote' : 'Changed'} the quote ${result.id} (${result.status})`,
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Write a quote or change its terms, lines and milestone schedule while it is still a quote; do not use it to invoice it, which invoice.create does.',
    example: { number: 'EST-1042', customerId: 'cust_1', customerName: 'Acme', date: '2026-11-16', expiryDate: '2026-12-16', amountCents: 250000, currency: 'USD' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A line, a milestone (>20, adding past 100%) or a date is not one the screen could have produced, or a new quote has no number.', next: 'Send the number the series gave it, whole cents, and dates as YYYY-MM-DD.' },
      { code: 'CONFLICT', when: 'The quote is already accepted, declined or converted and the change touches its letter, lines or total, or somebody saved one of these fields after `opened` was read.', next: 'Write a new quote; an accepted order\'s terms are what the customer agreed to.' },
      quoteMissing,
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper to write the quote.' },
    ],
    next: [{ command: 'estimate.status', label: 'Accept, decline or convert it' }],
  },
};

export const estimateStatusCommand: CommandDefinition<typeof estimateStatusInput, EstimateSaved> = {
  name: 'estimate.status', apiKeyScope: 'write:transactions',
  input: estimateStatusInput,
  roles: ROLES,
  async handler(ctx: CommandContext, tx, input: StatusInput) {
    const ref = ctx.db.collection('estimates').doc(input.id);
    const existing = ownQuote(ctx, await tx.get(ref));
    const current = String(existing.status || 'draft');
    if (current === 'converted' && input.status !== 'converted') {
      throw Object.assign(new HttpError('This quote became an invoice already; it cannot go back to being a quote or an order.', 409), { code: 'CONFLICT' });
    }
    if (current === input.status) return { id: input.id, created: false, status: current };
    const transitionProblem = estimateStatusTransitionProblem(current, input.status);
    if (transitionProblem) throw Object.assign(new HttpError(transitionProblem, 409), { code: 'CONFLICT' });
    if (input.extras?.length && input.status !== 'accepted') commandError('Extras are chosen when the quote is accepted.', 400, 'INVALID_INPUT');
    if (input.status === 'converted' && !input.convertedInvoiceId) {
      throw Object.assign(new HttpError('A converted quote names the invoice that took it over.', 400), { code: 'INVALID_INPUT' });
    }
    const now = new Date().toISOString();
    const patch: Record<string, unknown> = { status: input.status, updatedAt: now };
    if (input.status === 'accepted') {
      patch.orderedAt = now;
      patch.orderedBy = ctx.actor;
      if (input.customerReference) patch.customerReference = input.customerReference;
      if (input.extras?.length) {
        const taken = withExtras(existing as unknown as Estimate, input.extras);
        if (!taken) commandError('One of these extras is not offered on the quote any more. Reload it and choose again.', 409, 'CONFLICT');
        Object.assign(patch, taken);
      }
    }
    if (input.status === 'converted') {
      // The link is set only to an invoice that exists here and was made from this quote — the same
      // scope check the read-back (estimate.convert) runs, so nothing foreign can be stored or learned.
      const invoiceId = String(input.convertedInvoiceId || '');
      await convertedInvoiceOf(ctx, { id: input.id }, invoiceId, id => tx.get(ctx.db.collection('invoices').doc(id)));
      patch.convertedInvoiceId = invoiceId;
    }
    tx.update(ref, patch);
    return { id: input.id, created: false, status: input.status };
  },
  async preview(ctx: CommandContext, input: StatusInput) {
    const existing = ownQuote(ctx, await ctx.db.collection('estimates').doc(input.id).get());
    if (input.status === 'converted') {
      // the preview asks what the handler asks: a conversion names an invoice that exists here and
      // was made from this quote, so a refusal is answered before anything runs
      if (!input.convertedInvoiceId) commandError('A converted quote names the invoice that took it over.', 400, 'INVALID_INPUT');
      await convertedInvoiceOf(ctx, { id: input.id }, String(input.convertedInvoiceId), id => ctx.db.collection('invoices').doc(id).get());
    }
    return {
      title: `Mark quote ${String(existing?.number || input.id)} ${input.status}`,
      lines: [
        input.status === 'accepted' ? 'It becomes an order that can be invoiced in parts' : `It is marked ${input.status}`,
        ...(input.convertedInvoiceId ? [`The invoice that took it over: ${input.convertedInvoiceId}`] : []),
      ],
    };
  },
  audit(_input: StatusInput, result: EstimateSaved) {
    return {
      action: 'ESTIMATE_STATUS',
      entityType: 'estimates',
      entityId: result.id,
      description: `Marked quote ${result.id} ${result.status}`,
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Accept a quote as an order, decline it, or record the invoice that converted it; do not use it to create the invoice, which invoice.create does first.',
    example: { id: 'est_1', status: 'accepted', customerReference: 'PO-4471' },
    refusals: [
      { code: 'CONFLICT', when: 'The quote is already converted, or the stage it is in cannot go to the one asked for.', next: 'Write a new quote, or invoice the order instead of re-staging it.' },
      { code: 'INVALID_INPUT', when: 'A conversion does not name the invoice that took the quote over, or names an invoice that was not made from this quote.', next: 'Create the invoice from this quote first, then pass its id.' },
      quoteMissing,
      { code: 'NOT_FOUND', when: 'A conversion names an invoice that is missing or held by another workspace — both are the same refusal, so the id says nothing about invoices this caller may not see.', next: 'Pass the id of the invoice this quote made, in this workspace.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper to move it.' },
    ],
    next: [{ command: 'estimate.save', label: 'Change its terms' }],
  },
};

/** A command refusal: the message the caller sees, the HTTP status and the machine code. */
const commandError = (message: string, status: number, code: string): never => {
  throw Object.assign(new HttpError(message, status), { code });
};

// #1333 P0.4: atomically invoice a quote/order and move its stage; re-read progress so retries/races replay.
export const estimateConvertInput = invoiceCreateInput.extend({
  // Preserve unknown invoice keys so the conversion allowlist can refuse fields added by new callers/schema versions.
  // An app may send only the parts it knows: status defaults to draft and the rest is derived from the quote.
  invoice: invoiceCreateInput.shape.invoice.extend({
    status: invoiceCreateInput.shape.invoice.shape.status.optional(),
  }).passthrough(),
  id: recordId,
  /** Bills part of an accepted order instead of converting the whole quote: the exact cents this invoice stands for. */
  partCents: nonnegativeSafeInteger.optional(),
  /** SF-16: the order milestone this part pays for; marked invoiced in the same transaction as the invoice. */
  milestoneId: trimmedLabel120.optional(),
}).strict();
type ConvertInput = z.output<typeof estimateConvertInput>;
type InvoiceDocumentInput = ConvertInput['invoice'] & Record<string, unknown>;
/** The invoice.create payload this command forwards — one definition so resolveDate, prepare,
 *  handler and both preview paths cannot drift apart. */
const invoiceCreateArgs = (input: { invoice: Record<string, unknown>; postingDay?: string; creditLimitOverride?: { reason: string } }) => ({
  invoice: input.invoice as never,
  postingDay: input.postingDay,
  ...(input.creditLimitOverride ? { creditLimitOverride: input.creditLimitOverride } : {}),
});
/** What prepare hands the handler: the invoice-create plan, or the invoice an earlier conversion already made. */
type PreparedInvoice = Awaited<ReturnType<NonNullable<typeof invoiceCreateCommand.prepare>>>;
type ConvertPrepared =
  | { convertedInvoiceId: string; invoiceNumber: string }
  | (PreparedInvoice & { normalizedInvoice?: InvoiceDocumentInput; generatedNumber?: boolean; resolvedPartCents?: number; customPartLines?: boolean });
export interface EstimateConvertResult {
  estimateId: string;
  invoiceId: string;
  invoiceNumber: string;
  /** false when the quote was already converted: nothing was written, the existing invoice is returned. */
  created: boolean;
  /** true when this call also moved the quote/order through the one-way door to converted */
  converted?: boolean;
  /** the invoice-create answer the transport reads for warnings, budget notices and posted transactions */
  body?: Record<string, unknown>;
  transactions?: unknown[];
  cogsPendingReason?: string;
}

/** The reader a stage reads the linked invoice through: whichever handle that stage holds. */
type LinkedInvoiceReader = (id: string) => Promise<{ exists: boolean; data(): unknown }>;

async function assertNewConversionInvoiceId(invoice: InvoiceDocumentInput, readInvoice: LinkedInvoiceReader): Promise<void> {
  const id = String(invoice.id || '');
  if (!id) commandError('A conversion needs a fresh invoice id.', 400, 'INVALID_INPUT');
  if ((await readInvoice(id)).exists) commandError('A conversion must create a new invoice; use an unused invoice id.', 409, 'CONFLICT');
}

/**
 * The invoice that converts this quote: it exists, it is this workspace's, and it was made from this
 * quote — the same check wherever the link is set (estimate.status) or read back (estimate.convert),
 * and the same words for an id that is missing and an id held by another workspace, so the refusal
 * says nothing about invoices this caller may not see.
 */
async function convertedInvoiceOf(ctx: Pick<CommandContext, 'workspaceId'>, est: { id?: string }, invoiceId: string, getInvoice: LinkedInvoiceReader): Promise<Record<string, unknown>> {
  const snapshot = await getInvoice(invoiceId);
  const invoice = (snapshot.exists ? snapshot.data() : undefined) as Record<string, unknown> | undefined;
  if (!invoice || String(invoice.workspaceId || '') !== String(ctx.workspaceId)) {
    return commandError('That invoice is not available in this workspace.', 404, 'NOT_FOUND');
  }
  const linked = (invoice.metadata as Record<string, unknown> | undefined)?.convertedFromEstimateId;
  if (String(linked || '') !== String(est.id || '')) {
    return commandError('That invoice was not made from this quote.', 400, 'INVALID_INPUT');
  }
  return invoice;
}

/** The number the quote's link resolves to — through the same scope check the link was set with. */
async function convertedInvoiceNumber(ctx: Pick<CommandContext, 'workspaceId'>, est: { id?: string }, invoiceId: string, getInvoice: LinkedInvoiceReader): Promise<string> {
  const invoice = await convertedInvoiceOf(ctx, est, invoiceId, getInvoice);
  return String(invoice.number || invoiceId);
}

/** An already-converted quote: the invoice that took it over, or a conflict when the link is missing. */
function convertedInvoiceId(est: EstimateRow): string {
  const invoiceId = String(est.convertedInvoiceId || '');
  if (!invoiceId) {
    commandError('This quote is marked converted but does not name its invoice; open the invoice from Sales to Invoices.', 409, 'CONFLICT');
  }
  return invoiceId;
}

/**
 * The invoice really is this quote's conversion: the shared checks, the quote's total, and the quote's own
 * lines. Checked before anything is written and re-checked inside the transaction against the quote as it is
 * then, so a quote edited between prepare and commit cannot be converted by a stale invoice.
 */
/** Only fields the converter/screen actually sends are accepted; new InvoiceSchema fields fail closed. */
const CONVERSION_DOCUMENT_FIELDS = new Set([
  'id', 'uid', 'workspaceId', 'createdAt', 'approval', 'number', 'customerId', 'customerName', 'date', 'dueDate',
  'amountCents', 'amountPaidCents', 'status', 'items', 'currency', 'metadata',
]);
function conversionDocumentFieldProblem(invoice: InvoiceDocumentInput): string | undefined {
  const carried = Object.keys(invoice as unknown as Record<string, unknown>)
    .filter(field => !CONVERSION_DOCUMENT_FIELDS.has(field));
  return carried.length > 0 ? `it carries fields a quote's conversion does not allow (${carried.join(', ')})` : undefined;
}

/** Compare conversion values by content: object keys are sorted so label maps match in any order. */
function canonicalConversionValue(value: unknown): string {
  return JSON.stringify(value, (_key, child: unknown) => {
    if (!child || typeof child !== 'object' || Array.isArray(child)) return child;
    return Object.fromEntries(Object.entries(child as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)));
  });
}
function sameConversionValue(want: unknown, got: unknown): boolean {
  if (typeof want === 'number') return Number(got) === want;
  if (typeof want === 'string') return String(got ?? '') === want;
  return canonicalConversionValue(want) === canonicalConversionValue(got);
}

function assertIsQuoteConversion(ctx: Pick<CommandContext, 'workspaceId' | 'workspace' | 'user'>, est: EstimateRow, invoice: InvoiceDocumentInput): void {
  const status = String(est.status || 'draft');
  if (status === 'declined' || (status === 'expired' && !isOrder(est as unknown as Estimate))) {
    commandError(status === 'declined'
      ? 'A declined quote is not converted into an invoice; write a new quote the customer accepts.'
      : 'An expired quote is closed and not converted into an invoice; issue a new quote to continue.', 409, 'CONFLICT');
  }
  const problems = quoteInvoiceProblems(ctx, est, invoice);
  if (Number(invoice.amountCents) !== Number(est.amountCents)) problems.push('its total is not the quote\'s');
  const fieldProblem = conversionDocumentFieldProblem(invoice);
  if (fieldProblem) problems.push(fieldProblem);
  if (Number(invoice.amountPaidCents ?? 0) !== 0) problems.push('it is already paid');
  const expected = convertEstimateToInvoice(est as unknown as Estimate).items || [];
  const actual = invoice.items || [];
  if (expected.length !== actual.length) {
    problems.push('its lines are not the quote\'s');
  } else {
    for (let i = 0; i < expected.length; i++) {
      const want = expected[i] as Record<string, unknown>;
      const got = actual[i] as Record<string, unknown>;
      // exactly the line the converter derives from the quote: the same fields, the same values —
      // a smuggled tax rate, account, item, cost snapshot or dimension is a line the quote never wrote
      const sameKeys = Object.keys(want).length === Object.keys(got).length
        && Object.keys(want).every(key => Object.hasOwn(got, key));
      const same = sameKeys
        && Object.keys(want).every(key => sameConversionValue(want[key], got[key]));
      if (!same) { problems.push(`line ${i + 1} is not the quote's own line`); break; }
    }
  }
  if (problems.length > 0) {
    commandError(`This invoice is not the conversion of the quote: ${problems.join('; ')}.`, 400, 'INVALID_INPUT');
  }
}

/** What every bill from a quote must share: a draft, the quote's customer, the quote's currency, and it names the quote. */
function quoteInvoiceProblems(ctx: Pick<CommandContext, 'workspaceId' | 'workspace' | 'user'>, est: EstimateRow, invoice: InvoiceDocumentInput): string[] {
  const problems: string[] = [];
  if (invoice.workspaceId !== undefined && String(invoice.workspaceId) !== ctx.workspaceId) problems.push('its workspace is not this workspace');
  const callerUid = (ctx.user as { uid?: string } | undefined)?.uid;
  if (invoice.uid !== undefined && callerUid !== undefined && String(invoice.uid) !== callerUid) problems.push('its creator is not the caller');
  if (invoice.createdAt !== undefined && (typeof invoice.createdAt !== 'string' || !Number.isFinite(Date.parse(invoice.createdAt)))) {
    problems.push('its creation time is invalid');
  }
  if (String(invoice.status) !== 'draft') problems.push('it is not a draft');
  if (String(invoice.customerId || '') !== String(est.customerId || '')) problems.push('its customer is not the quote\'s');
  // A legacy quote names no currency: its amounts are the books' minor units, so the draft must
  // carry the books' currency — never a made-up default (currency ratchet: no bare 'USD' here).
  const quoteCurrency = String(est.currency || ctx.workspace.currency || '');
  if (quoteCurrency && String(invoice.currency) !== quoteCurrency) problems.push('its currency is not the quote\'s');
  const linked = (invoice.metadata as Record<string, unknown> | undefined)?.convertedFromEstimateId;
  if (String(linked || '') !== String(est.id)) problems.push('it does not name this quote');
  return problems;
}

/** Reads the invoices made from an order — through the transaction in the handler, through the db in prepare. */
type InvoiceDocsReader = () => Promise<Array<{ data(): Record<string, unknown> | undefined }>>;

/** The rows of a query (or a transactional query read), as their data. */
function invoiceDocs(snap: unknown): Array<{ data(): Record<string, unknown> | undefined }> {
  return (snap as { docs: Array<{ data(): Record<string, unknown> | undefined }> }).docs;
}

/** What has been billed on an order and what is left — the same sums the screen shows (src/lib/salesOrders.ts). */
async function orderLeftCents(est: EstimateRow, readInvoices: InvoiceDocsReader): Promise<ReturnType<typeof orderProgress>> {
  const invoices = (await readInvoices()).map(row => row.data() || {});
  return orderProgress(est as unknown as Estimate, invoices as unknown as Invoice[]);
}

/**
 * One part of an accepted order: the shared checks, the exact cents the part stands for, and no more than
 * the order has left — re-checked inside the transaction, where a part invoiced in the meantime has already
 * shrunk what is left.
 */
async function assertPartOrderCanBill(
  ctx: Pick<CommandContext, 'workspaceId'>,
  est: EstimateRow,
  readInvoice: (id: string) => Promise<{ exists: boolean; data(): unknown }>,
): Promise<void> {
  const status = String(est.status || '');
  if (!est.orderedAt || !['accepted', 'converted'].includes(status)) {
    commandError('Only an accepted order bills in parts; convert a quote, or accept the order first.', 409, 'CONFLICT');
  }
  if (status === 'accepted') return;

  // A final part marks the order converted, but any authoritative outstanding balance can be billed
  // without reopening terms. If its link still exists, verify that it belongs to this order/workspace.
  const invoiceId = String(est.convertedInvoiceId || '');
  if (!invoiceId) return; // legacy converted orders may have no recorded link
  const snapshot = await readInvoice(invoiceId);
  if (!snapshot.exists) return; // deleted final invoice: absent from authoritative progress
  const invoice = snapshot.data() as Record<string, unknown> | undefined;
  const metadata = invoice?.metadata as Record<string, unknown> | undefined;
  if (!invoice || String(invoice.workspaceId || '') !== ctx.workspaceId
      || String(metadata?.convertedFromEstimateId || '') !== String(est.id || '')) {
    commandError('The order\'s final invoice is not available for replacement.', 409, 'CONFLICT');
  }
}

function assertPartBillable(
  ctx: Pick<CommandContext, 'workspaceId' | 'workspace' | 'user'>,
  est: EstimateRow,
  invoice: InvoiceDocumentInput,
  partCents: number,
  progress: ReturnType<typeof orderProgress>,
  options: { linesChecked?: boolean } = {},
): void {
  if (!['accepted', 'converted'].includes(String(est.status || '')) || !est.orderedAt) {
    commandError('Only an accepted order bills in parts; convert a quote, or accept the order first.', 409, 'CONFLICT');
  }
  if (!(Number(partCents) > 0)) commandError('A part bills an amount above zero.', 400, 'INVALID_INPUT');
  const currency = documentCurrency(est, ctx.workspace);
  if (Number(partCents) > progress.leftCents) {
    commandError(`That part is more than the order has left (${formatMoney(progress.leftCents, currency)}).`, 409, 'CONFLICT');
  }
  if (!options.linesChecked) {
    const quantityProblem = remainingOrderQuantityProblem(est as unknown as Estimate, invoice.items, progress, partCents);
    if (quantityProblem) commandError(quantityProblem.message, quantityProblem.code === 'CONFLICT' ? 409 : 400, quantityProblem.code);
  }
  const problems = quoteInvoiceProblems(ctx, est, invoice);
  const fieldProblem = conversionDocumentFieldProblem(invoice);
  if (fieldProblem) problems.push(fieldProblem);
  if (!options.linesChecked) {
    const lineProblem = nonStockPartLinesProblem(est as unknown as Estimate, invoice.items, progress, partCents);
    if (lineProblem) problems.push(lineProblem);
  }
  if (Number(invoice.amountCents) !== Number(partCents)) problems.push('its total is not the part named');
  // a new draft owes its whole total: no payment exists yet, so nothing may arrive marked paid
  if (Number(invoice.amountPaidCents ?? 0) !== 0) problems.push('it is already paid');
  if (problems.length > 0) {
    commandError(`This invoice is not that part of the order: ${problems.join('; ')}.`, 400, 'INVALID_INPUT');
  }
}

/** SF-16: the open milestone this part pays for — re-checked in the transaction so it cannot be invoiced twice. */
function assertedMilestone(est: EstimateRow, input: ConvertInput): MilestoneRow | undefined {
  if (input.milestoneId === undefined) return undefined;
  if (input.partCents === undefined) return commandError('A milestone is billed as a part of the order; send the amount of the part with the milestone.', 400, 'INVALID_INPUT');
  const milestone = (Array.isArray(est.milestones) ? est.milestones : []).find(m => String(m.id) === input.milestoneId);
  if (!milestone) return commandError('This order does not have that milestone.', 404, 'NOT_FOUND');
  if (milestone.invoicedAt) return commandError(`The milestone "${String(milestone.label || milestone.id)}" was already invoiced. Open that invoice instead of making a second one.`, 409, 'CONFLICT');
  return milestone;
}

/** The part is the milestone's percentage of the order, by the same rule the screen uses (the last share takes what rounding left). */
function assertMilestoneShare(ctx: Pick<CommandContext, 'workspace'>, est: EstimateRow, milestone: MilestoneRow | undefined, input: ConvertInput, progress: ReturnType<typeof orderProgress>): void {
  if (!milestone) return;
  const expected = centsOfPart({ mode: 'percent', percent: Number(milestone.percent || 0) }, progress);
  const currency = documentCurrency(est, ctx.workspace);
  if (Number(input.partCents) !== expected) commandError(`This part is not the milestone's percentage of the order (${formatMoney(expected, currency)}).`, 400, 'INVALID_INPUT');
}

/**
 * The whole of an order bills its total — anything already invoiced means the honest draft is the
 * part that is left (the screen offers the part dialog; the server refuses the whole). A quote that
 * is not yet marked converted but already has an invoice naming it is halfway through the legacy
 * two-write path: hand back that invoice's state, never a second one.
 */
function wholeAlreadyBilled(ctx: Pick<CommandContext, 'workspace'>, est: EstimateRow, progress: { invoicedCents: number; totalCents: number }): void {
  if (!(progress.invoicedCents > 0)) return;
  const currency = documentCurrency(est, ctx.workspace);
  commandError(est.orderedAt
    ? `This order already has ${formatMoney(progress.invoicedCents, currency)} of ${formatMoney(progress.totalCents, currency)} invoiced; bill what is left as a part instead of converting the whole thing.`
    : 'This quote already has an invoice that names it; open that invoice instead of making a second one.',
  409, 'CONFLICT');
}

/** A conversion request an app sends may be short: the quote and its lines give the rest. */
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
type QuoteLineInput = { description?: string; quantity?: number; unitPriceCents?: number; amountCents?: number; itemId?: string; dimensions?: Record<string, string>; dropShip?: boolean };
const quoteLinesOf = (est: EstimateRow): QuoteLineInput[] => Array.isArray(est.lines) && est.lines.length
  ? est.lines as QuoteLineInput[]
  : [{ description: `Estimate ${String(est.number || '')}`.trim(), quantity: 1, unitPriceCents: Number(est.amountCents) || 0, amountCents: Number(est.amountCents) || 0 }];

const SUBMITTED_LINE_KEYS = new Set(['id', 'description', 'quantity', 'rateCents', 'unitPriceCents', 'amountCents', 'itemId', 'dimensions', 'accountId', 'dropShip', 'metadata']);
function submittedLineProblem(raw: unknown, index: number): string | undefined {
  if (!isPlainObject(raw)) return `line ${index + 1} is not the quote's own line`;
  const extra = Object.keys(raw).filter(key => !SUBMITTED_LINE_KEYS.has(key));
  if (extra.length > 0) return `line ${index + 1} carries fields a quote's conversion does not allow (${extra.join(', ')})`;
  if (raw.accountId !== undefined && String(raw.accountId) !== '') return `line ${index + 1} carries fields a quote's conversion does not allow (accountId)`;
  if (raw.metadata !== undefined) {
    if (!isPlainObject(raw.metadata)) return `line ${index + 1} carries metadata the quote does not have`;
    const wrong = Object.keys(raw.metadata).filter(key => key !== 'orderLine');
    if (wrong.length > 0) return `line ${index + 1} carries metadata the quote does not have`;
  }
  return undefined;
}

/** A submitted line in invoice shape; the quote's line fields (unitPriceCents) are accepted as sent. */
function normalizeSubmittedLine(raw: Record<string, unknown>, index: number, expected: Record<string, unknown> | undefined, quoteLine: QuoteLineInput | undefined, estId: string): Record<string, unknown> {
  const rawRate = raw.rateCents !== undefined ? Number(raw.rateCents) : raw.unitPriceCents !== undefined ? Number(raw.unitPriceCents) : undefined;
  if (raw.rateCents !== undefined && raw.unitPriceCents !== undefined && Number(raw.rateCents) !== Number(raw.unitPriceCents)) {
    commandError(`This invoice is not the conversion of the quote: line ${index + 1} has two unit prices.`, 400, 'INVALID_INPUT');
  }
  const rate = rawRate !== undefined ? rawRate : expected ? Number(expected.rateCents) : NaN;
  const quantity = raw.quantity !== undefined ? Number(raw.quantity) : expected ? Number(expected.quantity) : 1;
  const amount = raw.amountCents !== undefined ? Number(raw.amountCents) : Math.round(quantity * rate);
  if (!Number.isFinite(rate) || rate < 0 || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(amount) || amount < 0) {
    commandError(`This invoice is not the conversion of the quote: line ${index + 1} is not the quote's own line.`, 400, 'INVALID_INPUT');
  }
  const dimensions = raw.dimensions !== undefined ? raw.dimensions : expected?.dimensions;
  if (dimensions !== undefined && (!isPlainObject(dimensions) || Object.values(dimensions).some(value => typeof value !== 'string'))) {
    commandError(`This invoice is not the conversion of the quote: line ${index + 1} carries dimensions the quote does not have.`, 400, 'INVALID_INPUT');
  }
  let itemId = raw.itemId !== undefined ? String(raw.itemId) : undefined;
  // W-08: a drop-ship line copied from the quote keeps no stock item on its invoice.
  if (quoteLine?.dropShip && itemId === quoteLine.itemId) itemId = undefined;
  const accountId = raw.accountId !== undefined ? String(raw.accountId) : expected?.accountId ?? '';
  const metadata = isPlainObject(raw.metadata) ? raw.metadata : undefined;
  return {
    id: raw.id !== undefined && raw.id !== '' ? String(raw.id) : expected?.id ?? `${estId}-${index}`,
    ...(itemId ? { itemId } : {}),
    description: raw.description !== undefined ? String(raw.description) : expected?.description ?? quoteLine?.description ?? '',
    quantity,
    rateCents: Math.round(rate),
    amountCents: Math.round(amount),
    ...(dimensions && Object.keys(dimensions).length ? { dimensions } : {}),
    accountId,
    ...(metadata ? { metadata } : {}),
  };
}

/** Whether two invoice lines are the same line; the line id is a local label and may differ. */
function sameConversionLine(want: Record<string, unknown>, got: Record<string, unknown>): boolean {
  const wantKeys = Object.keys(want).filter(key => key !== 'id');
  const gotKeys = Object.keys(got).filter(key => key !== 'id');
  if (wantKeys.length !== gotKeys.length || !wantKeys.every(key => Object.hasOwn(got, key))) return false;
  if ((want.id !== undefined) !== (got.id !== undefined)) return false;
  return wantKeys.every(key => sameConversionValue(want[key], got[key]));
}

function sameWholeItems(expected: Record<string, unknown>[], got: Record<string, unknown>[]): boolean {
  return expected.length === got.length && expected.every((line, index) => sameConversionLine(line, got[index]));
}

/** Whether every submitted line names a quote line with a smaller amount or quantity (a part asked for on a quote). */
function looksLikePartialQuote(rawLines: unknown[], est: EstimateRow): boolean {
  const lines = quoteLinesOf(est);
  let total = 0;
  let smaller = rawLines.length < lines.length;
  for (const rawLine of rawLines) {
    if (!isPlainObject(rawLine) || submittedLineProblem(rawLine, 0)) return false;
    const description = rawLine.description !== undefined ? String(rawLine.description) : '';
    const line = lines.find(candidate => candidate.description === description);
    if (!line) return false;
    if (rawLine.dimensions !== undefined && canonicalConversionValue(rawLine.dimensions) !== canonicalConversionValue(line.dimensions || {})) return false;
    if (rawLine.itemId !== undefined && String(rawLine.itemId) !== String(line.itemId || '')) return false;
    const amount = rawLine.amountCents !== undefined ? Number(rawLine.amountCents) : NaN;
    const quantity = rawLine.quantity !== undefined ? Number(rawLine.quantity) : Number(line.quantity) || 1;
    if (!Number.isFinite(amount) || amount <= 0 || amount > Number(line.amountCents || 0)) return false;
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > (Number(line.quantity) || 1)) return false;
    if (quantity < (Number(line.quantity) || 1)) smaller = true;
    total += amount;
  }
  return smaller && total > 0 && total <= Number(est.amountCents || 0);
}

/**
 * A part's lines as the app sent them: each line names an open line of the accepted order, stays inside what
 * is left of it, and together they add up to the part asked for. The invoice carries exactly those lines.
 */
function normalizePartSubmittedItems(est: EstimateRow, progress: ReturnType<typeof orderProgress>, rawLines: unknown[], requestedPart: number | undefined, workspace: Record<string, unknown>): { items: Record<string, unknown>[]; partCents: number } {
  const lines = orderLineProgress(est as unknown as Estimate, progress);
  const usedQuantity = new Map<number, number>();
  const usedCents = new Map<number, number>();
  const problems: string[] = [];
  const items: Record<string, unknown>[] = [];
  let total = 0;
  const money = (cents: number) => formatMoney(cents, documentCurrency(est, workspace));
  if (requestedPart !== undefined) {
    if (!(requestedPart > 0)) commandError('A part bills an amount above zero.', 400, 'INVALID_INPUT');
    if (requestedPart > progress.leftCents) commandError(`That part is more than the order has left (${money(progress.leftCents)}).`, 409, 'CONFLICT');
  }
  const descriptionFits = (rawDescription: string, line: (typeof lines)[number]) => {
    if (rawDescription === '' || rawDescription === line.description) return true;
    // the screen's own part line adds the share in brackets: "Consulting (50% of order EST-1)"
    return rawDescription.startsWith(`${line.description} (`) && rawDescription.endsWith(')');
  };
  rawLines.forEach((rawLine, index) => {
    if (!isPlainObject(rawLine)) { problems.push(`line ${index + 1} is not the order's`); return; }
    const fieldProblem = submittedLineProblem(rawLine, index);
    if (fieldProblem) { problems.push(fieldProblem); return; }
    const rawMetadata = isPlainObject(rawLine.metadata) ? rawLine.metadata : {};
    const hinted = typeof rawMetadata.orderLine === 'number' && Number.isInteger(rawMetadata.orderLine) ? rawMetadata.orderLine : undefined;
    const rawDescription = rawLine.description !== undefined ? String(rawLine.description) : '';
    let line: (typeof lines)[number] | undefined;
    if (hinted !== undefined) {
      line = lines[hinted];
      if (!line || !descriptionFits(rawDescription, line)) { problems.push(`line ${index + 1} is not the order's`); return; }
    } else {
      const candidates = lines.filter(candidate => descriptionFits(rawDescription, candidate));
      line = candidates.find(candidate => candidate.leftCents > 0 && candidate.leftQuantity > 0);
      if (!line && candidates.length === 1) line = candidates[0];
    }
    if (!line) { problems.push(`line ${index + 1} is not the order's`); return; }
    if (rawLine.itemId !== undefined && String(rawLine.itemId) !== String(line.itemId || '')) { problems.push(`line ${index + 1} is not the order's`); return; }
    if (rawLine.dimensions !== undefined && canonicalConversionValue(rawLine.dimensions) !== canonicalConversionValue(line.dimensions || {})) {
      problems.push(`line ${index + 1} carries labels the order does not have`); return;
    }
    const rawRate = rawLine.rateCents !== undefined ? Number(rawLine.rateCents) : rawLine.unitPriceCents !== undefined ? Number(rawLine.unitPriceCents) : undefined;
    const rawQuantity = rawLine.quantity !== undefined ? Number(rawLine.quantity) : undefined;
    const rawAmount = rawLine.amountCents !== undefined ? Number(rawLine.amountCents) : undefined;
    const quantity = rawQuantity !== undefined ? rawQuantity : 1;
    const rate = rawRate !== undefined ? rawRate : rawQuantity && rawQuantity > 0 && rawAmount !== undefined ? Math.round(rawAmount / rawQuantity) : amountFallback(line.unitPriceCents, rawAmount);
    const amount = rawAmount !== undefined ? rawAmount : Math.round(quantity * rate);
    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(rate) || rate < 0 || !Number.isFinite(amount) || amount <= 0) {
      commandError(`This invoice is not that part of the order: line ${index + 1} has no valid amount.`, 400, 'INVALID_INPUT');
    }
    const leftQuantity = line.leftQuantity - (usedQuantity.get(line.position) || 0);
    const leftCents = line.leftCents - (usedCents.get(line.position) || 0);
    if (line.itemId && !line.dropShip && quantity > leftQuantity) {
      commandError(line.leftQuantity === 1 ? `This invoice is not that part of the order: only 1 of ${line.description || `line ${line.position + 1}`} is left to invoice.` : `This invoice is not that part of the order: only ${leftQuantity} of ${line.description || `line ${line.position + 1}`} are left to invoice.`, 409, 'CONFLICT');
    }
    if (amount > leftCents) {
      commandError(`This invoice is not that part of the order: line ${index + 1} is more than what is left on the order.`, 409, 'CONFLICT');
    }
    if (line.itemId && !line.dropShip) {
      if (rawRate !== undefined && Math.round(rawRate) !== line.unitPriceCents) { problems.push(`line ${index + 1} has another unit price`); return; }
      if (Math.round(amount) !== (quantity >= line.leftQuantity ? line.leftCents : Math.round(quantity * line.unitPriceCents))) {
        problems.push(`line ${index + 1} has another amount`); return;
      }
    }
    usedQuantity.set(line.position, (usedQuantity.get(line.position) || 0) + quantity);
    usedCents.set(line.position, (usedCents.get(line.position) || 0) + Math.round(amount));
    total += Math.round(amount);
    items.push({
      id: rawLine.id !== undefined && rawLine.id !== '' ? String(rawLine.id) : `${est.id}-${progress.invoices.length + 1}-${line.position}-${index}`,
      ...(line.itemId && !line.dropShip ? { itemId: line.itemId } : {}),
      description: rawDescription || line.description || '',
      quantity,
      rateCents: Math.round(rate),
      amountCents: Math.round(amount),
      ...(line.dimensions && Object.keys(line.dimensions).length ? { dimensions: line.dimensions } : {}),
      accountId: '',
      metadata: { ...rawMetadata, orderLine: line.position },
    });
  });
  const partCents = requestedPart ?? total;
  if (problems.length > 0) commandError(`This invoice is not that part of the order: ${problems.join('; ')}.`, 400, 'INVALID_INPUT');
  if (items.length === 0) commandError('This invoice is not that part of the order: its lines are not the order\'s.', 400, 'INVALID_INPUT');
  if (!(partCents > 0)) commandError('A part bills an amount above zero.', 400, 'INVALID_INPUT');
  if (partCents > progress.leftCents) commandError(`That part is more than the order has left (${money(progress.leftCents)}).`, 409, 'CONFLICT');
  if (requestedPart !== undefined && total !== requestedPart) commandError('This invoice is not that part of the order: its total is not the part named.', 400, 'INVALID_INPUT');
  if (total > progress.leftCents) commandError(`That part is more than the order has left (${money(progress.leftCents)}).`, 409, 'CONFLICT');
  return { items, partCents };
}
const amountFallback = (unitPrice: number, amount: number | undefined) => amount !== undefined && Number.isFinite(amount) ? Math.round(amount) : Number(unitPrice) || 0;

type ResolvedConversion = {
  invoice: InvoiceDocumentInput;
  partCents?: number;
  generatedNumber: boolean;
  customPartLines: boolean;
};

/** Fill what an app may leave out of a quote's invoice from the quote and the same conversion helpers the screen uses. */
function resolveConversion(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, est: EstimateRow, input: ConvertInput, progress: ReturnType<typeof orderProgress>, mintId: () => string): ResolvedConversion {
  const status = String(est.status || 'draft');
  if (status === 'declined' || (status === 'expired' && !isOrder(est as unknown as Estimate))) {
    commandError(status === 'declined'
      ? 'A declined quote is not converted into an invoice; write a new quote the customer accepts.'
      : 'An expired quote is closed and not converted into an invoice; issue a new quote to continue.', 409, 'CONFLICT');
  }
  const raw = input.invoice as Record<string, unknown>;
  const base = convertEstimateToInvoice(est as unknown as Estimate) as unknown as InvoiceDocumentInput;
  const workspace = ctx.workspace || {};
  const timezone = typeof workspace.timezone === 'string' ? workspace.timezone : undefined;
  const today = todayIn(timezone);
  const isAcceptedOrder = ['accepted', 'converted'].includes(status) && Boolean(est.orderedAt);
  const quoteLines = quoteLinesOf(est);
  const expectedWhole = (base.items || []) as Record<string, unknown>[];
  const rawItems = Array.isArray(raw.items) && raw.items.length > 0 ? raw.items
    : Array.isArray(raw.lines) && raw.lines.length > 0 ? raw.lines : undefined;
  let requestedPart: number | undefined = input.partCents;
  let items: Record<string, unknown>[] | undefined;
  let customPartLines = false;
  const normalizedWhole = (source: unknown[]) => source.map((line, index) => {
    if (!isPlainObject(line)) commandError(`This invoice is not the conversion of the quote: line ${index + 1} is not the quote's own line.`, 400, 'INVALID_INPUT');
    const fieldProblem = submittedLineProblem(line, index);
    if (fieldProblem) commandError(`This invoice is not the conversion of the quote: ${fieldProblem}.`, 400, 'INVALID_INPUT');
    return normalizeSubmittedLine(line as Record<string, unknown>, index, source.length === expectedWhole.length ? expectedWhole[index] : undefined, quoteLines[index], String(est.id || input.id));
  });
  if (rawItems) {
    const normalized = normalizedWhole(rawItems);
    if (sameWholeItems(expectedWhole, normalized)) {
      items = normalized;
    } else if (requestedPart !== undefined || isAcceptedOrder) {
      if (hasItemLines(est as unknown as Estimate)) {
        // Stock orders bill by quantity through the quantity part rules; their lines must stay the order's.
        items = normalized;
        customPartLines = false;
      } else {
        const part = normalizePartSubmittedItems(est, progress, rawItems, requestedPart, workspace);
        items = part.items;
        requestedPart = part.partCents;
        customPartLines = true;
      }
    } else {
      if (looksLikePartialQuote(rawItems, est)) commandError('Only an accepted order bills in parts; convert a quote, or accept the order first.', 409, 'CONFLICT');
      items = normalized;
    }
  } else if (requestedPart !== undefined) {
    if (!isAcceptedOrder) commandError('Only an accepted order bills in parts; convert a quote, or accept the order first.', 409, 'CONFLICT');
    const part = orderPartInvoice(est as unknown as Estimate, progress, requestedPart, partLabel({ mode: 'amount', cents: requestedPart }, est as unknown as Estimate, progress));
    items = (part.items || []) as Record<string, unknown>[];
    customPartLines = false;
  } else {
    items = expectedWhole;
  }
  const generatedNumber = raw.number === undefined || raw.number === '';
  const invoice: Record<string, unknown> = { ...raw };
  delete invoice.lines;
  const rawId = typeof raw.id === 'string' && raw.id ? raw.id : '';
  invoice.id = rawId || mintId();
  const actor = String((ctx as { user?: { uid?: string } }).user?.uid || ctx.actor || '');
  if (invoice.uid === undefined) invoice.uid = actor;
  if (invoice.workspaceId === undefined) invoice.workspaceId = ctx.workspaceId;
  const rawMeta = isPlainObject(raw.metadata) ? { ...raw.metadata } : {};
  if (rawMeta.convertedFromEstimateId === undefined) rawMeta.convertedFromEstimateId = est.id;
  if (rawMeta.convertedFromEstimateNumber === undefined) rawMeta.convertedFromEstimateNumber = est.number || est.id;
  if (requestedPart !== undefined && rawMeta.salesOrderPart === undefined) rawMeta.salesOrderPart = progress.invoices.length + 1;
  const total = (items || []).reduce((sum, line) => sum + Math.round(Number(line.amountCents) || 0), 0);
  if (invoice.customerId === undefined) invoice.customerId = base.customerId || est.customerId || '';
  if (invoice.customerName === undefined) invoice.customerName = base.customerName || est.customerName || '';
  if (invoice.date === undefined) invoice.date = today;
  if (invoice.dueDate === undefined) {
    try { invoice.dueDate = calculateDueDate(String(invoice.date), 'net_30'); } catch { invoice.dueDate = today; }
  }
  if (invoice.status === undefined) invoice.status = 'draft';
  const quoteCurrency = String(est.currency || workspace.currency || '');
  if (invoice.currency === undefined && quoteCurrency) invoice.currency = quoteCurrency;
  if (invoice.amountPaidCents === undefined) invoice.amountPaidCents = 0;
  if (invoice.amountCents === undefined) invoice.amountCents = requestedPart !== undefined ? requestedPart : total;
  if (!generatedNumber) invoice.number = raw.number;
  invoice.items = items || [];
  invoice.metadata = rawMeta;
  return { invoice: invoice as InvoiceDocumentInput, ...(requestedPart !== undefined ? { partCents: requestedPart } : {}), generatedNumber, customPartLines };
}

/** Put the number the series gives a connector-made invoice on the already-prepared plan, before it writes. */
function setPreparedInvoiceNumber(prepared: PreparedInvoice, number: string): void {
  const setNumber = (value: unknown): void => {
    if (!isPlainObject(value)) return;
    value.number = number;
  };
  setNumber(prepared.document);
  setNumber(prepared.plan.document);
  setNumber(prepared.plan.entityMutation.data);
  setNumber(prepared.plan.hashOf && isPlainObject(prepared.plan.hashOf) ? prepared.plan.hashOf.data : undefined);
}

/** What the invoice's event and its line in the history say it was made from. */
const whatItMade = (input: ConvertInput, result: EstimateConvertResult) => {
  const part = input.partCents !== undefined;
  return {
    description: part
      ? `Billed ${input.invoice.currency ? formatMoney(input.partCents!, input.invoice.currency) : 'a part'} of order ${result.estimateId} as invoice ${result.invoiceNumber}`
      : `Converted quote ${result.estimateId} to draft invoice ${result.invoiceNumber}`,
    details: {
      estimateId: result.estimateId,
      postingDay: input.postingDay ?? null,
      ...(part ? { partCents: input.partCents } : {}),
      ...(input.milestoneId ? { milestoneId: input.milestoneId } : {}),
      ...(typeof result.body?.count === 'number' ? { postingCount: result.body.count } : {}),
    },
  };
};

export const estimateConvertCommand: CommandDefinition<typeof estimateConvertInput, EstimateConvertResult, ConvertPrepared> = {
  name: 'estimate.convert', apiKeyScope: 'write:transactions',
  input: estimateConvertInput,
  roles: ROLES,
  // the same period lock invoice.create runs on, against the same date path
  dated: 'invoice.date',
  // Two screens at the same point send the same logical request under one operation id (the tab
  // derives it from the order and what it has billed so far). Hash only the deciding fields — not
  // the draft's stamps, which differ per tab or per resend: a freshly allocated number, a posting
  // day that has rolled over — so the second attempt replays the first result instead of being
  // refused as "the same id for a different request".
  idempotencyHash(_ctx, input) {
    return JSON.stringify({
      id: input.id,
      partCents: input.partCents ?? null,
      milestoneId: input.milestoneId ?? null,
      creditLimitOverride: input.creditLimitOverride ?? null,
      invoice: {
        amountCents: input.invoice.amountCents,
        currency: input.invoice.currency ?? null,
        customerId: input.invoice.customerId ?? null,
        status: input.invoice.status ?? null,
        metadata: input.invoice.metadata ?? null,
        items: (input.invoice.items ?? []).map(item => [item.description, item.quantity, item.rateCents, item.amountCents, item.itemId ?? null, item.metadata?.orderLine ?? null]),
      },
    });
  },
  // Part billing can be repeated after a draft invoice is voided, cancelled, or deleted. Reuse the
  // original result for real retries, but let a replacement execute and replace the key's result
  // when that invoice no longer counts toward the order.
  async idempotencyReplay(ctx, tx, input, result) {
    if (input.partCents === undefined || !result.created || !result.invoiceId) return true;
    const snapshot = await tx.get(ctx.db.collection('invoices').doc(result.invoiceId));
    const invoice = (snapshot.exists ? snapshot.data() : undefined) as Record<string, unknown> | undefined;
    const metadata = invoice?.metadata as Record<string, unknown> | undefined;
    return Boolean(invoice
      && String(invoice.workspaceId || '') === ctx.workspaceId
      && String(metadata?.convertedFromEstimateId || '') === input.id
      && !['void', 'cancelled'].includes(String(invoice.status || '')));
  },
  idempotencyReplacementKey(scopedKey, input, result) {
    if (input.partCents === undefined || !result.created || !result.invoiceId) return scopedKey;
    // A replacement is a new durable operation, derived from the previous invoice identity.
    // Retries walk this same key; another void/delete advances to a further child key.
    return `${scopedKey}:replacement:${result.invoiceId}`;
  },
  resolveDate(ctx, input) {
    return invoiceCreateCommand.resolveDate!(ctx, invoiceCreateArgs(input));
  },
  async prepare(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: ConvertInput): Promise<ConvertPrepared> {
    const est = ownQuote(ctx, await ctx.db.collection('estimates').doc(input.id).get());
    const readInvoices = async () => invoiceDocs(await ctx.db.collection('invoices').where('workspaceId', '==', ctx.workspaceId).get());
    const progress = await orderLeftCents(est, readInvoices);
    const mintId = () => ctx.db.collection('invoices').doc().id;
    const resolved = resolveConversion(ctx, est, input, progress, mintId);
    const effectiveInput = resolved.partCents !== undefined ? { ...input, partCents: resolved.partCents } : input;
    const milestone = assertedMilestone(est, effectiveInput);
    if (resolved.partCents !== undefined) {
      await assertPartOrderCanBill(ctx, est, id => ctx.db.collection('invoices').doc(id).get());
      assertMilestoneShare(ctx, est, milestone, effectiveInput, progress);
      assertPartBillable(ctx, est, resolved.invoice, resolved.partCents, progress, { linesChecked: resolved.customPartLines });
    } else {
      if (String(est.status || 'draft') === 'converted') {
        const made = convertedInvoiceId(est);
        return { convertedInvoiceId: made, invoiceNumber: await convertedInvoiceNumber(ctx, est, made, id => ctx.db.collection('invoices').doc(id).get()) };
      }
      wholeAlreadyBilled(ctx, est, progress);
      assertIsQuoteConversion(ctx, est, resolved.invoice);
    }
    await assertNewConversionInvoiceId(resolved.invoice, id => ctx.db.collection('invoices').doc(id).get());
    const prepared = await invoiceCreateCommand.prepare!(ctx, invoiceCreateArgs({ invoice: resolved.invoice, postingDay: input.postingDay, ...(input.creditLimitOverride ? { creditLimitOverride: input.creditLimitOverride } : {}) }));
    return { ...prepared, normalizedInvoice: resolved.invoice, generatedNumber: resolved.generatedNumber, resolvedPartCents: resolved.partCents, customPartLines: resolved.customPartLines };
  },
  async handler(ctx: CommandContext, tx, input: ConvertInput): Promise<EstimateConvertResult> {
    const ref = ctx.db.collection('estimates').doc(input.id);
    // The quote is re-read inside the transaction: two screens converting at once both get here, the
    // serializable transaction lets one through, and the loser finds the invoice the winner wrote.
    const snapshot = await tx.get(ref);
    const est = ownQuote(ctx, snapshot);
    const readInvoices = async () => invoiceDocs(await tx.get(ctx.db.collection('invoices').where('workspaceId', '==', ctx.workspaceId)));
    const progress = await orderLeftCents(est, readInvoices);
    const carried = ctx.prepared && typeof ctx.prepared === 'object' && ctx.prepared !== null && 'plan' in ctx.prepared
      ? ctx.prepared as unknown as PreparedInvoice & { normalizedInvoice?: InvoiceDocumentInput; generatedNumber?: boolean; resolvedPartCents?: number; customPartLines?: boolean }
      : undefined;
    const resolved: ResolvedConversion = carried?.normalizedInvoice
      ? { invoice: carried.normalizedInvoice, ...(carried.resolvedPartCents !== undefined ? { partCents: carried.resolvedPartCents } : {}), generatedNumber: carried.generatedNumber === true, customPartLines: carried.customPartLines === true }
      : resolveConversion(ctx, est, input, progress, () => ctx.db.collection('invoices').doc().id);
    const effectiveInput = resolved.partCents !== undefined ? { ...input, partCents: resolved.partCents } : input;
    const milestone = assertedMilestone(est, effectiveInput);
    let finished = false;
    if (resolved.partCents !== undefined) {
      await assertPartOrderCanBill(ctx, est, id => tx.get(ctx.db.collection('invoices').doc(id)));
      assertMilestoneShare(ctx, est, milestone, effectiveInput, progress);
      assertPartBillable(ctx, est, resolved.invoice, resolved.partCents, progress, { linesChecked: resolved.customPartLines });
      finished = progress.invoicedCents + Number(resolved.partCents) >= progress.totalCents;
    } else {
      if (String(est.status || 'draft') === 'converted') {
        const invoiceId = convertedInvoiceId(est);
        return {
          estimateId: String(est.id || input.id),
          invoiceId,
          invoiceNumber: await convertedInvoiceNumber(ctx, est, invoiceId, id => tx.get(ctx.db.collection('invoices').doc(id))),
          created: false,
        };
      }
      // re-read inside the transaction: a part billed since prepare has already shrunk what is left
      wholeAlreadyBilled(ctx, est, progress);
      assertIsQuoteConversion(ctx, est, resolved.invoice);
    }
    const prepared = carried;
    if (!prepared || !('plan' in prepared)) {
      commandError('The invoice to create was not prepared; send the conversion again.', 409, 'CONFLICT');
    }
    await assertNewConversionInvoiceId(resolved.invoice, id => tx.get(ctx.db.collection('invoices').doc(id)));
    // A connector may leave the number to these books: take it from the series in the same transaction.
    let numberPlan: Awaited<ReturnType<typeof planNumbersInTransaction>> | undefined;
    if (resolved.generatedNumber && !resolved.invoice.number) {
      numberPlan = await planNumbersInTransaction(ctx.db, tx, ctx.workspaceId, 'invoice', 1, String(resolved.invoice.date || todayIn(typeof ctx.workspace.timezone === 'string' ? ctx.workspace.timezone : undefined)));
      setPreparedInvoiceNumber(prepared!, numberPlan.numbers[0]);
      resolved.invoice.number = numberPlan.numbers[0];
    }
    const created = await invoiceCreateCommand.handler(ctx, tx, invoiceCreateArgs({ invoice: resolved.invoice, postingDay: input.postingDay, ...(input.creditLimitOverride ? { creditLimitOverride: input.creditLimitOverride } : {}) })) as { documentId: string; documentNumber: string; body: Record<string, unknown>; transactions: unknown[]; cogsPendingReason?: string };
    if (numberPlan) numberPlan.commit(tx);
    const now = new Date().toISOString(), patch: Record<string, unknown> = {};
    const madeInvoice = Number(resolved.invoice.amountCents) || 0;
    const totalCents = Math.round(Number(est.amountCents) || 0);
    const invoicedCents = Math.min(totalCents, progress.invoicedCents + madeInvoice);
    const previousMeta = isPlainObject(est.metadata) ? est.metadata : {};
    const priorInvoices = Array.isArray(previousMeta.convertedInvoices) ? previousMeta.convertedInvoices.filter(isPlainObject) : [];
    const invoiceMeta = isPlainObject(resolved.invoice.metadata) ? resolved.invoice.metadata : {};
    patch.metadata = {
      ...previousMeta,
      convertedInvoices: [
        ...priorInvoices.filter(row => String(row.id) !== created.documentId),
        { id: created.documentId, number: created.documentNumber, amountCents: madeInvoice, ...(resolved.partCents !== undefined ? { salesOrderPart: Number(invoiceMeta.salesOrderPart) || progress.invoices.length + 1 } : {}) },
      ],
      invoicedCents,
      openCents: Math.max(0, totalCents - invoicedCents),
    };
    // whole conversion: always the one-way door; a part: only the part that finishes the order
    if (resolved.partCents === undefined || finished) { patch.status = 'converted'; patch.convertedInvoiceId = created.documentId; }
    // SF-16: the milestone is marked invoiced in the same transaction as its invoice
    if (milestone) patch.milestones = (est.milestones || []).map(m => String(m.id) === input.milestoneId ? { ...m, invoicedAt: now } : m);
    tx.update(ref, { ...patch, updatedAt: now });
    return {
      estimateId: String(est.id || input.id),
      invoiceId: created.documentId,
      invoiceNumber: created.documentNumber,
      created: true,
      ...(resolved.partCents === undefined || finished ? { converted: true } : {}),
      body: created.body,
      transactions: created.transactions,
      ...(created.cogsPendingReason ? { cogsPendingReason: created.cogsPendingReason } : {}),
    };
  },
  async preview(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: ConvertInput): Promise<CommandPreview> {
    const snapshot = await ctx.db.collection('estimates').doc(input.id).get();
    const est = ownQuote(ctx, snapshot);
    const quote = String(est.number || input.id);
    const readInvoices = async () => invoiceDocs(await ctx.db.collection('invoices').where('workspaceId', '==', ctx.workspaceId).get());
    const progress = await orderLeftCents(est, readInvoices);
    if (String(est.status || 'draft') === 'converted' && input.partCents === undefined) {
      const invoiceId = String(est.convertedInvoiceId || '');
      return {
        title: `Quote ${quote} is already an invoice`,
        lines: [invoiceId
          ? `Invoice ${await convertedInvoiceNumber(ctx, est, invoiceId, id => ctx.db.collection('invoices').doc(id).get())} already took it over; nothing changes.`
          : 'It is marked converted; nothing changes.'],
      };
    }
    const resolved = resolveConversion(ctx, est, input, progress, () => ctx.db.collection('invoices').doc().id);
    const effectiveInput = resolved.partCents !== undefined ? { ...input, partCents: resolved.partCents } : input;
    const milestone = assertedMilestone(est, effectiveInput);
    if (resolved.partCents !== undefined) {
      await assertPartOrderCanBill(ctx, est, id => ctx.db.collection('invoices').doc(id).get());
      assertMilestoneShare(ctx, est, milestone, effectiveInput, progress);
      assertPartBillable(ctx, est, resolved.invoice, resolved.partCents, progress, { linesChecked: resolved.customPartLines });
      const part = await invoiceCreateCommand.preview(ctx, invoiceCreateArgs({ invoice: resolved.invoice, postingDay: input.postingDay, ...(input.creditLimitOverride ? { creditLimitOverride: input.creditLimitOverride } : {}) }));
      return { ...part, title: `Bill ${formatMoney(resolved.partCents, documentCurrency(est, ctx.workspace))} of order ${quote}`, lines: [...part.lines, `${formatMoney(progress.leftCents, documentCurrency(est, ctx.workspace))} left on the order`] };
    }
    wholeAlreadyBilled(ctx, est, progress);
    assertIsQuoteConversion(ctx, est, resolved.invoice);
    await assertNewConversionInvoiceId(resolved.invoice, id => ctx.db.collection('invoices').doc(id).get());
    const preview = await invoiceCreateCommand.preview(ctx, invoiceCreateArgs({ invoice: resolved.invoice, postingDay: input.postingDay, ...(input.creditLimitOverride ? { creditLimitOverride: input.creditLimitOverride } : {}) }));
    return {
      ...preview,
      ...(resolved.generatedNumber ? { title: `Convert quote ${quote} to draft invoice` } : {}),
      lines: [...preview.lines, `Quote ${quote} is marked converted with it`],
    };
  },
  emits(input: ConvertInput, result: EstimateConvertResult) {
    if (!result.created) return null;
    return {
      type: 'invoice.created',
      entityType: 'invoices',
      entityId: result.invoiceId,
      payload: {
        action: 'INVOICE_CREATED',
        ...whatItMade(input, result),
      },
    };
  },
  audit(input: ConvertInput, result: EstimateConvertResult) {
    // A replay or a second click wrote nothing, so it leaves no line of its own.
    if (!result.created) return null;
    return {
      action: result.converted ? 'ESTIMATE_CONVERTED' : 'INVOICE_CREATED',
      entityType: 'invoices',
      entityId: result.invoiceId,
      ...whatItMade(input, result),
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Create the draft invoice a quote becomes — or one part of an accepted order — and in the same transaction move the quote through the one-way door to converted and, when the part pays an order milestone, mark that milestone invoiced; do not use it to change a quote\'s terms (estimate.save does) or to re-stage a quote (estimate.status does).',
    example: {
      id: 'est_1',
      invoice: {
        number: 'INV-1001', customerId: 'cust_1', customerName: 'Acme', date: '2026-12-11', dueDate: '2027-01-10',
        status: 'draft', amountCents: 250000, amountPaidCents: 0, currency: 'USD',
        items: [{ description: 'Three chairs', quantity: 3, rateCents: 83333, amountCents: 249999 }],
        metadata: { convertedFromEstimateId: 'est_1', convertedFromEstimateNumber: 'EST-1042' },
      },
      postingDay: '2026-12-11',
    },
    refusals: [
      { code: 'CONFLICT', when: 'The quote is already converted — a second click, a retry, or two screens at once — or it is declined; a part is asked for on something that is not an accepted order, or for more cents than the order has left, or its milestone was already invoiced; the whole is asked for on an order (or a quote) that already has an invoice from it.', next: 'Open the invoice the first conversion made; a declined quote becomes a new quote, not an invoice; a part is billed only while the order has something left and its milestone is still open; an order already invoiced in part is finished with the part dialog.' },
      { code: 'NOT_FOUND', when: 'A milestone named with a part is not on this order.', next: 'Reload the order and invoice one of its milestones.' },
      { code: 'INVALID_INPUT', when: 'The invoice is not what it claims to be: another customer, currency or lines, a line carrying a tax, account, item, cost or dimension the quote does not have, an unsupported document field (including taxRate or taxAmountCents), a status other than draft, a total that is not the quote\'s or the part named, an amount already paid, it does not name the quote, or a milestone is sent without the part that is its percentage of the order.', next: 'Build it from the row\'s Convert to invoice or Invoice actions so the server receives only the quote\'s own fields and figures.' },
      quoteMissing,
      { code: 'NOT_FOUND', when: 'A converted quote names an invoice that is missing or held by another workspace — both are the same refusal.', next: 'Reload the quote; the invoice a conversion names lives in this workspace.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper to convert it.' },
    ],
    next: [{ command: 'invoice.update', label: 'Review and send the draft invoice' }],
  },
};

export const estimateDropshipInput = z.object({
  id: recordId,
  vendorId: recordId,
}).strict();
type DropshipInput = z.output<typeof estimateDropshipInput>;
type DropshipEstimateRow = EstimateRow & {
  number?: string;
  currency?: string;
  orderedAt?: string;
  lines?: Array<{ dropShip?: boolean; itemId?: string; description?: string; quantity?: number; unitPriceCents?: number; amountCents?: number }>;
  metadata?: Record<string, unknown>;
};
export type EstimateDropshipResult = { id: string; poNumber: string; totalAmountCents: number; lines: number };

// W-08 drop-ship: one PO from the order's drop-ship lines, at their prices, with no stock item on its
// lines (so the bill from the order brings no units in). The order keeps the link to its PO.
/** the accepted order to place the PO from, or a 404 when it is missing or outside the workspace */
async function dropshipOrder(ctx: CommandContext, input: DropshipInput) {
  const snapshot = await ctx.db.collection('estimates').doc(input.id).get();
  const est = snapshot.data() as DropshipEstimateRow | undefined;
  if (!snapshot.exists || est?.workspaceId !== ctx.workspaceId) commandError('Quote not in this workspace.', 404, 'NOT_FOUND');
  return est!;
}

export const estimateDropshipCommand: CommandDefinition<typeof estimateDropshipInput, EstimateDropshipResult> = {
  name: 'estimate.dropship', apiKeyScope: 'write:transactions',
  input: estimateDropshipInput,
  roles: ROLES,
  async handler(ctx: CommandContext, tx, input: DropshipInput) {
    const now = new Date().toISOString();
    const est = await dropshipOrder(ctx, input);
    // the order must be accepted now: a declined (or converted) order keeps its acceptance date, but it is
    // closed — fulfilment actions are suppressed for it, and placing a drop-ship PO would buy for a dead order
    if (String(est.status || '') !== 'accepted' || !est?.orderedAt) commandError('Only accepted orders drop-ship.', 409, 'CONFLICT');
    const dropLines = (est.lines || []).filter(l => l.dropShip);
    if (dropLines.length === 0) commandError('No drop-ship lines to buy.', 400, 'INVALID_INPUT');
    if (dropLines.some(l => !(Number(l.quantity) > 0) || !(Number(l.amountCents) > 0))) commandError('Drop-ship lines need quantity and amount.', 400, 'INVALID_INPUT');
    const vendorSnap = await tx.get(ctx.db.collection('vendors').doc(input.vendorId));
    const vendor = vendorSnap.data() as { workspaceId?: string; name?: string } | undefined;
    if (!vendorSnap.exists || !vendor || vendor.workspaceId !== ctx.workspaceId) commandError('Vendor not in this workspace.', 404, 'NOT_FOUND');
    // one drop-ship PO per order: placing it twice would double-buy the same units
    const rows = ((await tx.get(ctx.db.collection('purchaseOrders').where('workspaceId', '==', ctx.workspaceId)) as unknown as { docs: Array<{ data(): Record<string, unknown> | undefined }> }).docs
      .map(d => d.data() || {}));
    if (rows.some(po => (po.metadata as Record<string, unknown> | undefined)?.estimateId === input.id)) commandError('A drop-ship order for this order already exists.', 409, 'CONFLICT');
    const issueDate = todayIn(typeof ctx.workspace.timezone === 'string' ? ctx.workspace.timezone : undefined);
    const items = dropLines.map((line, i) => {
      const quantity = Number(line.quantity);
      const unitPriceCents = Math.round(Number(line.unitPriceCents) || 0);
      return { id: `${est.id}-po-${i + 1}`, description: line.description || 'Drop-ship line', quantity, unitPriceCents, totalCents: Math.round(quantity * unitPriceCents) };
    });
    const totalCents = items.reduce((sum, i) => sum + i.totalCents, 0);
    const poRef = ctx.db.collection('purchaseOrders').doc();
    const poId = (poRef as unknown as { id: string }).id;
    const poNumber = nextPoNumber(rows.map(po => ({ poNumber: String(po.poNumber || '') })), issueDate.slice(0, 4));
    const currency = est.currency || bookCurrencyFrom(ctx.workspace);
    if (!currency) throw new CommandRefusal(BOOK_CURRENCY_MISSING, 409, 'CONFLICT');
    tx.set(poRef, { id: poId, uid: ctx.actor, workspaceId: ctx.workspaceId, poNumber, vendorId: input.vendorId, vendorName: vendor?.name || 'Vendor', issueDate, currency, status: 'draft', items, totalAmountCents: totalCents, metadata: { estimateId: est.id, estimateNumber: est.number || est.id, dropShip: true }, createdAt: now, updatedAt: now });
    tx.update(ctx.db.collection('estimates').doc(input.id), { metadata: { ...(est.metadata || {}), dropShipPoId: poId }, updatedAt: now });
    return { id: poId, poNumber, totalAmountCents: totalCents, lines: items.length };
  },
  async preview(ctx: CommandContext, input: DropshipInput) {
    const est = await dropshipOrder(ctx, input);
    const dropLines = (est.lines || []).filter(l => l.dropShip);
    return {
      title: `Drop-ship purchase order for order ${String(est.number || input.id)}`,
      lines: [
        `${dropLines.length} drop-ship line${dropLines.length === 1 ? '' : 's'}, no stock moves`,
        formatMoney(dropLines.reduce((sum, l) => sum + Math.round(Number(l.amountCents) || 0), 0), documentCurrency(est, ctx.workspace)),
      ],
    };
  },
  audit(_input: DropshipInput, result: EstimateDropshipResult) {
    return { action: 'ESTIMATE_DROPSHIP', entityType: 'purchaseOrders', entityId: result.id, description: `Drop-ship PO ${result.poNumber}: ${result.lines} line(s)`, details: { totalAmountCents: result.totalAmountCents } };
  },
  risk: 'normal',
  describe: {
    sentence: 'Place one vendor purchase order for a sales order drop-ship lines; the units ship direct, never entering stock.',
    example: { id: 'est_1', vendorId: 'vendor_1' },
    refusals: [
      { code: 'CONFLICT', when: 'Not an accepted order, or a drop-ship order exists.', next: 'Accept it first, or use the existing one.' },
      { code: 'INVALID_INPUT', when: 'No drop-ship lines, or a line lacks quantity or amount.', next: 'Mark lines to drop-ship, with prices.' },
      { code: 'NOT_FOUND', when: 'The order or vendor is not in this workspace.', next: 'Choose ones here.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper.' },
    ],
  },
};
