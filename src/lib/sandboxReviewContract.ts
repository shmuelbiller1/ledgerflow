import type { PreviewOutcome, PreviewPosting } from '../areas/accounting/domain/postingPreview';
import { appShared } from '../locales/areas/app-shared';
/**
 * The safe shared contract between the sandbox review service and the review screen.
 * The server computes every count, eligibility answer and amount; the screen only displays them.
 * Nothing in this file touches the database, the live books or the command registry.
 */

export type StepState = 'pending' | 'accepted' | 'rejected' | 'needs-recheck' | 'failed' | 'undone';

export interface StepPreviewAccount {
  accountId: string;
  accountName?: string;
  amountCents: number;
  description?: string;
}

export interface StepPreview {
  title: string;
  lines: string[];
  accounts?: StepPreviewAccount[];
  posting?: PreviewPosting;
  outcomes?: PreviewOutcome[];
  effects?: unknown[];
  entityId?: string;
  ledgerHash?: string;
  postingBasis?: string;
  effectiveDate?: string;
  provisionalNumber?: string;
  allocatedIds?: Record<string, string>;
  /** The input the assistant first proposed, kept after a person edits the step. */
  originalInput?: unknown;
  /** The connected app that sent this step; missing when it came from Flo or the person. */
  submittedApp?: string;
  submittedAppId?: string;
  /** The call of that app the step came with; steps of one call belong together. */
  submittedDraft?: string;
  /** The month this change belongs to is closed: kept as a question for the owner, never recorded until it is opened. */
  closedMonth?: true;
}

export interface ReviewStep {
  id: string;
  position: number;
  command: string;
  input: unknown;
  preview: StepPreview;
  state: StepState;
  failureReason: string | null;
  inverse: { command: string; input: unknown } | null;
  recordIds?: Array<{ collectionId: string; id: string }>;
}

export type StepCategory = 'ready' | 'needsInput' | 'duplicates' | 'separateConfirmation' | 'completed' | 'needsRecheck' | 'failed';

export type SkipReason =
  | 'dimension-required' | 'duplicate' | 'high-risk' | 'read-first' | 'needs-recheck' | 'failed'
  | 'dependency' | 'not-selected' | 'accepted' | 'rejected' | 'undone';

export interface SkippedStep {
  stepId: string;
  reason: SkipReason;
  message: string;
}

export type MoneyField = 'acceptedCents' | 'payableCents' | 'paidCents' | 'cashCents';

export interface MoneySummary {
  currency: string;
  acceptedCents: number;
  payableCents: number;
  paidCents: number;
  cashCents: number;
  /** Fields the server calculated from steps with a known posting rule. */
  calculatedFields: MoneyField[];
  /** Fields that include at least one step whose posting the server cannot establish (shown as unavailable). */
  unestablishedFields: MoneyField[];
  /** Steps in this currency whose posting lines the summary cannot classify. */
  unestablishedStepIds: string[];
}

export interface ReviewSelectionPlan {
  stepIds: string[];
  /** Earlier steps the server will include because the selection depends on them. */
  prerequisiteIds: string[];
  recordCount: number;
  stepCount: number;
  skipped: SkippedStep[];
  amounts: MoneySummary[];
}

export interface ReviewPlan {
  revision: string;
  readyStepIds: string[];
  readyRecordCount: number;
  readyStepCount: number;
  categories: {
    ready: string[];
    needsInput: string[];
    duplicates: string[];
    separateConfirmation: string[];
    completed: string[];
    needsRecheck: string[];
    failed: string[];
  };
  skipped: SkippedStep[];
  amounts: MoneySummary[];
  selected?: ReviewSelectionPlan;
}

export interface ReviewReceipt {
  sandboxId: string;
  revision: string;
  decidedBy: string;
  decidedAt: string;
  accepted: string[];
  skipped: SkippedStep[];
  acceptedRecords: number;
  acceptedSteps: number;
  amounts: MoneySummary[];
  outcomes: string[];
  /** Authoritative at commit time: whether any accepted step queued an external effect or callback. */
  delivery: 'none' | 'pending' | 'unknown';
  /** True when the books were not changed because nothing was eligible. */
  empty: boolean;
}

export interface ReviewContext {
  workspaceName: string | null;
  currency: string;
  submittedBy: string | null;
  source: 'assistant' | 'person';
  freshAt: string;
}

export interface SandboxReview {
  id: string;
  revision: string;
  steps: ReviewStep[];
  accepted: string[];
  skipped: string[];
  outcome: 'review' | 'review-changed' | 'accepted' | 'closed';
  plan?: ReviewPlan;
  receipt?: ReviewReceipt;
  context?: ReviewContext;
  /** The same correction made twice: the person may make it a rule with one press. */
  ruleOffers?: RuleOffer[];
}

