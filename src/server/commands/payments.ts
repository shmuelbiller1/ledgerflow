import { documentCurrency, booksCurrency } from '../../lib/bookCurrency';
import { WRITERS } from './types';
import { nonempty, positiveInt, optionalNonempty, optionalText, optionalBool, positiveNumber, optionalId200, optionalText500, nonnegativeInteger, optionalText300, z } from '../../lib/validation';
import { writerRoleRequired, writingRoleRequired } from './sharedRefusals';

import type { Transaction } from '../db/firestore';
import { getDateInTimezoneISO } from '../../lib/calendarDate';
import { formatMoney } from '../../lib/moneyFormat';
import { isIsoDate } from '../../lib/warehouseRecordUtils';
import { findPaymentType } from '../../lib/paymentTypes';
import {
  applyUnappliedPayment, createPaymentInTransaction, paymentRefusalStatus, paymentRequestHash, type CreatePaymentPayload,
} from '../services/paymentService';
import { voidPayment } from '../services/paymentVoidService';
import { refreshPaymentContactBalances } from './contactBalances';
import { applyCredit, autoApplyCredits, refundCredit } from '../services/creditService';
import { createDeposit } from '../services/depositService';
import { writeServerAuditLog } from '../services/auditLogService';
import { paymentInputRefusal } from '../../areas/accounting/server/inputValueChecks';
import { CommandRefusal } from '../utils/commandExecutor';
import type { CommandContext, CommandDefinition } from './types';
import { hasPlatformAdminOverride } from '../../areas/platform/server/platformAdminDirectory';

const paymentAllocationSchema = z.object({
  documentId: nonempty,
  documentType: z.enum(['invoice', 'bill']),
  amountCents: positiveInt,
}).strict();

export const paymentReceiveInput = z.object({
  workspaceId: optionalNonempty,
  amountCents: positiveInt,
  // The shared input check owns the day's refusal so an impossible date keeps its stable INVALID_DATE code.
  paymentDate: z.string().optional(),
  cashAccountId: nonempty,
  paymentMethod: optionalText,
  paymentTypeId: nonempty.max(40).optional(),
  referenceNumber: optionalText,
  memo: optionalText,
  customerId: optionalText,
  vendorId: optionalText,
  entityName: optionalText,
  offsetAccountId: optionalText,
  allocations: z.array(paymentAllocationSchema).default([]),
  sendRemittance: optionalBool,
  paymentExchangeRate: positiveNumber.max(1e6).optional(),
  paymentRateSource: z.enum(['typed', 'last-used', 'live', 'books-on-date']).optional(),
  estimateId: optionalId200,
  withheldCents: nonnegativeInteger.optional(),
  withholdingRatePercent: z.number().min(0).max(100).optional(),
  withholdingCertificate: z.string().max(40).optional(),
}).strict();

type PaymentInput = z.output<typeof paymentReceiveInput>;
type PaymentResult = Awaited<ReturnType<typeof createPaymentInTransaction>>;
type PreparedPayment = {
  paymentInput: CreatePaymentPayload;
  missingPaymentType: boolean;
};

function requestFingerprint(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: PaymentInput): Record<string, unknown> {
  const { workspaceId: _bodyWorkspaceId, sendRemittance: _sendRemittance, paymentTypeId, ...rest } = input;
  return { ...rest, paymentTypeId, paymentDate: rest.paymentDate || ctx.effectiveDate || null, workspaceId: ctx.workspaceId, uid: ctx.actor };
}

async function preparePayment(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: PaymentInput): Promise<PreparedPayment> {
  if (input.workspaceId && input.workspaceId !== ctx.workspaceId) throw Object.assign(new Error('Input workspaceId must match the command workspace'), { status: 400 });
  const { workspaceId: _bodyWorkspaceId, sendRemittance: _sendRemittance, paymentTypeId, ...rest } = input;
  const paymentType = paymentTypeId ? findPaymentType(ctx.workspace.paymentTypes, paymentTypeId) : undefined;
  if (paymentTypeId && !paymentType && !ctx.operationId) {
    throw Object.assign(new Error('That payment type is no longer in Settings. Choose another and try again.'), { status: 400 });
  }
  const paymentDate = rest.paymentDate || ctx.effectiveDate || getDateInTimezoneISO(new Date(), typeof ctx.workspace.timezone === 'string' ? ctx.workspace.timezone : undefined);
  const valueRefusal = await paymentInputRefusal(ctx.db, ctx.workspaceId, { ...rest, paymentDate });
  if (valueRefusal) throw new CommandRefusal(valueRefusal.message, valueRefusal.status, valueRefusal.code, valueRefusal.details);
  const paymentInput: CreatePaymentPayload = {
    ...rest,
    paymentDate,
    workspaceId: ctx.workspaceId,
    uid: ctx.actor,
    ...(paymentType ? { paymentMethod: paymentType.method, paymentType: { id: paymentType.id, name: paymentType.name } } : {}),
  };
  return { paymentInput, missingPaymentType: Boolean(paymentTypeId && !paymentType) };
}

