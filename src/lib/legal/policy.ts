/**
 * The version of the Terms of Service and Privacy Policy a person accepts.
 *
 * Bump POLICY_VERSION whenever either text changes in a way people must agree to again.
 * Everyone signed in whose recorded acceptance differs is asked to accept before using the app.
 * The acceptance is stored on the account (Supabase user metadata `policyAcceptance`).
 */
export const POLICY_VERSION = '2026-12-20';

/** Shown under the headings of both documents. */
export const POLICY_UPDATED_LABEL = '20 December 2026';

export interface PolicyAcceptance {
  version: string;
  acceptedAt: string;
  /** Where the person accepted: the sign-up form, or the screen shown after signing in. */
  via: 'signup' | 'prompt';
}

/** The record written to the account when someone accepts. */
export function policyAcceptanceRecord(via: PolicyAcceptance['via'], now: Date = new Date()): PolicyAcceptance {
  return { version: POLICY_VERSION, acceptedAt: now.toISOString(), via };
}

/** Reads a stored acceptance safely; anything malformed counts as not accepted. */
export function readPolicyAcceptance(value: unknown): PolicyAcceptance | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.version !== 'string' || typeof v.acceptedAt !== 'string') return null;
  if (Number.isNaN(Date.parse(v.acceptedAt))) return null;
  const via = v.via === 'signup' || v.via === 'prompt' ? v.via : 'prompt';
  return { version: v.version, acceptedAt: v.acceptedAt, via };
}

/** True when the account has accepted the current version. */
export function hasAcceptedCurrentPolicy(acceptance: PolicyAcceptance | null | undefined): boolean {
  return Boolean(acceptance && acceptance.version === POLICY_VERSION);
}
