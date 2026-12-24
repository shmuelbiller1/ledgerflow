import { settingsAccessWords } from '../locales/areas/settings-access';

/** #1335 B7: where a workspace's plan comes from, in the same words on every customer and administrator screen. */
const SOURCE_WORD = {
  paid_subscription: 'billingSettings.paidSubscription',
  platform_grant: 'billingSettings.platformGrant',
  plan_override: 'billingSettings.planOverride',
  legacy_bypass: 'billingSettings.legacyBillingBypass',
  grant_baseline: 'billingSettings.grantBaseline',
  default_free: 'billingSettings.defaultFreePlan',
} as const;

export const planSourceText = (source: string): string =>
  settingsAccessWords.t(source in SOURCE_WORD ? SOURCE_WORD[source as keyof typeof SOURCE_WORD] : 'billingSettings.sourceNotRecorded');
