import { sendMail } from './mailer';

import { emailsWords } from '../../locales/both/emails';
import { BASE_LANGUAGE, isRtl, type Language } from '../../locales/config';
import { BRAND, BRAND_NAME } from '../../config/brand';
import { emailButton, emailFrame, emailHeading, emailParagraph } from '../../lib/emailFrame';
export interface EmailAttachment {
  filename: string;
  content: string | Buffer;
  contentType?: string;
}

export interface SendInvoiceEmailParams {
  toEmail: string;
  subject: string;
  invoiceNumber?: string;
  customerName?: string;
  totalFormatted?: string;
  invoiceUrl: string;
  customBody?: string;
  language?: Language;
  pdfAttachment?: EmailAttachment;
  attachments?: EmailAttachment[];
}

export interface EmailDeliveryResult {
  delivered: boolean;
  provider: 'resend' | 'postmark' | 'sendgrid' | 'smtp' | 'test';
  messageId?: string;
  responseSummary?: string;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export interface SupportNotificationParams {
  toEmail: string;
  subject: string;
  ticketSubject: string;
  messageBody: string;
  /** the language of the person who opened the ticket */
  language?: Language;
}

/**
 * Sends a notification email to the user when a support agent replies to their ticket.
 */
export async function sendSupportNotification(params: SupportNotificationParams): Promise<EmailDeliveryResult> {
  const fromEmail = process.env.EMAIL_FROM || BRAND.supportEmail;
  const language = params.language ?? BASE_LANGUAGE;
  const t: typeof emailsWords.t = (id, values) => emailsWords.t(id, values, language);
  const safeMessageBody = escapeHtml(params.messageBody).replace(/\n/g, '<br/>');
  const rtl = isRtl(language);

  const htmlContent = emailFrame({
    language,
    bodyHtml: emailHeading(escapeHtml(t('supportReply.subject', { subject: params.ticketSubject })), rtl)
      + emailParagraph(escapeHtml(t('supportReply.replied')), rtl)
      + `<div style="background-color: #f8fafc; border-${rtl ? 'right' : 'left'}: 4px solid #2563eb; padding: 16px; margin: 20px 0; font-style: italic;">${safeMessageBody}</div>`
      + emailParagraph(escapeHtml(t('supportReply.logIn')), rtl),
    footerHtml: `<p style="font-size:12px;color:#64748b;margin:0">${escapeHtml(t('supportReply.automated', { product: BRAND_NAME }))}</p>`,
  });


  return sendMail({ from: fromEmail, to: params.toEmail, subject: params.subject, html: htmlContent });
}

/**
 * Executes real email delivery through an externally configured delivery provider (#84, N5).
 * All user-supplied inputs are HTML-escaped to prevent email template injection.
 */
export async function deliverInvoiceEmail(params: SendInvoiceEmailParams): Promise<EmailDeliveryResult> {
  const fromEmail = process.env.EMAIL_FROM || `invoices@${BRAND.domain}`;
  
  const invoiceNumber = params.invoiceNumber ?? '';
  const customerName = params.customerName ?? '';
  const safeCustomBody = params.customBody ? escapeHtml(params.customBody) : '';
  const totalFormatted = params.totalFormatted ?? '';
  const safeInvoiceUrl = encodeURI(params.invoiceUrl);
  const language = params.language && params.language !== 'en' ? params.language : BASE_LANGUAGE;
  const rtl = isRtl(language);
  const t: typeof emailsWords.t = (id, values) => emailsWords.t(id, values, language);

  const htmlContent = emailFrame({
    language,
    bodyHtml: emailHeading(escapeHtml(t('emailService.invoiceTitle', { number: invoiceNumber })), rtl)
      + (customerName ? emailParagraph(escapeHtml(t('emailService.dear', { customer: customerName })), rtl) : '')
      + emailParagraph(safeCustomBody || escapeHtml(t('emailService.invoiceReady')), rtl)
      + (totalFormatted ? `<p style="font-size:18px;margin:20px 0;${rtl ? 'text-align:right;' : ''}"><strong>${escapeHtml(t('emailService.amountDue', { amount: totalFormatted }))}</strong></p>` : '')
      + emailButton(params.invoiceUrl, escapeHtml(t('emailService.viewPayInvoice')), rtl)
      + `<p style="font-size:12px;color:#64748b;word-break:break-all;${rtl ? 'text-align:right;' : ''}">${escapeHtml(t('emailService.keepLink'))}<br /><a href="${escapeHtml(safeInvoiceUrl)}" style="color:#2563eb">${escapeHtml(safeInvoiceUrl)}</a></p>`,
  });

  const attachmentsList: EmailAttachment[] = [];
  if (params.pdfAttachment) {
    attachmentsList.push(params.pdfAttachment);
  }
  if (Array.isArray(params.attachments)) {
    attachmentsList.push(...params.attachments);
  }

  return sendMail({ from: fromEmail, to: params.toEmail, subject: params.subject, html: htmlContent, attachments: attachmentsList });
}

export interface ErrorGroupSummary {
  /** Safe grouping key used outbound; raw messages, stacks and URLs are never rendered. */
  fingerprint?: string;
  message?: string;
  count: number;
  source?: string;
  severity?: string;
  firstSeen: string;
  lastSeen: string;
  sampleStack?: string;
  sampleUrl?: string;
}

export interface ErrorDigestEmailParams {
  toEmail: string;
  language?: Language;
  subject?: string;
  periodHours: number;
  totalErrors: number;
  uniqueErrors: number;
  groups: ErrorGroupSummary[];
}

/**
 * Sends a daily/periodic error digest email summarizing captured telemetry signatures.
 */
const ERROR_SOURCES = new Set(['frontend', 'anonymous_frontend', 'backend', 'api', 'worker', 'network']);
const ERROR_SEVERITIES = new Set(['error', 'warning', 'fatal']);

function errorCount(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.trunc(number))) : 0;
}

