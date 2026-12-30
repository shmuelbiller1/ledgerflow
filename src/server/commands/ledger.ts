import { formatMoney } from '../../lib/moneyFormat';
import { booksCurrency } from '../../lib/bookCurrency';
import { WRITERS } from './types';
import { writerRoleRequired } from './sharedRefusals';
import { optionalText, z } from '../../lib/validation';
import { TransactionLineSchema, TransactionSchema } from '../../schemas';
import type { ChartAccount, DimensionDefinition, Transaction } from '../../types';
import { getAbsoluteTotal } from '../../lib/txFilters';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { ledgerCreate } from '../services/ledgerDoor';
import { FieldValue } from '../db/firestore';
import { BudgetBlocked, budgetWarningsFor, enforceBudgetControl, type BudgetWarning } from '../services/budgetGuard';
import { refusedLabels, refusedLabelsMessage } from '../../lib/requiredLabels';
import { HttpError } from '../auth/requestUser';
import { documentPostedByServer } from '../services/serverPostedDocuments';
import { settlesUnpostedRefusal } from '../../areas/banking/server/reconciliationAudit';
import { stripServerOwnedEntryFields } from '../services/ledgerEditGuards';
import { refuseEntryFromBilledFile } from '../services/billSourceGuard';
import { asManualJournal } from '../journalEntryClass';
import { entryInputProblem } from '../../areas/accounting/domain/entryInputGuards';
import { resolveAccountRole } from '../../lib/accountUtils';
import type { CommandContext, CommandDefinition } from './types';
import { CommandRefusal } from '../utils/commandExecutor';
import {
  duplicateMessage, duplicateOverrideAudit, duplicateRefusal, findDuplicate,
  journalDuplicateCandidate, type DuplicateMatch,
} from '../../areas/accounting/server/duplicateDetector';

const JournalEntryInputSchema = TransactionSchema.extend({
  uid: optionalText,
  currency: z.string().regex(/^[A-Z]{3}$/, 'Currency must be a valid ISO 4217 3-letter code').optional(),
  lines: z.array(TransactionLineSchema).min(2, 'At least 2 lines required').max(100),
});

export const journalCreateInput = z.object({ transaction: JournalEntryInputSchema, confirmDuplicate: z.boolean().optional() }).strict();

type JournalInput = z.output<typeof journalCreateInput>;
type JournalPrepared = { transaction: Transaction; planned: BudgetWarning[]; duplicateOverride?: DuplicateMatch };
type JournalResult = { transaction: Transaction; budgetWarnings: BudgetWarning[]; duplicateOverride?: DuplicateMatch };

async function prepareJournal(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: JournalInput): Promise<JournalPrepared> {
  const db = ctx.db;
  const raw = input.transaction;
  if (!raw.workspaceId) throw new HttpError('Invalid payload', 400);
  if (raw.workspaceId !== ctx.workspaceId) throw new HttpError('Input workspaceId must match the command workspace', 400);
  // RV2: reversalEventId / parentEventId are the server's to set (a sent one would make the entry unreversible)
  const draft = { ...stripServerOwnedEntryFields(raw), uid: ctx.actor } as Record<string, unknown>;
  if (!draft.totalAmountCents) draft.totalAmountCents = getAbsoluteTotal(draft as unknown as Transaction, booksCurrency(ctx.workspace));
  const parsed = TransactionSchema.safeParse(draft);
  if (!parsed.success) throw Object.assign(new HttpError('Schema validation failed', 400), { details: parsed.error.issues });
  const docKey = documentPostedByServer({ transactions: [parsed.data] });
  if (docKey) throw new HttpError(`${docKey} are saved and posted by the server; use the document command instead of journal.create.`, 400);
  // TB-14 (#2086): inputs that were saved without a word — no day on the calendar, no currency, an entry of nothing,
  // and an entry that takes money off what customers owe with nobody named. Asked here, so every route and a preview
  // get it, and by the same helper the entry's other doors use (journal.bulk, journal.edit).
  const chart = (await db.collection('chartAccounts').where('workspaceId', '==', ctx.workspaceId).get()).docs
    .map(doc => ({ id: doc.id, ...doc.data() } as ChartAccount));
  const roles = new Map(chart.map(account => [account.id, resolveAccountRole(account)]));
  const problem = entryInputProblem(parsed.data as never, accountId => roles.get(accountId));
  if (problem) throw new HttpError(problem, 400);
  const transactionToSave = { ...parsed.data, id: parsed.data.id || db.collection('transactions').doc().id } as Transaction;
  const validated = await TransactionValidator.validateAndPrepare(transactionToSave, {
    db,
    workspaceId: transactionToSave.workspaceId,
    user: { uid: ctx.actor, admin: ctx.user.admin },
    wsData: ctx.workspace,
  });
  // OPEN-148 (BL1b): a new entry that is not posted cannot arrive cleared or reconciled
  const unposted = settlesUnpostedRefusal(validated.id, null, validated as unknown as Record<string, unknown>);
  if (unposted) throw new HttpError(unposted, 409);
  const dimensions = Array.isArray(ctx.workspace.dimensions) ? ctx.workspace.dimensions as DimensionDefinition[] : undefined;
  const missing = refusedLabels(validated, dimensions);
  if (missing.length > 0) throw new HttpError(refusedLabelsMessage(missing), 400);
  const planned = await budgetWarningsFor(db, validated.workspaceId, ctx.workspace, [validated]);
  const duplicate = await findDuplicate(db, ctx.workspaceId, journalDuplicateCandidate(validated, ctx.workspace.currency));
  let duplicateOverride: DuplicateMatch | undefined;
  if (duplicate) {
    const { code, details } = duplicateRefusal(duplicate);
    if (code === 'DUPLICATE_RECORD' || !input.confirmDuplicate) {
      throw new CommandRefusal(duplicateMessage(duplicate), 409, code, details);
    }
    duplicateOverride = duplicate;
  }
  return { transaction: validated, planned, ...(duplicateOverride ? { duplicateOverride } : {}) };
}

