import { BRAND_NAME } from '../config/brand';
import { emailsWords } from '../locales/both/emails';
import { BASE_LANGUAGE, type Language } from '../locales/config';
import { directionOf } from './i18n/uiLanguage';
import { emailFrame, emailParagraph, escapeEmailHtml as esc } from './emailFrame';

/** The emails of S-18 (notificationEmail.ts): every piece of text escaped; the server decides who gets what, in which language, and sends. */
export interface NoticeForEmail { workspaceName: string; title: string; message: string; createdAt?: string }
export interface BuiltEmail { subject: string; html: string; text: string }

/** Text on one line: control characters (line breaks, tabs…) become spaces. */
const clip = (s: unknown, max: number) => [...String(s ?? '')].map(ch => { const code = ch.charCodeAt(0); return code < 32 || code === 127 ? ' ' : ch; }).join('').replace(/ {2,}/g, ' ').trim().slice(0, max);
type EmailLanguage = Language;
const wordsIn = (language: EmailLanguage): typeof emailsWords.t => (id, values) => emailsWords.t(id, values, language);
const footer = (appUrl: string, language: EmailLanguage) => wordsIn(language)('notificationEmail.footer', { product: BRAND_NAME, appUrl });
const footerHtml = (appUrl: string, language: EmailLanguage) =>
  `<p style="font-size:12px;color:#64748b;margin:0">${esc(footer(appUrl, language))}</p>`;
const linkHtml = (appUrl: string, label: string) =>
  `<a href="${esc(encodeURI(appUrl))}" style="color:#2563eb;text-decoration:underline">${esc(label)}</a>`;

export function noticeEmail(notice: NoticeForEmail, appUrl: string, language: EmailLanguage = BASE_LANGUAGE): BuiltEmail {
  const open = wordsIn(language)('notificationEmail.open', { product: BRAND_NAME });
  const title = clip(notice.title, 140);
  const message = clip(notice.message, 400);
  const workspace = clip(notice.workspaceName, 80) || `${BRAND_NAME}`;
  const rtl = directionOf(language) === 'rtl';
  const body = emailParagraph(`<strong>${esc(title)}</strong>`, rtl)
    + emailParagraph(esc(message), rtl)
    + emailParagraph(linkHtml(appUrl, open), rtl);
  return {
    subject: `${workspace}: ${title}`,
    html: emailFrame({ language, bodyHtml: body, footerHtml: footerHtml(appUrl, language) }),
    text: `${title}\n\n${message}\n\n${open}: ${appUrl}\n\n${footer(appUrl, language)}`,
  };
}

export function digestEmail(notices: NoticeForEmail[], appUrl: string, language: EmailLanguage = BASE_LANGUAGE): BuiltEmail | null {
  if (notices.length === 0) return null;
  const t = wordsIn(language);
  const open = t('notificationEmail.open', { product: BRAND_NAME });
  const shown = notices.slice(0, 50);
  const byWorkspace = new Map<string, NoticeForEmail[]>();
  for (const n of shown) {
    const key = clip(n.workspaceName, 80) || `${BRAND_NAME}`;
    byWorkspace.set(key, [...(byWorkspace.get(key) || []), n]);
  }
  const more = notices.length - shown.length;
  const htmlParts: string[] = [];
  const textParts: string[] = [];
  for (const [workspace, list] of byWorkspace) {
    htmlParts.push(`<h3 style="color:#0f172a;margin:16px 0 8px">${esc(workspace)}</h3><ul style="margin:0 0 12px;padding-inline-start:20px">${list.map(n => `<li><strong>${esc(clip(n.title, 140))}</strong><br>${esc(clip(n.message, 400))}</li>`).join('')}</ul>`);
    textParts.push(`${workspace}\n${list.map(n => `- ${clip(n.title, 140)}: ${clip(n.message, 400)}`).join('\n')}`);
  }
  const count = notices.length === 1 ? t('notificationEmail.unread1') : t('notificationEmail.unread', { count: notices.length });
  const moreText = more > 0 ? t('notificationEmail.more', { more }) : '';
  const rtl = directionOf(language) === 'rtl';
  const body = emailParagraph(esc(count), rtl)
    + htmlParts.join('')
    + (moreText ? emailParagraph(esc(moreText), rtl) : '')
    + emailParagraph(linkHtml(appUrl, open), rtl);
  return {
    subject: `${BRAND_NAME}: ${count}`,
    html: emailFrame({ language, bodyHtml: body, footerHtml: footerHtml(appUrl, language) }),
    text: `${count}:\n\n${textParts.join('\n\n')}${moreText ? `\n\n${moreText}` : ''}\n\n${open}: ${appUrl}\n\n${footer(appUrl, language)}`,
  };
}
