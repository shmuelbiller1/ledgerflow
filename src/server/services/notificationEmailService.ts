import { BRAND } from '../../config/brand';
import { requireLiveDb } from '../db/firestore';
import type { Firestore, Transaction } from '../db/firestore';
import { digestEmail, noticeEmail } from '../../lib/noticeEmailBody';
import { emailMode, type NotificationEmailMode } from '../../lib/notificationEmail';
import { isMailConfigured, sendMail } from './mailer';
import { getTrustedAppUrl } from '../utils/urlHelper';
import { logger } from '../utils/logger';
import { noticeIn, personLanguage } from './noticeWords';
import { assertEmailAllowance, PlanLimitError } from './planLimitEnforcement';
import { booksAtRest } from '../../lib/scheduledWork';
import { NOTIFICATION_TYPES, notificationRecipients, workspaceMemberIds, type NotificationType } from '../../lib/notifications';

/**
 * Notices by email (S-18). The choice is kept on the person's user record (`notificationEmail`,
 * written by the server: GET/PUT /api/v1/account/notification-email). "Each as it happens" is sent
 * by notify() right after the notice is stored; "one a day" is the nightly digest of what they have
 * not read since the last one. Nothing is sent when no email provider is set up; a failed email never
 * stops the notice itself.
 */
export async function getNotificationEmail(db: Firestore, uid: string): Promise<NotificationEmailMode> {
  return emailMode((await db.collection('users').doc(uid).get()).data()?.notificationEmail);
}

/** The write of setNotificationEmail inside a given transaction (registered command `account.setnotificationemail`). */
export async function setNotificationEmailInTransaction(db: Firestore, tx: Transaction, uid: string, mode: NotificationEmailMode): Promise<{ mode: NotificationEmailMode; previousMode: NotificationEmailMode }> {
  const ref = db.collection('users').doc(uid);
  const current = (await tx.get(ref)).data();
  const previousMode = emailMode(current?.notificationEmail);
  tx.set(ref, { ...(current || {}), uid, notificationEmail: mode, updatedAt: new Date().toISOString() });
  return { mode, previousMode };
}

export async function setNotificationEmail(db: Firestore, uid: string, mode: NotificationEmailMode): Promise<NotificationEmailMode> {
  return (await db.runTransaction(t => setNotificationEmailInTransaction(db, t, uid, mode))).mode;
}

const appUrl = () => { try { return getTrustedAppUrl(); } catch { return `https://${BRAND.domain}`; } };

async function logNoticeEmail(db: Firestore, event: Record<string, unknown>) {
  const ref = db.collection('emailEvents').doc();
  await ref.set({ id: ref.id, ...event, recipient: String(event.recipient || '').toLowerCase(), timestamp: new Date().toISOString() });
}

/** Re-read the books at the email boundary; a recipient list captured earlier may be stale. */
async function currentRecipientWorkspace(
  db: Firestore,
  workspaceId: string,
  uid: string,
  kind?: NotificationType,
): Promise<Record<string, unknown> | undefined> {
  const snap = await db.collection('workspaces').doc(workspaceId).get();
  const workspace = snap.data();
  if (!snap.exists || !workspace || booksAtRest(workspace) || !workspaceMemberIds(workspace).includes(uid)) return undefined;
  if (kind && !notificationRecipients(workspace, kind, new Map(), undefined).includes(uid)) return undefined;
  return workspace;
}