interface DryRunWrite {
  method: 'set' | 'create' | 'update' | 'delete';
  path: string;
  data?: unknown;
}

/**
 * A deliberately non-persistent transaction for payment previews. Reads go to Firestore, while all
 * writes are captured in memory. This lets the production payment builder validate and shape the
 * exact ledger lines without calling any Firestore write method.
 */
function readonlyTransaction(): { transaction: Transaction; writes: DryRunWrite[] } {
  const writes: DryRunWrite[] = [];
  const read = async (ref: unknown): Promise<unknown> => (ref as { get(): Promise<unknown> }).get();
  const pathOf = (ref: unknown): string => String((ref as { path?: unknown } | null)?.path || '');
  const transaction = {
    get: read,
    getAll: async (...refs: unknown[]) => Promise.all(refs.map(read)),
    set(ref: unknown, data: unknown) { writes.push({ method: 'set', path: pathOf(ref), data }); return this; },
    create(ref: unknown, data: unknown) { writes.push({ method: 'create', path: pathOf(ref), data }); return this; },
    update(ref: unknown, data: unknown) { writes.push({ method: 'update', path: pathOf(ref), data }); return this; },
    delete(ref: unknown) { writes.push({ method: 'delete', path: pathOf(ref) }); return this; },
  } as unknown as Transaction;
  return { transaction, writes };
}

async function previewPayment(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: PaymentInput) {
  const prepared = await preparePayment(ctx, input);
  if (prepared.missingPaymentType) throw Object.assign(new Error('That payment type is no longer in Settings. Choose another and try again.'), { status: 400 });
  const dryRun = readonlyTransaction();
  const result = await createPaymentInTransaction(ctx.db, dryRun.transaction, prepared.paymentInput, { platformAdmin: hasPlatformAdminOverride(ctx.user), writeAudit: false });
  const stagedPaths = new Set(dryRun.writes.map(write => write.path));
  if (!stagedPaths.has(`payments/${result.paymentId}`) || !stagedPaths.has(`transactions/${result.transactionId}`)) {
    throw new Error('Payment preview could not build a complete dry-run posting');
  }
  const lines = (result.ledgerTransaction.lines || []) as Array<Record<string, unknown>>;
  const ids = [...new Set(lines.map(line => String(line.accountId || '')).filter(Boolean))];
  const names = new Map<string, string>();
  await Promise.all(ids.map(async id => {
    const snap = await ctx.db.collection('chartAccounts').doc(id).get();
    const account = snap.data();
    if (account?.workspaceId === ctx.workspaceId && typeof account.name === 'string') names.set(id, account.name);
  }));
  const amountCents = Number(result.payment.amountCents);
  if (!Number.isSafeInteger(amountCents)) throw new Error('Payment preview returned an invalid amount');
  const amount = formatMoney(amountCents, documentCurrency(result.payment as { currency?: unknown }, ctx.workspace));
  return {
    title: `${input.vendorId ? 'Pay' : 'Receive'} ${amount}${input.entityName ? ` ${input.vendorId ? 'to' : 'from'} ${input.entityName}` : ''}`,
    lines: [String(prepared.paymentInput.paymentDate), String(input.paymentMethod || (input.vendorId ? 'Vendor payment' : 'Customer receipt')), amount],
    accounts: lines.map(line => ({
      accountId: String(line.accountId || ''),
      ...(names.get(String(line.accountId || '')) ? { accountName: names.get(String(line.accountId || '')) } : {}),
      amountCents: Number(line.amountCents || 0),
      ...(typeof line.description === 'string' ? { description: line.description } : {}),
    })),
  };
}

