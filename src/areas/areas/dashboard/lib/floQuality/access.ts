/**
 * FLO-Q Phase 7: controlled access to customer content.
 *
 * Three modes, and nothing else:
 *   standard    — metadata only. The default for every developer page.
 *   shared_case — only what the customer shared in their support case (D3), and only while the case exists.
 *   emergency   — exceptional, time-boxed, read-only access with a reason, a ticket, a justification,
 *                 fresh sign-in and MFA. It never switches recording on: it can only reveal data that
 *                 already exists. It reuses the admin-grant infrastructure (`writeServerAuditLog`,
 *                 `requireAdmin`) rather than inventing a new permission system.
 *
 * Every admin *view* is logged, not only grants. The log is hash-chained so edits are detectable, and
 * the database refuses UPDATE/DELETE on it (see the migration).
 */
import { floQualitySharedRows } from '../../locales/both/flo-quality-shared';
import { createHash } from 'node:crypto';

export type FloAccessMode = 'standard' | 'shared_case' | 'emergency';

export const EMERGENCY_REASONS = [
  { id: 'bug_investigation', label: floQualitySharedRows['access.bug_investigation.label'].en, he: floQualitySharedRows['access.bug_investigation.label'].he },
  { id: 'data_integrity', label: floQualitySharedRows['access.data_integrity.label'].en, he: floQualitySharedRows['access.data_integrity.label'].he },
  { id: 'security_incident', label: floQualitySharedRows['access.security_incident.label'].en, he: floQualitySharedRows['access.security_incident.label'].he },
  { id: 'customer_request', label: floQualitySharedRows['access.customer_request.label'].en, he: floQualitySharedRows['access.customer_request.label'].he },
  { id: 'legal_request', label: floQualitySharedRows['access.legal_request.label'].en, he: floQualitySharedRows['access.legal_request.label'].he },
  { id: 'other', label: floQualitySharedRows['access.other.label'].en, he: floQualitySharedRows['access.other.label'].he },
] as const;

export type EmergencyReason = (typeof EMERGENCY_REASONS)[number]['id'];

/** Only these durations are offered; each expires on its own without anyone remembering to revoke it. */
export const EMERGENCY_MINUTES = [5, 15, 30] as const;
export type EmergencyMinutes = (typeof EMERGENCY_MINUTES)[number];

/** Fresh authentication: a sign-in older than this cannot open emergency access. */
export const EMERGENCY_FRESH_AUTH_MS = 5 * 60 * 1000;

export interface EmergencyRequest {
  workspaceId: string;
  /** A support ticket or incident reference; free text is allowed but must be present. */
  ticket: string;
  reason: EmergencyReason;
  justification: string;
  minutes: EmergencyMinutes;
  /** One workspace/resource per grant. */
  resource?: string;
  /** Authentication facts from the session. */
  authenticatedAt?: string;
  aal?: string;
  userId?: string;
}

export interface EmergencyProblem {
  field: keyof EmergencyRequest | 'auth';
  message: string;
}

export function emergencyRequestProblems(request: EmergencyRequest, now: Date = new Date()): EmergencyProblem[] {
  const problems: EmergencyProblem[] = [];
  if (!request.workspaceId || !/^[A-Za-z0-9:_-]{1,128}$/.test(request.workspaceId)) {
    problems.push({ field: 'workspaceId', message: 'Choose one workspace.' });
  }
  if (!request.ticket?.trim() || request.ticket.trim().length < 3) {
    problems.push({ field: 'ticket', message: 'A ticket or incident reference is required.' });
  }
  if (!EMERGENCY_REASONS.some(reason => reason.id === request.reason)) {
    problems.push({ field: 'reason', message: 'Choose a reason.' });
  }
  const justification = request.justification?.trim() ?? '';
  if (justification.length < 30 || justification.length > 2000) {
    problems.push({ field: 'justification', message: 'Write 30–2000 characters explaining why this access is necessary.' });
  }
  if (!EMERGENCY_MINUTES.includes(request.minutes)) {
    problems.push({ field: 'minutes', message: 'Choose 5, 15 or 30 minutes.' });
  }
  if (request.aal !== 'aal2') {
    problems.push({ field: 'auth', message: 'Two-step sign-in (MFA) is required.' });
  }
  if (!request.authenticatedAt || Number.isNaN(new Date(request.authenticatedAt).getTime())) {
    problems.push({ field: 'auth', message: 'Sign in again before opening emergency access.' });
  } else if (now.getTime() - new Date(request.authenticatedAt).getTime() > EMERGENCY_FRESH_AUTH_MS) {
    problems.push({ field: 'auth', message: 'Sign in again: the sign-in is older than 5 minutes.' });
  }
  if (request.resource && !/^[A-Za-z0-9:_-]{1,200}$/.test(request.resource)) {
    problems.push({ field: 'resource', message: 'Scope the access to one resource id.' });
  }
  return problems;
}

