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
  const safeTicketSubject = escapeHtml(params.ticketSubject);
  const safeMessageBody = escapeHtml(params.messageBody).replace(/\n/g, '<br/>');
  const rtl = isRtl(language);

  const htmlContent = emailFrame({
    language,
    bodyHtml: emailHeading(escapeHtml(t('supportReply.subject', { subject: safeTicketSubject })), rtl)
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
  
  const safeInvoiceNumber = params.invoiceNumber ? escapeHtml(params.invoiceNumber) : '';
  const safeCustomerName = params.customerName ? escapeHtml(params.customerName) : '';
  const safeCustomBody = params.customBody ? escapeHtml(params.customBody) : '';
  const safeTotalFormatted = params.totalFormatted ? escapeHtml(params.totalFormatted) : '';
  const safeInvoiceUrl = encodeURI(params.invoiceUrl);
  const language = params.language && params.language !== 'en' ? params.language : BASE_LANGUAGE;
  const rtl = isRtl(language);
  const t: typeof emailsWords.t = (id, values) => emailsWords.t(id, values, language);

  const htmlContent = emailFrame({
    language,
    bodyHtml: emailHeading(escapeHtml(t('emailService.invoiceTitle', { number: safeInvoiceNumber })), rtl)
      + (safeCustomerName ? emailParagraph(escapeHtml(t('emailService.dear', { customer: safeCustomerName })), rtl) : '')
      + emailParagraph(safeCustomBody || escapeHtml(t('emailService.invoiceReady')), rtl)
      + (safeTotalFormatted ? `<p style="font-size:18px;margin:20px 0;${rtl ? 'text-align:right;' : ''}"><strong>${escapeHtml(t('emailService.amountDue', { amount: safeTotalFormatted }))}</strong></p>` : '')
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
  message: string;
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
export async function sendErrorDigestEmail(params: ErrorDigestEmailParams): Promise<EmailDeliveryResult> {
  const fromEmail = process.env.EMAIL_FROM || `alerts@${BRAND.domain}`;
  const language = params.language && params.language !== 'en' ? params.language : BASE_LANGUAGE;
  const rtl = isRtl(language);
  const t: typeof emailsWords.t = (id, values) => emailsWords.t(id, values, language);
  const safeSubject = escapeHtml(params.subject || `[${BRAND_NAME}] ${t('emailService.errorDigestTitle')}: ${params.totalErrors} in ${params.periodHours}h`);

  const groupRowsHtml = params.groups.map(g => {
    const safeMsg = escapeHtml(g.message);
    const safeSev = escapeHtml(g.severity || 'error').toUpperCase();
    const safeSrc = escapeHtml(g.source || 'frontend');
    const safeStack = g.sampleStack 
      ? `<pre style="font-size: 11px; background: #f1f5f9; padding: 8px; border-radius: 4px; overflow-x: auto; color: #475569; max-height: 100px; margin-top: 6px;">${escapeHtml(g.sampleStack.slice(0, 800))}</pre>` 
      : '';
    const sevColor = g.severity === 'fatal' ? '#ef4444' : g.severity === 'warning' ? '#f59e0b' : '#dc2626';

    return `
      <tr style="border-bottom: 1px solid #e2e8f0;">
        <td style="padding: 10px; font-weight: bold; text-align: center; color: #0f172a; font-size: 13px;">${g.count}</td>
        <td style="padding: 10px; text-align: center;"><span style="background-color: ${sevColor}18; color: ${sevColor}; padding: 2px 6px; border-radius: 6px; font-weight: 700; font-size: 10px; text-transform: uppercase;">${safeSev}</span></td>
        <td style="padding: 10px; font-size: 12px; color: #64748b;">${safeSrc}</td>
        <td style="padding: 10px; font-size: 12px; color: #1e293b;">
          <div style="font-weight: 600; margin-bottom: 2px;">${safeMsg}</div>
          <div style="font-size: 10px; color: #94a3b8;">${escapeHtml(g.lastSeen)}</div>
          ${safeStack}
        </td>
      </tr>
    `;
  }).join('');

  const htmlContent = emailFrame({
    language,
    bodyHtml: emailHeading(`🛡️ ${escapeHtml(t('emailService.errorDigestTitle'))}`, rtl)
      + emailParagraph(escapeHtml(t('emailService.errorDigestSummary', { hours: params.periodHours })), rtl)
      + `<div style="display:flex;gap:16px;margin:16px 0;flex-wrap:wrap">
          <div style="background-color:#fef2f2;border:1px solid #fecaca;padding:12px 20px;border-radius:8px"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#991b1b">${escapeHtml(t('emailService.totalOccurrences'))}</div><div style="font-size:24px;font-weight:800;color:#b91c1c">${params.totalErrors}</div></div>
          <div style="background-color:#f8fafc;border:1px solid #e2e8f0;padding:12px 20px;border-radius:8px"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#475569">${escapeHtml(t('emailService.uniqueSignatures'))}</div><div style="font-size:24px;font-weight:800;color:#0f172a">${params.uniqueErrors}</div></div>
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

  return sendMail({ from: fromEmail, to: params.toEmail, subject: safeSubject, html: htmlContent });
}