export const paymentReceiveCommand: CommandDefinition<typeof paymentReceiveInput, PaymentResult, PreparedPayment> = {
  name: 'payment.receive', apiKeyScope: 'write:transactions',
  input: paymentReceiveInput,
  roles: WRITERS,
  // the legacy route skipped its role check for a platform admin (audit F4/F5 pin that)
  allowPlatformAdmin: true,
  dated: 'paymentDate', checksOwnWorlds: true,
  resolveDate(ctx, input) {
    return input.paymentDate || getDateInTimezoneISO(new Date(), typeof ctx.workspace.timezone === 'string' ? ctx.workspace.timezone : undefined);
  },
  operationType: 'PAYMENT_CREATE',
  legacyKey: (workspaceId, operationId) => `${workspaceId}:PAYMENT_CREATE:${operationId}`,
  // ID-01 (audit PR #1002): a headerless retry of the same payment replays instead of posting twice
  implicitIdempotency: true,
  prepare: preparePayment,
  idempotencyHash(ctx, input) {
    const { workspaceId: _bodyWorkspaceId, sendRemittance: _sendRemittance, paymentTypeId, ...rest } = input;
    const fingerprint = paymentTypeId
      ? requestFingerprint(ctx, input)
      : { ...rest, paymentDate: rest.paymentDate || ctx.effectiveDate || null, workspaceId: ctx.workspaceId, uid: ctx.actor };
    return paymentRequestHash(fingerprint);
  },
  async handler(ctx, tx, _input) {
    const prepared = ctx.prepared as PreparedPayment;
    if (prepared.missingPaymentType) {
      throw Object.assign(new Error('That payment type is no longer in Settings. Choose another and try again.'), { status: 400 });
    }
    let result: PaymentResult;
    try {
      result = await createPaymentInTransaction(ctx.db, tx, prepared.paymentInput, { platformAdmin: hasPlatformAdminOverride(ctx.user), writeAudit: false });
    } catch (error) {
      if ((error as { status?: number }).status) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw Object.assign(new Error(message), { status: paymentRefusalStatus(message) });
    }
    // The stored contact balance must agree with the invoices the payment just settled, as it does after an invoice save.
    // A sandbox draft cannot queue callbacks: the accepted replay refreshes the live balance after its commit.
    if (!ctx.db.sandboxId) ctx.afterCommit(async () => {
      await refreshPaymentContactBalances(ctx.db, ctx.workspaceId, result.payment as unknown as Record<string, unknown>);
    });
    return result;
  },
  preview: previewPayment,
  audit(_input, result) {
    const paymentNumber = String(result.payment.number || result.paymentId);
    const amountCents = Number(result.payment.amountCents);
    const currency = typeof result.payment.currency === 'string' ? result.payment.currency : undefined;
    const contactName = String(result.payment.entityName || 'contact');
    return {
      action: 'PAYMENT_RECORDED',
      entityType: 'payment',
      entityId: result.paymentId,
      description: `Payment ${paymentNumber} of ${formatMoney(amountCents, currency)} recorded for ${contactName}.`,
      details: { paymentNumber, amountCents, paymentMethod: result.payment.paymentMethod },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Record money received from a customer or paid to a vendor and apply it to open documents, and do not use it to create an invoice or bill.',
    example: { amountCents: 12500, paymentDate: '2026-06-30', cashAccountId: 'acc_bank', customerId: 'cust_123', allocations: [{ documentId: 'inv_123', documentType: 'invoice', amountCents: 12500 }] },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The payment amount, date, cash account, payment type, or allocation is invalid.', next: 'Correct the payment details and choose an existing cash account and open document.' },
      writerRoleRequired,
      { code: 'PERIOD_LOCKED', when: 'The payment date is in a closed period.', next: 'Choose an open date or ask an owner to reopen the period.' },
      { code: 'CONFLICT', when: 'The operation id was already used for different payment details.', next: 'Use a new operation id for the changed request.' },
    ],
  },
};

// --------------------------------------------------------------------------- credits, deposits, apply, void
//
// The five writes `paymentRoutes.ts` made around a payment: a credit note applied to an invoice or
// refunded, every open credit applied at once, a bank deposit, a payment's unapplied part applied
// later, and a payment voided. Each service already owns the rule and the transaction, and each writes
// its own audit line inside that transaction, so `audit` answers null here: the runner's extra summary
// would be a second line for one write. The commands add the registered door (the runner checks the
// workspace, the caller's role and the period before the service runs) and the roles the routes'
// `requireWorkspaceRole` middleware checked, in the same order: refused before the body is read.

