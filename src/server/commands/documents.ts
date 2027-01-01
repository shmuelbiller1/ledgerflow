import { documentCurrency } from '../../lib/bookCurrency';
import { formatMoney } from '../../lib/moneyFormat';
import { id200, trimmedNonempty, positiveInt, optionalText, optionalId200, trimmedId200, optionalText500, optionalDict, z } from '../../lib/validation';
import { totalDifference, type TotalDifference } from '../../lib/documentItemsCheck';
import { remarkLines } from '../../areas/sales/domain/documentRemarks';
import { itemIdsOf, priceDifferences, type PriceDifference } from '../../areas/sales/domain/priceDifferences';
import { writerRoleRequired } from './sharedRefusals';

import { createHash } from 'node:crypto';
import { assertStorableUpload, storedFileMarks, StoredFileRefused } from '../services/storedFileCheck';
import { CommandRefusal } from '../utils/commandExecutor';
import { assertStorageCapacity, storedFileBytes, writeStorageBytesCache, type StorageBytesUpdate } from '../services/planLimitEnforcement';
import { BillSchema, CreditNoteSchema, InvoiceSchema, VendorCreditSchema } from '../../schemas';
import { isIsoDate } from '../../lib/warehouseRecordUtils';
import { agreedPostingDay, todayIn } from '../services/postingContextLoader';
import {
  commitPreparedDocumentPost,
  prepareDocumentPost,
  type DocumentPostInput,
  type PostedDocumentType,
  type PreparedDocumentPost,
} from '../services/documentPostService';
import type { DocumentReference, Transaction } from '../db/firestore';
import type { CommandContext, CommandDefinition, CommandPreview } from './types';
import type { InventoryItem, Transaction as LedgerTransaction } from '../../types';
import type { PriceList } from '../../lib/priceLists';

import { repeatedNumberWarning } from '../../areas/accounting/domain/entryInputGuards';
import { billInputRefusal, invoiceInputRefusal } from '../../areas/accounting/server/invoiceInputRefusal';
import { creditNoteSourceProblem } from '../../areas/accounting/domain/creditSource';

const optionalDocumentId = id200.refine(id => !id.includes('/'), 'Document id cannot contain a slash').optional();
const requiredDocumentId = id200.refine(id => !id.includes('/'), 'Document id cannot contain a slash');
const workspaceIdInput = optionalId200;
const postingDayInput = z.string().refine(isIsoDate, 'postingDay must be a real date (YYYY-MM-DD)').optional();
const creditLimitOverrideInput = z.object({ reason: trimmedNonempty.max(500) }).strict().optional();
const createDate = z.string().refine(isIsoDate, 'date must be a real date (YYYY-MM-DD)').optional();
const requiredCreateDate = z.string().refine(isIsoDate, 'date must be a real date (YYYY-MM-DD)');

const InvoiceCreateDocumentSchema = InvoiceSchema.extend({
  id: optionalDocumentId,
  workspaceId: workspaceIdInput,
  date: createDate,
});
const BillCreateDocumentSchema = BillSchema.extend({
  id: optionalDocumentId,
  workspaceId: workspaceIdInput,
  date: createDate,
});
const CreditNoteCreateDocumentSchema = CreditNoteSchema.extend({
  id: optionalDocumentId,
  workspaceId: workspaceIdInput,
  date: requiredCreateDate,
});
const VendorCreditCreateDocumentSchema = VendorCreditSchema.extend({
  id: optionalDocumentId,
  workspaceId: workspaceIdInput,
  date: requiredCreateDate,
});

export const invoiceCreateInput = z.object({
  invoice: InvoiceCreateDocumentSchema,
  postingDay: postingDayInput,
  creditLimitOverride: creditLimitOverrideInput,
}).strict();

