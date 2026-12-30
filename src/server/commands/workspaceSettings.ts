import { booksCurrency } from '../../lib/bookCurrency';
import { formatMoney } from '../../lib/moneyFormat';
import { WRITERS, ACCOUNTANTS, OWNERS } from './types';
import { nonempty, integer, trimmedNonempty, isoDayShape, trimmedId200, z } from '../../lib/validation';
import { workspaceMissing } from './sharedRefusals';
import { LANGUAGES } from '../../locales/config';

import { HttpError } from '../auth/requestUser';
import { formatTzDate } from '../../lib/calendarDate';
import { validStandardCost } from '../../lib/standardCostSettings';
import { resolveAccountRole } from '../../lib/accountUtils';
import { MODULES, modulesProblem, type Modules } from '../../lib/modules';
import { RetentionSettingsSchema, retentionFor } from '../../lib/retention';
import { allocateInTransaction, formatDocumentNumber, numberingDocId, NUMBERED_TYPES, resolveSeries, type NumberedType } from '../services/numberingService';
import { moduleAuditSummary, ModuleSettingError, setModulesInTransaction } from '../services/moduleService';
import {
  completeSetupInTransaction,
  openingBalanceAuditSummary,
  previewOpeningBalances,
  recordOpeningBalancesInTransaction,
  type OpeningBalancesInput,
} from '../services/openingBalanceService';
import {
  retentionAuditSummary,
  updateRetentionInTransaction,
} from '../services/retentionService';
import type { CommandDefinition } from './types';

export const workspaceModulesInput = z.object({
  modules: z.record(z.string(), z.boolean()),
}).strict();
type WorkspaceModulesInput = z.output<typeof workspaceModulesInput>;

type ModuleCommandResult = Awaited<ReturnType<typeof setModulesInTransaction>>;

export const workspaceModulesCommand: CommandDefinition<typeof workspaceModulesInput, ModuleCommandResult> = {
  name: 'workspace.modules', apiKeyScope: 'write:workspaces',
  input: workspaceModulesInput,
  roles: ACCOUNTANTS,
  async handler(ctx, tx, input: WorkspaceModulesInput) {
    return setModulesInTransaction(ctx.db, tx, {
      workspaceId: ctx.workspaceId, uid: ctx.actor, modules: input.modules as Modules,
    });
  },
  async preview(ctx, input) {
    const problem = modulesProblem(input.modules);
    if (problem) throw new ModuleSettingError(400, problem);
    const before = (ctx.workspace.modules || {}) as Modules;
    const changes = Object.entries(input.modules)
      .filter(([id, on]) => (before[id] !== false) !== on)
      .map(([id, on]) => `${MODULES.find(module => module.id === id)?.name || id} ${on ? 'on' : 'off'}`);
    return {
      title: 'Change workspace modules',
      lines: changes.length ? changes : ['No module settings will change'],
    };
  },
  audit(_input, result) {
    return moduleAuditSummary(result);
  },
  inverse(_input, result) {
    return { command: 'workspace.modules', input: { modules: result.previousModules } };
  },
  risk: 'normal',
  describe: {
    sentence: 'Turn workspace screens on or off without deleting their records; do not use this to change or remove data in a module.',
    example: { modules: { payroll: false, inventory: true } },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The module map is malformed or names an unsupported module.', next: 'Send true or false for a module listed in Settings → Modules.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner or accountant.', next: 'Ask a workspace owner or accountant to change module settings.' },
      workspaceMissing,
    ],
  },
};

export const workspaceOpeningBalancesInput = z.object({
  date: isoDayShape,
  balances: z.array(z.object({
    accountId: nonempty.max(127),
    amountCents: integer,
  }).strict()).max(300),
}).strict();
type WorkspaceOpeningBalancesInput = z.output<typeof workspaceOpeningBalancesInput>;
type OpeningBalanceCommandResult = Awaited<ReturnType<typeof recordOpeningBalancesInTransaction>>;

