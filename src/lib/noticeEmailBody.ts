import { BRAND_NAME } from '../config/brand';
import { emailsWords } from '../locales/both/emails';
import { BASE_LANGUAGE, type Language } from '../locales/config';
import { directionOf } from './i18n/uiLanguage';

/** The emails of S-18 (notificationEmail.ts): every piece of text escaped; the server decides who gets what, in which language, and sends. */
export interface NoticeForEmail { workspaceName: string; title: string; message: string; createdAt?: string }
export interface BuiltEmail { subject: string; html: string; text: string }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
/** Text on one line: control characters (line breaks, tabs…) become spaces. */
const clip = (s: unknown, max: number) => [...String(s ?? '')].map(ch => { const code = ch.charCodeAt(0); return code < 32 || code === 127 ? ' ' : ch; }).join('').replace(/ {2,}/g, ' ').trim().slice(0, max);
type EmailLanguage = Language;
const wordsIn = (language: EmailLanguage): typeof emailsWords.t => (id, values) => emailsWords.t(id, values, language);
const footer = (appUrl: string, language: EmailLanguage) => wordsIn(language)('notificationEmail.footer', { product: BRAND_NAME, appUrl });
/** A right-to-left email is wrapped with its language and direction; an English email is as it was. */
const page = (html: string, language: EmailLanguage) => language !== BASE_LANGUAGE && directionOf(language) === 'rtl'
  ? `<div dir="rtl" lang="${language}">${html}</div>`
  : html;

export function noticeEmail(notice: NoticeForEmail, appUrl: string, language: EmailLanguage = BASE_LANGUAGE): BuiltEmail {
  const open = wordsIn(language)('notificationEmail.open', { product: BRAND_NAME });
  const title = clip(notice.title, 140);
  const message = clip(notice.message, 400);
  const workspace = clip(notice.workspaceName, 80) || `${BRAND_NAME}`;
  return {
    subject: `${workspace}: ${title}`,
    html: page(`<p><strong>${esc(title)}</strong></p><p>${esc(message)}</p><p><a href="${esc(appUrl)}">${esc(open)}</a></p><p style="color:#666;font-size:12px">${esc(footer(appUrl, language))}</p>`, language),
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
    htmlParts.push(`<h3>${esc(workspace)}</h3><ul>${list.map(n => `<li><strong>${esc(clip(n.title, 140))}</strong><br>${esc(clip(n.message, 400))}</li>`).join('')}</ul>`);
    textParts.push(`${workspace}\n${list.map(n => `- ${clip(n.title, 140)}: ${clip(n.message, 400)}`).join('\n')}`);
  }
  const count = notices.length === 1 ? t('notificationEmail.unread1') : t('notificationEmail.unread', { count: notices.length });
  const moreText = more > 0 ? t('notificationEmail.more', { more }) : '';
  return {
    subject: `${BRAND_NAME}: ${count}`,
    html: page(`<p>${esc(count)}:</p>${htmlParts.join('')}${moreText ? `<p>${esc(moreText)}</p>` : ''}<p><a href="${esc(appUrl)}">${esc(open)}</a></p><p style="color:#666;font-size:12px">${esc(footer(appUrl, language))}</p>`, language),
    text: `${count}:\n\n${textParts.join('\n\n')}${moreText ? `\n\n${moreText}` : ''}\n\n${open}: ${appUrl}\n\n${footer(appUrl, language)}`,
  };
}
