import type { Firestore } from '../db/firestore';
import { getDb, isWorkspaceMemberData } from '../db/firestore';
import { writeServerAuditLog } from './auditLogService';
import { notify } from './notificationService';

export type AuthAuditEventType = 'login' | 'logout' | 'failed_login' | 'password_reset' | 'token_refresh';

/** S-13: burst failed-login threshold within a 15-minute sliding window. */
export const FAILED_LOGIN_BURST_THRESHOLD = 5;
export const FAILED_LOGIN_BURST_WINDOW_MS = 15 * 60 * 1000;

export interface AuthAuditEvent {
  uid: string;
  event: AuthAuditEventType;
  workspaceId?: string;
  ip?: string;
  userAgent?: string;
  email?: string;
  metadata?: Record<string, unknown>;
  timestamp?: string;
}

/**
 * Records an authentication audit trail event into `loginAudits` and, for `login` events,
 * emits server-verified `USER_LOGIN` rows into workspace `auditLogs` so Access Review and
 * the Audit Evidence Pack read authoritative server timestamps rather than browser writes.
 */
export async function recordAuthEvent(
  eventData: AuthAuditEvent,
  dbOverride?: Firestore
): Promise<string> {
  const db = dbOverride || getDb();
  const docRef = db.collection('loginAudits').doc();
  const timestamp = eventData.timestamp || new Date().toISOString();

  const auditRecord = {
    id: docRef.id,
    uid: eventData.uid,
    event: eventData.event,
    ...(eventData.workspaceId ? { workspaceId: eventData.workspaceId } : {}),
    ip: eventData.ip || 'unknown',
    userAgent: eventData.userAgent || 'unknown',
    email: eventData.email || '',
    metadata: eventData.metadata || {},
    timestamp,
    createdAt: timestamp,
  };

  try {
    // S-13: was this a sign-in from a network this person has not signed in from before?
    // Checked before writing the new loginAudit row so this login does not count as prior history.
    const newNetwork = eventData.event === 'login'
      ? await isNewSignInNetwork(db, eventData.uid, auditRecord.ip).catch((err: unknown) => {
        console.warn('[authAuditService] new-network check failed:', err instanceof Error ? err.message : err);
        return false;
      })
      : false;

    await docRef.set(auditRecord);

    if (eventData.event === 'login' || eventData.event === 'failed_login') {
      const resolvedWorkspaces = await resolveUserWorkspaces(db, eventData.uid, eventData.workspaceId);

      if (eventData.event === 'login') {
        if (newNetwork) {
          await Promise.all(
            resolvedWorkspaces.map(({ workspaceId, ownerUid }) =>
              notify(db, {
                workspaceId,
                kind: 'security.new_sign_in',
                title: 'New sign-in to your account',
                message: `Your account signed in from a network not seen before (IP ${auditRecord.ip}). If this was not you, sign out all sessions in Settings → Security and change your password.`,
                eventKey: `new-sign-in:${eventData.uid}:${auditRecord.ip}`,
                onlyUids: ownerUid && ownerUid !== eventData.uid ? [eventData.uid, ownerUid] : [eventData.uid],
              }),
            ),
          );
        }

        await Promise.all(
          resolvedWorkspaces.map(({ workspaceId }) =>
            writeServerAuditLog(
              {
                workspaceId,
                uid: eventData.uid,
                email: eventData.email,
                action: 'USER_LOGIN',
                entityType: 'auth',
                entityId: eventData.uid,
                timestamp,
                details: {
                  description: 'User authenticated and entered workspace session',
                  loginAuditId: docRef.id,
                  ip: auditRecord.ip,
                },
              },
              { db },
            ),
          ),
        );
      } else {
        const burstCount = await countRecentFailedLogins(db, eventData.uid, timestamp).catch((err: unknown) => {
          console.warn('[authAuditService] failed-login burst check failed:', err instanceof Error ? err.message : err);
          return 0;
        });
        if (burstCount >= FAILED_LOGIN_BURST_THRESHOLD && resolvedWorkspaces.length > 0) {
          const parsedMs = Date.parse(timestamp);
          const windowBucket = Number.isFinite(parsedMs) ? Math.floor(parsedMs / FAILED_LOGIN_BURST_WINDOW_MS) : 0;
          await Promise.all(
            resolvedWorkspaces.map(async ({ workspaceId, ownerUid }) => {
              const recipients = ownerUid && ownerUid !== eventData.uid ? [eventData.uid, ownerUid] : [eventData.uid];
              const notified = await notify(db, {
                workspaceId,
                kind: 'security.failed_login_burst',
                title: 'Repeated failed sign-in attempts detected',
                message: `${burstCount} failed sign-in attempts were recorded for ${eventData.email || eventData.uid} within 15 minutes (latest IP ${auditRecord.ip}). Review Settings → Security if this was unexpected.`,
                eventKey: `failed-login-burst:${eventData.uid}:${windowBucket}`,
                onlyUids: recipients,
              });
              if (notified > 0 || burstCount === FAILED_LOGIN_BURST_THRESHOLD) {
                await writeServerAuditLog(
                  {
                    workspaceId,
                    uid: eventData.uid,
                    email: eventData.email,
                    action: 'AUTH_FAILED_LOGIN_BURST',
                    entityType: 'auth',
                    entityId: eventData.uid,
                    timestamp,
                    details: {
                      description: `Detected ${burstCount} failed login attempts within 15 minutes`,
                      failedAttempts: burstCount,
                      ip: auditRecord.ip,
                      loginAuditId: docRef.id,
                    },
                  },
                  { db },
                );
              }
            }),
          );
        }
      }
    }

    return docRef.id;
  } catch (err) {
    console.error('[authAuditService] Failed to record auth event:', err);
    return '';
  }
}

