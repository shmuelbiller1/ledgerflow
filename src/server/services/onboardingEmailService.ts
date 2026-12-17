import { getDb, type Firestore } from '../db/firestore';
import { sendMail, isMailConfigured } from './mailer';
import { buildOnboardingEmails, type OnboardingEmailDay } from '../../lib/onboardingEmails';

const DAY_MS = 86_400_000;
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/**
 * G-8: daily onboarding delivery. Workspace creation stores the owner contact and creation time;
 * the provider idempotency key and per-workspace sent map make cron retries safe. If mail is not
 * configured this job is a no-op, not a failed claim that mail was sent.
 */
export async function runDailyOnboardingEmails(db: Firestore = getDb(), now = new Date()): Promise<{ sent: number; skipped: number }> {
  if (!isMailConfigured()) return { sent: 0, skipped: 0 };
  const workspaces = await db.collection('workspaces').get();
  const today = now.toISOString().slice(0, 10);
  let sent = 0, skipped = 0;
  for (const doc of workspaces.docs) {
    const workspace = doc.data();
    const email = String(workspace.ownerEmail || '').trim();
    const createdAt = Date.parse(String(workspace.createdAt || ''));
    if (!email || !email.includes('@') || !Number.isFinite(createdAt)) { skipped++; continue; }
    const ageDays = Math.floor((Date.parse(`${today}T00:00:00.000Z`) - Date.parse(new Date(createdAt).toISOString().slice(0, 10) + 'T00:00:00.000Z')) / DAY_MS);
    if (ageDays < 1 || ageDays > 30) continue;
    const templates = buildOnboardingEmails({ ownerName: String(workspace.ownerName || 'Owner'), workspaceName: String(workspace.name || 'Your workspace'), appOrigin: String(process.env.APP_ORIGIN || 'https://app.ledgerflow.example') });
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
  }
  return { sent, skipped };
}

export const ONBOARDING_EMAIL_DAYS: readonly OnboardingEmailDay[] = [1, 3, 7];