function errorSource(value: unknown): string {
  return typeof value === 'string' && ERROR_SOURCES.has(value) ? value : 'unknown';
}

function errorSeverity(value: unknown): string {
  return typeof value === 'string' && ERROR_SEVERITIES.has(value) ? value : 'error';
}

function errorTimestamp(value: unknown): string {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

export async function sendErrorDigestEmail(params: ErrorDigestEmailParams): Promise<EmailDeliveryResult> {
  const fromEmail = process.env.EMAIL_FROM || `alerts@${BRAND.domain}`;
  const language = params.language && params.language !== 'en' ? params.language : BASE_LANGUAGE;
  const rtl = isRtl(language);
  const t: typeof emailsWords.t = (id, values) => emailsWords.t(id, values, language);
  const totalErrors = errorCount(params.totalErrors);
  const uniqueErrors = errorCount(params.uniqueErrors);
  const requestedHours = Number(params.periodHours);
  const periodHours = Number.isFinite(requestedHours) && requestedHours > 0 ? requestedHours : 24;
  // A digest subject is generated here, never copied from telemetry or a caller-supplied raw
  // message. Escaping alone would not make a tenant id or URL safe to put in an email subject.
  const safeSubject = escapeHtml(`[${BRAND_NAME}] ${t('emailService.errorDigestTitle')}: ${totalErrors} in ${periodHours}h`);

  const groupRowsHtml = (Array.isArray(params.groups) ? params.groups : []).map(group => {
    const g = group && typeof group === 'object' ? group : {} as ErrorGroupSummary;
    // This is the outbound boundary, not just the digest producer: only a hexadecimal fingerprint
    // and allowlisted metadata can cross it. Raw messages, stacks and URLs never have a render path.
    const fingerprint = typeof g.fingerprint === 'string' && /^[a-f0-9]{64}$/i.test(g.fingerprint)
      ? g.fingerprint.slice(0, 16).toLowerCase()
      : '';
    const safeSignature = fingerprint
      ? t('emailService.errorDigestSignature', { fingerprint })
      : t('emailService.errorDigestSignatureRedacted');
    const safeMsg = escapeHtml(safeSignature);
    const severity = errorSeverity(g.severity);
    const safeSev = escapeHtml(severity).toUpperCase();
    const safeSrc = escapeHtml(errorSource(g.source));
    const sevColor = severity === 'fatal' ? '#ef4444' : severity === 'warning' ? '#f59e0b' : '#dc2626';

    return `
      <tr style="border-bottom: 1px solid #e2e8f0;">
        <td style="padding: 10px; font-weight: bold; text-align: center; color: #0f172a; font-size: 13px;">${errorCount(g.count)}</td>
        <td style="padding: 10px; text-align: center;"><span style="background-color: ${sevColor}18; color: ${sevColor}; padding: 2px 6px; border-radius: 6px; font-weight: 700; font-size: 10px; text-transform: uppercase;">${safeSev}</span></td>
        <td style="padding: 10px; font-size: 12px; color: #64748b;">${safeSrc}</td>
        <td style="padding: 10px; font-size: 12px; color: #1e293b;">
          <div style="font-weight: 600; margin-bottom: 2px;">${safeMsg}</div>
          <div style="font-size: 10px; color: #94a3b8;">${escapeHtml(errorTimestamp(g.lastSeen))}</div>
        </td>
      </tr>
    `;
  }).join('');

  const htmlContent = emailFrame({
    language,
    bodyHtml: emailHeading(`🛡️ ${escapeHtml(t('emailService.errorDigestTitle'))}`, rtl)
      + emailParagraph(escapeHtml(t('emailService.errorDigestSummary', { hours: periodHours })), rtl)
      + `<div style="display:flex;gap:16px;margin:16px 0;flex-wrap:wrap">
          <div style="background-color:#fef2f2;border:1px solid #fecaca;padding:12px 20px;border-radius:8px"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#991b1b">${escapeHtml(t('emailService.totalOccurrences'))}</div><div style="font-size:24px;font-weight:800;color:#b91c1c">${totalErrors}</div></div>
          <div style="background-color:#f8fafc;border:1px solid #e2e8f0;padding:12px 20px;border-radius:8px"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#475569">${escapeHtml(t('emailService.uniqueSignatures'))}</div><div style="font-size:24px;font-weight:800;color:#0f172a">${uniqueErrors}</div></div>
        </div>
        <table style="width:100%;border-collapse:collapse;margin-top:20px;text-align:${rtl ? 'right' : 'left'}">
          <thead><tr style="background-color:#f8fafc;border-bottom:2px solid #e2e8f0;font-size:11px;text-transform:uppercase;color:#64748b">
            <th style="padding:10px;width:60px;text-align:center">${escapeHtml(t('emailService.count'))}</th>
            <th style="padding:10px;width:80px;text-align:center">${escapeHtml(t('emailService.severity'))}</th>
            <th style="padding:10px;width:80px">${escapeHtml(t('emailService.source'))}</th>
            <th style="padding:10px">${escapeHtml(t('emailService.signatureDetails'))}</th>
          </tr></thead>
          <tbody>${groupRowsHtml || `<tr><td colspan="4" style="padding:16px;text-align:center;color:#64748b">${escapeHtml(t('emailService.noErrors'))}</td></tr>`}</tbody>
        </table>`,
    footerHtml: `<p style="font-size:11px;color:#94a3b8;margin:0">${escapeHtml(t('emailService.errorDigestFooter', { product: BRAND_NAME }))}</p>`,
  });

  return sendMail({ from: fromEmail, to: typeof params.toEmail === 'string' ? params.toEmail : '', subject: safeSubject, html: htmlContent });
}