const LEDGER_WRITERS = ['owner', 'accountant', 'bookkeeper'] as const;

/** The date the legacy route used when the body left it out: today in the workspace's timezone. */
function todayInWorkspace(ctx: { workspace: Record<string, unknown> }): string {
  return getDateInTimezoneISO(new Date(), typeof ctx.workspace.timezone === 'string' ? ctx.workspace.timezone : undefined);
}

const creditApplyInput = z.object({
  workspaceId: optionalId200,
  kind: z.enum(['customer', 'vendor']),
  creditId: nonempty,
  documentId: nonempty,
  amountCents: positiveInt,
  date: z.string().refine(isIsoDate, 'date must be a real date (YYYY-MM-DD)').optional(),
}).strict();

/** The currency a credit or payment is in, for the confirmation's title: its own, else the books'. */
async function currencyOf(ctx: Pick<CommandContext, 'db' | 'workspace' | 'workspaceId'>, collection: 'creditNotes' | 'vendorCredits' | 'payments', id: string): Promise<string> {
  const record = (await ctx.db.collection(collection).doc(id).get()).data();
  return documentCurrency(record?.workspaceId === ctx.workspaceId ? record : undefined, ctx.workspace);
}

export const paymentCreditApplyCommand: CommandDefinition<typeof creditApplyInput, Record<string, unknown>> = {
  name: 'payment.creditapply', apiKeyScope: 'write:transactions',
  // BUG-31 (#1671): as the refund below, a headerless retry replays its first result instead of applying again (ID-01)
  implicitIdempotency: true,
  input: creditApplyInput,
  roles: [...LEDGER_WRITERS],
  dated: 'date', checksOwnWorlds: true,
  resolveDate: todayInWorkspace,
  async handler(ctx, tx, input) {
    const { workspaceId: _bodyWorkspaceId, ...rest } = input;
    const result = await applyCredit(ctx.db, { ...rest, workspaceId: ctx.workspaceId, uid: ctx.actor, operationId: ctx.operationId }, tx);
    // A credit application changes the document's open balance without creating a payment row.
    if (!ctx.db.sandboxId) ctx.afterCommit(() => refreshPaymentContactBalances(ctx.db, ctx.workspaceId, {
      allocations: [{ documentId: input.documentId, documentType: input.kind === 'vendor' ? 'bill' : 'invoice' }],
    }));
    return result;
  },
  async preview(ctx, input) {
    const creditCollection = input.kind === 'vendor' ? 'vendorCredits' : 'creditNotes';
    const documentCollection = input.kind === 'vendor' ? 'bills' : 'invoices';
    const [credit, document] = await Promise.all([
      ctx.db.collection(creditCollection).doc(input.creditId).get(),
      ctx.db.collection(documentCollection).doc(input.documentId).get(),
    ]);
    const own = (row: Record<string, unknown> | undefined) => row?.workspaceId === ctx.workspaceId ? row : undefined;
    const creditRow = own(credit.data()), documentRow = own(document.data());
    const partyField = input.kind === 'vendor' ? 'vendorName' : 'customerName';
    const named = (row: Record<string, unknown> | undefined, id: string) => {
      const number = typeof row?.number === 'string' && row.number.trim() ? row.number.trim() : '';
      const party = typeof row?.[partyField] === 'string' && String(row[partyField]).trim() ? String(row[partyField]).trim() : '';
      if (!number && !party) return id;
      return [number, party ? `for ${party}` : ''].filter(Boolean).join(' ');
    };
    const kindLabel = input.kind === 'vendor' ? 'vendor credit' : 'credit note';
    const documentLabel = input.kind === 'vendor' ? 'bill' : 'invoice';
    const currency = documentCurrency(creditRow, ctx.workspace);
    return {
      title: `Apply ${formatMoney(input.amountCents, currency)} of ${kindLabel} ${named(creditRow, input.creditId)} to ${documentLabel} ${named(documentRow, input.documentId)}`,
      lines: [
        `To ${documentLabel} ${named(documentRow, input.documentId)} on ${input.date || todayInWorkspace(ctx)}`,
        'Settles the document without posting cash again',
      ],
    };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: "Apply a credit note to a customer's invoice, or a vendor credit to a bill; do not use it to refund the credit as cash — that is payment.creditrefund.",
    example: { kind: 'customer', creditId: 'credit_123', documentId: 'invoice_123', amountCents: 6000 },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The kind, credit, document, amount or date is missing or malformed.', next: 'Send kind, creditId, documentId, amountCents and, if you choose, a real date.' },
      { code: 'CONFLICT', when: 'The credit has no entry in the books, is smaller than the amount, or the document is settled.', next: 'Apply no more than the credit and the document still allow.' },
      writingRoleRequired,
    ],
  },
};

