import { extensionsRows } from '../../locales/both/extensions';
import { trimmedText, z } from '../../lib/validation';
import {
  buildLeaseAmortizationSchedule,
  computeDeferredRevenueSlice,
  type LeaseScheduleLine,
} from '../../domain/accounting';
import { VERTICAL_ACCOUNTING_CATALOG_ENTRY } from '../catalog';
import { defineExtensionManifest } from '../contract';

export const verticalAccountingSettingsSchema = z.object({
  defaultAnnualDiscountRatePercent: z.number().min(0).max(50).default(5.5),
  autoRecordScheduleState: z.boolean().default(true),
});

export type VerticalAccountingSettings = z.infer<typeof verticalAccountingSettingsSchema>;

export function summarizeLeaseSchedule(
  paymentsCents: readonly number[],
  annualDiscountRatePercent: number,
): { pvAmountCents: number; totalInterestCents: number; schedule: LeaseScheduleLine[] } {
  // The manifest setting and public input are percentages (5.5 means 5.5%); the calculator
  // accepts a fractional rate (0.055). Convert at this boundary exactly once.
  const schedule = buildLeaseAmortizationSchedule(paymentsCents, annualDiscountRatePercent / 100);
  const pvAmountCents = schedule[0]?.openingLiabilityCents ?? 0;
  const totalInterestCents = schedule.reduce((sum, row) => sum + row.interestCents, 0);
  return { pvAmountCents, totalInterestCents, schedule };
}

export const verticalAccountingManifest = defineExtensionManifest({
  ...VERTICAL_ACCOUNTING_CATALOG_ENTRY,
  settingsSchema: verticalAccountingSettingsSchema,
  customFields: [
    {
      key: 'leaseContractRef',
      target: 'transaction',
      label: extensionsRows['manifest.customFields.leaseContractRef.label'],
      schema: trimmedText.max(120),
    },
    {
      key: 'performanceObligationCode',
      target: 'invoice',
      label: extensionsRows['manifest.customFields.performanceObligationCode.label'],
      schema: trimmedText.max(80),
    },
  ],
  reports: [
    {
      id: 'ext-lease-schedule-preview',
      label: extensionsRows['manifest.reports.ext-lease-schedule-preview.label'],
      category: 'compliance',
      compute: summarizeLeaseSchedule as unknown as (...args: never[]) => unknown,
    },
    {
      id: 'ext-deferred-revenue-slice',
      label: extensionsRows['manifest.reports.ext-deferred-revenue-slice.label'],
      category: 'compliance',
      compute: computeDeferredRevenueSlice as unknown as (...args: never[]) => unknown,
    },
  ],
});
