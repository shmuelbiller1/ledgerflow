/**
 * Support sessions for platform admins reading tenant books (spec phase 4).
 * Pure: no I/O, no wall clock. The caller passes `now`.
 */
export const SUPPORT_SESSION_COLLECTION = 'supportSessions';
export const SUPPORT_SESSION_MAX_MS = 2 * 60 * 60 * 1000;
export const SUPPORT_SESSION_MIN_REASON = 10;

export type SupportSessionStatus = 'open' | 'expired' | 'closed';

export interface SupportSession {
  id: string;
  adminUid: string;
  adminEmail?: string;
  workspaceId: string;
  reason: string;
  openedAt: number;
  expiresAt: number;
  status: 'open';
}

/** One open session per admin and workspace; the id is deterministic so decide() can read it directly. */
export function supportSessionId(adminUid: string, workspaceId: string): string {
  return `support_${adminUid}_${workspaceId}`;
}

export function supportSessionExpiresAt(openedAt: number): number {
  return openedAt + SUPPORT_SESSION_MAX_MS;
}

/** At exactly two hours the session has expired. */
export function supportSessionStatus(
  session: { status?: unknown; expiresAt?: unknown; openedAt?: unknown } | null | undefined,
  now: number,
): SupportSessionStatus {
  if (!session) return 'closed';
  if (session.status !== 'open') return 'closed';
  const expiresAt = typeof session.expiresAt === 'number'
    ? session.expiresAt
    : typeof session.openedAt === 'number'
      ? supportSessionExpiresAt(session.openedAt)
      : Number.NaN;
  if (!Number.isFinite(expiresAt) || now >= expiresAt) return 'expired';
  return 'open';
}

export function isSupportSessionOpen(
  session: Record<string, unknown> | null | undefined,
  adminUid: string,
  workspaceId: string,
  now: number,
): boolean {
  if (!session) return false;
  if (session.adminUid !== adminUid || session.workspaceId !== workspaceId) return false;
  return supportSessionStatus(session, now) === 'open';
}

export function openSupportSession(input: {
  adminUid: string;
  adminEmail?: string;
  workspaceId: string;
  reason: string;
  now: number;
}): SupportSession {
  const reason = String(input.reason ?? '').trim();
  if (reason.length < SUPPORT_SESSION_MIN_REASON) {
    throw Object.assign(new Error('Enter a written reason of at least 10 characters'), { status: 400, code: 'REASON_REQUIRED' });
  }
  if (!input.adminUid.trim()) throw new Error('A support session needs an admin');
  if (!input.workspaceId.trim()) throw new Error('A support session names one workspace');
  return {
    id: supportSessionId(input.adminUid, input.workspaceId),
    adminUid: input.adminUid,
    ...(input.adminEmail ? { adminEmail: input.adminEmail } : {}),
    workspaceId: input.workspaceId,
    reason,
    openedAt: input.now,
    expiresAt: supportSessionExpiresAt(input.now),
    status: 'open',
  };
}

/** Sessions shown to workspace owners: never hides the admin, workspace, reason or expiry. */
export function listSupportSessionsForOwner(
  sessions: ReadonlyArray<Record<string, unknown>>,
  workspaceId: string,
): Array<Record<string, unknown>> {
  return sessions
    .filter(session => session.workspaceId === workspaceId)
    .map(session => ({
      id: session.id,
      adminUid: session.adminUid,
      adminEmail: session.adminEmail ?? null,
      workspaceId: session.workspaceId,
      reason: session.reason,
      openedAt: session.openedAt,
      expiresAt: session.expiresAt,
      status: session.status,
    }));
}
