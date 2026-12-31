import { extensionsRows } from '../../locales/both/extensions';
import { integer, trimmedText, z } from '../../lib/validation';
import { computeLoanInstallmentBreakdown } from '../../domain/accounting';
import type { AlgorithmDefinition } from '../../lib/algorithms/types';
import { currencyDigits } from '../../lib/currencyMinorUnits';
import { formatCurrency } from '../../lib/moneyFormat';
import { LOANS_CATALOG_ENTRY } from '../catalog';
import { defineExtensionManifest } from '../contract';
import { modulesWords } from '../../locales/areas/modules';

export const loansSettingsSchema = z.object({
  defaultCompoundingPeriodsPerYear: integer.min(1).max(365).default(12),
  trackInstallmentLedgerLinks: z.boolean().default(true),
});

export type LoansExtensionSettings = z.infer<typeof loansSettingsSchema>;

export const loanInstallmentEstimatorAlgorithm: AlgorithmDefinition = {
  id: 'ext_loans_installment_split',
  get name() { return modulesWords.t('manifest.loanInstallmentPrincipalInterestSplit'); },
  get description() { return modulesWords.t('manifest.estimatesNextInstallmentPrincipalVs'); },
  domain: 'treasury',
  inputs: [
    { key: 'principalMajorUnits', get label() { return modulesWords.t('manifest.remainingPrincipal'); }, min: 0, max: 10_000_000, step: 100, defaultValue: 50_000 },
    { key: 'annualRatePercent', get label() { return modulesWords.t('manifest.annualInterest'); }, min: 0, max: 40, step: 0.25, defaultValue: 6.5 },
    { key: 'remainingMonths', get label() { return modulesWords.t('manifest.remainingMonths'); }, min: 1, max: 360, step: 1, defaultValue: 36 },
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
        { label: modulesWords.t('manifest.installment'), value: formatCurrency(split.installmentCents, ctx.reportingCurrency) },
        { label: modulesWords.t('manifest.interest'), value: formatCurrency(split.interestCents, ctx.reportingCurrency) },
        { label: modulesWords.t('manifest.principal'), value: formatCurrency(split.principalCents, ctx.reportingCurrency) },
      ],
      charts: [],
      insights: [modulesWords.t('manifest.closingPrincipalAfterPayment', { amount: formatCurrency(split.closingPrincipalCents, ctx.reportingCurrency) })],
    };
  },
};

export const loansManifest = defineExtensionManifest({
  ...LOANS_CATALOG_ENTRY,
  settingsSchema: loansSettingsSchema,
  customFields: [
    {
      key: 'lenderReference',
      target: 'loan',
      label: extensionsRows['manifest.customFields.lenderReference.label'],
      schema: trimmedText.max(120),
    },
    {
      key: 'collateralNote',
      target: 'loan',
      label: extensionsRows['manifest.customFields.collateralNote.label'],
      schema: trimmedText.max(240),
    },
  ],
  algorithms: [loanInstallmentEstimatorAlgorithm],
});
