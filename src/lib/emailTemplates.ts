/**
 * Email templates (K-08, A-132) for the emails LedgerFlow sends to customers and vendors. A
 * workspace can change the subject and text of each (Settings → Emails & Reminders), including
 * per-language variants ('en', 'he'); what it hasn't changed falls back to that language's built-in
 * default (or the workspace's base template for English). Templates are plain text with
 * {{placeholders}}; the HTML version is built from the text with everything escaped, so a template
 * can't inject markup, and the text version is sent alongside (BL-08). Used by the server to send
 * and by the settings screen to preview.
 */
import { emailsRows, emailsWords } from '../locales/both/emails';

export const EMAIL_TEMPLATE_KEYS = ['invoice', 'reminder', 'receipt', 'statement', 'remittance'] as const;
export type EmailTemplateKey = typeof EMAIL_TEMPLATE_KEYS[number];

import { BASE_LANGUAGE, isLanguage, LANGUAGE_LABELS, LANGUAGES, localized, MENU_LANGUAGES, type Language } from '../locales/config';
import { directionOf } from './i18n/uiLanguage';

export type TemplateLanguage = Language;

export interface EmailTemplate {
  subject: string;
  body: string;
}

export type EmailTemplateMap = Partial<Record<EmailTemplateKey, Partial<EmailTemplate>>>;

export type EmailTemplates = EmailTemplateMap & {
  /** A-132: per-language template overrides stored durably inside `workspaces.emailTemplates`. */
  byLanguage?: Partial<Record<TemplateLanguage, EmailTemplateMap>>;
};

export const PLACEHOLDERS = ['company', 'customer', 'number', 'amount', 'amount_due', 'due_date', 'days_overdue', 'link', 'vendor', 'paid_bills', 'payment_date'] as const;
export type Placeholder = typeof PLACEHOLDERS[number];
export type TemplateValues = Partial<Record<Placeholder, string>>;

export const TEMPLATE_LABELS: Record<EmailTemplateKey, string> = {
  invoice: 'Sending an invoice',
  reminder: 'Payment reminder',
  receipt: 'Payment received (thank you)',
  statement: 'Customer statement',
  remittance: 'Payment sent to a vendor (remittance advice)',
};

export const TEMPLATE_LANGUAGE_LABELS: Record<TemplateLanguage, string> = Object.fromEntries(
  LANGUAGES.map(language => [language, language === 'en'
    ? emailsRows['emailTemplates.englishDefault'].en
    : language === 'he'
      ? emailsRows['emailTemplates.englishDefault'].he
      : LANGUAGE_LABELS[language]]),
) as Record<TemplateLanguage, string>;

export const DEFAULT_TEMPLATES: Record<EmailTemplateKey, EmailTemplate> = {
  invoice: {
    subject: emailsRows['emailTemplates.invoice.subject'].en,
    body: emailsRows['emailTemplates.invoice.body'].en,
  },
  reminder: {
    subject: emailsRows['emailTemplates.reminder.subject'].en,
    body: emailsRows['emailTemplates.reminder.body'].en,
  },
  receipt: {
    subject: emailsRows['emailTemplates.receipt.subject'].en,
    body: emailsRows['emailTemplates.receipt.body'].en,
  },
  statement: {
    subject: emailsRows['emailTemplates.statement.subject'].en,
    body: emailsRows['emailTemplates.statement.body'].en,
  },
  remittance: {
    subject: emailsRows['emailTemplates.remittance.subject'].en,
    body: emailsRows['emailTemplates.remittance.body'].en,
  },
};

export const DEFAULT_HE_TEMPLATES: Record<EmailTemplateKey, EmailTemplate> = {
  invoice: {
    subject: emailsRows['emailTemplates.invoice.subject'].he,
    body: emailsRows['emailTemplates.invoice.body'].he,
  },
  reminder: {
    subject: emailsRows['emailTemplates.reminder.subject'].he,
    body: emailsRows['emailTemplates.reminder.body'].he,
  },
  receipt: {
    subject: emailsRows['emailTemplates.receipt.subject'].he,
    body: emailsRows['emailTemplates.receipt.body'].he,
  },
  statement: {
    subject: emailsRows['emailTemplates.statement.subject'].he,
    body: emailsRows['emailTemplates.statement.body'].he,
  },
  remittance: {
    subject: emailsRows['emailTemplates.remittance.subject'].he,
    body: emailsRows['emailTemplates.remittance.body'].he,
  },
};

