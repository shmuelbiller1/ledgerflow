import { trimmedText, optionalBool, positiveNumber, recordId, nonnegativeSafeInteger, trimmedLabel120, z } from '../../lib/validation';

import { HttpError } from '../auth/requestUser';
import { getLocalDateISO } from '../../lib/calendarDate';
import { convertEstimateToInvoice } from '../../lib/estimateConverter';
import { orderProgress } from '../../lib/salesOrders';
import { nextPoNumber } from '../../lib/purchaseOrderNumbering';
import { invoiceCreateCommand, invoiceCreateInput } from './documents';
import type { CommandContext, CommandDefinition, CommandPreview } from './types';
import type { Estimate, Invoice } from '../../types';

const quoteMissing = { code: 'NOT_FOUND', when: 'The quote is not in the selected workspace.', next: 'Reload the quotes and choose one in this workspace.' };

/** The quote a read found, when it belongs to this workspace; otherwise 404 NOT_FOUND (one check for every door here). */
function ownQuote(ctx: Pick<CommandContext, 'workspaceId'>, snapshot: { exists: boolean; data(): unknown }): EstimateRow {
  const existing = snapshot.data() as EstimateRow | undefined;
  if (!snapshot.exists || existing?.workspaceId !== ctx.workspaceId) throw Object.assign(new HttpError('This quote is not in the selected workspace.', 404), { code: 'NOT_FOUND' });
  return existing;
}

/**
 * A quote, and the milestones that bill it — the seven writes `EstimatesView` made by hand.
 *
 * The screen created a quote with `addDoc`, put it through four status moves with `updateDoc` (`accepted` when the
 * customer said yes, `declined`, and `converted` twice: once for a whole-order invoice and once for the last part of a
 * part-invoiced order), and `MilestoneSchedule` / `OrderInvoiceDialog` rewrote the milestone list on the row. Every one
 * of them typed `updatedAt` from the tab, none of them left an audit line, and an estimate id from another workspace
 * was an update anyone could send.
 *
 * Two commands, because there are two things a person does:
 *
 * - `estimate.save` writes the quote itself — a new one (no `id`, with the number the series gave it) or a change to
 *   the terms and lines of one that is still open, and the milestone schedule, which is part of the terms.
 * - `estimate.status` moves a quote through the stages the screen calls: accepted (it becomes an order, with the
 *   customer's reference and who accepted it), declined, or converted (with the invoice it became). Conversion is a
 *   one-way door: a converted estimate cannot go back to a quote, because an invoice already points at it.
 *
 * What it is **not**: an invoice. `estimate.status` with `converted` records which invoice took the quote over; the
 * invoice itself is created by `invoice.create` (the screen calls it first and passes the id here). Nothing here posts,
 * moves a balance or changes a report figure — an estimate is a promise, not a posting.
 */
const idSchema = recordId;
const cents = nonnegativeSafeInteger;
const text = (max: number) => trimmedText.max(max);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date is YYYY-MM-DD');

const lineSchema = z.object({
  itemId: text(200).optional(),
  /** W-08: the vendor buys the units and ships them straight to the customer (no stock moves) */
  dropShip: optionalBool,
  description: text(300).min(1),
  quantity: positiveNumber.max(1_000_000),
  unitPriceCents: cents,
  amountCents: cents,
}).strict();

/** A milestone is a share of the order with an optional date; invoicing one writes `invoicedAt`. */
const milestoneSchema = z.object({
  id: trimmedLabel120,
  label: text(80).min(1),
  percent: positiveNumber.max(100),
  due: day.optional(),
  invoicedAt: trimmedText.max(40).optional(),
}).strict();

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
  milestones: z.array(milestoneSchema).max(20).optional(),
}).strict();

export const estimateStatusInput = z.object({
  id: idSchema,
  status: z.enum(['accepted', 'declined', 'converted']),
  /** the customer's own reference, for an accepted order */
  customerReference: text(100).optional(),
  /** the invoice that took the order over, for `converted` */
  convertedInvoiceId: idSchema.optional(),
}).strict();

