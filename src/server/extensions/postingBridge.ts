/**
 * Server-side posting bridge for `EXT-1` capability-scoped extensions.
 *
 * Keeps `src/extensions/**` completely free of direct `ledgerDoor` or `src/server/db/**` imports
 * while routing any `extCtx.postBalancedLedgerEntry(...)` call through `journalDocumentService`
 * (period-lock verification, minor-unit balanced-entry validation, and atomic audit logging).
 */
import { nonempty, optionalText, z } from '../../lib/validation';
import {
  registerExtensionPostingPort,
  type ExtensionBalancedEntrySpec,
} from '../../extensions/runtime';
import type { CommandContext } from '../commands/types';
import { directoryAuthorityOf } from '../../areas/platform/server/platformAdminDirectory';
import type { Transaction } from '../db/firestore';
import {
  postJournalDocumentInTransaction,
  prepareJournalDocument,
  type JournalDocumentSpec,
} from '../services/journalDocumentService';

const _bridgeInputSchema = z.object({
  workspaceId: nonempty,
  date: optionalText,
});

let initialized = false;

export function ensureExtensionPostingBridge(): void {
  if (initialized) return;
  initialized = true;
  registerExtensionPostingPort({
    async postBalancedEntry(
      ctx: CommandContext,
      tx: Transaction,
      extensionId: string,
      spec: ExtensionBalancedEntrySpec,
    ): Promise<{ transactionId: string }> {
      const netCents = spec.lines.reduce((sum, line) => sum + line.amountCents, 0);
      const grossDebitCents = spec.lines
        .filter(line => line.amountCents > 0)
        .reduce((sum, line) => sum + line.amountCents, 0);
      if (spec.lines.length < 2 || netCents !== 0 || grossDebitCents <= 0) {
        throw new Error(`Extension "${extensionId}" attempted to post an unbalanced or empty entry`);
      }

      const docSpec: JournalDocumentSpec<typeof _bridgeInputSchema> = {
        operationType: spec.operationType,
        legacyPrefix: `ext_${extensionId.replace(/[^a-z0-9]/gi, '_')}`,
        message: 'Extension ledger entry posted.',
        description: () => spec.description,
        totalAmountCents: () => grossDebitCents,
        lines: () => spec.lines.map(line => ({
          accountId: line.accountId,
          amountCents: line.amountCents,
          description: line.description || spec.description,
        })),
        audit: {
          action: spec.auditAction,
          details: (_input, txDate) => ({
            description: spec.description,
            extensionId,
            date: txDate,
            ...(spec.auditDetails || {}),
          }),
        },
      };

      const caller = { ...directoryAuthorityOf(ctx.user), uid: ctx.actor, ...(ctx.email !== undefined ? { email: ctx.email } : {}) };
      const input = { workspaceId: ctx.workspaceId, ...(spec.date ? { date: spec.date } : {}) };
      const prepared = await prepareJournalDocument(ctx.db, docSpec, input, caller);
      const posted = await postJournalDocumentInTransaction(ctx.db, docSpec, input, caller, prepared, tx);
      return { transactionId: posted.transactionId };
    },
  });
}
