/** #1335 B7: where a workspace's plan comes from, in the same words on every customer and administrator screen. */
const SOURCE_TEXT: Record<string, string> = {
  paid_subscription: 'paid subscription',
  platform_grant: 'platform grant',
  plan_override: 'plan override',
  legacy_bypass: 'legacy billing bypass',
  grant_baseline: 'grant baseline',
  default_free: 'default free plan',
};

export const planSourceText = (source: string): string => SOURCE_TEXT[source] ?? 'source not recorded';