export interface EmergencyGrant {
  id: string;
  workspaceId: string;
  resource?: string;
  /** The admin who opened the request. */
  actorUid: string;
  reason: EmergencyReason;
  ticket: string;
  justification: string;
  createdAt: string;
  /** When the access window closes; set when a second admin approves, so the window starts then. */
  expiresAt: string;
  minutes: EmergencyMinutes;
  /**
   * A new grant is `pending_approval` and reveals nothing: the approving admin must be a *different*
   * signed-in admin, and only their own session can approve. `active` is only ever reached that way.
   */
  status: 'pending_approval' | 'active' | 'expired' | 'revoked';
  /** The second admin who approved it, with the moment they did. */
  approvedByUid?: string;
  approvedAt?: string;
  readOnly: true;
  exportsAllowed: false;
  /** It may reveal data that already exists; it never turns recording on. */
  mayEnableRecording: false;
  usedCount: number;
  lastUsedAt?: string;
  alertSentAt?: string;
  revokedAt?: string;
  revocationReason?: string;
}

export type EmergencyState = 'active' | 'pending_approval' | 'expired' | 'revoked';

export function emergencyState(grant: Pick<EmergencyGrant, 'status' | 'expiresAt'>, now: Date = new Date()): EmergencyState {
  if (grant.status === 'revoked') return 'revoked';
  // Not approved yet: it neither expires nor grants anything until a second admin approves it.
  if (grant.status === 'pending_approval') return 'pending_approval';
  const expires = new Date(grant.expiresAt);
  if (Number.isNaN(expires.getTime()) || expires.getTime() <= now.getTime()) return 'expired';
  return 'active';
}

export interface AccessDecision {
  allowed: boolean;
  mode: FloAccessMode;
  /** What may be shown: metadata, the customer's shared case, or the scoped resource. */
  data: 'metadata' | 'shared_case' | 'scoped_resource';
  reason: 'ok' | 'expired' | 'revoked' | 'not_approved' | 'wrong_workspace' | 'wrong_resource' | 'metadata_only';
}

/**
 * The one authorization question for reading an execution or its diagnostics. `sharedExecutionIds`
 * must come from the customer's own case (only what was shared); a resource-scoped grant may not read
 * a different execution.
 */
export function authorizeView(input: {
  mode: FloAccessMode;
  workspaceId: string;
  executionId?: string;
  grant?: EmergencyGrant | null;
  sharedExecutionIds?: readonly string[];
  now?: Date;
}): AccessDecision {
  const now = input.now ?? new Date();
  if (input.mode === 'standard') return { allowed: true, mode: 'standard', data: 'metadata', reason: 'metadata_only' };
  if (input.mode === 'shared_case') {
    const allowed = !input.executionId || (input.sharedExecutionIds ?? []).includes(input.executionId);
    return allowed
      ? { allowed: true, mode: 'shared_case', data: 'shared_case', reason: 'ok' }
      : { allowed: false, mode: 'shared_case', data: 'shared_case', reason: 'wrong_resource' };
  }
  const grant = input.grant;
  if (!grant) return { allowed: false, mode: 'emergency', data: 'scoped_resource', reason: 'revoked' };
  if (grant.workspaceId !== input.workspaceId) return { allowed: false, mode: 'emergency', data: 'scoped_resource', reason: 'wrong_workspace' };
  const state = emergencyState(grant, now);
  if (state === 'pending_approval') return { allowed: false, mode: 'emergency', data: 'scoped_resource', reason: 'not_approved' };
  if (state === 'expired') return { allowed: false, mode: 'emergency', data: 'scoped_resource', reason: 'expired' };
  if (state === 'revoked') return { allowed: false, mode: 'emergency', data: 'scoped_resource', reason: 'revoked' };
  if (grant.resource && input.executionId && grant.resource !== input.executionId) {
    return { allowed: false, mode: 'emergency', data: 'scoped_resource', reason: 'wrong_resource' };
  }
  return { allowed: true, mode: 'emergency', data: 'scoped_resource', reason: 'ok' };
}

