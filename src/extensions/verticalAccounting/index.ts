import { defineExtension } from '../contract';
import {
  summarizeLeaseSchedule,
  verticalAccountingManifest,
  verticalAccountingSettingsSchema,
  type VerticalAccountingSettings,
} from './manifest';
import {
  leaseCapitalizeCommand,
  leaseCapitalizeInput,
  leaseCapitalizeSpec,
  leaseRevenueRecognizeSpec,
  revenueRecognizeCommand,
  revenueRecognizeInput,
  VERTICAL_ACCOUNTING_COMMANDS,
  type LeaseCapitalizeInput,
} from './verticalAccountingCommands';

export const verticalAccountingExtension = defineExtension({
  ...verticalAccountingManifest,
  commands: VERTICAL_ACCOUNTING_COMMANDS,
  eventHandlers: [
    {
      id: 'vertical-accounting.trackInvoiceDeferredFlag',
      eventTypes: ['invoice.posted'],
      async handle(envelope, ctx) {
        await ctx.putExtensionRecord(`invoicePosted:${envelope.id}`, {
          eventId: envelope.id,
          occurredAt: envelope.occurredAt,
          commandName: envelope.commandName,
        });
      },
    },
  ],
});

export {
  leaseCapitalizeCommand,
  leaseCapitalizeInput,
  leaseCapitalizeSpec,
  leaseRevenueRecognizeSpec,
  revenueRecognizeCommand,
  revenueRecognizeInput,
  summarizeLeaseSchedule,
  VERTICAL_ACCOUNTING_COMMANDS,
  verticalAccountingManifest,
  verticalAccountingSettingsSchema,
};
export type { LeaseCapitalizeInput, VerticalAccountingSettings };
