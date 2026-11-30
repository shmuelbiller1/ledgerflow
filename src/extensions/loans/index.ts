import { defineExtension } from '../contract';
import { loanPaymentCommand, loanPaymentInput, type LoanPaymentRecorded } from './loansCommands';
import { loansManifest, loansSettingsSchema, type LoansExtensionSettings } from './manifest';

export const loansExtension = defineExtension({
  ...loansManifest,
  commands: [loanPaymentCommand],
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
