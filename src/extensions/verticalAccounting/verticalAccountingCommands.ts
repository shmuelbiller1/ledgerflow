import { optionalText, integer, z } from '../../lib/validation';
import type { AnyCommandDefinition, CommandDefinition } from '../../server/commands/types';
import {
  postJournalDocumentInTransaction,
  prepareJournalDocument,
  type JournalDocumentSpec,
  type PreparedJournalDocument,
} from '../../server/services/journalDocumentService';
import { createExtensionContext, safeExtensionKeySegment } from '../runtime';
import { verticalAccountingManifest } from './manifest';
import { directoryAuthorityOf } from '../../areas/platform/server/platformAdminDirectory';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD format');
const workspaceField = { workspaceId: z.string().min(1, 'workspaceId is required').optional() };

export const leaseCapitalizeInput = z.object({
  ...workspaceField,
  leaseName: optionalText,
  pvAmountCents: integer.positive('pvAmountCents must be a positive integer'),
  rouAssetAccountId: z.string().min(1, 'rouAssetAccountId is required'),
  leaseLiabilityAccountId: z.string().min(1, 'leaseLiabilityAccountId is required'),
  date: isoDate.optional(),
}).strict();

export type LeaseCapitalizeInput = z.output<typeof leaseCapitalizeInput>;

const LEASE_SPEC: JournalDocumentSpec<typeof leaseCapitalizeInput> = {
  operationType: 'LEASE_CAPITALIZE',
  legacyPrefix: 'lease',
  message: 'ASC 842 Lease capitalized successfully.',
  description: ({ leaseName }) => `ASC 842 Initial Recognition: ${leaseName || 'Operating Lease'}`,
  totalAmountCents: ({ pvAmountCents }) => pvAmountCents,
  lines: ({ pvAmountCents, rouAssetAccountId, leaseLiabilityAccountId }) => [
    { accountId: rouAssetAccountId, amountCents: pvAmountCents, description: 'Capitalize PV of lease payments' },
    { accountId: leaseLiabilityAccountId, amountCents: -pvAmountCents, description: 'Recognize lease liability' },
  ],
  operationId: ({ leaseName }) => (leaseName ? `lease_${leaseName.toLowerCase().replace(/[^a-z0-9]/g, '_')}` : undefined),
  audit: {
    action: 'LEASE_CAPITALIZED',
    details: ({ leaseName, pvAmountCents, rouAssetAccountId, leaseLiabilityAccountId }, txDate) => ({
      description: `Capitalized lease ${leaseName || 'Operating Lease'} (${pvAmountCents} cents) on ${txDate}`,
      leaseName: leaseName || 'Operating Lease',
      pvAmountCents,
      rouAssetAccountId,
      leaseLiabilityAccountId,
      date: txDate,
    }),
  },
};

export const leaseCapitalizeSpec = LEASE_SPEC;

