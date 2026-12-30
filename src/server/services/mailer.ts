import { BRAND } from '../../config/brand';
import { guardEffect } from './sandboxEffects';
import { safeFetch } from '../utils/safeFetch';
import { trimSpacesBeforeNewlines } from '../../lib/textShape';
import { sendViaSmtp, smtpConfigured, smtpSettingsFromEnv, SmtpError } from '../../areas/platform/server/smtpClient';
import { parseMailbox } from '../../areas/platform/domain/emailIdentity';

/**
 * The one place that talks to the email provider (Resend, Postmark, SendGrid or SMTP, whichever
 * is set). Every email has an HTML and a plain-text part (BL-08), so mail clients that don't
 * show HTML, and spam filters, get readable text. Tests replace the transport.
 */

export interface MailAttachment {
  filename: string;
  content: string | Buffer;
  contentType?: string;
}

export interface MailMessage {
  from?: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  attachments?: MailAttachment[];
  /** extra mail headers (K-35: In-Reply-To / References threading for inbox replies, set only by a person's Send) */
  headers?: Record<string, string>;
  /** the same key again within the provider's window is not delivered twice (Resend's Idempotency-Key; AUD-04) */
  idempotencyKey?: string;
}

export interface MailResult {
  delivered: true;
  provider: 'resend' | 'postmark' | 'sendgrid' | 'smtp' | 'test';
  messageId?: string;
  /** The RFC Message-ID header the sent mail carries (Resend: retrieved after sending) — what replies reference. */
  rfcMessageId?: string;
  responseSummary?: string;
}

type Transport = (message: Required<Pick<MailMessage, 'from' | 'to' | 'subject' | 'html' | 'text'>> & MailMessage) => Promise<MailResult>;

let testTransport: Transport | null = null;

/** The provider answered that it did not take the message. A 4xx is a plain no; after a 5xx nobody knows. */
export class MailRejected extends Error {
  readonly notSent: boolean;
  readonly provider: string;
  readonly status: number;
  constructor(provider: string, status: number, reason: string, notSent = status >= 400 && status < 500) {
    super(`${provider} delivery rejected (${status}): ${reason}`);
    this.provider = provider;
    this.status = status;
    this.notSent = notSent;
  }
}

/** Tests only: capture messages instead of calling a provider (null restores the providers). */
export function setMailTransportForTests(transport: Transport | null) {
  testTransport = transport;
}

export function configuredMailProvider(): MailResult['provider'] | null {
  if (testTransport) return 'test';
  if (process.env.RESEND_API_KEY) return 'resend';
  if (process.env.POSTMARK_SERVER_TOKEN) return 'postmark';
  if (process.env.SENDGRID_API_KEY) return 'sendgrid';
  if (smtpConfigured(process.env)) return 'smtp';
  return null;
}

/** Only Resend applies the operation key; Postmark, SendGrid, SMTP and the test transport do not deduplicate retries. */
export function mailProviderHonorsIdempotency(provider: MailResult['provider'] | null = configuredMailProvider()): boolean {
  return provider === 'resend';
}

export function isMailConfigured(): boolean {
  return configuredMailProvider() !== null;
}

/** Plain text from simple HTML (the fallback when a caller gives only HTML). */
export function htmlToText(html: string): string {
  let text = html
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/tr|\/li)\s*\/?>/gi, '\n')
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)');
  // strip tags until nothing changes, so no tag can be left behind by a single pass (CodeQL incomplete sanitization)
  for (let before = ''; before !== text;) { before = text; text = text.replace(/<[^>]+>/g, ''); } // NOSONAR: S8786 — /<[^>]+>/ is a linear negated character class, not super-linear backtracking
  text = text
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, '&');
  return trimSpacesBeforeNewlines(text).replace(/\n{3,}/g, '\n\n').trim();
}

const base64 = (content: string | Buffer) => (Buffer.isBuffer(content) ? content.toString('base64') : content);

/** SendGrid requires a bare address in `from.email`; a display name goes in `from.name`. */
export function sendGridFrom(from: string): { email: string; name?: string } {
  const parsed = parseMailbox(from);
  if (!parsed) return { email: from.trim() };
  return { email: parsed.address, ...(parsed.name ? { name: parsed.name } : {}) };
}

/** No line breaks ever reach a header: names, values, subject and Reply-To are flattened at this one send boundary. */
function headerSafe(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function headerSafeRecord(headers: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!headers) return undefined;
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const cleanName = headerSafe(name);
    const cleanValue = headerSafe(value);
    if (cleanName && cleanValue) out[cleanName] = cleanValue;
  }
  return Object.keys(out).length ? out : undefined;
}