const ROLES = ['owner', 'accountant', 'bookkeeper'] as const;
type SaveInput = z.output<typeof estimateSaveInput>;
type StatusInput = z.output<typeof estimateStatusInput>;
type EstimateRow = Record<string, unknown> & { id?: string; status?: string };
export type EstimateSaved = { id: string; created: boolean; status: string };

/** Stages a quote can still be rewritten in: once an order is accepted, its terms are what the customer agreed to. */
const EDITABLE = new Set(['draft', 'sent']);

export const estimateSaveCommand: CommandDefinition<typeof estimateSaveInput, EstimateSaved> = {
  name: 'estimate.save', apiKeyScope: 'write:transactions',
  input: estimateSaveInput,
  roles: ROLES,
  async handler(ctx: CommandContext, tx, input: SaveInput) {
    const now = new Date().toISOString();
    if (!input.id) {
      const missing = ['number', 'customerId', 'customerName', 'date', 'expiryDate', 'amountCents', 'currency']
        .filter(key => input[key as keyof SaveInput] === undefined);
      if (missing.length > 0) {
        throw Object.assign(new HttpError(
          `A new quote needs the number its series gave it and its terms: ${missing.join(', ')}.`,
          400,
        ), { code: 'INVALID_INPUT' });
      }
      // the create branch took any stage: `status: 'accepted'` would open an order with no acceptance date, no
      // accepter and no invoice behind it, walking around every rule `estimate.status` keeps. A quote is born a
      // draft (or already sent, if it was issued straight away); the rest is the stage command's.
      if (input.status !== undefined && !EDITABLE.has(input.status)) {
        throw Object.assign(new HttpError(
          'A new quote starts as a draft; accept, decline or convert it with estimate.status.',
          409,
        ), { code: 'CONFLICT' });
      }
      const ref = ctx.db.collection('estimates').doc();
      const id = (ref as unknown as { id: string }).id;
      const { id: _id, ...fields } = input;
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
      throw Object.assign(new HttpError(
        `This quote is ${String(existing.status || 'draft')}: its stage is changed by accepting, declining or converting it, not by saving its terms.`,
        409,
      ), { code: 'CONFLICT' });
    }
    if (!EDITABLE.has(String(existing.status || 'draft')) && (input.lines !== undefined || input.amountCents !== undefined)) {
      throw Object.assign(new HttpError(
        `This quote is ${String(existing.status)}, so its lines and total are what the customer agreed to; a change to them is a new quote.`,
        409,
      ), { code: 'CONFLICT' });
    }
    const { id: _id, number: _number, ...fields } = input;
    tx.update(ref, { ...fields, updatedAt: now });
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
      { code: 'CONFLICT', when: 'The quote is already accepted, declined or converted and the change touches its lines or total.', next: 'Write a new quote; an accepted order\'s terms are what the customer agreed to.' },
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
      throw Object.assign(new HttpError(
        'This quote became an invoice already; it cannot go back to being a quote or an order.',
        409,
      ), { code: 'CONFLICT' });
    }
    if (input.status === 'converted' && !input.convertedInvoiceId) {
      throw Object.assign(new HttpError('A converted quote names the invoice that took it over.', 400), { code: 'INVALID_INPUT' });
    }
    const now = new Date().toISOString();
    const patch: Record<string, unknown> = { status: input.status, updatedAt: now };
    if (input.status === 'accepted') {
      patch.orderedAt = now;
      patch.orderedBy = ctx.actor;
      if (input.customerReference) patch.customerReference = input.customerReference;
    }
    if (input.status === 'converted') patch.convertedInvoiceId = input.convertedInvoiceId;
    tx.update(ref, patch);
    return { id: input.id, created: false, status: input.status };
  },
  async preview(ctx: CommandContext, input: StatusInput) {
    const existing = ownQuote(ctx, await ctx.db.collection('estimates').doc(input.id).get());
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
      { code: 'INVALID_INPUT', when: 'A conversion does not name the invoice that took the quote over.', next: 'Create the invoice first, then pass its id.' },
      quoteMissing,
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper to move it.' },
    ],
    next: [{ command: 'estimate.save', label: 'Change its terms' }],
  },
};