export const leaseCapitalizeCommand: CommandDefinition<typeof leaseCapitalizeInput, { status: string; message: string; transactionId: string }> = {
  name: 'lease.capitalize',
  apiKeyScope: 'write:transactions',
  input: leaseCapitalizeInput,
  roles: ['owner', 'accountant', 'bookkeeper'],
  allowPlatformAdmin: true,
  dated: 'date',
  resolveDate(_ctx, input) { return input.date; },
  capacity: 'transactions',
  operationType: 'LEASE_CAPITALIZE',
  legacyKey: (workspaceId, operationId) => `${workspaceId}_lease_${operationId}`,
  defaultOperationId: (input) => LEASE_SPEC.operationId?.(input),
  prepare(ctx, input) {
    return prepareJournalDocument(ctx.db, LEASE_SPEC, withWorkspace(ctx.workspaceId, input), callerOf(ctx));
  },
  async handler(ctx, tx, input) {
    const ext = createExtensionContext(ctx, tx, verticalAccountingManifest);
    const posted = await postJournalDocumentInTransaction(
      ctx.db,
      LEASE_SPEC,
      withWorkspace(ctx.workspaceId, input),
      callerOf(ctx),
      ctx.prepared as PreparedJournalDocument,
      tx,
    );
    if (ext.settings.autoRecordScheduleState) {
      const leaseKey = input.leaseName
        ? `lease:${safeExtensionKeySegment(input.leaseName)}`
        : `leaseTx:${safeExtensionKeySegment(posted.transactionId)}`;
      await ext.store.put(leaseKey, {
        leaseName: input.leaseName || 'Operating Lease',
        pvAmountCents: input.pvAmountCents,
        rouAssetAccountId: input.rouAssetAccountId,
        leaseLiabilityAccountId: input.leaseLiabilityAccountId,
        transactionId: posted.transactionId,
        date: input.date || null,
      });
    }
    return posted;
  },
  async preview(_ctx, input) {
    const spec = LEASE_SPEC.lines(input);
    return {
      title: `Capitalize the lease ${input.leaseName || 'Operating Lease'}`,
      lines: [
        input.date ? `On ${input.date}` : 'On today',
        `Total ${input.pvAmountCents} cents`,
        ...spec.map(line => `${line.description}: ${line.amountCents} cents`),
      ],
      accounts: spec.map(line => ({ accountId: line.accountId, amountCents: line.amountCents, description: line.description })),
    };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Capitalise a lease under ASC 842, putting the present value of its payments on the balance sheet as an asset against a liability; do not use it to record the monthly lease payment — that is a bill or a journal entry.',
    example: { pvAmountCents: 1200000, rouAssetAccountId: 'acc_rou', leaseLiabilityAccountId: 'acc_lease', leaseName: 'Office 12B', date: '2026-01-01' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The amount is not a positive whole number of cents, or an account or the date is missing.', next: 'Send the present value in whole cents, both accounts and a YYYY-MM-DD date.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner, accountant or bookkeeper.', next: 'Ask a workspace owner to grant an appropriate role.' },
      { code: 'PERIOD_LOCKED', when: 'The posting date falls in a closed period.', next: 'Choose an open date or ask an owner to reopen the period.' },
      { code: 'EXTENSION_DISABLED', when: 'Lease & Revenue Compliance is turned off for this workspace.', next: 'Enable Lease & Revenue Compliance in Settings → Modules.' },
    ],
  },
};

export const revenueRecognizeInput = z.object({
  ...workspaceField,
  contractId: optionalText,
  periodId: optionalText,
  amountCents: integer.positive('amountCents must be a positive integer'),
  deferredAccountId: z.string().min(1, 'deferredAccountId is required'),
  revenueAccountId: z.string().min(1, 'revenueAccountId is required'),
  date: isoDate.optional(),
}).strict();

const REVENUE_SPEC: JournalDocumentSpec<typeof revenueRecognizeInput> = {
  operationType: 'REVENUE_RECOGNIZE',
  legacyPrefix: 'rev',
  message: 'Revenue recognized successfully (ASC 606 compliance).',
  description: ({ contractId, periodId }) => `ASC 606 Revenue Recognition for Contract ${contractId || 'Unknown'} (Period ${periodId || 'N/A'})`,
  totalAmountCents: ({ amountCents }) => amountCents,
  lines: ({ amountCents, deferredAccountId, revenueAccountId }) => [
    { accountId: deferredAccountId, amountCents, description: 'Recognized revenue - reducing liability' },
    { accountId: revenueAccountId, amountCents: -amountCents, description: 'Recognized revenue - increasing income' },
  ],
  operationId: ({ contractId, periodId }) => (contractId && periodId ? `${contractId}_${periodId}` : undefined),
  audit: {
    action: 'REVENUE_RECOGNIZED',
    details: ({ contractId, periodId, amountCents, deferredAccountId, revenueAccountId }, txDate) => ({
      description: `Recognized revenue for contract ${contractId || 'Unknown'} (${amountCents} cents) on ${txDate}`,
      contractId: contractId || null,
      periodId: periodId || null,
      amountCents,
      deferredAccountId,
      revenueAccountId,
      date: txDate,
    }),
  },
};

export const leaseRevenueRecognizeSpec = REVENUE_SPEC;

