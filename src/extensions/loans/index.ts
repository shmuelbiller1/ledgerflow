import { defineExtension } from '../contract';
import { decodeExtensionKeySegment, safeExtensionKeySegment } from '../runtime';
import { loanPaymentCommand, loanPaymentInput, type LoanPaymentRecorded } from './loansCommands';
import { loansManifest, loansSettingsSchema, type LoansExtensionSettings } from './manifest';

export const loansExtension = defineExtension({
  ...loansManifest,
  commands: [loanPaymentCommand],
  remapRecordKey(key, rawValue, remapId) {
    const parts = key.split(':');
    if (parts[0] === 'payment' && parts.length === 3 && parts[1]) {
      const origLoanId = typeof rawValue?.loanId === 'string'
        ? rawValue.loanId
        : decodeExtensionKeySegment(parts[1]);
      const mappedLoanId = remapId(origLoanId);
      if (mappedLoanId !== undefined) {
        return `payment:${safeExtensionKeySegment(mappedLoanId)}:${parts[2]}`;
      }
    }
    return key;
  },
  eventHandlers: [
    {
      id: 'loans.trackPostedLoanActivity',
      eventTypes: ['journal.posted', 'command.committed'],
      async handle(envelope, ctx) {
        if (envelope.entityType !== 'loans') return;
        await ctx.putExtensionRecord(`lastActivity:${envelope.id}`, {
          eventId: envelope.id,
          occurredAt: envelope.occurredAt,
          commandName: envelope.commandName,
        });
      },
    },
  ],
});

export { loanPaymentCommand, loanPaymentInput, loansManifest, loansSettingsSchema };
export type { LoanPaymentRecorded, LoansExtensionSettings };
