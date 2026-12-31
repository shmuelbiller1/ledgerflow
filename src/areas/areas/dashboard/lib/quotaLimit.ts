/**
 * QT1 (#1337, PR-017): how many metered entries a workspace's monthly quota allows.
 *
 * The field is `workspaces.apiQuotaMonthlyLimitCents`, entered as dollars in the platform console and stored in
 * cents. This quota has always read it as **one metered entry per 100 cents** — the usage screen and the
 * browser's own hint both did `floor(cents / 100)` — while the developer API reads the same field as a dollar
 * budget for spend. The two are separate budgets; the entry unit is pinned here, once, so the middleware, the
 * in-transaction take, the usage screen and the browser hint cannot disagree. Changing the policy is this
 * constant: see docs/runbooks/quota-units.md (open owner decision).
 *
 * It lives in `src/lib/` because the browser reads it too (the pre-save hint); `src/server/` may not be
 * imported from there.
 */

/** The cents each metered entry is charged: 100, so one entry reads as one whole dollar of the field. */
export const ENTRY_CHARGE_CENTS = 100;

/** The limit an explicit `apiQuotaMonthlyLimitCents` sets, in entries; null when the workspace has none. */
export function monthlyEntryLimit(workspace: Record<string, unknown> | null | undefined): number | null {
  const cents = Number(workspace?.apiQuotaMonthlyLimitCents || 0);
  if (!(cents > 0)) return null;
  return Math.floor(cents / ENTRY_CHARGE_CENTS);
}