export const revenueRecognizeCommand: CommandDefinition<typeof revenueRecognizeInput, { status: string; message: string; transactionId: string }> = {
  name: 'revenue.recognize',
  apiKeyScope: 'write:transactions',
  input: revenueRecognizeInput,
  roles: ['owner', 'accountant', 'bookkeeper'],
  allowPlatformAdmin: true,
  dated: 'date',
  resolveDate(_ctx, input) { return input.date; },
  capacity: 'transactions',
  operationType: 'REVENUE_RECOGNIZE',
  legacyKey: (workspaceId, operationId) => `${workspaceId}_rev_${operationId}`,
  defaultOperationId: (input) => REVENUE_SPEC.operationId?.(input),
  prepare(ctx, input) {
    return prepareJournalDocument(ctx.db, REVENUE_SPEC, withWorkspace(ctx.workspaceId, input), callerOf(ctx));
  },
  async handler(ctx, tx, input) {
    const ext = createExtensionContext(ctx, tx, verticalAccountingManifest);
    const posted = await postJournalDocumentInTransaction(
      ctx.db,
      REVENUE_SPEC,
      withWorkspace(ctx.workspaceId, input),
      callerOf(ctx),
      ctx.prepared as PreparedJournalDocument,
      tx,
    );
    if (ext.settings.autoRecordScheduleState) {
      const revenueKey = `revenue:${safeExtensionKeySegment(input.contractId || '')}:${safeExtensionKeySegment(input.periodId || posted.transactionId)}`;
      await ext.store.put(revenueKey, {
        contractId: input.contractId || null,
        periodId: input.periodId || null,
        amountCents: input.amountCents,
        deferredAccountId: input.deferredAccountId,
        revenueAccountId: input.revenueAccountId,
        transactionId: posted.transactionId,
        date: input.date || null,
      });
    }
    return posted;
  },
  async preview(_ctx, input) {
    const spec = REVENUE_SPEC.lines(input);
    return {
      title: `Recognize revenue for contract ${input.contractId || 'Unknown'}`,
      lines: [
        input.date ? `On ${input.date}` : 'On today',
        `Total ${input.amountCents} cents`,
        ...spec.map(line => `${line.description}: ${line.amountCents} cents`),
      ],
      accounts: spec.map(line => ({ accountId: line.accountId, amountCents: line.amountCents, description: line.description })),
    };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Recognise revenue under ASC 606, moving an amount out of the deferred balance and into income; do not use it to invoice a customer — that is an invoice.',
    example: { amountCents: 250000, deferredAccountId: 'acc_deferred', revenueAccountId: 'acc_revenue', contractId: 'C-14', periodId: '2026-01', date: '2026-01-31' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The amount is not a positive whole number of cents, or an account or the date is missing.', next: 'Send the amount in whole cents, both accounts and a YYYY-MM-DD date.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner, accountant or bookkeeper.', next: 'Ask a workspace owner to grant an appropriate role.' },
      { code: 'PERIOD_LOCKED', when: 'The posting date falls in a closed period.', next: 'Choose an open date or ask an owner to reopen the period.' },
      { code: 'EXTENSION_DISABLED', when: 'Lease & Revenue Compliance is turned off for this workspace.', next: 'Enable Lease & Revenue Compliance in Settings → Modules.' },
    ],
  },
};

export const VERTICAL_ACCOUNTING_COMMANDS: AnyCommandDefinition[] = [
  leaseCapitalizeCommand,
  revenueRecognizeCommand,
];

function callerOf(ctx: { actor: string; email?: string; user: import('../../server/auth/requestUser').RequestUser }) {
  // Keep the directory marker and API-key scope: journal authorization must not turn a verified
  // request into an unmarked synthetic identity.
  return { ...directoryAuthorityOf(ctx.user), uid: ctx.actor, ...(ctx.email !== undefined ? { email: ctx.email } : {}) };
}

function withWorkspace<T extends { workspaceId?: string }>(workspaceId: string, input: T): T & { workspaceId: string } {
  return { ...input, workspaceId };
}
