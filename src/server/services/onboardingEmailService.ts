import { getDb, type Firestore } from '../db/firestore';
import { sendMail, isMailConfigured } from './mailer';
import { buildOnboardingEmails, type OnboardingEmailDay } from '../../lib/onboardingEmails';
import { getTrustedAppUrl } from '../utils/urlHelper';
import { logger } from '../utils/logger';

const DAY_MS = 86_400_000;
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** Explicit revocation/opt-out markers that stop onboarding mail when present (absent keeps existing behaviour). */
function onboardingOptedOut(workspace: Record<string, unknown>, user?: Record<string, unknown>): boolean {
  return workspace.onboardingEmailsEnabled === false
    || workspace.onboardingEmailsOptOut === true
    || workspace.emailOptOut === true
    || user?.onboardingEmailsOptOut === true
    || user?.emailOptOut === true;
}

/**
 * G-8: daily onboarding delivery. Delivery is bound to the CURRENT workspace owner (uid, then the
 * owner's user profile email), never to the stale creation-time ownerEmail after an ownership transfer.
 * The provider idempotency key and per-workspace sent map make cron retries safe; one workspace's
 * failure is isolated so later workspaces still receive their due messages. If mail is not configured
 * this job is a no-op, not a failed claim that mail was sent.
 */
export async function runDailyOnboardingEmails(db: Firestore = getDb(), now = new Date()): Promise<{ sent: number; skipped: number }> {
  if (!isMailConfigured()) return { sent: 0, skipped: 0 };
  const workspaces = await db.collection('workspaces').get();
  const today = now.toISOString().slice(0, 10);
  let sent = 0, skipped = 0;
  const appOrigin = getTrustedAppUrl();
  for (const doc of workspaces.docs) {
    try {
      const workspace = doc.data() as Record<string, unknown>;
      const createdAt = Date.parse(String(workspace.createdAt || ''));
      const ownerUid = typeof workspace.uid === 'string' && workspace.uid.trim() ? workspace.uid.trim() : '';
      let currentOwner: Record<string, unknown> | undefined;
      let email = '';
      if (ownerUid) {
        // The creator/current owner uid is authoritative; after an ownership transfer the old
        // ownerEmail must not receive mail for the successor's workspace.
        try {
          currentOwner = (await db.collection('users').doc(ownerUid).get()).data() as Record<string, unknown> | undefined;
        } catch { currentOwner = undefined; }
        email = typeof currentOwner?.email === 'string' ? currentOwner.email.trim() : '';
      } else {
        // Legacy/test rows without an owner uid keep the stored contact.
        email = String(workspace.ownerEmail || '').trim();
      }
      if (!email || !email.includes('@') || !Number.isFinite(createdAt) || onboardingOptedOut(workspace, currentOwner)) { skipped++; continue; }
      const ageDays = Math.floor((Date.parse(`${today}T00:00:00.000Z`) - Date.parse(new Date(createdAt).toISOString().slice(0, 10) + 'T00:00:00.000Z')) / DAY_MS);
      if (ageDays < 1 || ageDays > 30) continue;
      const templates = buildOnboardingEmails({
        ownerName: String(currentOwner?.name || workspace.ownerName || 'Owner'),
        workspaceName: String(workspace.name || 'Your workspace'),
        appOrigin,
      });
      const due = templates.filter(template => ageDays >= template.day).sort((a, b) => a.day - b.day);
      const sentMap = workspace.onboardingEmailsSent && typeof workspace.onboardingEmailsSent === 'object' ? workspace.onboardingEmailsSent as Record<string, string> : {};
      for (const template of due) {
        const key = String(template.day);
        if (sentMap[key]) continue;
        const subject = template.subjectEn;
        const body = template.plainTextEn;
        const html = `<div>${body.split('\n').map(line => `<p>${escapeHtml(line) || '&nbsp;'}</p>`).join('')}</div>`;
        await sendMail({ to: email, subject, text: body, html, idempotencyKey: `onboarding:${doc.id}:${template.slug}` });
        // Persist after delivery. Provider idempotency protects the narrow crash window between send and update.
        await doc.ref.update({ [`onboardingEmailsSent.${key}`]: now.toISOString(), onboardingLastEmailDate: today });
        sent++;
      }
    } catch (err) {
      // One workspace's send or marker failure must not stop later workspaces' onboarding.
      skipped++;
      logger.warn('onboarding email skipped after failure', { workspaceId: doc.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { sent, skipped };
}

export const ONBOARDING_EMAIL_DAYS: readonly OnboardingEmailDay[] = [1, 3, 7];
