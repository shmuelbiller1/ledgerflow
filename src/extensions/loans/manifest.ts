import { z } from 'zod';
import { computeLoanInstallmentBreakdown } from '../../domain/accounting';
import type { AlgorithmDefinition } from '../../lib/algorithms/types';
import { currencyDigits } from '../../lib/currencyMinorUnits';
import { formatCurrency } from '../../lib/moneyFormat';
import { defineExtensionManifest } from '../contract';

export const loansSettingsSchema = z.object({
  defaultCompoundingPeriodsPerYear: z.number().int().min(1).max(365).default(12),
  trackInstallmentLedgerLinks: z.boolean().default(true),
});

export type LoansExtensionSettings = z.infer<typeof loansSettingsSchema>;

export const loanInstallmentEstimatorAlgorithm: AlgorithmDefinition = {
  id: 'ext_loans_installment_split',
  name: 'Loan Installment Principal & Interest Split',
  description: 'Estimates next installment principal vs. interest in minor units for amortizing loans.',
  domain: 'treasury',
  inputs: [
    { key: 'principalMajorUnits', label: 'Remaining Principal', min: 0, max: 10_000_000, step: 100, defaultValue: 50_000 },
    { key: 'annualRatePercent', label: 'Annual Interest %', min: 0, max: 40, step: 0.25, defaultValue: 6.5 },
    { key: 'remainingMonths', label: 'Remaining Months', min: 1, max: 360, step: 1, defaultValue: 36 },
  ],
  compute(ctx, inputs) {
    const divisor = 10 ** currencyDigits(ctx.reportingCurrency);
    const split = computeLoanInstallmentBreakdown(
      Math.round(Number(inputs.principalMajorUnits || 0) * divisor),
      Number(inputs.annualRatePercent || 0),
      Math.max(1, Math.round(Number(inputs.remainingMonths || 1))),
    );
    return {
      metrics: [
        { label: 'Installment', value: formatCurrency(split.installmentCents, ctx.reportingCurrency) },
        { label: 'Interest', value: formatCurrency(split.interestCents, ctx.reportingCurrency) },
        { label: 'Principal', value: formatCurrency(split.principalCents, ctx.reportingCurrency) },
      ],
      charts: [],
      insights: [`Closing principal after payment: ${formatCurrency(split.closingPrincipalCents, ctx.reportingCurrency)}`],
    };
  },
};

export const loansManifest = defineExtensionManifest({
  id: 'loans',
  version: '1.0.0',
  meta: {
    label: { en: 'Loans', he: 'הלוואות' },
    description: {
      en: 'Loan schedules, interest and principal repayments.',
      he: 'לוחות סילוקין, החזרי קרן וריבית על הלוואות.',
    },
    category: 'lending',
    defaultEnabled: true,
    defaultForNewWorkspace: false,
    recordCountCollection: 'loans',
    ownedCollections: ['loans'],
  },
  businessTypes: ['realestate'],
  settingsSchema: loansSettingsSchema,
  customFields: [
    {
      key: 'lenderReference',
      target: 'loan',
      label: { en: 'Lender Reference', he: 'אסמכתת מלווה' },
      schema: z.string().trim().max(120),
    },
    {
      key: 'collateralNote',
      target: 'loan',
      label: { en: 'Collateral Note', he: 'בטוחה' },
      schema: z.string().trim().max(240),
    },
  ],
  algorithms: [loanInstallmentEstimatorAlgorithm],
  views: {
    sidebarTabs: [
      {
        id: 'loans',
        label: { en: 'Loans', he: 'הלוואות' },
        groupId: 'money_out',
      },
    ],
    recordActions: [
      {
        id: 'record-loan-installment',
        entity: 'loan',
        label: { en: 'Record Installment', he: 'רישום תשלום הלוואה' },
        commandName: 'loan.payment',
      },
    ],
  },
});
