/**
 * P2-33: one look for every email the app sends, in English and Hebrew. Every builder puts its
 * content in this frame: brand name on top, white card, one blue button, muted footer. RTL
 * languages get dir="rtl" on the wrapper and the card so the whole message reads right to left.
 */
import { BRAND_NAME } from '../config/brand';
import { BASE_LANGUAGE, isLanguage, isRtl, type Language } from '../locales/config';

export const EMAIL_FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
export const EMAIL_TEXT = '#1e293b';
export const EMAIL_MUTED = '#64748b';
export const EMAIL_ACCENT = '#2563eb';
export const EMAIL_BORDER = '#e2e8f0';

export const escapeEmailHtml = (value: string) => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#039;');

export interface EmailFrameOptions {
  language?: Language;
  /** The message, already escaped / built with the helpers below. */
  bodyHtml: string;
  /** Footer text already escaped; omitted → the brand name alone. */
  footerHtml?: string;
  /** Reports and onboarding keep their old outer shape; default adds lang on the RTL wrapper. */
  rootLang?: boolean;
}

export const emailParagraph = (html: string, rtl = false) =>
  `<p style="margin:0 0 14px;color:${EMAIL_TEXT};${rtl ? 'text-align:right;' : ''}">${html}</p>`;

export const emailButton = (href: string, labelHtml: string, rtl = false) => {
  const safeHref = escapeEmailHtml(encodeURI(href));
  return `<p style="margin:28px 0;${rtl ? 'text-align:right;' : ''}"><a href="${safeHref}" style="background-color:${EMAIL_ACCENT};color:#ffffff;padding:12px 24px;text-decoration:none;border-radius:6px;font-weight:600;display:inline-block">${labelHtml}</a></p>`;
};

export const emailHeading = (html: string, rtl = false) =>
  `<h2 style="color:#0f172a;margin-top:0;margin-bottom:16px;font-size:20px;${rtl ? 'text-align:right;' : ''}">${html}</h2>`;

export function emailFrame(options: EmailFrameOptions): string {
  const language = isLanguage(options.language) ? options.language : BASE_LANGUAGE;
  const rtl = isRtl(language);
  const rootAttrs = rtl ? ` dir="rtl"${options.rootLang === false ? '' : ` lang="${language}"`}` : '';
  const cardDir = rtl ? ' dir="rtl"' : '';
  const align = rtl ? ';text-align:right' : '';
  const brand = `<p style="font-family:${EMAIL_FONT};font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${EMAIL_ACCENT};margin:0 0 16px">${escapeEmailHtml(BRAND_NAME)}</p>`;
  const footer = options.footerHtml
    ?? `<p style="font-size:12px;color:${EMAIL_MUTED};margin:0">${escapeEmailHtml(BRAND_NAME)}</p>`;
  return `<div${rootAttrs}><div${cardDir} style="font-family:${EMAIL_FONT};line-height:1.6;color:${EMAIL_TEXT};max-width:600px;margin:0 auto;border:1px solid ${EMAIL_BORDER};border-radius:8px;padding:24px;background:#ffffff${align}">${brand}${options.bodyHtml}<hr style="border:none;border-top:1px solid ${EMAIL_BORDER};margin:24px 0" />${footer}</div></div>`;
}