const creditRefundInput = z.object({
  workspaceId: optionalId200,
  kind: z.enum(['customer', 'vendor']),
  creditId: nonempty,
  amountCents: positiveInt,
  cashAccountId: nonempty,
  date: z.string().refine(isIsoDate, 'date must be a real date (YYYY-MM-DD)').optional(),
  memo: optionalText500,
}).strict();

export const paymentCreditRefundCommand: CommandDefinition<typeof creditRefundInput, Record<string, unknown>> = {
  name: 'payment.creditrefund', apiKeyScope: 'write:transactions',
  // #1133: a headerless retry of the same request replays its first result instead of applying again (ID-01)
  implicitIdempotency: true,
  input: creditRefundInput,
  roles: [...LEDGER_WRITERS],
  dated: 'date', checksOwnWorlds: true,
  resolveDate: todayInWorkspace,
  async handler(ctx, tx, input) {
    const { workspaceId: _bodyWorkspaceId, ...rest } = input;
    return refundCredit(ctx.db, { ...rest, workspaceId: ctx.workspaceId, uid: ctx.actor }, tx);
  },
  async preview(ctx, input) {
    return {
      title: `Refund ${formatMoney(input.amountCents, await currencyOf(ctx, input.kind === 'vendor' ? 'vendorCredits' : 'creditNotes', input.creditId))} of a credit`,
      lines: [
        `Paid out of ${input.cashAccountId} on ${input.date || todayInWorkspace(ctx)}`,
        'Posts cash out of the bank and lowers the credit',
      ],
      accounts: [{ accountId: input.cashAccountId, amountCents: -input.amountCents, description: 'Credit refunded' }],
    };
  },
  audit() { return null; },
  // reversing its entry opens the credit again
  inverse(input, result) { return { command: 'journal.reverse', input: { id: String(result.transactionId), ...(input.date ? { reversalDate: input.date } : {}), reason: 'Refund undone' } }; },
  risk: 'normal',
  describe: {
    sentence: "Refund a credit note or vendor credit as money, out of a bank or cash account; do not use it to settle an invoice — that is payment.creditapply.",
    example: { kind: 'customer', creditId: 'credit_123', amountCents: 4000, cashAccountId: 'acc_bank', date: '2026-06-30' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The credit, amount, cash account or date is missing or malformed.', next: 'Send a real credit, amount, cash account and date.' },
      { code: 'CONFLICT', when: 'The credit has no entry in the books, or is smaller than the refund.', next: 'Refund no more than the credit still allows.' },
      writingRoleRequired,
    ],
  },
};

const creditAutoApplyInput = z.object({
  workspaceId: optionalId200,
  kind: z.enum(['customer', 'vendor']),
  partyId: optionalId200,
}).strict();