async function resolveUserWorkspaces(
  db: Firestore,
  uid: string,
  explicitWorkspaceId?: string,
): Promise<Array<{ workspaceId: string; ownerUid: string | null }>> {
  const seen = new Map<string, string | null>();
  if (explicitWorkspaceId) {
    const wsDoc = await db.collection('workspaces').doc(explicitWorkspaceId).get();
    const data = wsDoc.data();
    if (wsDoc.exists && isWorkspaceMemberData(data, { uid }, explicitWorkspaceId)) {
      seen.set(explicitWorkspaceId, typeof data?.uid === 'string' && data.uid ? data.uid : null);
    }
    return Array.from(seen, ([workspaceId, ownerUid]) => ({ workspaceId, ownerUid }));
  }

  const [ownedSnap, memberSnap] = await Promise.all([
    db.collection('workspaces').where('uid', '==', uid).get(),
    db.collection('workspaces').where('members', 'array-contains', uid).get(),
  ]);
  for (const doc of ownedSnap.docs) {
    const data = doc.data();
    seen.set(doc.id, typeof data?.uid === 'string' && data.uid ? data.uid : uid);
  }
  for (const doc of memberSnap.docs) {
    if (!seen.has(doc.id)) {
      const data = doc.data();
      seen.set(doc.id, typeof data?.uid === 'string' && data.uid ? data.uid : null);
    }
  }
  return Array.from(seen, ([workspaceId, ownerUid]) => ({ workspaceId, ownerUid }));
}

/**
 * S-13: counts `failed_login` events for `uid` within the 15-minute window ending at `nowIso`.
 */
export async function countRecentFailedLogins(
  db: Firestore,
  uid: string,
  nowIso: string = new Date().toISOString(),
): Promise<number> {
  const nowMs = Date.parse(nowIso);
  const cutoffIso = new Date((Number.isFinite(nowMs) ? nowMs : Date.now()) - FAILED_LOGIN_BURST_WINDOW_MS).toISOString();
  const snap = await db
    .collection('loginAudits')
    .where('uid', '==', uid)
    .where('event', '==', 'failed_login')
    .where('timestamp', '>=', cutoffIso)
    .limit(FAILED_LOGIN_BURST_THRESHOLD + 5)
    .get();
  return snap.docs.length;
}

/**
 * S-13: true when the person has signed in before, but never from this IP. The first sign-in
 * ever is not "new" (nothing to compare with), and an unknown IP never alerts.
 */
export async function isNewSignInNetwork(db: Firestore, uid: string, ip: string): Promise<boolean> {
  if (!ip || ip === 'unknown') return false;
  // Two exact checks over the whole history (a recent-window check would call an old network new).
  const logins = db.collection('loginAudits').where('uid', '==', uid).where('event', '==', 'login');
  const [anyBefore, fromHere] = await Promise.all([
    logins.limit(1).get(),
    logins.where('ip', '==', ip).limit(1).get(),
  ]);
  return !anyBefore.empty && fromHere.empty;
}
