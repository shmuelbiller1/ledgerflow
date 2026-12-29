import type { Firestore } from '../../../server/db/firestore';
import { isMailConfigured, sendMail } from '../../../server/services/mailer';
import { personLanguage } from '../../../server/services/noticeWords';
import { logger } from '../../../server/utils/logger';
import { BRAND_NAME } from '../../../config/brand';
import { BASE_LANGUAGE, isRtl, type Language } from '../../../locales/config';
import { emailsWords } from '../../../locales/both/emails';
import { emailFrame, emailParagraph, escapeEmailHtml } from '../../../lib/emailFrame';

/**
 * Security news by email: a new device, a new password, two-step sign-in switched off, and a new
 * app connected. These never depend on the marketing/notice email choice. No message contains a
 * link that asks for a password, a one-time code, or a sign-in form.
 */
export type SecurityEmailKind = 'newDevice' | 'newPassword' | 'twoStepOff' | 'newApp';

export interface SecurityEmailBody {
  subject: string;
  html: string;
  text: string;
}

export function securityEmailBody(
  kind: SecurityEmailKind,
  values: Record<string, string> = {},
  language: Language = BASE_LANGUAGE,
): SecurityEmailBody {
  const t = (id: Parameters<typeof emailsWords.t>[0], more?: Record<string, string | number>) =>
    emailsWords.t(id, { product: BRAND_NAME, ...values, ...more }, language);
  const subject = t(`securityEmail.${kind}.subject`);
  const text = t(`securityEmail.${kind}.body`);
  const rtl = isRtl(language);
  const paragraphs = text.split('\n').filter(Boolean).map(line => emailParagraph(escapeEmailHtml(line), rtl)).join('');
  const html = emailFrame({
    language,
    bodyHtml: paragraphs,
    footerHtml: `<p style="font-size:12px;color:#64748b;margin:0">${escapeEmailHtml(t('securityEmail.footer'))}</p>`,
  });
  return { subject, html, text };
}

function ownerUids(workspace: Record<string, unknown>): string[] {
  const ids = new Set<string>();
  if (typeof workspace.uid === 'string' && workspace.uid) ids.add(workspace.uid);
  const roles = workspace.roles && typeof workspace.roles === 'object' ? workspace.roles as Record<string, unknown> : {};
  for (const [uid, role] of Object.entries(roles)) {
    if (role === 'owner') ids.add(uid);
  }
  return [...ids];
}

/**
 * Send security news to the account owner, or to every owner of the workspace for workspace events.
 * Best effort: a mail failure never blocks the security action that caused it.
 */
export async function sendSecurityEmail(
  db: Firestore,
  input: {
    kind: SecurityEmailKind;
    uid?: string;
    email?: string;
    workspaceId?: string;
    values?: Record<string, string>;
    language?: Language;
  },
): Promise<number> {
  if (!isMailConfigured()) return 0;
  const values = { ...(input.values || {}) };
  const recipients: Array<{ uid?: string; email: string; language?: Language }> = [];
  const seen = new Set<string>();
  const add = (uid: string | undefined, email: unknown, language?: Language) => {
    const address = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!address || !address.includes('@') || seen.has(address)) return;
    seen.add(address);
    recipients.push({ uid, email: address, language });
  };

  const workspaceKind = input.kind === 'newApp' || input.kind === 'twoStepOff';
  if (workspaceKind && input.workspaceId) {
    const workspace = (await db.collection('workspaces').doc(input.workspaceId).get()).data() as Record<string, unknown> | undefined;
    if (workspace) {
      values.workspaceName = String(workspace.name || BRAND_NAME);
      for (const uid of ownerUids(workspace)) {
        const user = (await db.collection('users').doc(uid).get()).data() as Record<string, unknown> | undefined;
        add(uid, user?.email ?? (uid === input.uid ? input.email : undefined), personLanguage(user));
      }
    }
  }
  if (recipients.length === 0) {
    let user: Record<string, unknown> | undefined;
    if (input.uid) {
      user = (await db.collection('users').doc(input.uid).get()).data() as Record<string, unknown> | undefined;
    }
    add(input.uid, input.email ?? user?.email, user ? personLanguage(user) : input.language);
  }

  let sent = 0;
  for (const recipient of recipients) {
    try {
      const body = securityEmailBody(input.kind, values, recipient.language || input.language || BASE_LANGUAGE);
      await sendMail({ to: recipient.email, subject: body.subject, html: body.html, text: body.text });
      sent++;
    } catch (error) {
      logger.warn('security email failed', {
        kind: input.kind,
        recipient: recipient.email.replace(/^(.).*@/, '$1***@'),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return sent;
}