export const paymentCreditsAutoApplyCommand: CommandDefinition<typeof creditAutoApplyInput, Awaited<ReturnType<typeof autoApplyCredits>>> = {
  name: 'payment.creditsautoapply', apiKeyScope: 'write:transactions',
  input: creditAutoApplyInput,
  roles: [...LEDGER_WRITERS],
  async handler(ctx, tx, input) {
    // Runs in the caller's command transaction so ledger updates, summary audit line, and outbox event commit atomically.
    const result = await autoApplyCredits(ctx.db, { workspaceId: ctx.workspaceId, kind: input.kind, partyId: input.partyId, uid: ctx.actor }, tx);
    if (result.applications.length) {
      await writeServerAuditLog({
        workspaceId: ctx.workspaceId,
        uid: ctx.actor,
        email: ctx.email || '',
        action: 'CREDITS_AUTO_APPLIED',
        entityType: input.kind === 'vendor' ? 'vendorCredit' : 'creditNote',
        entityId: input.partyId || 'all',
        details: {
          applications: result.applications,
          description: `Applied ${formatMoney(result.totalCents, booksCurrency(ctx.workspace))} of open credits to ${result.applications.length} ${input.kind === 'vendor' ? 'bill' : 'invoice'} line(s)`,
        },
      }, { db: ctx.db, tx });
    }
    // Each application settles an open document; refresh every affected contact after the transaction commits.
    if (!ctx.db.sandboxId && result.applications.length) ctx.afterCommit(() => refreshPaymentContactBalances(ctx.db, ctx.workspaceId, {
      allocations: result.applications.map(application => ({
        documentId: application.documentId,
        documentType: input.kind === 'vendor' ? 'bill' as const : 'invoice' as const,
      })),
    }));
    return result;
  },
  async preview(_ctx, input) {
    return {
      title: `Apply every open ${input.kind === 'vendor' ? 'vendor credit' : 'credit note'}${input.partyId ? ' of one contact' : ''}`,
      lines: ['Oldest open document first', 'Each settlement writes its own line'],
    };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Apply every open credit to the open invoices or bills of one contact, or of the whole workspace, oldest first; do not use it to refund a credit.',
    example: { kind: 'customer', partyId: 'cust_123' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The kind is missing or unknown.', next: 'Send kind customer or vendor.' },
      writingRoleRequired,
    ],
  },
};

const depositInput = z.object({
  workspaceId: optionalId200,
  bankAccountId: nonempty,
  date: z.string().refine(isIsoDate, 'date must be a real date (YYYY-MM-DD)').optional(),
  paymentIds: z.array(nonempty).min(1).max(500),
  memo: optionalText500,
}).strict();

export const paymentDepositCommand: CommandDefinition<typeof depositInput, Awaited<ReturnType<typeof createDeposit>>> = {
  name: 'payment.deposit', apiKeyScope: 'write:transactions',
  input: depositInput,
  roles: [...LEDGER_WRITERS],
  dated: 'date', checksOwnWorlds: true,
  resolveDate: todayInWorkspace,
  async handler(ctx, tx, input) {
    const { workspaceId: _bodyWorkspaceId, ...rest } = input;
    return createDeposit(ctx.db, { ...rest, workspaceId: ctx.workspaceId, uid: ctx.actor }, tx);
  },
  async preview(ctx, input) {
    return {
      title: `Deposit ${input.paymentIds.length} payment(s)`,
      lines: [
        `Into ${input.bankAccountId} on ${input.date || todayInWorkspace(ctx)}`,
        'Moves the money out of Undeposited Funds in one entry',
      ],
    };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Take the payments waiting in Undeposited Funds to a bank account in one entry; do not use it to record a payment from a customer.',
    example: { bankAccountId: 'acc_bank', paymentIds: ['payment_1', 'payment_2'], date: '2026-06-30' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'No payment is named, or the bank account is not a cash account of the books.', next: 'Choose the payments waiting in Undeposited Funds and a real bank account.' },
      { code: 'CONFLICT', when: 'A payment is void, already deposited, or waiting in another Undeposited Funds account.', next: 'Deposit only the payments still waiting in the same account.' },
      writingRoleRequired,
    ],
  },
};

const applyInput = z.object({
  workspaceId: optionalId200,
  paymentId: nonempty,
  allocations: z.array(paymentAllocationSchema).min(1).max(100),
  date: z.string().refine(isIsoDate, 'date must be a real date (YYYY-MM-DD)').optional(),
}).strict();