export const workspaceOpeningBalancesCommand: CommandDefinition<typeof workspaceOpeningBalancesInput, OpeningBalanceCommandResult> = {
  name: 'workspace.openingbalances', apiKeyScope: 'write:workspaces',
  input: workspaceOpeningBalancesInput,
  roles: ACCOUNTANTS,
  dated: 'date',
  async handler(ctx, tx, input: WorkspaceOpeningBalancesInput) {
    const openingInput: OpeningBalancesInput = {
      workspaceId: ctx.workspaceId,
      uid: ctx.actor,
      email: ctx.email,
      ...input,
    };
    return recordOpeningBalancesInTransaction(ctx.db, tx, openingInput);
  },
  async preview(ctx, input) {
    const entry = await previewOpeningBalances(ctx.db, {
      workspaceId: ctx.workspaceId,
      uid: ctx.actor,
      email: ctx.email,
      ...input,
    });
    return {
      title: `Record opening balances on ${input.date}`,
      lines: [
        `${entry.lines.length} account line${entry.lines.length === 1 ? '' : 's'}`,
        `${formatMoney(entry.debitsCents, booksCurrency(ctx.workspace))} debited; ${formatMoney(entry.creditsCents, booksCurrency(ctx.workspace))} credited`,
        `${formatMoney(entry.equityCents, booksCurrency(ctx.workspace))} to Opening Balance Equity`,
      ],
      accounts: entry.lines.map(line => ({
        accountId: line.accountId,
        accountName: line.accountName,
        amountCents: line.amountCents,
        description: line.description,
      })),
    };
  },
  audit(input, result) {
    const summary = openingBalanceAuditSummary(input, result);
    return {
      action: summary.action,
      entityType: summary.entityType,
      entityId: summary.entityId,
      description: summary.description,
      details: summary.details,
    };
  },
  risk: 'normal',
  describe: {
    sentence: 'Post the workspace’s starting balance-sheet amounts as one balanced opening entry on the selected date; receivables and payables come from their unpaid documents instead.',
    example: { date: '2026-01-01', balances: [{ accountId: 'account_cash', amountCents: 125000 }, { accountId: 'account_loan', amountCents: 30000 }] },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A balance is not a whole-cent amount, an account is duplicated, or an account cannot hold an opening balance.', next: 'Use one eligible balance-sheet account per line and whole cents; load receivables and payables from unpaid invoices and bills.' },
      { code: 'PERIOD_LOCKED', when: 'The start date is in a locked period.', next: 'Choose a date after the workspace period lock.' },
      { code: 'CONFLICT', when: 'Opening balances have already been recorded.', next: 'Reverse the existing opening entry in the ledger before recording a replacement.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner or accountant.', next: 'Ask a workspace owner or accountant to set up the books.' },
      { code: 'INVALID_INPUT', when: 'The workspace has no active Opening Balance Equity account, or an amount or account cannot be used for an opening balance.', next: 'Add an active Opening Balance Equity account and choose eligible balance-sheet accounts.' },
      { code: 'WORKSPACE_NOT_FOUND', when: 'The named workspace no longer exists.', next: 'Choose an existing workspace.' },
    ],
  },
};

export const workspaceSetupCompleteInput = z.object({}).strict();
type WorkspaceSetupCompleteResult = Awaited<ReturnType<typeof completeSetupInTransaction>>;

export const workspaceSetupCompleteCommand: CommandDefinition<typeof workspaceSetupCompleteInput, WorkspaceSetupCompleteResult> = {
  name: 'workspace.setupcomplete', apiKeyScope: 'write:workspaces',
  input: workspaceSetupCompleteInput,
  roles: ACCOUNTANTS,
  async handler(ctx, tx) {
    return completeSetupInTransaction(ctx.db, tx, { workspaceId: ctx.workspaceId, uid: ctx.actor });
  },
  async preview(ctx) {
    return {
      title: ctx.workspace.setupCompletedAt ? 'Workspace setup is already complete' : 'Finish workspace setup',
      lines: [ctx.workspace.setupCompletedAt ? 'No change will be made' : 'Mark this workspace as ready to use'],
    };
  },
  audit(_input, result) {
    if (!result.changed) return null;
    return {
      action: 'WORKSPACE_SETUP_COMPLETED',
      entityType: 'workspace',
      entityId: result.workspaceId,
      description: 'Workspace setup completed without opening balances',
    };
  },
  risk: 'normal',
  describe: {
    sentence: 'Finish first-run setup when the workspace is starting from zero; do not use this if you need to record opening balances.',
    example: {},
    refusals: [
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner or accountant.', next: 'Ask a workspace owner or accountant to finish setup.' },
      workspaceMissing,
    ],
  },
};

