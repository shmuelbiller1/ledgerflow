import { z } from 'zod';
import {
  buildLeaseAmortizationSchedule,
  computeDeferredRevenueSlice,
  type LeaseScheduleLine,
} from '../../domain/accounting';
import { defineExtensionManifest } from '../contract';

export const verticalAccountingSettingsSchema = z.object({
  defaultAnnualDiscountRatePercent: z.number().min(0).max(50).default(5.5),
  autoRecordScheduleState: z.boolean().default(true),
});

export type VerticalAccountingSettings = z.infer<typeof verticalAccountingSettingsSchema>;

export function summarizeLeaseSchedule(
  paymentsCents: readonly number[],
  annualDiscountRate: number,
): { pvAmountCents: number; totalInterestCents: number; schedule: LeaseScheduleLine[] } {
  const schedule = buildLeaseAmortizationSchedule(paymentsCents, annualDiscountRate);
  const pvAmountCents = schedule[0]?.openingLiabilityCents ?? 0;
  const totalInterestCents = schedule.reduce((sum, row) => sum + row.interestCents, 0);
  return { pvAmountCents, totalInterestCents, schedule };
}

export const verticalAccountingManifest = defineExtensionManifest({
  id: 'vertical-accounting',
  version: '1.0.0',
  meta: {
    label: { en: 'Lease & Revenue Compliance', he: 'חכירות והכרה בהכנסה' },
    description: {
      en: 'ASC 842 right-of-use lease capitalization and ASC 606 deferred revenue recognition.',
      he: 'היוון חכירות (ASC 842) והכרה מדורגת בהכנסה נדחית (ASC 606).',
    },
    category: 'compliance',
    defaultEnabled: true,
    defaultForNewWorkspace: false,
    recordCountCollection: 'extensionRecords',
  },
  businessTypes: ['realestate', 'service', 'construction'],
  settingsSchema: verticalAccountingSettingsSchema,
  customFields: [
    {
      key: 'leaseContractRef',
      target: 'transaction',
      label: { en: 'Lease Contract Reference', he: 'מספר חוזה חכירה' },
      schema: z.string().trim().max(120),
    },
    {
      key: 'performanceObligationCode',
      target: 'invoice',
      label: { en: 'Performance Obligation Code', he: 'קוד מחויבות ביצוע' },
      schema: z.string().trim().max(80),
    },
  ],
  reports: [
    {
      id: 'ext-lease-schedule-preview',
      label: { en: 'ASC 842 Lease Liability Schedule', he: 'לוח התחייבות חכירה ASC 842' },
      category: 'compliance',
      compute: summarizeLeaseSchedule as unknown as (...args: never[]) => unknown,
    },
    {
      id: 'ext-deferred-revenue-slice',
      label: { en: 'ASC 606 Deferred Revenue Slice', he: 'מנת הכנסה נדחית ASC 606' },
      category: 'compliance',
      compute: computeDeferredRevenueSlice as unknown as (...args: never[]) => unknown,
    },
  ],
  views: {
    recordTabs: [
      {
        id: 'compliance-schedule',
        entity: 'invoice',
        label: { en: 'Revenue Schedule', he: 'לוח הכרה בהכנסה' },
      },
    ],
    recordActions: [
      {
        id: 'recognize-deferred-revenue',
        entity: 'invoice',
        label: { en: 'Recognize Deferred Revenue', he: 'הכרה בהכנסה נדחית' },
        commandName: 'revenue.recognize',
      },
    ],
  },
});