export const paymentApplyCommand: CommandDefinition<typeof applyInput, Awaited<ReturnType<typeof applyUnappliedPayment>>> = {
  name: 'payment.apply', apiKeyScope: 'write:transactions',
  // #1133: a headerless retry of the same request replays its first result instead of applying again (ID-01)
  implicitIdempotency: true,
  input: applyInput,
  roles: [...LEDGER_WRITERS],
  dated: 'date', checksOwnWorlds: true,
  resolveDate: todayInWorkspace,
  async handler(ctx, tx, input) {
    const { workspaceId: _bodyWorkspaceId, date, ...rest } = input;
    const result = await applyUnappliedPayment(ctx.db, {
      ...rest, date: date || ctx.effectiveDate || todayInWorkspace(ctx),
      workspaceId: ctx.workspaceId, uid: ctx.actor, operationId: ctx.operationId,
    }, tx);
    // Applying an advance settles its documents later than the original payment. Refresh the parties on
    // those documents after commit, including older payments that have no direct customerId/vendorId.
    if (!ctx.db.sandboxId) ctx.afterCommit(() => refreshPaymentContactBalances(ctx.db, ctx.workspaceId, { allocations: input.allocations }));
    return result;
  },
  async preview(ctx, input) {
    const total = input.allocations.reduce((sum, allocation) => sum + allocation.amountCents, 0);
    return {
      title: `Apply ${formatMoney(total, await currencyOf(ctx, 'payments', input.paymentId))} of a payment`,
      lines: [
        `To ${input.allocations.length} open document(s) on ${input.date || todayInWorkspace(ctx)}`,
        'The money was already in the bank; this moves it to A/R or A/P',
      ],
    };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: "Apply the unapplied part of a payment — a deposit or prepayment — to invoices or bills later; do not use it to record a new payment.",
    example: { paymentId: 'payment_123', allocations: [{ documentId: 'invoice_123', documentType: 'invoice', amountCents: 3333 }], date: '2026-06-30' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'No allocation is named, or the date is not a real day.', next: 'Send the invoice or bill and the amount, with a real date.' },
      { code: 'CONFLICT', when: 'The amount is more than is unapplied, the document is closed, or the dates and rates do not line up.', next: 'Apply no more than the payment still holds, at that payment rate and on or after its date.' },
      { code: 'NOT_FOUND', when: 'The payment or a document is not in this workspace.', next: 'Check the payment and document ids.' },
      writingRoleRequired,
    ],
  },
};

const voidInput = z.object({
  workspaceId: optionalId200,
  paymentId: nonempty,
  date: z.string().refine(isIsoDate, 'date must be a real date (YYYY-MM-DD)').optional(),
  reason: optionalText300,
  /** the bank took the payment back on `date`: its deposit stays, what the bank charged becomes its own entry, and the bank line that shows it is matched */
  returnedByBank: z.object({ feeCents: z.number().int().nonnegative().safe().optional(), feeAccountId: optionalId200, bankLineId: optionalId200 }).strict().optional(),
}).strict();

export const paymentVoidCommand: CommandDefinition<typeof voidInput, Awaited<ReturnType<typeof voidPayment>>> = {
  name: 'payment.void', apiKeyScope: 'write:transactions',
  input: voidInput,
  roles: [...LEDGER_WRITERS],
  dated: 'date', checksOwnWorlds: true,
  async handler(ctx, tx, input) {
    const { workspaceId: _bodyWorkspaceId, returnedByBank, ...rest } = input;
    const payment = (await tx.get(ctx.db.collection('payments').doc(input.paymentId))).data();
    const result = await voidPayment(ctx.db, { ...rest, returned: returnedByBank, workspaceId: ctx.workspaceId, uid: ctx.actor }, tx);
    // Reopened documents change what the contact still owes; refresh the stored total after the void commits.
    if (!ctx.db.sandboxId) ctx.afterCommit(async () => {
      await refreshPaymentContactBalances(ctx.db, ctx.workspaceId, payment);
    });
    return result;
  },
  async preview(ctx, input) {
    return {
      title: input.returnedByBank ? 'The bank returned the payment' : 'Void the payment',
      lines: [
        input.date ? `Reversed on ${input.date}` : input.returnedByBank ? 'Reversed today' : "Reversed on the payment's own date",
        ...(input.returnedByBank ? ['The payment and its bank deposit stay as they were until that day'] : []),
        'Its documents are due again; a retry posts nothing',
      ],
    };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Void a payment so its entry and its ledger rows are reversed and its documents are due again; do not use it to correct one line — void and record the payment again. When the bank took the payment back (a returned check, a failed transfer), send returnedByBank with the day it came back, also when the payment is in a bank deposit.',
    example: { paymentId: 'payment_123', date: '2026-07-01', reason: 'Check returned', returnedByBank: { feeCents: 1500, feeAccountId: 'account_bank_fees' } },
    refusals: [
      { code: 'NOT_FOUND', when: 'The payment is not in this workspace.', next: 'Check the payment id.' },
      { code: 'CONFLICT', when: 'The payment is already void, is inside a bank deposit, or the void date is before the payment or in a closed period.', next: 'If the bank returned the payment, send returnedByBank; otherwise undo the deposit first. Choose an open date on or after the payment.' },
      writingRoleRequired,
    ],
  },
};