export const workspaceRetentionInput = RetentionSettingsSchema;
type WorkspaceRetentionInput = z.output<typeof workspaceRetentionInput>;
type RetentionCommandResult = Awaited<ReturnType<typeof updateRetentionInTransaction>>;

export const workspaceRetentionCommand: CommandDefinition<typeof workspaceRetentionInput, RetentionCommandResult> = {
  name: 'workspace.retention', apiKeyScope: 'write:workspaces',
  input: workspaceRetentionInput,
  roles: OWNERS,
  async handler(ctx, tx, input: WorkspaceRetentionInput) {
    return updateRetentionInTransaction(ctx.db, tx, {
      workspaceId: ctx.workspaceId, uid: ctx.actor, settings: input,
    });
  },
  async preview(ctx, input) {
    const current = retentionFor(ctx.workspace);
    const changes = (Object.keys(input) as Array<keyof WorkspaceRetentionInput>)
      .filter(key => input[key] !== current[key])
      .map(key => `${key}: ${current[key]} → ${input[key]}`);
    return {
      title: 'Update workspace retention and legal hold',
      lines: changes.length ? changes : ['No retention settings will change'],
    };
  },
  audit(_input, result) {
    const summary = retentionAuditSummary(result);
    return {
      action: summary.action,
      entityType: summary.entityType,
      entityId: summary.entityId,
      description: summary.description,
      details: summary.details,
    };
  },
  inverse(_input, result) {
    return { command: 'workspace.retention', input: result.before };
  },
  risk: 'normal',
  describe: {
    sentence: 'Set workspace log-retention periods, deletion recovery window, and legal hold; do not use this to change accounting-record retention or delete business records.',
    example: { deletionGraceDays: 60, emailLogDays: 90, errorLogDays: 30, legalHold: false },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A retention period is outside its allowed range or an unsupported field is supplied.', next: 'Use whole-day values within the documented limits and set emailLogDays to 0 to keep the email log indefinitely.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not the workspace owner.', next: 'Ask the workspace owner to change retention settings.' },
      workspaceMissing,
    ],
  },
};

export const workspaceNextNumberInput = z.object({
  type: z.enum(NUMBERED_TYPES as unknown as [NumberedType, ...NumberedType[]]),
  entityId: trimmedNonempty.max(64).regex(/^[\p{L}\p{N}._:-]+$/u, 'Use letters, digits and . _ : -').optional(),
  language: z.enum(LANGUAGES).optional(),
  /** Read the next free number without reserving it (the invoice form's provisional number). */
  preview: z.literal(true).optional(),
}).strict();
type WorkspaceNextNumberInput = z.output<typeof workspaceNextNumberInput>;
type WorkspaceNextNumberResult = { type: NumberedType; number: string; preview?: true };

function numberingDate(): string {
  return formatTzDate();
}

