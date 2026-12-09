import { OWNERS } from './types';
import { z, optionalNonempty, optionalBool, optionalTrimmedLabel120 } from '../../lib/validation';

import {
  backfillWorkspacePaymentAllocations,
  backfillWorkspacePaymentAllocationsInTx,
  type BackfillWorkspaceResult,
} from '../services/allocationBackfillService';
import type { CommandDefinition } from './types';

export const paymentLedgerBackfillInput = z
  .object({
    workspaceId: optionalNonempty,
    dryRun: optionalBool,
    backfillRunId: optionalTrimmedLabel120,
  })
  .strict();

export const paymentLedgerBackfillCommand: CommandDefinition<
  typeof paymentLedgerBackfillInput,
  BackfillWorkspaceResult
> = {
  name: 'workspace.paymentledger.backfill',
  apiKeyScope: 'write:workspaces',
  input: paymentLedgerBackfillInput,
  roles: OWNERS,
  async handler(ctx, tx, input) {
    return backfillWorkspacePaymentAllocationsInTx(ctx.db, tx, {
      workspaceId: ctx.workspaceId,
      actorUid: ctx.user.uid,
      dryRun: input.dryRun,
      backfillRunId: input.backfillRunId,
    });
  },
  async preview(ctx, input) {
    const previewRes = await backfillWorkspacePaymentAllocations(ctx.db, {
      workspaceId: ctx.workspaceId,
      actorUid: ctx.user.uid,
      dryRun: true,
      backfillRunId: input.backfillRunId,
    });
    return {
      title: 'Backfill payment settlement ledger',
      lines: [
        `Create ${previewRes.createdCount} missing paymentAllocations rows (${previewRes.skippedExistingCount} already present)`,
        previewRes.allDocumentsReconciled
          ? 'All issued invoices and bills reconcile against paymentAllocations'
          : `${previewRes.unmatchedResiduals.length} document(s) retain unexplained settlement residuals${previewRes.invalidTargets.length > 0 ? ` (${previewRes.invalidTargets.length} invalid target allocation(s) skipped)` : ''}`,
      ],
    };
  },
  audit(input, result) {
    return {
      action: 'PAYMENT_LEDGER_BACKFILLED',
      entityType: 'workspace',
      entityId: result.workspaceId,
      description: input.dryRun
        ? `Dry-run payment-ledger backfill (${result.createdCount} candidate rows)`
        : `Backfilled ${result.createdCount} payment-ledger rows (run ${result.backfillRunId})`,
    };
  },
  risk: 'normal',
  describe: {
    sentence:
      'Backfill missing immutable paymentAllocations rows for pre-ledger payments, write-offs, deposits, and manual document settlements.',
    example: { dryRun: true },
    refusals: [
      {
        code: 'ROLE_REQUIRED',
        when: 'The caller is not a workspace owner.',
        next: 'Ask a workspace owner to run the payment-ledger backfill.',
      },
    ],
  },
};