/** Called by notify() with the people just told and their user records. */
export async function emailNoticeNow(
  db: Firestore,
  recipients: Array<{ uid: string; user?: Record<string, unknown> }>,
  notice: { workspaceId: string; workspace: Record<string, unknown>; workspaceName: string; title: string; message: string; kind?: NotificationType },
) {
  if (!isMailConfigured() || booksAtRest(notice.workspace)) return 0;
  let sent = 0;
  for (const { uid, user } of recipients) {
    const to = typeof user?.email === 'string' ? user.email : '';
    if (!to || emailMode(user?.notificationEmail) !== 'immediate') continue;
    try {
      // Membership and role are per recipient, so each person gets a fresh check.
      const current = await currentRecipientWorkspace(db, notice.workspaceId, uid, notice.kind);
      if (!current) continue;
      await assertEmailAllowance(db, notice.workspaceId, current);
      const language = personLanguage(user);
      const translated = noticeIn(language, notice);
      const result = await sendMail({ to, ...noticeEmail({
        workspaceName: String(current.name || notice.workspaceName),
        title: translated.title,
        message: translated.message,
      }, appUrl(), language) });
      await logNoticeEmail(db, {
        workspaceId: notice.workspaceId, event: 'sent', kind: 'notice', uid,
        provider: result.provider, messageId: result.messageId || null,
      });
      sent++;
    } catch (err) {
      logger.warn('notice email failed', { uid, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return sent;
}

/** The nightly digest: for each person who chose it, the notices they have not read since the last one (or a day). */
export async function runNotificationDigest(db: Firestore, now = new Date()): Promise<number> {
  requireLiveDb(db, 'Notification digest');
  if (!isMailConfigured()) return 0;
  const { rows: people } = await db.pool.query<{ id: string; data: Record<string, unknown> }>(
    `select id, data from ${db.tableSource('users')} where data->>'notificationEmail' = 'daily'`);
  const names = new Map<string, string>();
  let sent = 0;
  for (const person of people) {
    const to = typeof person.data.email === 'string' ? person.data.email : '';
    if (!to) continue;
    const since = typeof person.data.lastDigestAt === 'string' ? person.data.lastDigestAt : new Date(now.getTime() - 86_400_000).toISOString();
    const { rows } = await db.pool.query<{ workspace_id: string; kind: string; title: string; message: string; created: string }>(
      `select workspace_id, data->>'kind' as kind, data->>'title' as title, data->>'message' as message, data->>'createdAt' as created
         from ${db.tableSource('notifications')}
        where data->>'uid' = $1 and coalesce((data->>'read')::boolean, false) = false and data->>'createdAt' > $2
        order by data->>'createdAt' limit 200`, [person.id, since]);
    try {
      const allowedRows: typeof rows = [];
      const workspaceChecks = new Map<string, { allowed: boolean; exists: boolean; name: string; workspace?: Record<string, unknown> }>();
      for (const row of rows) {
        const workspaceId = row.workspace_id;
        // Missing scope or an unknown kind is not safe to infer: never email it.
        if (!workspaceId || !row.kind || !Object.hasOwn(NOTIFICATION_TYPES, row.kind)) continue;
        let check = workspaceChecks.get(workspaceId);
        if (!check) {
          try {
            const snap = await db.collection('workspaces').doc(workspaceId).get();
            const wsData = snap.data();
            let allowed = snap.exists && Boolean(wsData) && !booksAtRest(wsData);
            if (allowed && wsData) {
              try {
                await assertEmailAllowance(db, workspaceId, wsData, now);
              } catch (err) {
                if (err instanceof PlanLimitError && err.code === 'EMAIL_CAPACITY_EXCEEDED') {
                  allowed = false;
                  logger.warn('notice digest workspace skipped at email cap', { uid: person.id, workspaceId });
                } else {
                  throw err;
                }
              }
            }
            check = { allowed, exists: snap.exists, name: String(wsData?.name || ''), ...(wsData ? { workspace: wsData } : {}) };
            if (wsData && !names.has(workspaceId)) names.set(workspaceId, check.name);
          } catch (err) {
            // One unreadable books record must not make another workspace's mail unsafe or suppress it.
            check = { allowed: false, exists: false, name: '' };
            logger.warn('notice digest workspace could not be checked', { uid: person.id, workspaceId, error: err instanceof Error ? err.message : String(err) });
          }
          workspaceChecks.set(workspaceId, check);
        }
        const kind = row.kind as NotificationType;
        const currentlyEligible = check.workspace
          && notificationRecipients(check.workspace, kind, new Map(), undefined).includes(person.id);
        if (check.allowed && currentlyEligible) allowedRows.push(row);
      }
      const language = personLanguage(person.data);
      const email = digestEmail(allowedRows.map(r => ({ workspaceName: names.get(r.workspace_id) || '', ...noticeIn(language, r), createdAt: r.created })), appUrl(), language);
      const digestWorkspaceIds = Array.from(new Set(allowedRows.map(r => r.workspace_id).filter(Boolean)));
      if (email) {
        const result = await sendMail({ to, ...email });
        sent++;
        // The send has happened: do not let a later logging failure make the next run send it again.
        try {
          await db.collection('users').doc(person.id).set({ lastDigestAt: now.toISOString() }, { merge: true });
        } catch (err) {
          logger.warn('notice digest checkpoint failed after send', { uid: person.id, error: err instanceof Error ? err.message : String(err) });
        }
        for (const workspaceId of digestWorkspaceIds) {
          if (!workspaceChecks.get(workspaceId)?.exists) continue;
          try {
            await logNoticeEmail(db, {
              workspaceId, event: 'sent', kind: 'digest', uid: person.id,
              provider: result.provider, messageId: result.messageId || null,
            });
          } catch (err) {
            logger.warn('notice digest event log failed after send', { uid: person.id, workspaceId, error: err instanceof Error ? err.message : String(err) });
          }
        }
      } else if (rows.length === 0) {
        // With no unread rows there is nothing to retry; advance the scan checkpoint as before.
        await db.collection('users').doc(person.id).set({ lastDigestAt: now.toISOString() }, { merge: true });
      }
      // If rows existed but no email was sent, leave the checkpoint behind so a later run can retry them.
    } catch (err) {
      logger.warn('notice digest failed', { uid: person.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return sent;
}

export async function runDailyNotificationDigest() {
  const { getDb } = await import('../db/firestore');
  return runNotificationDigest(getDb());
}