/** Masks an org or user id for the developer pages: enough to correlate, not enough to identify. */
export function maskId(value: string, prefix = 'org'): string {
  const raw = String(value || '');
  if (!raw) return `${prefix}_unknown`;
  const digest = createHash('sha256').update(`${prefix}:${raw}`).digest('hex').slice(0, 8);
  const visible = raw.replace(/[^A-Za-z0-9]/g, '').slice(0, 3);
  return `${prefix}_${visible}${visible ? '…' : ''}${digest}`;
}

export type AccessAction = 'view_overview' | 'view_execution' | 'view_diagnostics' | 'view_feedback' | 'view_access_history' | 'create_emergency' | 'approve_emergency' | 'revoke_emergency' | 'emergency_read' | 'create_regression_test' | 'decide_opportunity' | 'view_customer_records';

export interface AccessLogInput {
  actorUid: string;
  actorEmail?: string;
  mode: FloAccessMode;
  action: AccessAction;
  workspaceId: string;
  executionId?: string;
  resource?: string;
  /** Why: a ticket, or the page's reason. Required for content access. */
  purpose: string;
  grantId?: string;
  at?: string;
  outcome?: 'allowed' | 'denied';
}

/**
 * One line in the access history. The hash covers the canonical fields and the previous hash, so a
 * removed or edited line breaks every line after it.
 */
export interface AccessLogEntry extends AccessLogInput {
  id: string;
  at: string;
  prevHash: string;
  entryHash: string;
  readOnly: true;
}

export const ACCESS_CHAIN_GENESIS = 'GENESIS';

export function computeAccessEntryHash(entry: Omit<AccessLogEntry, 'entryHash'>): string {
  const canonical = JSON.stringify([
    entry.prevHash, entry.id, entry.actorUid, entry.mode, entry.action, entry.workspaceId,
    entry.executionId ?? '', entry.resource ?? '', entry.purpose, entry.grantId ?? '', entry.at,
    entry.outcome ?? 'allowed',
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

export function buildAccessLogEntry(input: AccessLogInput & { id: string; prevHash: string }): AccessLogEntry {
  const at = input.at ?? new Date().toISOString();
  const base = {
    ...input, at, prevHash: input.prevHash || ACCESS_CHAIN_GENESIS, readOnly: true as const,
  };
  return { ...base, entryHash: computeAccessEntryHash(base) };
}

/**
 * Verify a run of entries in order. `startHash` is the entry hash the first entry must link to — pass the
 * predecessor's hash when the run is a *suffix* of the log (a page), so a truncated read is not reported
 * as a broken chain. Without it the run is verified from genesis.
 */
export function verifyAccessLogChain(entries: ReadonlyArray<AccessLogEntry>, startHash: string = ACCESS_CHAIN_GENESIS): { valid: boolean; brokenAtId?: string } {
  let prev = startHash;
  for (const entry of entries) {
    if (entry.prevHash !== prev) return { valid: false, brokenAtId: entry.id };
    const { entryHash, ...rest } = entry;
    if (computeAccessEntryHash(rest as Omit<AccessLogEntry, 'entryHash'>) !== entryHash) return { valid: false, brokenAtId: entry.id };
    prev = entryHash;
  }
  return { valid: true };
}