export const workspaceNextNumberCommand: CommandDefinition<typeof workspaceNextNumberInput, WorkspaceNextNumberResult> = {
  name: 'workspace.nextnumber', apiKeyScope: 'write:workspaces',
  input: workspaceNextNumberInput,
  roles: WRITERS,
  async handler(ctx, tx, input: WorkspaceNextNumberInput) {
    const today = numberingDate();
    if (input.preview) {
      const nsDocRef = ctx.db.collection('numberingSeries').doc(numberingDocId(ctx.workspaceId, input.type, input));
      const documents = { invoice: 'invoices', bill: 'bills', estimate: 'estimates', creditNote: 'creditNotes', vendorCredit: 'vendorCredits', payment: 'payments' }[input.type];
      const [nsSnap, allSeriesSnap, docsSnap] = await Promise.all([
        tx.get(nsDocRef),
        tx.get(ctx.db.collection('numberingSeries').where('workspaceId', '==', ctx.workspaceId)),
        tx.get(ctx.db.collection(documents).where('workspaceId', '==', ctx.workspaceId)),
      ]);
      const series = resolveSeries(input.type, nsSnap.exists ? nsSnap.data() || {} : undefined, ctx.workspace, today, input);
      const peerNext = allSeriesSnap.docs.reduce((max, d) => {
        const data = d.data() || {};
        return d.id !== nsDocRef.id && data.type === input.type && data.prefix === series.prefix && typeof data.nextNumber === 'number'
          ? Math.max(max, data.nextNumber) : max;
      }, 0);
      const used = new Set(docsSnap.docs.map(d => String(d.data().number || '')));
      let next = Math.max(series.nextNumber, peerNext);
      while (used.has(formatDocumentNumber({ ...series, nextNumber: next })) || used.has(`${series.prefix}${next}`)) next++;
      return { type: input.type, number: formatDocumentNumber({ ...series, nextNumber: next }), preview: true };
    }
    const number = await allocateInTransaction(ctx.db, tx, ctx.workspaceId, input.type, today, input);
    return { type: input.type, number };
  },
  async preview(ctx, input) {
    const today = numberingDate();
    const stored = await ctx.db.collection('numberingSeries').doc(numberingDocId(ctx.workspaceId, input.type, input)).get();
    const series = resolveSeries(input.type, stored.data(), ctx.workspace, today, input);
    return {
      title: `Preview the next ${input.type} number`,
      lines: [formatDocumentNumber(series), 'Preview only; execution reserves this number.'],
    };
  },
  audit(_input, result) {
    if (result.preview) return null;
    return {
      action: 'DOCUMENT_NUMBER_ALLOCATED',
      entityType: 'numberingSeries',
      entityId: result.type,
      description: `Reserved ${result.type} number ${result.number}`,
      details: { type: result.type, number: result.number },
    };
  },
  risk: 'normal',
  describe: {
    sentence: 'Reserve the next number in a document series; do not execute it merely to preview a number, because unused allocations remain consumed.',
    example: { type: 'invoice' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The requested document type is not a supported numbering series.', next: `Choose one of: ${NUMBERED_TYPES.join(', ')}.` },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner, accountant, or bookkeeper.', next: 'Ask a workspace bookkeeper or above to reserve a document number.' },
      workspaceMissing,
    ],
  },
};

export const workspaceStandardCostingInput = z.object({
  enabled: z.boolean(),
  /** the account the purchase-price variance posts to; required when turning standard costing on */
  varianceAccountId: trimmedId200.optional(),
}).strict().refine(input => !input.enabled || Boolean(input.varianceAccountId), {
  message: 'Turning standard costing on needs the purchase-price variance account.',
});
type WorkspaceStandardCostingInput = z.output<typeof workspaceStandardCostingInput>;
export type StandardCostingResult = { before: { enabled: boolean; varianceAccountId: string } | null; standardCosting: { enabled: boolean; varianceAccountId: string } };

/**
 * M-21 step 2, workspace setting: post receipts and sales at the item's standard cost. While it is on, a bill
 * with item lines debits Inventory at quantity × standard and posts the difference (actual − standard) to the
 * variance account, and an invoice relieves stock at the standard. Off by default: the books keep valuing stock
 * at the moving average and the standard-cost report stays a comparison (docs/FOR_YOU.md #54).
 */
