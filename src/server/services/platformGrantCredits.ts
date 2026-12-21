/**
 * B3 (#1335): explicit AI-credit grants on the ONE effective-entitlement/metering system.
 *
 * A platform grant may carry an integer `aiCredits` chosen by the admin at grant time (never a
 * fixed price or cost policy). The workspace fields `aiCreditsGranted` / `aiCreditsGrantedMonth`
 * remain the single meter `aiCreditBalance` reads; they are materialised mirrors of the active
 * covering grants, exactly like `bypassBilling` is the mirror of bypass grants. `grantedAt`'s UTC
 * month scopes the credit to that month (the existing no-rollover rule). `aiCreditsGrantSource`
 * marks a grant-owned mirror so an expired grant can no longer count before the daily sweep and
 * a pre-existing manual workspace value is preserved when a grant carries no credits.
 */
import { grantAiCreditsForMonth, MAX_GRANT_AI_CREDITS, type PlatformGrantRecord } from '../../lib/entitlements';

/** Validate an explicit AI-credit amount. Undefined means the grant carries no credits. */
export function validateGrantAiCredits(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > MAX_GRANT_AI_CREDITS) {
    throw Object.assign(new Error(`AI credits must be a whole number between 1 and ${MAX_GRANT_AI_CREDITS}`), { status: 400 });
  }
  return value;
}

/**
 * Workspace mirror patch for AI credits. Returns `{}` when neither the grant(s) nor the existing
 * grant-owned mirror involve credits, so unrelated grants never touch a manual value.
 * `endedHadCredits` carries whether the grant just ended/extended/overridden had credits.
 */
export function aiCreditsMirrorUpdate(
  wsBefore: Record<string, unknown>,
  covering: PlatformGrantRecord[],
  now: Date,
  endedHadCredits = false,
): Record<string, unknown> {
  const grantOwned = wsBefore.aiCreditsGrantSource === 'platform_grant';
  const anyGrantCredits = endedHadCredits || covering.some(g => g.aiCredits !== undefined);
  if (!anyGrantCredits && !grantOwned) return {};
  const total = grantAiCreditsForMonth(covering, now);
  const month = now.toISOString().slice(0, 7);
  return {
    aiCreditsGranted: total,
    aiCreditsGrantedMonth: total > 0 ? month : null,
    aiCreditsGrantSource: 'platform_grant',
  };
}

/** Credits the mirror should hold from active covering grants for this month. */
export function effectiveGrantAiCredits(
  ws: Record<string, unknown>,
  covering: PlatformGrantRecord[],
  now: Date,
): { owned: boolean; granted: number; month: string | null } {
  const month = now.toISOString().slice(0, 7);
  if (ws.aiCreditsGrantSource !== 'platform_grant') {
    return { owned: false, granted: 0, month: null };
  }
  const granted = grantAiCreditsForMonth(covering, now);
  return { owned: true, granted, month: granted > 0 ? month : null };
}
