/**
 * B4 (#1335): admin fresh-auth / MFA step-up for sensitive platform writes.
 *
 * Sensitive admin mutations (grant create/revoke/extend, explicit AI credits, plan override,
 * suspension/reactivation/session revocation, platform-admin role changes) require a person
 * session that passed two-step verification (`aal2`) AND signed in recently. The guard reads the
 * verified JWT claims only: no API key, no password-only session, no stale sign-in.
 *
 * Policy (implemented default; exact window and mandatory-MFA policy remain owner decisions):
 *  - `ADMIN_STEP_UP_MAX_AGE_SEC` = 900 seconds (15 minutes). `auth_time` is the latest sign-in
 *    method time from `amr`/`auth_time` (see `signInTime` in supabaseAuth.ts), so a refreshed
 *    token does not reset freshness.
 *  - A missing/zero `auth_time` or a timestamp more than 60 s in the future is refused (stale or
 *    untrusted), never accepted as fresh.
 *  - API-key sessions and anonymous sessions are refused.
 *  - Refusal is HTTP 403 with a stable code (`ADMIN_STEP_UP_REQUIRED`) and a machine-readable
 *    reason (`api_key`, `mfa_required`, `stale_auth`) so the UI can ask for re-verification.
 */
import type express from 'express';
import type { AuthenticatedRequest } from '../http/serverKit';
import { hasPlatformAdminOverride, type DirectoryAdminUser } from '../../areas/platform/server/platformAdminDirectory';

export const ADMIN_STEP_UP_MAX_AGE_SEC = 900;
/** Allowed clock skew for a sign-in time slightly ahead of this server's clock. */
export const ADMIN_STEP_UP_FUTURE_SKEW_SEC = 60;

export type AdminStepUpReason = 'api_key' | 'mfa_required' | 'stale_auth';

export type AdminStepUpResult =
  | { ok: true; aal: 'aal2'; ageSec: number; maxAgeSec: number }
  | { ok: false; status: 403; code: 'ADMIN_STEP_UP_REQUIRED'; reason: AdminStepUpReason; message: string; maxAgeSec: number };

interface StepUpUser {
  uid?: string;
  aal?: unknown;
  auth_time?: unknown;
  auth_time_claim_present?: unknown;
  developerWorkspaceId?: unknown;
  firebase?: { sign_in_provider?: string };
}

/** Pure policy check over the verified user claims. Used by the middleware and the tests. */
export function adminStepUpState(user: StepUpUser | null | undefined, nowMs: number = Date.now()): AdminStepUpResult {
  const maxAgeSec = ADMIN_STEP_UP_MAX_AGE_SEC;
  const fail = (reason: AdminStepUpReason, message: string): AdminStepUpResult => ({
    ok: false, status: 403, code: 'ADMIN_STEP_UP_REQUIRED', reason, message, maxAgeSec,
  });
  if (!user || typeof user.uid !== 'string' || !user.uid) {
    return fail('mfa_required', 'Sign in again to continue.');
  }
  if (user.developerWorkspaceId || user.firebase?.sign_in_provider === 'api-key') {
    return fail('api_key', 'API keys cannot approve this platform-admin action. Sign in as a person with two-step verification.');
  }
  if (user.aal !== 'aal2') {
    return fail('mfa_required', 'Two-step verification is required for this platform-admin action. Sign in with your authenticator and try again.');
  }
  if (user.auth_time_claim_present === false) {
    return fail('stale_auth', 'Your sign-in time could not be verified. Sign out and sign in again with two-step verification.');
  }
  const authTime = Number(user.auth_time);
  const nowSec = Math.floor(nowMs / 1000);
  if (!Number.isFinite(authTime) || authTime <= 0) {
    return fail('stale_auth', 'Your sign-in time could not be verified. Sign out and sign in again with two-step verification.');
  }
  const ageSec = nowSec - authTime;
  if (ageSec > maxAgeSec || ageSec < -ADMIN_STEP_UP_FUTURE_SKEW_SEC) {
    return fail('stale_auth', 'For your security, sign in again with two-step verification before this platform-admin action.');
  }
  return { ok: true, aal: 'aal2', ageSec, maxAgeSec };
}

/**
 * Break-glass admin override for workspace ledger writes. A real signed-in admin needs a fresh
 * two-step person session; marker-less internal synthetic contexts keep their established test
 * contract. The directory grant is re-read on every command, so removing the admin row revokes it.
 */
export function hasFreshPlatformAdminOverride(user: (DirectoryAdminUser & {
  aal?: unknown;
  auth_time?: unknown;
  auth_time_claim_present?: unknown;
  firebase?: { sign_in_provider?: string };
}) | null | undefined): boolean {
  if (!user || !hasPlatformAdminOverride(user)) return false;
  if (user.platformAdminDirectoryChecked === undefined) return true;
  return adminStepUpState(user).ok;
}

/** Express middleware for sensitive admin write routes (runs after `authenticate` and `requireAdmin`). */
export async function requireAdminStepUp(req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> {
  const user = (req as Partial<AuthenticatedRequest>).user;
  const state = adminStepUpState(user, Date.now());
  if (state.ok) {
    next();
    return;
  }
  res.status(403).json({
    status: 'error',
    code: state.code,
    reason: state.reason,
    message: state.message,
    maxAgeSec: state.maxAgeSec,
  });
}
