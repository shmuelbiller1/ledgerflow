import { getDb, type Firestore } from '../db/firestore';
import { sendMail, isMailConfigured, configuredMailProvider, mailProviderHonorsIdempotency } from './mailer';
import { buildOnboardingEmails, setupEmailChoice, type OnboardingEmailDay } from '../../lib/onboardingEmails';
import { booksAtRest } from '../../lib/scheduledWork';
import { getDateInTimezoneISO } from '../../lib/calendarDate';
import { getTrustedAppUrl } from '../utils/urlHelper';
import { logger } from '../utils/logger';
import { BASE_LANGUAGE, isRtl } from '../../locales/config';
import { emailFrame, emailParagraph, escapeEmailHtml } from '../../lib/emailFrame';

const DAY_MS = 86_400_000;

/**
 * G-8: daily onboarding delivery, only to an owner who asked for it (`setupEmails` on their own profile, #1223), in the
 * language they chose, one message a run. The days are counted from the day they asked, in the books' time zone.
 * Delivery is bound to the CURRENT workspace owner (uid, then the
 * owner's user profile email), never to the stale creation-time ownerEmail after an ownership transfer.
 * A delivery intent is saved before each send and its outcome is recorded in `onboardingEmailsSent`.
 * If an attempt is interrupted, only Resend (which honors the idempotency key) retries automatically;
 * other transports are marked `ambiguous` and skipped so a send whose marker update failed cannot be
 * delivered twice. One workspace's failure is isolated so later workspaces still receive their due
 * messages. If mail is not configured this job is a no-op, not a failed claim that mail was sent.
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
      if (booksAtRest(workspace)) { skipped++; continue; }
      const ownerUid = typeof workspace.uid === 'string' ? workspace.uid.trim() : '';
      if (!ownerUid) { skipped++; continue; }
      const owner = (await db.collection('users').doc(ownerUid).get()).data() as Record<string, unknown> | undefined;
      const email = typeof owner?.email === 'string' ? owner.email.trim() : '';
      const choice = setupEmailChoice(owner, doc.id);
      if (!choice || !email.includes('@')) { skipped++; continue; }
      const timezone = typeof workspace.timezone === 'string' && workspace.timezone.trim() ? workspace.timezone : 'UTC';
      const dayOf = (moment: Date) => Date.parse(`${getDateInTimezoneISO(moment, timezone)}T00:00:00.000Z`);
      const ageDays = Math.round((dayOf(now) - dayOf(new Date(choice.since))) / DAY_MS);
      if (ageDays < 1 || ageDays > 30) continue;
      const templates = buildOnboardingEmails({
        ownerName: String(owner?.name || workspace.ownerName || 'Owner'),
        workspaceName: String(workspace.name || 'Your workspace'),
        appOrigin,
      });
      const due = templates.filter(template => ageDays >= template.day).sort((a, b) => a.day - b.day);
      const sentMap = workspace.onboardingEmailsSent && typeof workspace.onboardingEmailsSent === 'object' ? workspace.onboardingEmailsSent as Record<string, string> : {};
      const deliveries = workspace.onboardingEmailDeliveries && typeof workspace.onboardingEmailDeliveries === 'object'
        ? workspace.onboardingEmailDeliveries as Record<string, { status?: string; startedAt?: string; provider?: string }> : {};
      const provider = configuredMailProvider();
      for (const template of due) {
        const key = String(template.day);
        if (sentMap[key]) continue;
        const prior = deliveries[key] && typeof deliveries[key] === 'object' ? deliveries[key] : undefined;
        if (prior?.status === 'sent') continue;
        if (prior && !(prior.status === 'sending' && prior.provider === 'resend' && provider === 'resend' && mailProviderHonorsIdempotency(provider))) {
          if (prior.status !== 'ambiguous') {
            try {
              await doc.ref.update({ [`onboardingEmailDeliveries.${key}`]: { ...prior, status: 'ambiguous', detectedAt: now.toISOString() } });
            } catch (err) {
              logger.warn('onboarding email ambiguous state was not recorded', { workspaceId: doc.id, day: key, error: err instanceof Error ? err.message : String(err) });
            }
          }
          logger.warn('onboarding email skipped: an earlier delivery may have succeeded and this transport has no idempotency key', { workspaceId: doc.id, day: key, provider });
          skipped++;
          continue;
        }
        const language = choice.language;
        const copy = template.byLanguage[language] ?? template.byLanguage[BASE_LANGUAGE];
        const subject = copy.subject;
        const body = copy.plainText;
        const rtl = isRtl(language);
        const html = emailFrame({
          language,
          rootLang: false,
          bodyHtml: body.split('\n').map(line => emailParagraph(escapeEmailHtml(line) || '&nbsp;', rtl)).join(''),
        });
        const startedAt = now.toISOString();
        await doc.ref.update({ [`onboardingEmailDeliveries.${key}`]: { status: 'sending', startedAt, provider } });
        await sendMail({ to: email, subject, text: body, html, idempotencyKey: `onboarding:${doc.id}:${template.slug}` });
        // Persist after delivery. A failed marker update leaves the intent in place; a later run retries
        // only when the provider honors the key, otherwise it records the attempt as ambiguous and skips.
        await doc.ref.update({
          [`onboardingEmailsSent.${key}`]: now.toISOString(),
          onboardingLastEmailDate: today,
          [`onboardingEmailDeliveries.${key}`]: { status: 'sent', startedAt, completedAt: now.toISOString(), provider },
        });
        sent++;
        break; // a day the job did not run never brings two at once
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