const emailReceiptInput = z.object({
  name: trimmedId200,
  fileUrl: z.string().max(1_000_000).startsWith('data:'),
  mimeType: z.enum(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']),
  sizeBytes: positiveInt.max(700 * 1024),
  ocrText: z.string().max(20_000).optional(),
  messageId: optionalText500,
}).strict();

export const billCreateInput = z.object({
  bill: BillCreateDocumentSchema,
  postingDay: postingDayInput,
  emailReceipt: emailReceiptInput.optional(),
}).strict();

export const creditNoteCreateInput = z.object({
  creditNote: CreditNoteCreateDocumentSchema,
  postingDay: postingDayInput,
}).strict();

export const vendorCreditCreateInput = z.object({
  vendorCredit: VendorCreditCreateDocumentSchema,
  postingDay: postingDayInput,
}).strict();

const invoiceUpdateData = InvoiceSchema.omit({ id: true, uid: true, workspaceId: true }).partial();
const billUpdateData = BillSchema.omit({ id: true, uid: true, workspaceId: true }).partial();
const creditStatus = z.enum(['draft', 'open', 'applied', 'partially_applied', 'void']).optional();
const creditNoteUpdateData = CreditNoteSchema.omit({ id: true, uid: true, workspaceId: true })
  .extend({ status: creditStatus, currency: optionalText }).partial();
const vendorCreditUpdateData = VendorCreditSchema.omit({ id: true, uid: true, workspaceId: true })
  .extend({ status: creditStatus, currency: optionalText }).partial();

/** What the form showed when it was opened: a save that would undo somebody's later change is then refused. */
const openedInput = optionalDict;
export const invoiceUpdateInput = z.object({
  id: requiredDocumentId,
  data: invoiceUpdateData,
  postingDay: postingDayInput,
  creditLimitOverride: creditLimitOverrideInput,
  opened: openedInput,
}).strict();

export const billUpdateInput = z.object({ id: requiredDocumentId, data: billUpdateData, postingDay: postingDayInput, opened: openedInput }).strict();
export const creditNoteUpdateInput = z.object({ id: requiredDocumentId, data: creditNoteUpdateData, postingDay: postingDayInput, opened: openedInput }).strict();
export const vendorCreditUpdateInput = z.object({ id: requiredDocumentId, data: vendorCreditUpdateData, postingDay: postingDayInput, opened: openedInput }).strict();

const deleteInput = z.object({ id: requiredDocumentId, postingDay: postingDayInput }).strict();
export const invoiceDeleteInput = deleteInput;
export const billDeleteInput = deleteInput;
export const creditNoteDeleteInput = deleteInput;
export const vendorCreditDeleteInput = deleteInput;

type DocumentAction = DocumentPostInput['action'];

type PreparedDocumentCommand = {
  collection: PostedDocumentType;
  action: DocumentAction;
  documentId: string;
  document: Record<string, unknown>;
  plan: PreparedDocumentPost;
  /** a new invoice only: its lines that are not at this customer's price */
  prices?: PriceDifference[];
  /** TB-14: the number this document repeats from another live one (a warning, not a refusal) */
  numberRepeated?: { documentId: string; number: string };
};

type DocumentCommandResult = {
  collection: PostedDocumentType;
  action: DocumentAction;
  documentId: string;
  documentNumber: string;
  body: Record<string, unknown>;
  transactions: LedgerTransaction[];
  /** the currency the differences below are in */
  documentCurrency?: string;
  totalDifference?: TotalDifference;
  priceDifferences?: PriceDifference[];
  cogsPendingReason?: string;
  /** TB-14: the number this document repeats from another live one (a warning, not a refusal) */
  numberRepeated?: { documentId: string; number: string };
  approvalNotice?: {
    invoiceId: string;
    event: 'requested' | 'approved' | 'rejected';
    invoiceSnapshot?: Record<string, unknown>;
  };
};

type PrepareContext = Omit<CommandContext, 'prepared' | 'afterCommit'>;
type ReadContext = Omit<CommandContext, 'prepared' | 'afterCommit'>;

const NAME: Record<PostedDocumentType, string> = {
  invoices: 'invoice',
  bills: 'bill',
  creditNotes: 'credit note',
  vendorCredits: 'vendor credit',
};
const AUDIT_NAME: Record<PostedDocumentType, string> = {
  invoices: 'INVOICE',
  bills: 'BILL',
  creditNotes: 'CREDIT_NOTE',
  vendorCredits: 'VENDOR_CREDIT',
};
const ROLES = ['owner', 'accountant', 'bookkeeper'] as const;

function assertWorkspaceId(value: string | undefined, workspaceId: string): void {
  if (value && value !== workspaceId) {
    throw Object.assign(new Error('Input workspaceId must match the command workspace'), { status: 400, code: 'WORKSPACE_MISMATCH' });
  }
}

/** Recheck the mutation target on admission, commit, and every idempotent replay. */
async function authorizeDocumentTarget(ctx: PrepareContext, collection: PostedDocumentType, documentId: string): Promise<void> {
  const ref = ctx.db.collection(collection).doc(documentId);
  const snapshot = await (ctx.transaction ? ctx.transaction.get(ref) : ref.get());
  if (snapshot.exists && snapshot.data()?.workspaceId !== ctx.workspaceId) {
    throw new CommandRefusal(`Forbidden: Entity ${documentId} does not belong to authorized workspace.`, 403, 'WORKSPACE_MISMATCH');
  }
}

function postingDate(document: Record<string, unknown>, postingDay: string | undefined, workspace: Record<string, unknown>): string {
  if (typeof document.date === 'string' && document.date) return document.date;
  const zone = typeof workspace.timezone === 'string' ? workspace.timezone : undefined;
  return agreedPostingDay(todayIn(zone), postingDay);
}

function recordAt(input: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = input[key];
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Missing ${key} document`);
  return value as Record<string, unknown>;
}

/**
 * TB-14 (#2086): what an invoice may not say. Refused here, in the one place every route to a document save passes
 * (screen, API, Flo, a connected app, and a preview), so no route can save what another refuses.
 */
/**
 * TB-14: the invoices nobody should be able to save. `touched` is the set of fields the caller sent: an update is
 * judged on what it changes, so correcting a currency on an old imported invoice does not fail on a due date the book
 * already had (nothing new was said about it). Without `touched`, every rule asks about the whole document.
 */
async function refuseBadInvoice(ctx: PrepareContext, data: Record<string, unknown>, touched?: ReadonlySet<string>, options?: { partyKnown?: boolean }): Promise<void> {
  const refusal = await invoiceInputRefusal(ctx.db, ctx.workspaceId, data, touched, {
    parties: !options?.partyKnown,
    ...(ctx.transaction ? { transaction: ctx.transaction } : {}),
  });
  if (refusal) throw new CommandRefusal(refusal.message, refusal.status, refusal.code, refusal.details);
}

/** TB-14: a bill names a supplier that must be in these books, asked in the one place every create path passes. */
async function refuseBadBill(ctx: PrepareContext, data: Record<string, unknown>): Promise<void> {
  const refusal = await billInputRefusal(ctx.db, ctx.workspaceId, data, {
    ...(ctx.transaction ? { transaction: ctx.transaction } : {}),
  });
  if (refusal) throw new CommandRefusal(refusal.message, refusal.status, refusal.code, refusal.details);
}

/** TB-14: the number this invoice repeats from another live one, said out loud as a warning (the save goes on). */
async function repeatedInvoiceNumber(ctx: PrepareContext, data: Record<string, unknown>, ownId: string) {
  if (typeof data.number !== 'string' || !data.number.trim()) return undefined;
  const query = ctx.db.collection('invoices').where('workspaceId', '==', ctx.workspaceId);
  const snapshot = ctx.transaction ? await ctx.transaction.get(query) : await query.get();
  const others = snapshot.docs
    .map(doc => ({ id: doc.id, ...doc.data() } as Record<string, unknown>));
  return repeatedNumberWarning(data.number, others.map(other => ({ id: String(other.id), number: other.number, status: other.status })), ownId) ?? undefined;
}

function preparePost(
  ctx: PrepareContext,
  collection: PostedDocumentType,
  documentId: string,
  action: DocumentAction,
  data: Record<string, unknown>,
  postingDay?: string,
  creditLimitOverride?: { reason: string },
  opened?: Record<string, unknown>,
): Promise<PreparedDocumentCommand> {
  assertWorkspaceId(typeof data.workspaceId === 'string' ? data.workspaceId : undefined, ctx.workspaceId);
  const post: DocumentPostInput = {
    collection,
    docId: documentId,
    workspaceId: ctx.workspaceId,
    action,
    data,
    ...(postingDay ? { postingDay } : {}),
    ...(creditLimitOverride ? { creditLimitOverride } : {}),
    ...(opened ? { opened } : {}),
  };
  return prepareDocumentPost(ctx.db, ctx.user, post, ctx.transaction).then(plan => ({
    collection,
    action,
    documentId,
    document: plan.document,
    plan,
  }));
}

async function prepareCreate(
  ctx: PrepareContext,
  collection: PostedDocumentType,
  data: Record<string, unknown>,
  postingDay?: string,
  creditLimitOverride?: { reason: string },
  options?: { partyKnown?: boolean },
): Promise<PreparedDocumentCommand> {
  assertWorkspaceId(typeof data.workspaceId === 'string' ? data.workspaceId : undefined, ctx.workspaceId);
  const id = typeof data.id === 'string' && data.id ? data.id : ctx.db.collection(collection).doc().id;
  const document = { ...data, id, workspaceId: ctx.workspaceId };
  if (collection === 'invoices') await refuseBadInvoice(ctx, document, undefined, options);
  else if (collection === 'bills' && !options?.partyKnown) await refuseBadBill(ctx, document);
  const prepared = await preparePost(ctx, collection, id, 'create', document, postingDay, creditLimitOverride);
  const numberRepeated = collection === 'invoices' ? await repeatedInvoiceNumber(ctx, document, id) : undefined;
  return numberRepeated ? { ...prepared, numberRepeated } : prepared;
}

/** An invoice names few items; one with more is an import, and is not judged. */
const MAX_PRICED_ITEMS = 50;
async function pricesOf(ctx: PrepareContext, invoice: Record<string, unknown>): Promise<PriceDifference[]> {
  const ids = itemIdsOf(invoice);
  if (!ids.length || ids.length > MAX_PRICED_ITEMS) return [];
  const items = (await Promise.all(ids.map(id => {
    const ref = ctx.db.collection('inventory').doc(id);
    return ctx.transaction ? ctx.transaction.get(ref) : ref.get();
  })))
    .filter(doc => doc.exists && doc.data()?.workspaceId === ctx.workspaceId)
    .map(doc => ({ ...doc.data(), id: doc.id }) as InventoryItem);
  return priceDifferences(invoice, items, ctx.workspace.priceLists as PriceList[] | undefined, ctx.workspace);
}

/**
 * TB-4: a credit against an invoice whose lines belong to different labels or accounts must say which line it belongs
 * to (invoiceLineId) or give its own lines. Without that the posting would guess a spread across every line.
 */
export async function checkCreditNoteSource(ctx: PrepareContext, creditNote: Record<string, unknown>): Promise<void> {
  const invoiceId = typeof creditNote.invoiceId === 'string' ? creditNote.invoiceId : '';
  if (!invoiceId) {
    const problem = creditNoteSourceProblem(undefined, creditNote);
    if (problem) throw new CommandRefusal(problem, 400, 'INVALID_INPUT');
    return;
  }
  const ref = ctx.db.collection('invoices').doc(invoiceId);
  const snap = ctx.transaction ? await ctx.transaction.get(ref) : await ref.get();
  const invoice = snap.exists ? snap.data() as Record<string, unknown> | undefined : undefined;
  if (!invoice || invoice.workspaceId !== ctx.workspaceId) return;
  const dimensions = (ctx.workspace as { dimensions?: unknown }).dimensions;
  const configuredLabels = Array.isArray(dimensions) && dimensions.length > 0;
  const problem = creditNoteSourceProblem(invoice as { items?: Array<{ id?: string; accountId?: string; dimensions?: Record<string, string> }> }, creditNote, { configuredLabels });
  if (problem) throw new CommandRefusal(problem, 400, 'INVALID_INPUT');
}

/** Only a bill or an invoice has lines of its own that its total can disagree with. */
function differenceOf(prepared: PreparedDocumentCommand): TotalDifference | null {
  return prepared.action !== 'delete' && (prepared.collection === 'bills' || prepared.collection === 'invoices') ? totalDifference(prepared.document as never) : null;
}

function previewLines(prepared: PreparedDocumentCommand, workspace: { currency?: unknown }): string[] {
  const entry = prepared.plan.transactions[0];
  return [
    String(prepared.document.date || entry?.date || ''),
    `${String(prepared.document.status || 'document')} — ${formatMoney(Number(prepared.document.amountCents) || 0, documentCurrency(prepared.document, workspace))}`,
    `${prepared.plan.transactions.length} ledger posting${prepared.plan.transactions.length === 1 ? '' : 's'} prepared`,
    `${NAME[prepared.collection]} ${String(prepared.document.number || prepared.documentId)}`,
    ...remarkLines({ totalDifference: differenceOf(prepared), priceDifferences: prepared.prices, numberRepeated: prepared.numberRepeated }, documentCurrency(prepared.document, workspace)),
  ];
}

async function previewPrepared(ctx: ReadContext, prepared: PreparedDocumentCommand): Promise<CommandPreview> {
  const byId = new Map<string, string>();
  const query = ctx.db.collection('chartAccounts').where('workspaceId', '==', ctx.workspaceId);
  const accounts = (ctx.transaction ? await ctx.transaction.get(query) : await query.get()).docs;
  for (const doc of accounts) {
    const account = doc.data();
    if (typeof account?.name === 'string') byId.set(doc.id, account.name);
  }
  const verb = prepared.action[0].toUpperCase() + prepared.action.slice(1);
  return {
    title: `${verb} ${NAME[prepared.collection]} ${String(prepared.document.number || prepared.documentId)}`,
    lines: previewLines(prepared, ctx.workspace),
    accounts: prepared.plan.transactions.flatMap(transaction => transaction.lines || []).map(line => ({
      accountId: line.accountId,
      ...(byId.has(line.accountId) ? { accountName: byId.get(line.accountId) } : {}),
      amountCents: line.amountCents,
      ...(line.description ? { description: line.description } : {}),
    })),
  };
}

/** A bill or invoice that names a file handed in by a connected app keeps that file attached to it. */
async function handedInFileLink(ctx: CommandContext, transaction: Transaction, prepared: PreparedDocumentCommand): Promise<{ ref: DocumentReference; patch: Record<string, unknown> } | undefined> {
  if (prepared.action !== 'create' || (prepared.collection !== 'bills' && prepared.collection !== 'invoices')) return undefined;
  const metadata = prepared.document.metadata && typeof prepared.document.metadata === 'object' && !Array.isArray(prepared.document.metadata)
    ? prepared.document.metadata as Record<string, unknown> : {};
  const fileNumber = typeof metadata.evidenceFileNumber === 'string' ? metadata.evidenceFileNumber.trim() : '';
  if (!fileNumber || fileNumber.length > 200 || /[\s/]/.test(fileNumber)) return undefined;
  const ref = ctx.db.collection('documents').doc(fileNumber);
  const snap = await transaction.get(ref);
  const doc = snap.data() as Record<string, unknown> | undefined;
  if (!snap.exists || !doc || doc.workspaceId !== ctx.workspaceId) return undefined;
  const docMeta = doc.metadata && typeof doc.metadata === 'object' ? doc.metadata as Record<string, unknown> : {};
  if (doc.source !== 'partner-upload' && docMeta.partnerUploadMatched !== true) return undefined;
  const linkedCollection = typeof doc.linkedCollection === 'string' ? doc.linkedCollection : '';
  const linkedId = typeof doc.linkedId === 'string' ? doc.linkedId : '';
  if ((linkedCollection || linkedId) && !(linkedCollection === prepared.collection && linkedId === prepared.documentId)) return undefined;
  if (linkedCollection === prepared.collection && linkedId === prepared.documentId) return undefined;
  const label = `${prepared.collection === 'bills' ? 'Bill' : 'Invoice'} ${String(prepared.document.number || prepared.documentId)}`.slice(0, 120);
  return {
    ref,
    patch: {
      linkedCollection: prepared.collection,
      linkedId: prepared.documentId,
      linkedLabel: label,
      updatedAt: new Date().toISOString(),
    },
  };
}

async function commitPrepared(ctx: CommandContext, transaction: Transaction): Promise<DocumentCommandResult> {
  const prepared = ctx.prepared as PreparedDocumentCommand;
  const off = differenceOf(prepared);
  // Read before the document commit queues any writes, as Firestore transactions require.
  const link = await handedInFileLink(ctx, transaction, prepared);
  const result = await commitPreparedDocumentPost(ctx.db, ctx.user, prepared.plan, { transaction, afterCommit: ctx.afterCommit });
  if (link) transaction.update(link.ref, link.patch);
  return {
    collection: prepared.collection,
    action: prepared.action,
    documentId: prepared.documentId,
    documentNumber: String(prepared.document.number || prepared.documentId),
    body: result.body,
    transactions: result.transactions,
    // a repeated number is a warning about the document, not about money: the reviewer's preview renders the amount
    // lines only when a currency comes with them, so the currency goes out for that warning too (codex review)
    ...(off || prepared.prices?.length || prepared.numberRepeated ? { documentCurrency: documentCurrency(prepared.document, ctx.workspace) } : {}),
    ...(off ? { totalDifference: off } : {}),
    ...(prepared.prices?.length ? { priceDifferences: prepared.prices } : {}),
    ...(result.cogsPendingReason ? { cogsPendingReason: result.cogsPendingReason } : {}),
    ...(result.approvalNotice ? { approvalNotice: result.approvalNotice } : {}),
    ...(prepared.numberRepeated ? { numberRepeated: prepared.numberRepeated } : {}),
  };
}

function auditFor(result: DocumentCommandResult) {
  const verb = result.action.toUpperCase();
  return {
    action: `${AUDIT_NAME[result.collection]}_${verb === 'CREATE' ? 'CREATED' : verb === 'UPDATE' ? 'UPDATED' : 'DELETED'}`,
    entityType: result.collection,
    entityId: result.documentId,
    description: `${verb[0]}${verb.slice(1).toLowerCase()} ${NAME[result.collection]} ${result.documentNumber}`,
    details: {
      ...(typeof result.body.count === 'number' ? { postingCount: result.body.count } : {}),
      transactionIds: result.transactions.map(transaction => transaction.id),
      ...(result.cogsPendingReason ? { cogsPendingReason: result.cogsPendingReason } : {}),
    },
  };
}

function commandDescription(collection: PostedDocumentType, action: DocumentAction) {
  const name = NAME[collection];
  const sentence = action === 'create'
    ? `Create ${/^[aeiou]/.test(name) ? 'an' : 'a'} ${name} and let the server build its ledger entries from the saved document; do not use this command to record a payment or edit an existing ${name}.`
    : action === 'update'
      ? `Update an existing ${name} and let the server rebuild or preserve its ledger entries; do not use this command to apply or refund a credit.`
      : `Delete a ${name} and let the server reverse its live ledger entries; do not use this command to void or write off a document.`;
  const field = collection === 'invoices' ? 'invoice'
    : collection === 'bills' ? 'bill'
      : collection === 'creditNotes' ? 'creditNote' : 'vendorCredit';
  const example = action === 'create'
    ? { [field]: collection === 'invoices'
      ? { customerId: 'customer_123', customerName: 'Acme', number: 'INV-1001', date: '2026-11-15', dueDate: '2026-12-15', status: 'sent', amountCents: 11000, taxAmountCents: 1000, currency: 'USD', items: [{ description: 'Consulting', quantity: 1, rateCents: 10000, amountCents: 10000 }] }
      : collection === 'bills'
        ? { vendorId: 'vendor_123', vendorName: 'Paper Co', number: 'BILL-1001', date: '2026-11-15', dueDate: '2026-12-15', status: 'pending', amountCents: 11800, taxAmountCents: 1800, currency: 'USD', splits: [{ description: 'Paper', amountCents: 10000, accountId: 'account_supplies', dimensions: { location: 'NORTH' } }] }
        : collection === 'creditNotes'
          ? { customerId: 'customer_123', customerName: 'Acme', number: 'CN-1001', invoiceId: 'invoice_123', date: '2026-11-15', status: 'open', amountCents: 11000, remainingCents: 11000, currency: 'USD' }
          : { vendorId: 'vendor_123', vendorName: 'Paper Co', number: 'VC-1001', billId: 'bill_123', date: '2026-11-15', status: 'open', amountCents: 11800, remainingCents: 11800, currency: 'USD' } }
    : { id: 'document_123', ...(action === 'update' ? { data: { status: 'draft' } } : {}) };
  // What anyone does next, named as commands so the client can look each one up and check the role.
  // Only where the sequence is real: an invoice is sent and paid, a bill is paid, a credit note is
  // applied. Nothing is offered for a delete, because there is no next step after one.
  // An issued document is paid, a draft is sent and then paid, so the step is the same one whether the
  // document was just created or has been updated since: a record page reads it from here rather than
  // deciding for itself that "not a draft" means "offer a payment".
  const next = (action === 'create' || action === 'update') && collection === 'invoices'
    ? [{ command: 'payment.receive', label: 'Record a payment' }]
    : (action === 'create' || action === 'update') && collection === 'bills'
      ? [{ command: 'payment.receive', label: 'Pay this bill' }]
      : undefined;
  return {
    sentence,
    example,
    ...(next ? { next } : {}),
    refusals: [
      { code: 'INVALID_INPUT', when: 'The document is missing required fields or contains an invalid amount, date, or line.', next: 'Correct the document details and retry with a new operation key.' },
      { code: 'PERIOD_LOCKED', when: 'The document date or a posting it would reverse is closed for this person.', next: 'Choose an open date or ask an authorized owner to reopen the period.' },
      { code: 'CONFLICT', when: 'Another save changed or posted this document before the command committed.', next: 'Reload the document and review the current ledger before retrying.' },
      writerRoleRequired,
    ],
  };
}

function createCommand<Schema extends z.ZodTypeAny>(config: {
  name: `${string}.${string}`;
  collection: PostedDocumentType;
  field: string;
  input: Schema;
}): CommandDefinition<Schema, DocumentCommandResult, PreparedDocumentCommand> {
  const { collection, field, input } = config;
  const prepare = async (ctx: PrepareContext, raw: z.output<Schema>) => {
    const inputRecord = raw as Record<string, unknown>;
    const document = recordAt(inputRecord, field);
    // a caller that makes the customer in the same transaction (crm.dealinvoice) says so: the row is not readable
    // through ctx.db yet, and its invoice's party is guaranteed by that caller's own planning
    const prepared = await prepareCreate(
      ctx,
      collection,
      document,
      typeof inputRecord.postingDay === 'string' ? inputRecord.postingDay : undefined,
      inputRecord.creditLimitOverride as { reason: string } | undefined,
      (ctx as PrepareContext & { partyKnown?: boolean }).partyKnown === true ? { partyKnown: true } : undefined,
    );
    if (collection === 'creditNotes') await checkCreditNoteSource(ctx, prepared.document);
    return collection === 'invoices' ? { ...prepared, prices: await pricesOf(ctx, prepared.document) } : prepared;
  };
  return {
    name: config.name,
    apiKeyScope: 'write:transactions',
    input,
    roles: ROLES,
    dated: `${field}.date`,
    resolveDate(ctx, raw) {
      const inputRecord = raw as Record<string, unknown>;
      return postingDate(recordAt(inputRecord, field), typeof inputRecord.postingDay === 'string' ? inputRecord.postingDay : undefined, ctx.workspace);
    },
    async authorizeInput(ctx, raw) {
      const document = recordAt(raw as Record<string, unknown>, field);
      if (typeof document.id === 'string' && document.id) await authorizeDocumentTarget(ctx, collection, document.id);
    },
    prepare,
    handler(ctx, tx) { return commitPrepared(ctx, tx); },
    async preview(ctx, raw) {
      return previewPrepared(ctx, await prepare(ctx, raw));
    },
    audit: (_input, result) => auditFor(result),
    inverse: () => null,
    risk: 'normal',
    describe: commandDescription(collection, 'create'),
  };
}

function updateCommand<Schema extends z.ZodTypeAny>(config: {
  name: `${string}.${string}`;
  collection: PostedDocumentType;
  input: Schema;
}): CommandDefinition<Schema, DocumentCommandResult, PreparedDocumentCommand> {
  const { collection, input } = config;
  const prepare = async (ctx: PrepareContext, raw: z.output<Schema>) => {
    const inputRecord = raw as Record<string, unknown>;
    const data = (inputRecord.data || {}) as Record<string, unknown>;
    const id = String(inputRecord.id);
    const prepared = await preparePost(
      ctx,
      collection,
      id,
      'update',
      data,
      typeof inputRecord.postingDay === 'string' ? inputRecord.postingDay : undefined,
      inputRecord.creditLimitOverride as { reason: string } | undefined,
      inputRecord.opened as Record<string, unknown> | undefined,
    );
    if (collection === 'creditNotes' && !(data.status === 'void' || data.status === 'draft')) await checkCreditNoteSource(ctx, prepared.document);
    if (collection === 'bills') {
      if ('vendorId' in data) await refuseBadBill(ctx, { ...(prepared.document as Record<string, unknown>), ...data });
      return prepared;
    }
    if (collection !== 'invoices') return prepared;
    // TB-14: an update is judged on what it changes. A save that does not touch a date, a currency, the customer, the
    // lines or the number leaves those as the book keeps them (an old imported invoice is not refused for being old).
    const touched = new Set(Object.keys(data).filter(key => ['date', 'dueDate', 'currency', 'customerId', 'lines', 'items', 'revenueAccountId'].includes(key)));
    if (touched.size) {
      const merged = { ...(prepared.document as Record<string, unknown>), ...data };
      await refuseBadInvoice(ctx, merged, touched);
    }
    const numberRepeated = 'number' in data ? await repeatedInvoiceNumber(ctx, { ...(prepared.document as Record<string, unknown>), ...data }, id) : undefined;
    return numberRepeated ? { ...prepared, numberRepeated } : prepared;
  };
  return {
    name: config.name,
    apiKeyScope: 'write:transactions',
    input,
    roles: ROLES,
    async authorizeInput(ctx, raw) {
      await authorizeDocumentTarget(ctx, collection, String((raw as Record<string, unknown>).id));
    },
    prepare,
    handler(ctx, tx) { return commitPrepared(ctx, tx); },
    async preview(ctx, raw) {
      return previewPrepared(ctx, await prepare(ctx, raw));
    },
    audit: (_input, result) => auditFor(result),
    inverse: () => null,
    risk: 'normal',
    describe: commandDescription(collection, 'update'),
  };
}

function deleteCommand<Schema extends z.ZodTypeAny>(config: {
  name: `${string}.${string}`;
  collection: PostedDocumentType;
  input: Schema;
}): CommandDefinition<Schema, DocumentCommandResult, PreparedDocumentCommand> {
  const { collection, input } = config;
  const prepare = (ctx: PrepareContext, raw: z.output<Schema>) => {
    const inputRecord = raw as Record<string, unknown>;
    return preparePost(ctx, collection, String(inputRecord.id), 'delete', {}, typeof inputRecord.postingDay === 'string' ? inputRecord.postingDay : undefined);
  };
  return {
    name: config.name,
    apiKeyScope: 'write:transactions',
    input,
    roles: ROLES,
    async authorizeInput(ctx, raw) {
      await authorizeDocumentTarget(ctx, collection, String((raw as Record<string, unknown>).id));
    },
    prepare,
    handler(ctx, tx) { return commitPrepared(ctx, tx); },
    async preview(ctx, raw) {
      return previewPrepared(ctx, await prepare(ctx, raw));
    },
    audit: (_input, result) => auditFor(result),
    inverse: () => null,
    risk: 'normal',
    describe: commandDescription(collection, 'delete'),
  };
}

export const invoiceCreateCommand = createCommand({ name: 'invoice.create', collection: 'invoices', field: 'invoice', input: invoiceCreateInput });
const ordinaryBillCreate = createCommand({ name: 'bill.create', collection: 'bills', field: 'bill', input: billCreateInput });
/** Receipt, draft and evidence link commit together; an acknowledgement loss cannot duplicate one attachment. */
export const billCreateCommand: typeof ordinaryBillCreate = {
  ...ordinaryBillCreate,
  async prepare(ctx, input) {
    if (!input.emailReceipt) return ordinaryBillCreate.prepare!(ctx, input);
    if (input.bill.status !== 'draft') throw new CommandRefusal('Email receipts must be staged as draft bills.', 400, 'INVALID_INPUT');
    const receipt = input.emailReceipt;
    try {
      assertStorableUpload({ name: receipt.name, fileUrl: receipt.fileUrl, mimeType: receipt.mimeType });
    } catch (error) {
      if (error instanceof StoredFileRefused) throw new CommandRefusal(error.message, 400, 'INVALID_INPUT');
      throw error;
    }
    // The server, not the browser, assigns durable identities from the attachment and source message.
    const digest = createHash('sha256').update(JSON.stringify([ctx.workspaceId, receipt.messageId || '', receipt.fileUrl])).digest('hex');
    const id = `email-${digest}`;
    return prepareCreate(ctx, 'bills', { ...input.bill, id,
      metadata: { ...(input.bill.metadata || {}), receiptDocId: `${id}-receipt` },
    }, input.postingDay);
  },
  async handler(ctx, tx, input) {
    const receiptCheck = input.emailReceipt
      ? assertStorableUpload({ name: input.emailReceipt.name, fileUrl: input.emailReceipt.fileUrl, mimeType: input.emailReceipt.mimeType })
      : null;
    const keptReceipt = input.emailReceipt && receiptCheck?.cleanedFileUrl && receiptCheck.cleanedSizeBytes !== undefined
      ? { ...input.emailReceipt, fileUrl: receiptCheck.cleanedFileUrl, sizeBytes: receiptCheck.cleanedSizeBytes }
      : input.emailReceipt;
    const receiptBytes = keptReceipt ? storedFileBytes(keptReceipt as unknown as Record<string, unknown>) : 0;
    let storageCache: StorageBytesUpdate[] = [];
    if (input.emailReceipt) {
      const wsData = (await tx.get(ctx.db.collection('workspaces').doc(ctx.workspaceId))).data() as Record<string, unknown> | undefined;
      storageCache = await assertStorageCapacity(tx, ctx.db, ctx.workspaceId, wsData || {}, receiptBytes, 0);
    }
    const result = await commitPrepared(ctx, tx);
    if (keptReceipt) {
      const { ocrText, messageId, ...receipt } = keptReceipt;
      const id = `${result.documentId}-receipt`;
      const now = new Date().toISOString();
      tx.create(ctx.db.collection('documents').doc(id), {
        ...receipt, ...storedFileMarks(receiptCheck),
        storageBytes: receiptBytes, id, uid: ctx.actor, workspaceId: ctx.workspaceId,
        source: 'email-inbox', tags: ['Receipt', 'Email Inbox'],
        linkedCollection: 'bills', linkedId: result.documentId,
        metadata: { ...(ocrText ? { ocrText } : {}), ...(messageId ? { emailMessageId: messageId } : {}) },
        createdAt: now, updatedAt: now,
      });
      writeStorageBytesCache(tx, ctx.db, storageCache);
    }
    return result;
  },
};
export const creditNoteCreateCommand = createCommand({ name: 'creditnote.create', collection: 'creditNotes', field: 'creditNote', input: creditNoteCreateInput });
export const vendorCreditCreateCommand = createCommand({ name: 'vendorcredit.create', collection: 'vendorCredits', field: 'vendorCredit', input: vendorCreditCreateInput });

export const invoiceUpdateCommand = updateCommand({ name: 'invoice.update', collection: 'invoices', input: invoiceUpdateInput });
export const billUpdateCommand = updateCommand({ name: 'bill.update', collection: 'bills', input: billUpdateInput });
export const creditNoteUpdateCommand = updateCommand({ name: 'creditnote.update', collection: 'creditNotes', input: creditNoteUpdateInput });
export const vendorCreditUpdateCommand = updateCommand({ name: 'vendorcredit.update', collection: 'vendorCredits', input: vendorCreditUpdateInput });

export const invoiceDeleteCommand = deleteCommand({ name: 'invoice.delete', collection: 'invoices', input: invoiceDeleteInput });
export const billDeleteCommand = deleteCommand({ name: 'bill.delete', collection: 'bills', input: billDeleteInput });
export const creditNoteDeleteCommand = deleteCommand({ name: 'creditnote.delete', collection: 'creditNotes', input: creditNoteDeleteInput });
export const vendorCreditDeleteCommand = deleteCommand({ name: 'vendorcredit.delete', collection: 'vendorCredits', input: vendorCreditDeleteInput });
