import { trimmedNonempty, trimmedText, integer, z } from '../../lib/validation';
import { HttpError } from '../../server/auth/requestUser';
import type { CommandContext, CommandDefinition } from '../../server/commands/types';
import { createExtensionContext, safeExtensionKeySegment, type ExtensionContext } from '../runtime';
import { loansManifest } from './manifest';

const idSchema = trimmedNonempty.max(200).refine(id => !id.includes('/'), 'Id cannot contain a slash');
const text = (max: number) => trimmedText.max(max);

export const loanPaymentInput = z.object({
  loanId: idSchema,
  /** which instalment of the schedule this settles, counted from 1 */
  installment: integer.min(1).max(600),
  /** the day the money moved; the same date the entry carries */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date is YYYY-MM-DD'),
  /** the entry that posted it, so the payment can be traced back to the ledger */
  transactionId: text(200).optional(),
}).strict();

type PaymentInput = z.output<typeof loanPaymentInput>;
type LoanRow = Record<string, unknown> & {
  id?: string;
  payments?: Array<{ installment: number; date: string; transactionId?: string }>;
};
export type LoanPaymentRecorded = { loanId: string; installment: number; payments: number; created: boolean };

/** Whether one of these payments was made. One whose entry was reversed was not: recording it again takes its place. */
async function stillPaid(ext: Pick<ExtensionContext, 'readWorkspaceRecord'>, noted: NonNullable<LoanRow['payments']>): Promise<boolean> {
  const entries = await Promise.all(noted.map(payment => (payment.transactionId ? ext.readWorkspaceRecord('transactions', payment.transactionId) : null)));
  return entries.some(entry => !entry?.reversalEventId);
}

export const loanPaymentCommand: CommandDefinition<typeof loanPaymentInput, LoanPaymentRecorded> = {
  name: 'loan.payment',
  apiKeyScope: 'write:transactions',
  input: loanPaymentInput,
  roles: ['owner', 'accountant', 'bookkeeper'],
  async handler(ctx: CommandContext, tx, input: PaymentInput) {
    const ext = createExtensionContext(ctx, tx, loansManifest);
    const owned = await ext.getOwnedRecord<LoanRow>('loans', input.loanId);
    if (!owned) {
      throw Object.assign(new HttpError('This loan is not in the selected workspace.', 404), { code: 'NOT_FOUND' });
    }
    const payments = Array.isArray(owned.data.payments) ? owned.data.payments : [];
    const noted = payments.filter(payment => payment.installment === input.installment);
    if (await stillPaid(ext, noted)) {
      throw Object.assign(new HttpError(
        `Instalment ${input.installment} of this loan is already recorded; nothing was added.`,
        409,
      ), { code: 'CONFLICT' });
    }
    const nowIso = new Date().toISOString();
    const next = [...payments.filter(payment => !noted.includes(payment)), {
      installment: input.installment,
      date: input.date,
      ...(input.transactionId ? { transactionId: input.transactionId } : {}),
    }];
    ext.updateOwnedRecord('loans', owned.ref, { payments: next, updatedAt: nowIso });
    if (ext.settings.trackInstallmentLedgerLinks) {
      await ext.store.put(
        `payment:${safeExtensionKeySegment(input.loanId)}:${input.installment}`,
        {
          loanId: input.loanId,
          installment: input.installment,
          date: input.date,
          ...(input.transactionId ? { transactionId: input.transactionId } : {}),
          recordedBy: ext.actor,
        },
        nowIso,
      );
    }
    return { loanId: input.loanId, installment: input.installment, payments: next.length, created: true };
  },
  async preview(ctx: CommandContext, input: PaymentInput) {
    const ext = createExtensionContext(ctx, null, loansManifest);
    const existing = (await ext.readWorkspaceRecord('loans', input.loanId)) as LoanRow | null;
    if (!existing) {
      throw new HttpError('This loan is not in the selected workspace.', 404);
    }
    const recorded = await stillPaid(ext, (existing.payments || []).filter(payment => payment.installment === input.installment));
    return {
      title: `Record instalment ${input.installment}`,
      lines: [input.date, recorded ? 'This instalment is already recorded' : 'The schedule line is marked paid'],
    };
  },
  audit(_input: PaymentInput, result: LoanPaymentRecorded) {
    return {
      action: 'LOAN_PAYMENT_RECORDED',
      entityType: 'loans',
      entityId: result.loanId,
      description: `Recorded instalment ${result.installment} of the loan ${result.loanId}`,
      details: { installment: result.installment, payments: result.payments },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Record that one instalment of a loan was paid, against the entry that posted it; do not use it to post the payment, which is a journal entry.',
    example: { loanId: 'loan_1', installment: 3, date: '2026-11-01', transactionId: 'tx_9' },
    refusals: [
      { code: 'CONFLICT', when: 'That instalment of this loan is already recorded.', next: 'Open the loan and check which instalments are still due.' },
      { code: 'NOT_FOUND', when: 'The loan is not in the selected workspace.', next: 'Reload the loans and choose one in this workspace.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper to record the payment.' },
      { code: 'EXTENSION_DISABLED', when: 'The Loans module is turned off for this workspace.', next: 'Enable Loans in Settings → Modules.' },
    ],
  },
};