export async function sendMail(input: MailMessage): Promise<MailResult> {
  guardEffect({ kind: 'email', action: 'send', target: input.to });
  const message = {
    ...input,
    from: input.from || process.env.EMAIL_FROM || `no-reply@${BRAND.domain}`,
    text: input.text || htmlToText(input.html),
    subject: headerSafe(input.subject),
    replyTo: input.replyTo ? headerSafe(input.replyTo) : input.replyTo,
    headers: headerSafeRecord(input.headers),
  };
  const attachments = message.attachments || [];
  if (testTransport) return testTransport(message);

  if (process.env.RESEND_API_KEY) {
    const res = await safeFetch('https://api.resend.com/emails', {
      allowedHostnames: ['api.resend.com'],
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json', ...(message.idempotencyKey ? { 'Idempotency-Key': message.idempotencyKey.slice(0, 256) } : {}) },
      body: JSON.stringify({
        from: message.from, to: [message.to], subject: message.subject, html: message.html, text: message.text,
        ...(message.replyTo ? { reply_to: message.replyTo } : {}),
        ...(message.headers && Object.keys(message.headers).length ? { headers: message.headers } : {}),
        attachments: attachments.length ? attachments.map(a => ({ filename: a.filename, content: base64(a.content) })) : undefined,
      }),
    });
    const body = await res.json().catch(() => ({})) as { id?: string; message?: string; name?: string };
    if (!res.ok) throw new MailRejected('Resend', res.status, body.message || body.name || res.statusText);
    // The provider's id is not the Message-ID header other mail clients thread by; Resend returns that
    // header on retrieval. A failed lookup must never fail a send that already landed.
    let rfcMessageId: string | undefined;
    if (body.id) {
      try {
        const got = await safeFetch(`https://api.resend.com/emails/${encodeURIComponent(body.id)}`, {
          allowedHostnames: ['api.resend.com'],
          headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
        });
        if (got.ok) {
          const fetched = await got.json().catch(() => null) as { message_id?: unknown } | null;
          if (typeof fetched?.message_id === 'string' && fetched.message_id.trim()) rfcMessageId = fetched.message_id.trim();
        }
      } catch { /* threading is best-effort; the send itself already succeeded */ }
    }
    return { delivered: true, provider: 'resend', messageId: body.id, rfcMessageId, responseSummary: `Dispatched via Resend [ID: ${body.id}]` };
  }

  if (process.env.POSTMARK_SERVER_TOKEN) {
    const res = await safeFetch('https://api.postmarkapp.com/email', {
      allowedHostnames: ['api.postmarkapp.com'],
      method: 'POST',
      headers: { 'X-Postmark-Server-Token': process.env.POSTMARK_SERVER_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        From: message.from, To: message.to, Subject: message.subject, HtmlBody: message.html, TextBody: message.text,
        ...(message.replyTo ? { ReplyTo: message.replyTo } : {}),
        ...(message.headers && Object.keys(message.headers).length ? { Headers: Object.entries(message.headers).map(([Name, Value]) => ({ Name, Value })) } : {}),
        Attachments: attachments.length ? attachments.map(a => ({ Name: a.filename, Content: base64(a.content), ContentType: a.contentType || 'application/pdf' })) : undefined,
      }),
    });
    const body = await res.json().catch(() => ({})) as { MessageID?: string; Message?: string };
    if (!res.ok) throw new MailRejected('Postmark', res.status, body.Message || res.statusText);
    return { delivered: true, provider: 'postmark', messageId: body.MessageID, responseSummary: `Dispatched via Postmark [ID: ${body.MessageID}]` };
  }

  if (process.env.SENDGRID_API_KEY) {
    const res = await safeFetch('https://api.sendgrid.com/v3/mail/send', {
      allowedHostnames: ['api.sendgrid.com'],
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.SENDGRID_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: message.to }] }],
        from: sendGridFrom(message.from),
        ...(message.replyTo ? { reply_to: { email: message.replyTo } } : {}),
        ...(message.headers && Object.keys(message.headers).length ? { headers: message.headers } : {}),
        subject: message.subject,
        content: [{ type: 'text/plain', value: message.text }, { type: 'text/html', value: message.html }],
        attachments: attachments.length ? attachments.map(a => ({ content: base64(a.content), filename: a.filename, type: a.contentType || 'application/pdf', disposition: 'attachment' })) : undefined,
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      throw new MailRejected('SendGrid', res.status, errText);
    }
    return { delivered: true, provider: 'sendgrid', messageId: res.headers.get('x-message-id') || undefined, responseSummary: 'Dispatched via SendGrid' };
  }

  if (smtpConfigured(process.env)) {
    try {
      const result = await sendViaSmtp({
        from: message.from, to: message.to, subject: message.subject, html: message.html, text: message.text,
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        ...(attachments.length ? { attachments } : {}),
      }, smtpSettingsFromEnvForSend());
      return { delivered: true, provider: 'smtp', messageId: result.messageId, responseSummary: result.responseSummary };
    } catch (error) {
      if (error instanceof SmtpError) {
        throw new MailRejected('SMTP', error.smtpCode || 421, error.message, error.notSent);
      }
      throw error;
    }
  }

  throw new Error('NO_EMAIL_SERVICE_CONFIGURED');
}

/** The SMTP settings are already checked by `smtpConfigured`; this keeps the value out of logs. */
function smtpSettingsFromEnvForSend() {
  const parsed = smtpSettingsFromEnv();
  if (!parsed.ok) throw new MailRejected('SMTP', 421, parsed.problem, true);
  return parsed.settings;
}