/** A command refusal: the message the caller sees, the HTTP status and the machine code. */
const commandError = (message: string, status: number, code: string): never => {
  throw Object.assign(new HttpError(message, status), { code });
};

// #1333 P0.4 — one atomic conversion for both call paths the screen had. The screen used to write the draft
// invoice and then the quote's stage as two separate requests: a failure between them left a live invoice on
// a quote still offered for conversion, and the next click (or a second screen) made a second invoice. This
// command takes the invoice the screen built — the whole quote's conversion, or one part of an accepted order
// — and moves the quote's stage in the same serializable transaction, and the handler re-reads the quote (and
// the order's progress) inside that transaction, so a repeat or a race finds the invoice that exists instead
// of creating another one.
export const estimateConvertInput = invoiceCreateInput.extend({
  id: idSchema,
  /** Bills part of an accepted order instead of converting the whole quote: the exact cents this invoice stands for. */
  partCents: cents.optional(),
}).strict();
type ConvertInput = z.output<typeof estimateConvertInput>;
type InvoiceDocumentInput = ConvertInput['invoice'];
/** The invoice.create payload this command forwards — one definition so resolveDate, prepare,
 *  handler and both preview paths cannot drift apart. */
const invoiceCreateArgs = (input: ConvertInput) => ({
  invoice: input.invoice,
  postingDay: input.postingDay,
  ...(input.creditLimitOverride ? { creditLimitOverride: input.creditLimitOverride } : {}),
});
/** What prepare hands the handler: the invoice-create plan, or the invoice an earlier conversion already made. */
type ConvertPrepared =
  | { convertedInvoiceId: string; invoiceNumber: string }
  | ReturnType<NonNullable<typeof invoiceCreateCommand.prepare>>;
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