export interface RuleOffer {
  command: string;
  subject: string;
  field: string;
  value: string;
  times: number;
  subjectName: string;
  valueName: string;
}

export interface ReviewBulkPatch {
  projectId?: string;
  accountId?: string;
  /** Any other label the workspace defines: dimension id to value id. */
  dimensions?: Record<string, string>;
}

/** Fields a person may change on a proposed bill; everything else stays as the assistant sent it. */
export interface BillSplitFields {
  accountId: string;
  amountCents: number;
  description: string;
}

export interface BillProposalFields {
  vendorName: string;
  number: string;
  date: string;
  dueDate: string;
  amountCents: number;
  currency: string;
  projectId: string;
  accountId: string;
  /** Labels every line shares, by dimension id. A label whose value differs between lines is left out. */
  dimensions: Record<string, string>;
  splits: BillSplitFields[];
}

export interface InvoiceItemFields {
  description: string;
  quantity: number;
  rateCents: number;
  amountCents: number;
}

/** Fields a person may change on a proposed invoice. */
export interface InvoiceProposalFields {
  customerName: string;
  number: string;
  date: string;
  dueDate: string;
  amountCents: number;
  currency: string;
  items: InvoiceItemFields[];
}

/** Fields a person may change on a proposed journal entry. */
export interface JournalProposalFields {
  date: string;
  description: string;
  lines: Array<{ accountId: string; amountCents: number; description: string }>;
}

/** One bank line matched to one entry: the person may choose another entry, never another bank line. */
export interface MatchProposalFields {
  bankLineId: string;
  transactionId: string;
}

/** A payment and the documents it settles. An application of money already received has no amount or date to change. */
export interface PaymentProposalFields {
  amountCents: number | null;
  date: string | null;
  allocations: Array<{ documentId: string; documentType: string; amountCents: number }>;
}

export type EditableKind = 'bill' | 'invoice' | 'journal' | 'match' | 'payment';

/** The editor for a step, or null when it has none. A match or payment needs its input: not every shape has one. */
export function editableKind(command: string, input?: unknown): EditableKind | null {
  if (command === 'bill.create') return 'bill';
  if (command === 'invoice.create') return 'invoice';
  if (command === 'journal.create') return 'journal';
  if (command === 'reconciliations.reconcile' && matchFieldsOf(input)) return 'match';
  if (PAYMENT_COMMANDS.has(command) && paymentFieldsOf(input)) return 'payment';
  return null;
}

type Json = Record<string, unknown>;

function asObject(value: unknown): Json | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

function cents(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0;
}