export const MAX_SUBJECT = 200;
export const MAX_BODY = 5000;

export function defaultTemplateForLanguage(key: EmailTemplateKey, language: TemplateLanguage = BASE_LANGUAGE): EmailTemplate {
  return localized({ en: DEFAULT_TEMPLATES[key], he: DEFAULT_HE_TEMPLATES[key] }, language);
}

/** The languages offered in the template picker today (a language joins when its templates are translated). */
export const TEMPLATE_LANGUAGE_CHOICES = MENU_LANGUAGES;

/**
 * Resolve a template key.
 * - Without `language` (or `language === 'en'`): prefers `byLanguage.en[key]`, then top-level
 *   `custom[key]`, then `DEFAULT_TEMPLATES[key]`.
 * - With `language === 'he'`: prefers `byLanguage.he[key]`, then `DEFAULT_HE_TEMPLATES[key]`
 *   (falling back field-by-field so partial overrides always render complete wording).
 */
export function resolveTemplate(
  key: EmailTemplateKey,
  custom?: EmailTemplates | null,
  language?: TemplateLanguage,
): EmailTemplate {
  const lang: TemplateLanguage = isLanguage(language) ? language : BASE_LANGUAGE;
  const langOwn = custom?.byLanguage?.[lang]?.[key];
  const baseOwn = lang === BASE_LANGUAGE ? custom?.[key] : undefined;
  const fallback = defaultTemplateForLanguage(key, lang);
  return {
    subject: (langOwn?.subject || '').trim() || (baseOwn?.subject || '').trim() || fallback.subject,
    body: (langOwn?.body || '').trim() || (baseOwn?.body || '').trim() || fallback.body,
  };
}

/** Placeholders a template uses that don't exist (shown as a warning in settings). */
export function unknownPlaceholders(text: string): string[] {
  const found = [...text.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/gi)].map(m => m[1].toLowerCase());
  return [...new Set(found.filter(p => !(PLACEHOLDERS as readonly string[]).includes(p)))];
}

const fill = (text: string, values: TemplateValues) =>
  text.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (whole, name: string) => {
    const value = values[name.toLowerCase() as Placeholder];
    return value === undefined ? whole : value;
  });

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
  dir?: 'ltr' | 'rtl';
}

/** Fills the template. The link becomes a button in the HTML; the text keeps it as a plain URL. */
export function renderEmail(template: EmailTemplate, values: TemplateValues, options?: { language?: TemplateLanguage }): RenderedEmail {
  const language = isLanguage(options?.language) ? options.language : BASE_LANGUAGE;
  const rtl = directionOf(language) === 'rtl';
  const subject = fill(template.subject, values).replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_SUBJECT);
  const text = fill(template.body, values).slice(0, MAX_BODY);
  const link = values.link || '';
  const paragraphs = text.split(/\n{2,}/).map(p => {
    const safe = escapeHtml(p).replace(/\n/g, '<br />');
    return link && p.trim() !== '' && p.includes(link)
      ? `<p>${safe.replace(escapeHtml(link), `<a href="${escapeHtml(encodeURI(link))}" style="color:#2563eb;text-decoration:underline">${escapeHtml(link)}</a>`)}</p>`
      : `<p>${safe}</p>`;
  });
  const buttonLabel = emailsWords.t('emailTemplates.viewInvoice', undefined, language);
  const button = link
    ? `<p style="margin:28px 0"><a href="${escapeHtml(encodeURI(link))}" style="background:#2563eb;color:#ffffff;padding:12px 22px;border-radius:6px;text-decoration:none;font-weight:600;display:inline-block">${buttonLabel}</a></p>`
    : '';
  const dirAttr = rtl ? ' dir="rtl"' : '';
  const alignStyle = rtl ? ';text-align:right' : '';
  const html = `<div${dirAttr} style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;line-height:1.6;color:#1e293b;max-width:600px;margin:0 auto;padding:24px${alignStyle}">${paragraphs.join('')}${button}</div>`;
  return { subject, text, html, dir: rtl ? 'rtl' : 'ltr' };
}
