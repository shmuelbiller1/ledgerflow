import { defineExtension } from '../contract';
import { decodeExtensionKeySegment, safeExtensionKeySegment } from '../runtime';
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
  remapRecordKey(key, rawValue, remapId) {
    const parts = key.split(':');
    if (parts[0] === 'leaseTx' && parts.length === 2 && parts[1]) {
      const origTxId = typeof rawValue?.transactionId === 'string'
        ? rawValue.transactionId
        : decodeExtensionKeySegment(parts[1]);
      const mappedTxId = remapId(origTxId);
      return mappedTxId !== undefined ? `leaseTx:${safeExtensionKeySegment(mappedTxId)}` : key;
    }
    if (parts[0] === 'revenue' && parts.length === 3 && parts[2]) {
      const hasExplicitPeriod = typeof rawValue?.periodId === 'string' && rawValue.periodId.length > 0;
      if (!hasExplicitPeriod) {
        const origTxId = typeof rawValue?.transactionId === 'string'
          ? rawValue.transactionId
          : decodeExtensionKeySegment(parts[2]);
        const mappedTxId = remapId(origTxId);
        if (mappedTxId !== undefined) {
          return `revenue:${parts[1]}:${safeExtensionKeySegment(mappedTxId)}`;
        }
      }
    }
    return key;
  },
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