function quantity(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Text identity keys that belong to the evidence, never to a person's edit. */
export const PROTECTED_METADATA_PREFIXES = ['source', 'evidence', 'receipt', 'import', 'origin', 'external'];

export function isProtectedMetadataKey(key: string): boolean {
  const lower = key.toLowerCase();
  return PROTECTED_METADATA_PREFIXES.some(prefix => lower.startsWith(prefix));
}

/** The labels that all lines of a bill share. The books keep labels on lines only, never on the bill itself. */
function sharedDimensions(splits: Json[]): Record<string, string> {
  const rows = splits.map(row => asObject(row.dimensions) ?? {});
  return Object.fromEntries(Object.entries(rows[0] ?? {}).flatMap(([axis, value]) =>
    text(value) && rows.every(row => row[axis] === value) ? [[axis, text(value)]] : []));
}

/** `value` for one label; an empty value takes the label away. */
function withDimension(row: Json, axis: string, value: string): Json {
  const { [axis]: _old, ...rest } = asObject(row.dimensions) ?? {};
  const { dimensions: _dimensions, ...others } = row;
  const next = value ? { ...rest, [axis]: value } : rest;
  return Object.keys(next).length > 0 ? { ...others, dimensions: next } : others;
}

export function billFieldsOf(input: unknown): BillProposalFields | null {
  const bill = asObject(asObject(input)?.bill);
  if (!bill) return null;
  const splits = Array.isArray(bill.splits) ? bill.splits.map(asObject).filter((row): row is Json => row !== null) : [];
  return {
    vendorName: text(bill.vendorName),
    number: text(bill.number),
    date: text(bill.date ?? bill.issueDate),
    dueDate: text(bill.dueDate),
    amountCents: cents(bill.amountCents),
    currency: text(bill.currency),
    projectId: text(bill.projectId),
    accountId: text(splits[0]?.accountId),
    dimensions: sharedDimensions(splits),
    splits: splits.map(row => ({ accountId: text(row.accountId), amountCents: cents(row.amountCents), description: text(row.description) })),
  };
}

/** Merge edited fields into the full command input, keeping every untouched field, source identity and ID. */
export function withBillFields(input: unknown, fields: Partial<BillProposalFields>): unknown {
  const wrapper = asObject(input);
  const bill = asObject(wrapper?.bill);
  if (!wrapper || !bill) return input;
  const next: Json = { ...bill };
  if (fields.vendorName !== undefined) next.vendorName = fields.vendorName;
  if (fields.number !== undefined) next.number = fields.number;
  if (fields.date !== undefined) next.date = fields.date;
  if (fields.dueDate !== undefined) next.dueDate = fields.dueDate;
  if (fields.currency !== undefined && fields.currency.trim()) next.currency = fields.currency.trim();
  if (fields.projectId !== undefined) {
    if (fields.projectId.trim()) next.projectId = fields.projectId.trim();
    else delete next.projectId;
  }
  const rawSplits = Array.isArray(bill.splits) ? bill.splits.map(asObject).filter((row): row is Json => row !== null) : [];
  let splits = rawSplits.map(row => ({ ...row }));
  let splitsChanged = false;
  if (fields.splits !== undefined) {
    // Explicit line edits: keep each row's extra keys and untouched optional fields, and replace only edited fields.
    let changed = fields.splits.length !== rawSplits.length;
    splits = fields.splits.map((edit, index) => {
      const row = splits[index];
      if (!row) {
        changed = true;
        return {
          accountId: edit.accountId.trim(),
          amountCents: edit.amountCents,
          ...(edit.description ? { description: edit.description } : {}),
        };
      }
      const nextRow = { ...row };
      const accountId = edit.accountId.trim();
      if (accountId && accountId !== text(row.accountId)) { nextRow.accountId = accountId; changed = true; }
      if (edit.amountCents !== cents(row.amountCents)) { nextRow.amountCents = edit.amountCents; changed = true; }
      if (edit.description !== text(row.description)) { nextRow.description = edit.description; changed = true; }
      return nextRow;
    });
    splitsChanged = changed;
  } else {
    const newAccount = fields.accountId?.trim();
    if (newAccount && (splits.length === 0 || text(splits[0]?.accountId) !== newAccount)) {
      splits = splits.length > 0
        ? splits.map(row => ({ ...row, accountId: newAccount }))
        : [{ accountId: newAccount, amountCents: cents(bill.amountCents), description: text(bill.vendorName) || text(bill.number) }];
      splitsChanged = true;
    }
  }
  if (fields.amountCents !== undefined) {
    next.amountCents = fields.amountCents;
    if (fields.amountCents !== cents(bill.amountCents)) {
      const lineAmountsChanged = fields.splits !== undefined && rawSplits.some((row, index) => cents(row.amountCents) !== fields.splits![index]?.amountCents);
      if (splits.length > 1 && !lineAmountsChanged) {
        throw new Error(appShared.t('sandboxReviewContract.billHasSplitLinesChange'));
      }
      if (splits.length === 1 && !lineAmountsChanged) {
        splits = [{ ...splits[0], amountCents: fields.amountCents }];
        splitsChanged = true;
      }
    }
  }
  if (splitsChanged) next.splits = splits;
  const labelled = fields.dimensions === undefined ? next : withBillDimensions(next, splits, sharedDimensions(rawSplits), fields.dimensions);
  return { ...wrapper, bill: labelled };
}

/**
 * Labels go on every line, where the entry reads them; an unchanged label leaves the lines exactly as they were. A bill
 * without lines gets one for its whole net amount, without an account: it posts to the same default account as before.
 */
function withBillDimensions(bill: Json, splits: Json[], before: Record<string, string>, wanted: Record<string, string>): Json {
  const changes = Object.entries(wanted).map(([axis, raw]) => [axis, raw.trim()] as const).filter(([axis, value]) => value !== (before[axis] ?? ''));
  if (changes.length === 0) return bill;
  const lines = splits.length > 0 ? splits
    : [{ description: text(bill.vendorName) || text(bill.number), amountCents: cents(bill.amountCents) - cents(bill.taxAmountCents) }];
  return { ...bill, splits: lines.map(line => changes.reduce<Json>((row, [axis, value]) => withDimension(row, axis, value), line)) };
}

export function invoiceFieldsOf(input: unknown): InvoiceProposalFields | null {
  const invoice = asObject(asObject(input)?.invoice);
  if (!invoice) return null;
  const items = Array.isArray(invoice.items) ? invoice.items.map(asObject).filter((row): row is Json => row !== null) : [];
  return {
    customerName: text(invoice.customerName),
    number: text(invoice.number),
    date: text(invoice.date),
    dueDate: text(invoice.dueDate),
    amountCents: cents(invoice.amountCents),
    currency: text(invoice.currency),
    items: items.map(row => ({
      description: text(row.description),
      quantity: quantity(row.quantity),
      rateCents: cents(row.rateCents),
      amountCents: cents(row.amountCents),
    })),
  };
}

/** Keep the quantity and derive the whole-cent rate for an edited item amount. Never changes the quantity. */
export function withInvoiceItemAmount<T extends { quantity?: unknown; rateCents?: unknown; amountCents?: unknown }>(item: T, amountCents: number): T {
  const current = typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 1;
  return { ...item, amountCents, quantity: current, rateCents: Math.round(amountCents / current) };
}

/** Refuse an amount that quantity times a whole-cent rate cannot represent. */
function requireWholeCentRate<T extends { quantity?: unknown; rateCents?: unknown; amountCents?: unknown }>(item: T): T {
  const qty = quantity(item.quantity);
  const rate = cents(item.rateCents);
  const amount = cents(item.amountCents);
  if (qty <= 0 || Math.round(qty * rate) !== amount) {
    throw new Error(appShared.t('sandboxReviewContract.itemAmountCannotBeSplit'));
  }
  return item;
}

export function withInvoiceFields(input: unknown, fields: Partial<InvoiceProposalFields>): unknown {
  const wrapper = asObject(input);
  const invoice = asObject(wrapper?.invoice);
  if (!wrapper || !invoice) return input;
  const next: Json = { ...invoice };
  if (fields.customerName !== undefined) next.customerName = fields.customerName;
  if (fields.number !== undefined) next.number = fields.number;
  if (fields.date !== undefined) next.date = fields.date;
  if (fields.dueDate !== undefined) next.dueDate = fields.dueDate;
  const rawItems = Array.isArray(invoice.items) ? invoice.items.map(asObject).filter((row): row is Json => row !== null) : [];
  let items = rawItems.map(row => ({ ...row }));
  let itemsChanged = false;
  if (fields.items !== undefined) {
    // Explicit line edits: keep each item's extra keys (itemId, tax code) and replace only edited fields.
    items = fields.items.map((edit, index) => {
      const row = items[index];
      if (!row) return { description: edit.description, quantity: edit.quantity, rateCents: edit.rateCents, amountCents: edit.amountCents };
      const nextRow = { ...row, description: edit.description, quantity: edit.quantity, amountCents: edit.amountCents, rateCents: edit.rateCents };
      if (edit.amountCents !== cents(row.amountCents)) return requireWholeCentRate(withInvoiceItemAmount(nextRow, edit.amountCents));
      return nextRow;
    });
    itemsChanged = true;
  }
  if (fields.amountCents !== undefined) {
    next.amountCents = fields.amountCents;
    if (fields.amountCents !== cents(invoice.amountCents)) {
      if (rawItems.length > 0 && fields.items === undefined) {
        throw new Error(appShared.t('sandboxReviewContract.invoiceHasLineItemsChange'));
      }
      const lineAmountsChanged = fields.items !== undefined && rawItems.some((row, index) => cents(row.amountCents) !== fields.items![index]?.amountCents);
      if (items.length > 1 && !lineAmountsChanged) {
        throw new Error(appShared.t('sandboxReviewContract.invoiceHasLineItemsChange'));
      }
      if (items.length === 1 && !lineAmountsChanged) {
        items = [requireWholeCentRate(withInvoiceItemAmount(items[0]!, fields.amountCents))];
        itemsChanged = true;
      }
    }
  }
  if (itemsChanged) next.items = items;
  if (fields.currency !== undefined && fields.currency.trim()) next.currency = fields.currency.trim();
  return { ...wrapper, invoice: next };
}

export function journalFieldsOf(input: unknown): JournalProposalFields | null {
  const transaction = asObject(asObject(input)?.transaction);
  if (!transaction) return null;
  const lines = Array.isArray(transaction.lines) ? transaction.lines.map(asObject).filter((row): row is Json => row !== null) : [];
  return {
    date: text(transaction.date),
    description: text(transaction.description),
    lines: lines.map(line => ({
      accountId: text(line.accountId),
      amountCents: cents(line.amountCents),
      description: text(line.description),
    })),
  };
}

export function withJournalFields(input: unknown, fields: Partial<JournalProposalFields>): unknown {
  const wrapper = asObject(input);
  const transaction = asObject(wrapper?.transaction);
  if (!wrapper || !transaction) return input;
  const next: Json = { ...transaction };
  if (fields.date !== undefined) next.date = fields.date;
  if (fields.description !== undefined) next.description = fields.description;
  if (fields.lines !== undefined) {
    const lines = Array.isArray(transaction.lines) ? transaction.lines.map(asObject) : [];
    next.lines = lines.map((line, index) => {
      const edit = fields.lines![index];
      if (!line || !edit) return line;
      return { ...line, accountId: edit.accountId || line.accountId, amountCents: edit.amountCents, description: edit.description };
    });
  }
  return { ...wrapper, transaction: next };
}

const onlyKeys = (row: Json, allowed: readonly string[]) => Object.keys(row).every(key => allowed.includes(key));

/** A plain match (one bank line, one existing entry, at most the mark that it cleared). Any other batch has no editor. */
export function matchFieldsOf(input: unknown): MatchProposalFields | null {
  const operations = asObject(input)?.operations;
  if (!Array.isArray(operations) || operations.length > 2) return null;
  const rows = operations.map(asObject);
  const line = rows.find(row => row?.type === 'updateBankLine');
  const data = asObject(line?.data);
  const transactionId = text(data?.matchedTransactionId);
  if (!line || !data || data.status !== 'matched' || !transactionId || !onlyKeys(data, ['status', 'matchedTransactionId'])) return null;
  const others = rows.filter(row => row !== line);
  const plain = others.every(row => row?.type === 'updateTransaction' && row.id === transactionId
    && onlyKeys(asObject(row.data) ?? {}, ['isCleared', 'clearedDate']));
  return plain ? { bankLineId: text(line.id), transactionId } : null;
}

export function withMatchFields(input: unknown, fields: MatchProposalFields): unknown {
  const before = matchFieldsOf(input);
  const wrapper = asObject(input);
  if (!before || !wrapper) return input;
  return { ...wrapper, operations: (wrapper.operations as Json[]).map(row => row.type === 'updateBankLine'
    ? { ...row, data: { ...asObject(row.data), matchedTransactionId: fields.transactionId } }
    : { ...row, id: fields.transactionId }) };
}

const PAYMENT_COMMANDS: ReadonlySet<string> = new Set(['payment.receive', 'payment.apply']);

export function paymentFieldsOf(input: unknown): PaymentProposalFields | null {
  const payment = asObject(input);
  if (!payment) return null;
  const allocations = Array.isArray(payment.allocations) ? payment.allocations.map(asObject).filter((row): row is Json => row !== null) : [];
  const received = typeof payment.amountCents === 'number';
  if (!received && allocations.length === 0) return null;
  return {
    amountCents: received ? cents(payment.amountCents) : null,
    date: received ? text(payment.paymentDate) : null,
    allocations: allocations.map(row => ({ documentId: text(row.documentId), documentType: text(row.documentType), amountCents: cents(row.amountCents) })),
  };
}

/** Amounts and the date only: which documents are paid, and by whom, stays as proposed. A document set to zero is left out. */
export function withPaymentFields(input: unknown, fields: PaymentProposalFields): unknown {
  const payment = asObject(input);
  if (!payment) return input;
  const rows = Array.isArray(payment.allocations) ? payment.allocations.map(asObject).filter((row): row is Json => row !== null) : [];
  return {
    ...payment,
    ...(fields.amountCents === null ? {} : { amountCents: fields.amountCents }),
    ...(fields.date ? { paymentDate: fields.date } : {}),
    ...(payment.allocations === undefined ? {} : {
      allocations: rows.map((row, index) => ({ ...row, amountCents: fields.allocations[index]?.amountCents ?? cents(row.amountCents) })).filter(row => row.amountCents !== 0),
    }),
  };
}

/**
 * True when an edit takes a payment off its last document. A payment is in the currency of the documents it pays; without
 * one it would be recorded in the books' currency at rate 1, so 900 yen would become 9 dollars.
 */
export function losesPaymentCurrency(command: string, before: unknown, after: unknown): boolean {
  const paid = (input: unknown) => paymentFieldsOf(input)?.allocations.some(row => row.amountCents !== 0) ?? false;
  return PAYMENT_COMMANDS.has(command) && paid(before) && !paid(after);
}

/** Protected source identity values in a document's metadata, for the server's edit guard. */
export function protectedMetadata(metadata: unknown): Record<string, unknown> {
  const object = asObject(metadata) ?? {};
  return Object.fromEntries(Object.entries(object).filter(([key]) => isProtectedMetadataKey(key)));
}
