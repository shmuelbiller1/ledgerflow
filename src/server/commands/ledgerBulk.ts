import { WRITERS } from './types';
import { optionalText, unknownDict, optionalDict, z } from '../../lib/validation';
import { BankLineImportSchema, TransactionSchema } from '../../schemas';
import type { ChartAccount, Transaction } from '../../types';
import { BulkRefusal, prepareLedgerBulkCommit, type BulkResult, type PreparedLedgerBulkCommit } from '../services/ledgerBulkCommit';
import { ledgerInputRefusal, type LedgerChart } from '../../areas/accounting/server/inputValueChecks';
import { journalLineVendorRefusal } from '../../areas/accounting/server/journalLineVendorRefusal';
import { documentPostedByServer } from '../services/serverPostedDocuments';
import { CommandRefusal } from '../utils/commandExecutor';
import { requestPayloadHash } from '../utils/idempotency';
import type { CommandContext, CommandDefinition } from './types';
import { directoryAuthorityOf } from '../../areas/platform/server/platformAdminDirectory';

const legacyInputSchema = z.object({
  workspaceId: optionalText,
  // TransactionValidator supplies the canonical uid/workspace, derives totals and validates the
  // full ledger schema. Retain the original submitted rows, including those server-owned fields.
  transactions: z.array(unknownDict).optional(),
  bankLines: BankLineImportSchema.extend({
    importIdentity: BankLineImportSchema.shape.importIdentity.describe('Source fingerprint used to skip previously imported statement lines'),
  }).array().max(5000).nullish(),
  entityMutation: z.object({
    collection: z.string(),
    docId: z.string(),
    action: z.enum(['create', 'delete', 'update']),
    data: optionalDict,
  }).nullish(),
  postingDay: optionalText.describe('Legacy browser day; does not affect the operation fingerprint'),
});
// Named callers get a typed journal schema. Keep the existing adapter's input coercion and
// normalization: the legacy route has always validated its raw rows in TransactionValidator.
const inputSchema = legacyInputSchema.extend({
  transactions: TransactionSchema.omit({ uid: true, totalAmountCents: true }).extend({
    workspaceId: TransactionSchema.shape.workspaceId.optional(),
    // Let the shared input check refuse a bad day with its own INVALID_DATE code and sentence instead of
    // failing the command schema first with a generic INVALID_INPUT.
    date: z.string(),
    lines: TransactionSchema.shape.lines.min(2),
  }).array().optional(),
});
type Input = z.output<typeof legacyInputSchema>;
type Result = BulkResult & { bankLineCount: number };
type Context = Pick<CommandContext, 'db' | 'user' | 'workspaceId' | 'transaction'>;

const ALLOWED_ENTITY_COLLECTIONS = ['invoices', 'bills', 'orders', 'projects', 'creditNotes', 'vendorCredits'] as const;

/** Authorize every persisted target before a prepare/replay can use its stored result. */
async function authorizeBulkTargets(ctx: Context, input: { transactions?: unknown; entityMutation?: unknown }): Promise<void> {
  const rows = Array.isArray(input.transactions) ? input.transactions : [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const id = (row as Record<string, unknown>).id;
    if (typeof id !== 'string' || !id) continue;
    const ref = ctx.db.collection('transactions').doc(id);
    const snapshot = await (ctx.transaction ? ctx.transaction.get(ref) : ref.get());
    if (snapshot.exists && snapshot.data()?.workspaceId !== ctx.workspaceId) {
      throw new CommandRefusal(`Forbidden: Transaction ${id} does not belong to authorized workspace.`, 403, 'WORKSPACE_MISMATCH');
    }
  }
  const mutation = input.entityMutation;
  if (!mutation || typeof mutation !== 'object') return;
  const collection = (mutation as Record<string, unknown>).collection;
  const docId = (mutation as Record<string, unknown>).docId;
  if (typeof collection !== 'string' || !ALLOWED_ENTITY_COLLECTIONS.includes(collection as typeof ALLOWED_ENTITY_COLLECTIONS[number]) || typeof docId !== 'string' || !docId) return;
  const ref = ctx.db.collection(collection).doc(docId);
  const snapshot = await (ctx.transaction ? ctx.transaction.get(ref) : ref.get());
  if (snapshot.exists && snapshot.data()?.workspaceId !== ctx.workspaceId) {
    throw new CommandRefusal(`Forbidden: Entity ${docId} does not belong to authorized workspace.`, 403, 'WORKSPACE_MISMATCH');
  }
}

async function prepareBulk(ctx: Context, input: Input, legacy?: { idempotencyKey?: string; hashOf: unknown }) {
  const doc = documentPostedByServer({ ...input, entityMutation: input.entityMutation ?? undefined });
  if (doc) throw new BulkRefusal(400, { error: `${doc} are saved and posted by the server: POST /api/v1/documents/:type/:id/post with the document` });
  // A batch is a door onto the ledger like any other, so each entry gets the same checks, code and words as
  // journal.create, naming which entry of the batch it was before anything is written.
  if (input.transactions?.length) {
    const chartQuery = ctx.db.collection('chartAccounts').where('workspaceId', '==', ctx.workspaceId);
    const chartSnapshot = ctx.transaction ? await ctx.transaction.get(chartQuery) : await chartQuery.get();
    const chart: LedgerChart = new Map();
    const accounts = new Map<string, ChartAccount>();
    for (const doc_ of chartSnapshot.docs) {
      const account = { id: doc_.id, ...doc_.data() } as ChartAccount;
      chart.set(doc_.id, account);
      accounts.set(doc_.id, account);
    }
    for (const [index, entry] of input.transactions.entries()) {
      const problem = await ledgerInputRefusal(ctx.db, ctx.workspaceId, entry as Record<string, unknown>, chart);
      if (problem) throw new BulkRefusal(problem.status, { error: `Entry ${index + 1} of ${input.transactions.length}: ${problem.message}`, details: problem.details }, problem.code);
      const vendorProblem = await journalLineVendorRefusal(ctx.db, ctx.workspaceId, entry, accounts);
      if (vendorProblem) throw new BulkRefusal(vendorProblem.status, { error: `Entry ${index + 1} of ${input.transactions.length}: ${vendorProblem.message}` }, vendorProblem.code);
    }
  }
  return prepareLedgerBulkCommit(ctx.db, ctx.user, {
    workspaceId: ctx.workspaceId,
    bankLines: input.bankLines,
    transactions: input.transactions as Transaction[] | undefined,
    entityMutation: input.entityMutation ?? undefined,
  }, { ...(legacy || {}), ...(ctx.transaction ? { transaction: ctx.transaction } : {}) });
}