function accountNameFor(line: Transaction['lines'][number], accounts: Array<Record<string, unknown>>): string | undefined {
  return line.accountName || String(accounts.find(account => account.id === line.accountId)?.name || '') || undefined;
}

export const journalCreateCommand: CommandDefinition<typeof journalCreateInput, JournalResult, JournalPrepared> = {
  name: 'journal.create', apiKeyScope: 'write:transactions',
  input: journalCreateInput,
  roles: WRITERS,
  dated: 'transaction.date',
  capacity: 'transactions',
  operationType: 'TRANSACTION_CREATE',
  // #1123 (S-5): a headerless retry through /api/v1/commands replays, as on POST /api/v1/transactions (ID-01)
  implicitIdempotency: true,
  prepare: prepareJournal,
  async handler(ctx, tx, input) {
    const prepared = ctx.prepared as JournalPrepared;
    const wsNow = (await tx.get(ctx.db.collection('workspaces').doc(ctx.workspaceId))).data();
    try {
      const freshWarnings = await budgetWarningsFor(ctx.db, ctx.workspaceId, wsNow, [prepared.transaction], tx);
      const budgetWarnings = enforceBudgetControl(wsNow, freshWarnings);
      const ref = ctx.db.collection('transactions').doc(prepared.transaction.id);
      if ((await tx.get(ref)).exists) throw new HttpError('Duplicate request processing: Transaction ID already exists', 409);
      let duplicateOverride = prepared.duplicateOverride;
      const liveDuplicate = await findDuplicate(ctx.db, ctx.workspaceId, journalDuplicateCandidate(prepared.transaction, ctx.workspace.currency), tx);
      if (liveDuplicate) {
        const { code, details } = duplicateRefusal(liveDuplicate);
        if (code === 'DUPLICATE_RECORD' || !input.confirmDuplicate) {
          throw new CommandRefusal(duplicateMessage(liveDuplicate), 409, code, details);
        }
        duplicateOverride = liveDuplicate;
      }
      await refuseEntryFromBilledFile(ctx.db, tx, { ...prepared.transaction });
      // QT1: the API transaction quota counts the entries these gated creates save, so the entry is stamped
      // here (the server's marker, never the client's) and nowhere else in the ledger
      ledgerCreate(tx, ref, asManualJournal({
        ...prepared.transaction,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }));
      return { transaction: prepared.transaction, budgetWarnings, ...(duplicateOverride ? { duplicateOverride } : {}) };
    } catch (error) {
      if (error instanceof BudgetBlocked) throw Object.assign(new HttpError(error.message, 409), { code: 'OVER_BUDGET' });
      throw error;
    }
  },
  async preview(ctx, input) {
    const prepared = await prepareJournal(ctx, input);
    const tx = prepared.transaction;
    const accounts = (await ctx.db.collection('chartAccounts').where('workspaceId', '==', ctx.workspaceId).get()).docs.map(doc => ({ id: doc.id, ...doc.data() }));
    return {
      title: `Create journal entry ${tx.description || tx.id}`,
      lines: [String(tx.date), tx.description || 'Journal entry', `Total ${formatMoney(tx.totalAmountCents ?? 0, booksCurrency(ctx.workspace))}`],
      accounts: tx.lines.map(line => ({ accountId: line.accountId, accountName: accountNameFor(line, accounts), amountCents: line.amountCents, ...(line.description ? { description: line.description } : {}) })),
    };
  },
  audit(_input, result) {
    const tx = result.transaction;
    return {
      action: 'TRANSACTION_CREATED',
      entityType: 'transaction',
      entityId: tx.id,
      description: `Created journal entry "${tx.description || tx.id}"`,
      details: {
        totalAmountCents: tx.totalAmountCents,
        date: tx.date,
        ...(result.duplicateOverride ? duplicateOverrideAudit(result.duplicateOverride) : {}),
      },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Create a balanced journal entry: transfer or move money between two of the business\'s own accounts (bank, cash, savings, card), record money the owner puts in or takes out, or make a bookkeeping adjustment or correction. Do not use it to issue invoices, receive payments, or bypass a source document.',
    example: { transaction: { workspaceId: 'ws_123', date: '2026-06-30', description: 'Record depreciation', lines: [{ accountId: 'acc_expense', amountCents: 10000 }, { accountId: 'acc_asset', amountCents: -10000 }] } },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The entry is missing required fields, has invalid cents, or does not balance.', next: 'Correct the entry and make sure its lines add to zero.' },
      writerRoleRequired,
      { code: 'PERIOD_LOCKED', when: 'The entry date is in a closed period.', next: 'Choose an open date or ask an owner to reopen the period.' },
      { code: 'PLAN_CAPACITY_EXCEEDED', when: 'The workspace has reached its configured transaction quota.', next: 'Ask the workspace owner to review the plan limit.' },
      { code: 'OVER_BUDGET', when: 'The workspace budget control blocks the entry.', next: 'Review the budget warning or ask an owner to approve the change.' },
    ],
  },
};