export const workspaceStandardCostingCommand: CommandDefinition<typeof workspaceStandardCostingInput, StandardCostingResult> = {
  name: 'workspace.standardcosting', apiKeyScope: 'write:workspaces',
  input: workspaceStandardCostingInput,
  roles: ACCOUNTANTS,
  async handler(ctx, tx, input: WorkspaceStandardCostingInput) {
    const before = (ctx.workspace.standardCosting as { enabled: boolean; varianceAccountId: string } | undefined) || null;
    if (input.enabled) {
      const varianceSnap = await tx.get(ctx.db.collection('chartAccounts').doc(input.varianceAccountId || ''));
      const variance = varianceSnap.data() as { workspaceId?: string } | undefined;
      if (!varianceSnap.exists || variance?.workspaceId !== ctx.workspaceId) {
        throw Object.assign(new HttpError('The purchase-price variance account is not in this workspace chart of accounts.', 400), { code: 'INVALID_INPUT' });
      }
      // M-21 step 2: the variance is the difference between what a receipt cost and its standard, booked
      // beside Inventory; booking it to Inventory itself would fold the difference into the stock value
      // (the receipt would debit Inventory twice and the stock metadata would carry only the standard)
      if (resolveAccountRole(variance as Parameters<typeof resolveAccountRole>[0]) === 'inventory') {
        throw Object.assign(new HttpError('The purchase-price variance account cannot be the Inventory account.', 400), { code: 'INVALID_INPUT' });
      }
    }
    // M-21 step 2: switching the carrying basis (on or off) with stock on hand whose cost differs from its
    // standard leaves Inventory and the stock out of step — on, the stock would be relieved at the standard
    // while still carried at its own cost; off, the sale would relieve at the actual cost while the books
    // carry it at the standard. The transition is refused until the stock is reconciled either way.
    if (before?.enabled !== input.enabled) {
      const stock = await tx.get(ctx.db.collection('inventory').where('workspaceId', '==', ctx.workspaceId));
      const drifted = (stock as unknown as { docs: Array<{ data(): Record<string, unknown> | undefined }> }).docs
        .map(d => d.data() || {})
        .filter(item => {
          const onHand = Number(item.quantityAtHand) || 0;
          const standard = validStandardCost(item.standardCostCents);
          // M-21 step 2: all nonzero stock (including negative, from selling below zero) must be
          // reconciled before the carrying basis changes, or the transition leaves Inventory out of step
          return onHand !== 0 && standard !== null && Math.round(Number(item.unitCostCents) || 0) !== standard;
        });
      if (drifted.length > 0) {
        const turning = input.enabled ? 'on' : 'off';
        throw Object.assign(new HttpError(`${drifted.length} item(s) hold stock at a cost other than their standard. Reconcile them (sell the stock down or adjust it on Inventory) before turning standard-cost posting ${turning}.`, 409), { code: 'CONFLICT' });
      }
    }
    const standardCosting = { enabled: input.enabled, varianceAccountId: input.varianceAccountId || before?.varianceAccountId || '' };
    tx.update(ctx.db.collection('workspaces').doc(ctx.workspaceId), { standardCosting });
    return { before, standardCosting };
  },
  async preview(ctx, input: WorkspaceStandardCostingInput) {
    const current = ctx.workspace.standardCosting as { enabled: boolean; varianceAccountId: string } | undefined;
    const next = { enabled: input.enabled, varianceAccountId: input.varianceAccountId || current?.varianceAccountId || '' };
    return {
      title: 'Change standard-cost posting',
      lines: [
        `Standard-cost posting: ${current?.enabled ? 'on' : 'off'} → ${next.enabled ? 'on' : 'off'}`,
        ...(next.enabled ? [`Purchase-price variance account: ${next.varianceAccountId}`] : []),
      ],
    };
  },
  audit(input: WorkspaceStandardCostingInput, result: StandardCostingResult) {
    const was = result.before?.enabled ? 'on' : 'off';
    const now = result.standardCosting.enabled ? 'on' : 'off';
    return {
      action: result.before?.enabled ? 'STANDARD_COSTING_UPDATED' : 'STANDARD_COSTING_SET',
      entityType: 'workspaces',
      entityId: result.standardCosting.enabled ? `standard-costing:${result.standardCosting.varianceAccountId}` : 'standard-costing',
      description: `Standard-cost posting ${was} → ${now}${input.enabled && result.standardCosting.varianceAccountId ? ` (variance account ${result.standardCosting.varianceAccountId})` : ''}`,
    };
  },
  inverse(_input: WorkspaceStandardCostingInput, result: StandardCostingResult) {
    return {
      command: 'workspace.standardcosting',
      input: result.before
        ? { enabled: result.before.enabled, varianceAccountId: result.before.varianceAccountId }
        : { enabled: false },
    };
  },
  risk: 'normal',
  describe: {
    sentence: 'Turn standard-cost posting on or off for the workspace and name the account the variance posts to.',
    example: { enabled: true, varianceAccountId: 'acct_purchase_variance' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'Turned on without the variance account, or the account is not in the chart.', next: 'Choose the variance account and pass its id.' },
      { code: 'CONFLICT', when: 'Stock is on hand at a cost other than its standard.', next: 'Reconcile the stock before turning standard costing on.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner or accountant.', next: 'Ask an owner or accountant to change it.' },
      workspaceMissing,
    ],
  },
};
