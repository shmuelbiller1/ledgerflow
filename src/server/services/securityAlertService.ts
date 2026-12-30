/**
 * SEC-12 (owner, 3 Dec): alerts for unusual activity. Each one is an in-app notice to the workspace's
 * owners (and, once an email service is set, an email to those who chose one: notificationService).
 *
 * - Owners are told even when they did it themselves: if someone signed in as an owner, the real owner
 *   still sees it. That is why no `actorUid` is passed.
 * - Rate-limited so an attack cannot flood the owner: at most one notice of each kind per workspace per
 *   hour (the event key carries the hour). The audit log still records every single event.
 * - Never breaks the action that caused it: an alert that cannot be written is logged and ignored.
 *
 * The sign-in alerts (a new network, five failed sign-ins in 15 minutes) already live in
 * authAuditService.ts; these are the rest of SEC-12.
 */
import type { Firestore } from '../db/firestore';
import { notify } from './notificationService';
import { writeServerAuditLog, type AuditLogEntryInput } from './auditLogService';
import { logger } from '../utils/logger';
import { sendSecurityEmail } from '../../areas/platform/server/securityEmail';

export type SecurityAlertKind = 'security.api_key_created' | 'security.owner_added' | 'security.two_step_off' | 'security.large_export';

/** One notice of each kind per workspace in this window. */
export const SECURITY_ALERT_WINDOW_MS = 60 * 60 * 1000;
/** An export of more rows than this, or of every record, is a large export. */
export const LARGE_EXPORT_ROWS = 1000;

export function securityAlertEventKey(kind: SecurityAlertKind, now: number = Date.now()): string {
  return `${kind}:${Math.floor(now / SECURITY_ALERT_WINDOW_MS)}`;
}

const CHECK = 'If this was not you or someone you expected, open Settings → Security, sign out other sessions and change your password.';

export async function securityAlert(db: Firestore, input: {
  workspaceId: string;
  kind: SecurityAlertKind;
  title: string;
  message: string;
  /** Written for events the caller does not already audit (exports). */
  audit?: AuditLogEntryInput;
  now?: number;
}): Promise<number> {
  if (input.audit) {
    try {
      await writeServerAuditLog(input.audit, { db });
    } catch (err) {
      logger.warn('security alert audit failed', { workspaceId: input.workspaceId, kind: input.kind, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return notify(db, {
    workspaceId: input.workspaceId,
    kind: input.kind,
    title: input.title,
    message: `${input.message} ${CHECK}`,
    eventKey: securityAlertEventKey(input.kind, input.now),
  });
}

const who = (email?: string) => (email ? email : 'A member');

export function alertApiKeyCreated(db: Firestore, input: { workspaceId: string; email?: string; keyName: string; scopes: string[]; now?: number }) {
  return securityAlert(db, {
    workspaceId: input.workspaceId, kind: 'security.api_key_created', now: input.now,
    title: 'A new API key was created',
    message: `${who(input.email)} created the API key "${input.keyName}" (${input.scopes.join(', ')}). A tool holding it can reach this workspace's data.`,
  });
}

export function alertConnectionKeyCreated(db: Firestore, input: { workspaceId: string; email?: string; keyName: string; until: string; now?: number }) {
  return securityAlert(db, {
    workspaceId: input.workspaceId, kind: 'security.api_key_created', now: input.now,
    title: 'A new connection key was created',
    message: `${who(input.email)} created the connection key "${input.keyName}", valid until ${input.until}. An outside app holding it can read what was ticked. An owner can revoke it in Settings, under Developer.`,
  });
}

export function alertOwnerAdded(db: Firestore, input: { workspaceId: string; email?: string; targetUid: string; previousRole: string; now?: number }) {
  return securityAlert(db, {
    workspaceId: input.workspaceId, kind: 'security.owner_added', now: input.now,
    title: 'Someone was made an owner',
    message: `${who(input.email)} made member ${input.targetUid} an owner (before: ${input.previousRole}). Owners can change everything, including who has access.`,
  });
}

export async function alertTwoStepOff(db: Firestore, input: { workspaceId: string; email?: string; now?: number }) {
  const sent = await securityAlert(db, {
    workspaceId: input.workspaceId, kind: 'security.two_step_off', now: input.now,
    title: 'Two-step login is no longer required',
    message: `${who(input.email)} turned off the two-step login requirement for this workspace. Members can now sign in with a password alone.`,
  });
  await sendSecurityEmail(db, {
    workspaceId: input.workspaceId, email: input.email, kind: 'twoStepOff',
    values: { time: `${new Date(input.now ?? Date.now()).toISOString().slice(0, 16).replace('T', ' ')} UTC` },
  }).catch(() => undefined);
  return sent;
}

/**
 * A large export: every record (a backup or archive), or more than LARGE_EXPORT_ROWS rows. Smaller
 * exports say nothing. Writes its own audit line (`LARGE_EXPORT`), since no export was audited before.
 */
export async function alertLargeExport(db: Firestore, input: {
  workspaceId: string; uid: string; email?: string; what: string; rows: number | 'all'; format: string; now?: number;
}): Promise<number> {
  if (input.rows !== 'all' && !(input.rows > LARGE_EXPORT_ROWS)) return 0;
  const size = input.rows === 'all' ? 'every record' : `${input.rows} rows`;
  return securityAlert(db, {
    workspaceId: input.workspaceId, kind: 'security.large_export', now: input.now,
    title: 'A large export was downloaded',
    message: `${who(input.email)} downloaded ${input.what} (${size}, ${input.format}).`,
    audit: {
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'LARGE_EXPORT',
      entityType: 'workspaces', entityId: input.workspaceId,
      details: { description: `Downloaded ${input.what} (${size}, ${input.format})`, what: input.what, rows: input.rows, format: input.format },
    },
  });
}