/** The invoice the invoice number belongs to, read through whichever reader the stage is on. */
async function convertedInvoiceNumber(
  getInvoice: (id: string) => Promise<{ exists: boolean; data(): unknown }>,
  invoiceId: string,
): Promise<string> {
  const snapshot = await getInvoice(invoiceId);
  const invoice = snapshot.data() as { number?: string } | undefined;
  return String(invoice?.number || invoiceId);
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
function assertIsQuoteConversion(ctx: Pick<CommandContext, 'workspaceId' | 'workspace'>, est: EstimateRow, invoice: InvoiceDocumentInput): void {
  if (String(est.status || 'draft') === 'declined') {
    commandError('A declined quote is not converted into an invoice; write a new quote the customer accepts.', 409, 'CONFLICT');
  }
  const problems = quoteInvoiceProblems(ctx, est, invoice);
  if (Number(invoice.amountCents) !== Number(est.amountCents)) problems.push('its total is not the quote\'s');
  const expected = convertEstimateToInvoice(est as unknown as Estimate).items || [];
  const actual = invoice.items || [];
  if (expected.length !== actual.length) {
    problems.push('its lines are not the quote\'s');
  } else {
    for (let i = 0; i < expected.length; i++) {
      const want = expected[i] as Record<string, unknown>;
      const got = actual[i] as Record<string, unknown>;
      const same = String(got.description ?? '') === String(want.description ?? '')
        && Number(got.quantity) === Number(want.quantity)
        && Number(got.rateCents) === Number(want.rateCents)
        && Number(got.amountCents) === Number(want.amountCents);
      if (!same) { problems.push(`line ${i + 1} is not the quote's`); break; }
    }
  }
  if (problems.length > 0) {
    commandError(`This invoice is not the conversion of the quote: ${problems.join('; ')}.`, 400, 'INVALID_INPUT');
  }
}

/** What every bill from a quote must share: a draft, the quote's customer, the quote's currency, and it names the quote. */
function quoteInvoiceProblems(ctx: Pick<CommandContext, 'workspaceId' | 'workspace'>, est: EstimateRow, invoice: InvoiceDocumentInput): string[] {
  const problems: string[] = [];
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
async function orderLeftCents(est: EstimateRow, readInvoices: InvoiceDocsReader): Promise<{ totalCents: number; invoicedCents: number; leftCents: number }> {
  const invoices = (await readInvoices()).map(row => row.data() || {});
  return orderProgress(est as unknown as Estimate, invoices as unknown as Invoice[]);
}

/**
 * One part of an accepted order: the shared checks, the exact cents the part stands for, and no more than
 * the order has left — re-checked inside the transaction, where a part invoiced in the meantime has already
 * shrunk what is left.
 */
function assertPartBillable(
  ctx: Pick<CommandContext, 'workspaceId' | 'workspace'>,
  est: EstimateRow,
  invoice: InvoiceDocumentInput,
  partCents: number,
  progress: { leftCents: number },
): void {
  if (String(est.status || '') !== 'accepted' || !est.orderedAt) {
    commandError('Only an accepted order bills in parts; convert a quote, or accept the order first.', 409, 'CONFLICT');
  }
  if (!(Number(partCents) > 0)) commandError('A part bills a positive number of cents.', 400, 'INVALID_INPUT');
  if (Number(partCents) > progress.leftCents) {
    commandError(`That part is more than the order has left (${progress.leftCents} cents).`, 409, 'CONFLICT');
  }
  const problems = quoteInvoiceProblems(ctx, est, invoice);
  if (Number(invoice.amountCents) !== Number(partCents)) problems.push('its total is not the part named');
  if (problems.length > 0) {
    commandError(`This invoice is not that part of the order: ${problems.join('; ')}.`, 400, 'INVALID_INPUT');
  }
}

export const estimateConvertCommand: CommandDefinition<typeof estimateConvertInput, EstimateConvertResult, ConvertPrepared> = {
  name: 'estimate.convert', apiKeyScope: 'write:transactions',
  input: estimateConvertInput,
  roles: ROLES,
  // the same period lock invoice.create runs on, against the same date path
  dated: 'invoice.date',
  // Two screens at the same point send the same logical request under one operation id (the tab
  // derives it from the order and what it has billed so far). Hash only the deciding fields — not
  // the draft's stamps, which differ per tab — so the second attempt replays the first result
  // instead of being refused as "the same id for a different request".
  idempotencyHash(_ctx, input) {
    return JSON.stringify({
      id: input.id,
      partCents: input.partCents ?? null,
      postingDay: input.postingDay,
      creditLimitOverride: input.creditLimitOverride ?? null,
      invoice: {
        amountCents: input.invoice.amountCents,
        currency: input.invoice.currency ?? null,
        customerId: input.invoice.customerId ?? null,
        number: input.invoice.number ?? null,
        status: input.invoice.status ?? null,
        metadata: input.invoice.metadata ?? null,
        items: (input.invoice.items ?? []).map(item => [item.description, item.quantity, item.rateCents, item.amountCents]),
      },
    });
  },
  resolveDate(ctx, input) {
    return invoiceCreateCommand.resolveDate!(ctx, invoiceCreateArgs(input));
  },
  async prepare(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: ConvertInput): Promise<ConvertPrepared> {
    const snapshot = await ctx.db.collection('estimates').doc(input.id).get();
    const est = ownQuote(ctx, snapshot);
    if (input.partCents !== undefined) {
      const progress = await orderLeftCents(est, async () => invoiceDocs(await ctx.db.collection('invoices').where('workspaceId', '==', ctx.workspaceId).get()));
      assertPartBillable(ctx, est, input.invoice, input.partCents, progress);
    } else {
      if (String(est.status || 'draft') === 'converted') {
        const invoiceId = convertedInvoiceId(est);
        return { convertedInvoiceId: invoiceId, invoiceNumber: await convertedInvoiceNumber(id => ctx.db.collection('invoices').doc(id).get(), invoiceId) };
      }
      assertIsQuoteConversion(ctx, est, input.invoice);
    }
    return invoiceCreateCommand.prepare!(ctx, invoiceCreateArgs(input));
  },
  async handler(ctx: CommandContext, tx, input: ConvertInput): Promise<EstimateConvertResult> {
    const ref = ctx.db.collection('estimates').doc(input.id);
    // The quote is re-read inside the transaction: two screens converting at once both get here, the
    // serializable transaction lets one through, and the loser finds the invoice the winner wrote.
    const snapshot = await tx.get(ref);
    const est = ownQuote(ctx, snapshot);
    let finished = false;
    if (input.partCents !== undefined) {
      const progress = await orderLeftCents(est, async () => invoiceDocs(await tx.get(ctx.db.collection('invoices').where('workspaceId', '==', ctx.workspaceId))));
      assertPartBillable(ctx, est, input.invoice, input.partCents, progress);
      finished = progress.invoicedCents + Number(input.partCents) >= progress.totalCents;
    } else {
      if (String(est.status || 'draft') === 'converted') {
        const invoiceId = convertedInvoiceId(est);
        return {
          estimateId: String(est.id || input.id),
          invoiceId,
          invoiceNumber: await convertedInvoiceNumber(id => tx.get(ctx.db.collection('invoices').doc(id)), invoiceId),
          created: false,
        };
      }
      assertIsQuoteConversion(ctx, est, input.invoice);
    }
    const prepared = ctx.prepared as ConvertPrepared | undefined;
    if (!prepared || !('plan' in prepared)) {
      commandError('The invoice to create was not prepared; send the conversion again.', 409, 'CONFLICT');
    }
    const created = await invoiceCreateCommand.handler(ctx, tx, invoiceCreateArgs(input)) as { documentId: string; documentNumber: string; body: Record<string, unknown>; transactions: unknown[]; cogsPendingReason?: string };
    // whole conversion: always the one-way door; a part: only the part that finishes the order
    if (input.partCents === undefined || finished) {
      tx.update(ref, { status: 'converted', convertedInvoiceId: created.documentId, updatedAt: new Date().toISOString() });
    }
    return {
      estimateId: String(est.id || input.id),
      invoiceId: created.documentId,
      invoiceNumber: created.documentNumber,
      created: true,
      ...(input.partCents === undefined || finished ? { converted: true } : {}),
      body: created.body,
      transactions: created.transactions,
      ...(created.cogsPendingReason ? { cogsPendingReason: created.cogsPendingReason } : {}),
    };
  },
  async preview(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: ConvertInput): Promise<CommandPreview> {
    const snapshot = await ctx.db.collection('estimates').doc(input.id).get();
    const est = ownQuote(ctx, snapshot);
    const quote = String(est.number || input.id);
    if (input.partCents !== undefined) {
      const progress = await orderLeftCents(est, async () => invoiceDocs(await ctx.db.collection('invoices').where('workspaceId', '==', ctx.workspaceId).get()));
      assertPartBillable(ctx, est, input.invoice, input.partCents, progress);
      const part = await invoiceCreateCommand.preview(ctx, invoiceCreateArgs(input));
      return { ...part, title: `Bill ${input.partCents} cents of order ${quote}`, lines: [...part.lines, `${progress.leftCents} cents left on the order`] };
    }
    if (String(est.status || 'draft') === 'converted') {
      const invoiceId = String(est.convertedInvoiceId || '');
      return {
        title: `Quote ${quote} is already an invoice`,
        lines: [invoiceId
          ? `Invoice ${await convertedInvoiceNumber(id => ctx.db.collection('invoices').doc(id).get(), invoiceId)} already took it over; nothing changes.`
          : 'It is marked converted; nothing changes.'],
      };
    }
    assertIsQuoteConversion(ctx, est, input.invoice);
    const preview = await invoiceCreateCommand.preview(ctx, invoiceCreateArgs(input));
    return { ...preview, lines: [...preview.lines, `Quote ${quote} is marked converted with it`] };
  },
  audit(input: ConvertInput, result: EstimateConvertResult) {
    // A replay or a second click wrote nothing, so it leaves no line of its own.
    if (!result.created) return null;
    const part = input.partCents !== undefined;
    return {
      action: result.converted ? 'ESTIMATE_CONVERTED' : 'INVOICE_CREATED',
      entityType: 'invoices',
      entityId: result.invoiceId,
      description: part
        ? `Billed ${input.partCents} cents of order ${result.estimateId} as invoice ${result.invoiceNumber}`
        : `Converted quote ${result.estimateId} to draft invoice ${result.invoiceNumber}`,
      details: {
        estimateId: result.estimateId,
        postingDay: input.postingDay ?? null,
        ...(part ? { partCents: input.partCents } : {}),
        ...(typeof result.body?.count === 'number' ? { postingCount: result.body.count } : {}),
      },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Create the draft invoice a quote becomes — or one part of an accepted order — and move the quote through the one-way door to converted in the same transaction; do not use it to change a quote\'s terms (estimate.save does) or to re-stage a quote (estimate.status does).',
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
      { code: 'CONFLICT', when: 'The quote is already converted — a second click, a retry, or two screens at once — or it is declined; a part is asked for on something that is not an accepted order, or for more cents than the order has left.', next: 'Open the invoice the first conversion made; a declined quote becomes a new quote, not an invoice, and a part is billed only while the order has something left.' },
      { code: 'INVALID_INPUT', when: 'The invoice is not what it claims to be: another customer, currency or lines, a status other than draft, a total that is not the quote\'s or the part named, or it does not name the quote.', next: 'Build it from the row\'s Convert to invoice or Invoice actions so the server receives the quote\'s own figures.' },
      quoteMissing,
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper to convert it.' },
    ],
    next: [{ command: 'invoice.update', label: 'Review and send the draft invoice' }],
  },
};

export const estimateDropshipInput = z.object({
  id: idSchema,
  vendorId: idSchema,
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
    const issueDate = getLocalDateISO();
    const items = dropLines.map((line, i) => {
      const quantity = Number(line.quantity);
      const unitPriceCents = Math.round(Number(line.unitPriceCents) || 0);
      return { id: `${est.id}-po-${i + 1}`, description: line.description || 'Drop-ship line', quantity, unitPriceCents, totalCents: Math.round(quantity * unitPriceCents) };
    });
    const totalCents = items.reduce((sum, i) => sum + i.totalCents, 0);
    const poRef = ctx.db.collection('purchaseOrders').doc();
    const poId = (poRef as unknown as { id: string }).id;
    const poNumber = nextPoNumber(rows.map(po => ({ poNumber: String(po.poNumber || '') })), issueDate.slice(0, 4));
    tx.set(poRef, { id: poId, uid: ctx.actor, workspaceId: ctx.workspaceId, poNumber, vendorId: input.vendorId, vendorName: vendor?.name || 'Vendor', issueDate, currency: String(est.currency || ctx.workspace.currency || 'USD'), status: 'draft', items, totalAmountCents: totalCents, metadata: { estimateId: est.id, estimateNumber: est.number || est.id, dropShip: true }, createdAt: now, updatedAt: now });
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
        `${dropLines.reduce((sum, l) => sum + Math.round(Number(l.amountCents) || 0), 0)} cents`,
      ],
    };
  },
  audit(_input: DropshipInput, result: EstimateDropshipResult) {
    return { action: 'ESTIMATE_DROPSHIP', entityType: 'purchaseOrders', entityId: result.id, description: `Drop-ship PO ${result.poNumber}: ${result.lines} line(s), ${result.totalAmountCents} cents` };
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