export const ledgerBulkCommand: CommandDefinition<typeof inputSchema, Result, PreparedLedgerBulkCommit> = {
  name: 'journal.bulk', apiKeyScope: 'write:transactions',
  input: inputSchema,
  roles: WRITERS,
  allowPlatformAdmin: true,
  async authorizeInput(ctx, input) {
    if (input.transactions?.some(entry => entry.workspaceId !== undefined && entry.workspaceId !== ctx.workspaceId)) {
      throw new CommandRefusal('Entry workspaceId must match the command workspace', 400, 'WORKSPACE_MISMATCH');
    }
    await authorizeBulkTargets(ctx, input);
  },
  // #1123 (S-5): a headerless retry of a batch of new entries replays instead of posting twice. A batch that
  // also updates or deletes a record keeps one execution per request (an identical update can be a fresh intention).
  implicitIdempotencyFor: input => Boolean(input.transactions?.length) && !input.entityMutation,
  idempotencyHash(_ctx, input) {
    const { postingDay: _day, ...hashed } = input;
    return requestPayloadHash(hashed);
  },
  prepare: prepareBulk,
  async handler(ctx, tx) {
    const plan = ctx.prepared as PreparedLedgerBulkCommit;
    const result = await plan.execute({ transaction: tx, afterCommit: ctx.afterCommit, user: directoryAuthorityOf(ctx.user) });
    return { ...result, bankLineCount: result.committed ? plan.bankLineCount : 0 };
  },
  async preview(ctx, input) {
    const plan = await prepareBulk(ctx, input);
    return {
      title: 'Post a batch of entries and statement lines',
      lines: [`${plan.transactions.length} ledger entries and ${plan.bankLineCount} new bank lines after duplicate checks.`,
        ...(input.entityMutation ? [`${input.entityMutation.action} ${input.entityMutation.collection}/${input.entityMutation.docId}`] : [])],
      accounts: plan.transactions.flatMap(entry => entry.lines.map(line => ({ accountId: line.accountId, amountCents: line.amountCents, description: line.description }))),
    };
  },
  audit(input, result) {
    if (!result.committed) return null;
    return {
      action: 'LEDGER_BULK_POSTED', entityType: input.entityMutation?.collection || 'transactions', entityId: input.entityMutation?.docId || result.transactions[0]?.id || '',
      description: `Saved ${result.transactions.length} ledger entries and ${result.bankLineCount} bank lines`,
      details: { postingCount: result.transactions.length, bankLineCount: result.bankLineCount, entityAction: input.entityMutation?.action },
    };
  },
  risk: 'normal',
  describe: {
    sentence: 'Post journal entries and import statement lines together; never send invoice, bill or credit postings here because the document commands build them on the server.',
    example: { transactions: [{ date: '2026-10-15', type: 'journal', lines: [{ accountId: 'rent', amountCents: 500 }, { accountId: 'bank', amountCents: -500 }] }] },
    refusals: [
      { code: 'PERIOD_LOCKED', when: 'An entry is dated in a closed period.', next: 'Use an open date or ask an owner to review the close.' },
      { code: 'INVALID_INPUT', when: 'The batch or a statement line is malformed.', next: 'Check the batch input and try again.' },
      { code: 'WORKSPACE_MISMATCH', when: 'An entry names a different workspace from the command envelope.', next: 'Send only entries for the workspace being posted to.' },
      { code: 'CONFLICT', when: 'An entry already exists, a period closed, a budget blocks the posting, or the operation key belongs to a different request.', next: 'Reload the books, review the conflict and retry only the entries that still need posting.' },
    ],
  },
};

/** Bind the old, shared ledger retry protocol only at the original HTTP boundary. */
export function ledgerBulkWithLegacyKey(idempotencyKey: string | undefined, legacy: { hashOf: unknown }): CommandDefinition<typeof legacyInputSchema, Result, PreparedLedgerBulkCommit> {
  return {
    ...ledgerBulkCommand,
    input: legacyInputSchema,
    // Keep the legacy inference of a missing envelope workspaceId, but never discard target
    // authorization: a stored replay or a changed entity target must be checked again.
    authorizeInput: authorizeBulkTargets,
    // its own key and statement fingerprints (prepareLedgerBulkCommit) decide a retry: duplicates are
    // skipped before any replay, so the command door's implicit key (#1123) is not used here
    implicitIdempotencyFor: undefined,
    prepare: (ctx, input) => prepareBulk(ctx, input, { ...legacy, idempotencyKey }),
  };
}
