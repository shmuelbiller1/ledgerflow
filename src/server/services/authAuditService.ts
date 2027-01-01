import type { Firestore } from '../db/firestore';
import { getDb, isWorkspaceMemberData } from '../db/firestore';
import { writeServerAuditLog } from './auditLogService';
import { notify } from './notificationService';
import { sendSecurityEmail } from '../../areas/platform/server/securityEmail';

// 'two_step_check': a password-only session asked whether it must set up two-step (SEC-12: the server read the code)
export type AuthAuditEventType = 'login' | 'logout' | 'failed_login' | 'password_reset' | 'token_refresh' | 'two_step_check' | 'session_resumed' | 'workspace_opened';

export const FAILED_LOGIN_BURST_THRESHOLD = 5;
export const FAILED_LOGIN_BURST_WINDOW_MS = 15 * 60 * 1000;

export interface AuthAuditEvent {
  uid: string;
  event: AuthAuditEventType;
  workspaceId?: string;
  ip?: string;
  userAgent?: string;
  email?: string;
  /** SEC-12: set by the server on a sign-in (whether the account has a verified authenticator now); never from the browser */
  authenticator?: boolean;
  metadata?: Record<string, unknown>;
  timestamp?: string;
}

export async function recordAuthEvent(eventData: AuthAuditEvent, dbOverride?: Firestore): Promise<string> {
  const db = dbOverride || getDb();
  const docRef = db.collection('loginAudits').doc();
  const timestamp = eventData.timestamp || new Date().toISOString();
  const ip = eventData.ip || 'unknown';

  const rec = {
    id: docRef.id,
    uid: eventData.uid,
    event: eventData.event,
    ...(eventData.workspaceId ? { workspaceId: eventData.workspaceId } : {}),
    ip,
    userAgent: eventData.userAgent || 'unknown',
    email: eventData.email || '',
    // the server's own reading wins over anything the browser put in metadata
    metadata: { ...(eventData.metadata || {}), ...(typeof eventData.authenticator === 'boolean' ? { twoStep: eventData.authenticator } : { twoStep: null }) },
    timestamp,
    createdAt: timestamp,
  };

  try {
    const readsTwoStep = eventData.event === 'login' || eventData.event === 'session_resumed' || eventData.event === 'workspace_opened';
    const newNet =
      eventData.event === 'login' || eventData.event === 'session_resumed'
        ? await isNewSignInNetwork(db, eventData.uid, ip).catch(() => false)
        : false;
    // SEC-12: a two-step code that was there at the last reading and is gone now. Removing it happens between
    // the browser and Supabase, so this is where the server notices: at the next reading, by anyone.
    const removedSince =
      readsTwoStep && eventData.authenticator === false
        ? await twoStepRemovedSince(db, eventData.uid).catch(() => null)
        : null;

    await docRef.set(rec);

    if (eventData.event === 'password_reset') {
      await sendSecurityEmail(db, {
        uid: eventData.uid, email: eventData.email, kind: 'newPassword',
        values: { time: `${timestamp.slice(0, 16).replace('T', ' ')} UTC` },
      }).catch(() => undefined);
    }

    if (eventData.event === 'login' || eventData.event === 'failed_login' || eventData.event === 'session_resumed' || eventData.event === 'workspace_opened') {
      const books = await resolveUserWorkspaces(db, eventData.uid, eventData.workspaceId);
      const recipientsFor = (ownerUid: string | null) =>
        ownerUid && ownerUid !== eventData.uid ? [eventData.uid, ownerUid] : [eventData.uid];
      const alertNewNetwork = async () => {
        if (!newNet) return;
        await Promise.all(
          books.map(({ workspaceId, ownerUid }) =>
            notify(db, {
              workspaceId,
              kind: 'security.new_sign_in',
              title: 'New sign-in to your account',
              message: `Your account signed in from a network not seen before (IP ${ip}). If this was not you, sign out all sessions in Settings → Security and change your password.`,
              eventKey: `new-sign-in:${eventData.uid}:${ip}`,
              onlyUids: recipientsFor(ownerUid),
            }),
          ),
        );
        await sendSecurityEmail(db, {
          uid: eventData.uid, email: eventData.email, kind: 'newDevice',
          values: { ip, time: `${timestamp.slice(0, 16).replace('T', ' ')} UTC` },
        }).catch(() => undefined);
      };
      const alertRemoved = async () => {
        if (!removedSince) return;
        await alertTwoStepRemoved(db, { uid: eventData.uid, email: eventData.email, ip, timestamp, removedSince, auditId: docRef.id });
      };

      if (eventData.event === 'session_resumed' || eventData.event === 'workspace_opened') {
        const action = eventData.event === 'session_resumed' ? 'SESSION_RESUMED' : 'WORKSPACE_OPENED';
        const description = eventData.event === 'session_resumed' ? 'User resumed an existing session' : 'User opened a workspace';
        await alertNewNetwork();
        await alertRemoved();
        await Promise.all(
          books.map(({ workspaceId }) =>
            writeServerAuditLog(
              {
                workspaceId,
                uid: eventData.uid,
                email: eventData.email,
                action,
                entityType: 'auth',
                entityId: eventData.uid,
                timestamp,
                details: { description, loginAuditId: docRef.id, ip },
              },
              { db },
            ),
          ),
        );
      } else if (eventData.event === 'login') {
        await alertNewNetwork();
        await alertRemoved();
        await Promise.all(
          books.map(({ workspaceId }) =>
            writeServerAuditLog(
              {
                workspaceId,
                uid: eventData.uid,
                email: eventData.email,
                action: 'USER_LOGIN',
                entityType: 'auth',
                entityId: eventData.uid,
                timestamp,
                details: { description: 'User authenticated and entered workspace session', loginAuditId: docRef.id, ip },
              },
              { db },
            ),
          ),
        );
      } else {
        const burst = await countRecentFailedLogins(db, eventData.uid, timestamp).catch(() => 0);
        if (burst >= FAILED_LOGIN_BURST_THRESHOLD && books.length > 0) {
          const parsedMs = Date.parse(timestamp);
          const bucket = Number.isFinite(parsedMs) ? Math.floor(parsedMs / FAILED_LOGIN_BURST_WINDOW_MS) : 0;
          await Promise.all(
            books.map(async ({ workspaceId, ownerUid }) => {
              const notified = await notify(db, {
                workspaceId,
                kind: 'security.failed_login_burst',
                title: 'Repeated failed sign-in attempts detected',
                message: `${burst} failed sign-in attempts were recorded for ${eventData.email || eventData.uid} within 15 minutes (latest IP ${ip}). Review Settings → Security if this was unexpected.`,
                eventKey: `failed-login-burst:${eventData.uid}:${bucket}`,
                onlyUids: recipientsFor(ownerUid),
              });
              if (notified > 0 || burst === FAILED_LOGIN_BURST_THRESHOLD) {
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
                      description: `Detected ${burst} failed login attempts within 15 minutes`,
                      failedAttempts: burst,
                      ip,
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
  explicitWsId?: string,
): Promise<Array<{ workspaceId: string; ownerUid: string | null }>> {
  const seen = new Map<string, string | null>();
  const ownerOf = (d: Record<string, unknown> | undefined, fallback: string | null = null) =>
    typeof d?.uid === 'string' && d.uid ? d.uid : fallback;

  if (explicitWsId) {
    const wsDoc = await db.collection('workspaces').doc(explicitWsId).get();
    if (wsDoc.exists && isWorkspaceMemberData(wsDoc.data(), { uid }, explicitWsId)) {
      seen.set(explicitWsId, ownerOf(wsDoc.data()));
    }
    return Array.from(seen, ([workspaceId, ownerUid]) => ({ workspaceId, ownerUid }));
  }

  const [owned, member] = await Promise.all([
    db.collection('workspaces').where('uid', '==', uid).get(),
    db.collection('workspaces').where('members', 'array-contains', uid).get(),
  ]);
  for (const d of owned.docs) seen.set(d.id, ownerOf(d.data(), uid));
  for (const d of member.docs) if (!seen.has(d.id)) seen.set(d.id, ownerOf(d.data()));

  const pool = (db as unknown as { pool?: { query?: (sql: string, p?: unknown[]) => Promise<{ rows: Array<{ id: string; owner_uid: string | null }> }> } }).pool;
  if (typeof pool?.query === 'function') {
    try {
      const res = await pool.query(
        `select id, data->>'uid' as owner_uid from ${db.tableSource('workspaces')}
         where (data->'admins'->$1) = 'true'::jsonb
            or (jsonb_typeof(data->'members') is distinct from 'array'
                and jsonb_typeof(data->'roles'->$1) = 'string'
                and coalesce(data->'roles'->>$1, '') <> '')`,
        [uid],
      );
      for (const r of res.rows) if (r.id && !seen.has(r.id)) seen.set(r.id, r.owner_uid || null);
    } catch {
      // ignore
    }
  } else if (typeof (db as unknown as { entries?: unknown }).entries === 'function') {
    for (const e of (db as unknown as { entries: (c: string) => Array<{ id: string; data: Record<string, unknown> }> }).entries('workspaces')) {
      if (!seen.has(e.id) && isWorkspaceMemberData(e.data, { uid }, e.id)) seen.set(e.id, ownerOf(e.data));
    }
  }
  return Array.from(seen, ([workspaceId, ownerUid]) => ({ workspaceId, ownerUid }));
}

export async function countRecentFailedLogins(
  db: Firestore,
  uid: string,
  nowIso: string = new Date().toISOString(),
): Promise<number> {
  const ms = Date.parse(nowIso);
  const cutoff = new Date((Number.isFinite(ms) ? ms : Date.now()) - FAILED_LOGIN_BURST_WINDOW_MS).toISOString();
  const snap = await db
    .collection('loginAudits')
    .where('uid', '==', uid)
    .where('event', '==', 'failed_login')
    .where('timestamp', '>=', cutoff)
    .limit(FAILED_LOGIN_BURST_THRESHOLD + 5)
    .get();
  return snap.docs.length;
}

const READS_TWO_STEP = new Set(['login', 'session_resumed', 'workspace_opened', 'two_step_check']);

/** The last reading of the account's two-step code (a sign-in or a setup check), when it showed one. */
export async function twoStepRemovedSince(db: Firestore, uid: string): Promise<{ id: string; timestamp: string } | null> {
  // filtered in the database before the limit: no number of logouts or refreshes can push the reading out (Codex #1157)
  const snap = await db.collection('loginAudits').where('uid', '==', uid).where('event', 'in', [...READS_TWO_STEP])
    .orderBy('timestamp', 'desc').limit(1).get();
  const doc = snap.docs[0];
  const last = doc?.data();
  return last && (last.metadata as Record<string, unknown> | undefined)?.twoStep === true
    ? { id: String(last.id || doc!.id), timestamp: String(last.timestamp || '') }
    : null;
}

/**
 * The code is an account's, not a workspace's: every workspace the person is in hears it (the person and
 * that workspace's owner), once per removal (the key is the reading that still showed the code).
 */
async function alertTwoStepRemoved(db: Firestore, input: {
  uid: string; email?: string; ip: string; timestamp: string; removedSince: { id: string; timestamp: string }; auditId: string;
}): Promise<void> {
  const books = await resolveUserWorkspaces(db, input.uid);
  await sendSecurityEmail(db, {
    uid: input.uid, email: input.email, kind: 'twoStepOff',
    values: { time: `${input.timestamp.slice(0, 16).replace('T', ' ')} UTC` },
  }).catch(() => undefined);
  await Promise.all(books.map(async ({ workspaceId, ownerUid }) => {
    await notify(db, {
      workspaceId,
      kind: 'security.two_step_removed',
      title: 'Two-step login was removed from an account',
      message: `${input.email || input.uid} had two-step login at the sign-in of ${input.removedSince.timestamp.slice(0, 16).replace('T', ' ')} UTC and has none now. If this was not you, set it up again in Settings → Security, sign out other sessions and change your password.`,
      eventKey: `two-step-removed:${input.uid}:${input.removedSince.id}`,
      onlyUids: ownerUid && ownerUid !== input.uid ? [input.uid, ownerUid] : [input.uid],
    });
    await writeServerAuditLog({
      workspaceId, uid: input.uid, email: input.email, action: 'TWO_STEP_REMOVED', entityType: 'auth', entityId: input.uid, timestamp: input.timestamp,
      details: { description: 'Two-step login was on at the previous sign-in and is off now', previousLoginAuditId: input.removedSince.id, loginAuditId: input.auditId, ip: input.ip },
    }, { db });
  }));
}

/**
 * SEC-12: a password-only session asking whether it must set up two-step login (a workspace requires it) has
 * no code by definition, and cannot reach the sign-in record until it sets one up. A code seen at the last
 * reading is reported here, so setting up a new one afterwards cannot hide the removal. Only a removal is
 * written: a setup check that changes nothing leaves no row.
 */
export async function recordTwoStepCheck(db: Firestore, input: { uid: string; email?: string; ip?: string }): Promise<boolean> {
  try {
    const removedSince = await twoStepRemovedSince(db, input.uid);
    if (!removedSince) return false;
    const docRef = db.collection('loginAudits').doc();
    const timestamp = new Date().toISOString();
    const ip = input.ip || 'unknown';
    await docRef.set({ id: docRef.id, uid: input.uid, event: 'two_step_check', ip, userAgent: 'unknown', email: input.email || '', metadata: { twoStep: false }, timestamp, createdAt: timestamp });
    await alertTwoStepRemoved(db, { uid: input.uid, email: input.email, ip, timestamp, removedSince, auditId: docRef.id });
    return true;
  } catch (err) {
    console.error('[authAuditService] Failed to record a two-step check:', err);
    return false;
  }
}

export async function isNewSignInNetwork(db: Firestore, uid: string, ip: string): Promise<boolean> {
  if (!ip || ip === 'unknown') return false;
  const logins = db.collection('loginAudits').where('uid', '==', uid).where('event', '==', 'login');
  const [anyBefore, fromHere] = await Promise.all([logins.limit(1).get(), logins.where('ip', '==', ip).limit(1).get()]);
  return !anyBefore.empty && fromHere.empty;
}
