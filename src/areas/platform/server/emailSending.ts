import { resolveTxt as dnsResolveTxt } from 'node:dns/promises';
import type { Firestore } from '../../../server/db/firestore';
import { configuredMailProvider, isMailConfigured, sendMail } from '../../../server/services/mailer';
import { writeServerAuditLog } from '../../../server/services/auditLogService';
import { smtpSettingsFromEnv, smtpSettingsPresent } from './smtpClient';
import { parseMailbox, senderAddressFromEnv } from '../domain/emailIdentity';
import { BRAND, BRAND_NAME } from '../../../config/brand';
import { emailsWords } from '../../../locales/both/emails';
import { BASE_LANGUAGE } from '../../../locales/config';
import { emailFrame, emailParagraph, escapeEmailHtml } from '../../../lib/emailFrame';
import { isEmailShape } from '../../../lib/textShape';
import { logger } from '../../../server/utils/logger';

/**
 * The platform owner's view of email sending: whether it is on, which address it comes from,
 * SPF/DKIM/DMARC of the sender domain, a test button and the last failures in plain words.
 * No key, token or password is ever read back or returned.
 */

export interface DnsCheck {
  passes: boolean;
  detail: string;
  record?: string;
}

export interface EmailDnsReport {
  domain: string;
  spf: DnsCheck;
  dkim: DnsCheck;
  dmarc: DnsCheck;
}

export type EmailFailureKind = 'bounced' | 'complaint' | 'ambiguous' | 'off' | 'signIn' | 'certificate' | 'unreachable' | 'address' | 'refused';

export interface EmailFailureRow {
  at: string;
  event: string;
  kind: EmailFailureKind;
  recipient: string;
  subject: string;
  plain: string;
}

export interface EmailSendingView {
  sendingOn: boolean;
  provider: 'resend' | 'postmark' | 'sendgrid' | 'smtp' | 'test' | null;
  from: string;
  domain: string;
  problem: string;
  dns: EmailDnsReport;
  lastFailures: EmailFailureRow[];
}

export class EmailTestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'EmailTestError';
  }
}

type ResolveTxt = (host: string) => Promise<string[][]>;

const DNS_TIMEOUT_MS = 2500;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('DNS lookup timed out')), ms);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

function txtRecords(rows: string[][]): string[] {
  return rows.map(parts => parts.join('')).map(value => value.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

async function readTxt(host: string, resolveTxt: ResolveTxt): Promise<string[]> {
  try {
    return txtRecords(await withTimeout(resolveTxt(host), DNS_TIMEOUT_MS));
  } catch {
    return [];
  }
}

function dkimSelectors(provider: string | null, env: Record<string, string | undefined>): string[] {
  const configured = String(env.EMAIL_DKIM_SELECTOR || '').split(/[,\s]+/).map(value => value.trim()).filter(Boolean);
  if (configured.length) return configured;
  if (provider === 'resend') return ['resend'];
  if (provider === 'sendgrid') return ['s1', 's2'];
  if (provider === 'postmark') return ['pm', 'default', 'selector1', 'selector2'];
  return ['resend', 's1', 's2', 'pm', 'default', 'selector1', 'selector2', 'dkim'];
}

/** Check SPF, DKIM and DMARC of the sender domain. The resolver can be injected in tests. */
export async function checkEmailDns(
  domainInput: string,
  options: { resolveTxt?: ResolveTxt; provider?: string | null; env?: Record<string, string | undefined> } = {},
): Promise<EmailDnsReport> {
  const domain = domainInput.trim().toLowerCase();
  const resolveTxt = options.resolveTxt || (dnsResolveTxt as ResolveTxt);
  const env = options.env || process.env;
  // Resend verifies the envelope sender at send.<domain>, so SPF may live there instead of the visible From domain.
  const spfHosts = [domain, `send.${domain}`];
  const [spfTxt, dmarcRecords] = await Promise.all([
    Promise.all(spfHosts.map(host => readTxt(host, resolveTxt))),
    readTxt(`_dmarc.${domain}`, resolveTxt),
  ]);
  const spfMatch = spfHosts
    .map((host, index) => ({ host, record: spfTxt[index].find(record => /^v=spf1(?:\s|$)/i.test(record)) }))
    .find(item => item.record);
  const spf: DnsCheck = spfMatch?.record
    ? {
        passes: true,
        detail: spfMatch.host === domain ? 'An SPF record was found.' : `An SPF record was found for ${spfMatch.host}.`,
        record: spfMatch.record.slice(0, 200),
      }
    : { passes: false, detail: 'No SPF record was found for the sender domain.' };

  const dmarcRecord = dmarcRecords.find(record => /^v=DMARC1(?:\s|;|$)/i.test(record));
  const dmarc: DnsCheck = dmarcRecord
    ? { passes: true, detail: 'A DMARC record was found.', record: dmarcRecord.slice(0, 200) }
    : { passes: false, detail: 'No DMARC record was found for the sender domain.' };

  const selectors = dkimSelectors(options.provider ?? null, env);
  const dkimRecords = await Promise.all(selectors.map(async selector => ({
    selector,
    records: await readTxt(`${selector}._domainkey.${domain}`, resolveTxt),
  })));
  const found = dkimRecords.find(item => item.records.some(record => /(?:^|;)\s*(?:v=DKIM1|p=)/i.test(record) || /^v=DKIM1\b/i.test(record)));
  const dkim: DnsCheck = found
    ? {
        passes: true,
        detail: `A DKIM record was found with selector ${found.selector}.`,
        record: found.records.find(record => /(?:^|;)\s*(?:v=DKIM1|p=)/i.test(record) || /^v=DKIM1\b/i.test(record))?.slice(0, 200),
      }
    : {
        passes: false,
        detail: selectors.length === 1
          ? `No DKIM record was found with selector ${selectors[0]}. Set EMAIL_DKIM_SELECTOR if the provider uses another selector.`
          : 'No DKIM record was found for the checked selectors. Set EMAIL_DKIM_SELECTOR to the provider\'s selector.',
      };

  return { domain, spf, dkim, dmarc };
}

/** Turn an error into a small set of plain reasons the screen can translate. */
export function deliveryFailureKind(event: string, error: unknown): EmailFailureKind {
  const raw = error instanceof Error ? error.message : String(error || '');
  const text = raw.toLowerCase();
  if (event === 'bounced') return 'bounced';
  if (event === 'complaint') return 'complaint';
  if (event === 'ambiguous' || event === 'sending') return 'ambiguous';
  if (text.includes('no_email_service_configured') || text.includes('smtp is off') || text.includes('smtp is not complete')) return 'off';
  if (/535|authentication|auth |credential|login|sign-in|password/.test(text)) return 'signIn';
  if (/certificate|self.signed|tls|ssl|starttls|altname|encrypted/.test(text)) return 'certificate';
  if (/timed out|timeout|econn|enotfound|ehostunreach|network|socket|closed the connection|connect|could not be reached/.test(text)) return 'unreachable';
  if (/dns|domain|not verified|from address|sender|recipient|invalid/.test(text)) return 'address';
  return 'refused';
}

/** Turn an error into plain words without a key or a raw provider dump. */
export function plainDeliveryFailure(event: string, error: unknown, provider?: string | null): string {
  const raw = error instanceof Error ? error.message : String(error || '');
  const kind = deliveryFailureKind(event, error);
  if (kind === 'bounced') return 'The customer\'s mail server refused the address.';
  if (kind === 'complaint') return 'The recipient marked the message as spam.';
  if (kind === 'ambiguous') return 'It is not known whether the message went out. Check the mail service before trying again.';
  if (kind === 'off') return 'Sending is off: no mail service is set in the server.';
  if (kind === 'signIn') return 'The mail service did not accept the sign-in. Check the user and password in the server settings.';
  if (kind === 'certificate') return 'The connection to the mail service was not encrypted securely. Check the certificate and port.';
  if (kind === 'unreachable') return 'The mail service could not be reached. Check the host and port, then try again.';
  if (kind === 'address') return 'The mail service refused the sender or the recipient address.';
  const withoutSecrets = raw.replace(/\b(?:re|lf|sk|pk)_[A-Za-z0-9_-]{8,}\b/g, '[hidden]').slice(0, 140);
  const where = provider ? ` through ${provider}` : '';
  return withoutSecrets
    ? `The mail service refused the message${where}: ${withoutSecrets}`
    : `The mail service refused the message${where}.`;
}

export async function lastEmailFailures(db: Firestore, limit = 10): Promise<EmailFailureRow[]> {
  try {
    const snap = await db.collection('emailEvents')
      .where('event', 'in', ['failed', 'ambiguous', 'bounced', 'complaint'])
      .orderBy('timestamp', 'desc')
      .orderBy('__name__', 'desc')
      .limit(100)
      .get();
    return snap.docs
      .map(doc => doc.data() as Record<string, unknown>)
      .slice(0, limit)
      .map(row => ({
        at: String(row.timestamp || ''),
        event: String(row.event || 'failed'),
        kind: deliveryFailureKind(String(row.event || 'failed'), row.error),
        recipient: String(row.recipient || ''),
        subject: String(row.subject || ''),
        plain: plainDeliveryFailure(String(row.event || 'failed'), row.error, row.provider ? String(row.provider) : null),
      }));
  } catch (error) {
    logger.warn('email failures could not be read', { error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

export async function emailSendingView(
  db: Firestore,
  env: Record<string, string | undefined> = process.env,
  options: { resolveTxt?: ResolveTxt } = {},
): Promise<EmailSendingView> {
  const provider = configuredMailProvider();
  const sendingOn = isMailConfigured();
  const from = senderAddressFromEnv(env);
  const parsed = parseMailbox(from);
  const domain = parsed?.address.split('@')[1]?.toLowerCase() || BRAND.domain;
  let problem = '';
  if (!sendingOn) {
    if (smtpSettingsPresent(env)) {
      const smtp = smtpSettingsFromEnv(env);
      problem = smtp.ok ? 'Sending is off: no mail service is set in the server.' : smtp.problem;
    } else {
      problem = 'Sending is off: no mail service is set in the server.';
    }
  }
  const [dns, lastFailures] = await Promise.all([
    checkEmailDns(domain, { resolveTxt: options.resolveTxt, provider, env }),
    lastEmailFailures(db),
  ]);
  return { sendingOn, provider, from, domain, problem, dns, lastFailures };
}

/** Send one test message to the signed-in platform owner and audit the try. */
export async function sendTestEmail(
  db: Firestore,
  actor: { uid: string; email?: string },
): Promise<{ to: string; provider: string; messageId: string | null }> {
  const to = String(actor.email || '').trim().toLowerCase();
  if (!isEmailShape(to)) throw new EmailTestError(400, 'Your account has no valid email address to send a test to.');
  if (!isMailConfigured()) throw new EmailTestError(503, 'Sending is off: no mail service is set in the server.');
  const t = (id: Parameters<typeof emailsWords.t>[0], values?: Record<string, string | number>) => emailsWords.t(id, values, BASE_LANGUAGE);
  const subject = t('platformEmail.testSubject', { product: BRAND_NAME });
  const text = t('platformEmail.testBody', { product: BRAND_NAME, time: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC' });
  const html = emailFrame({
    language: BASE_LANGUAGE,
    bodyHtml: text.split('\n').filter(Boolean).map(line => emailParagraph(escapeEmailHtml(line), false)).join(''),
    footerHtml: `<p style="font-size:12px;color:#64748b;margin:0">${escapeEmailHtml(t('platformEmail.testFooter', { product: BRAND_NAME }))}</p>`,
  });
  try {
    const result = await sendMail({ to, subject, html, text });
    await writeServerAuditLog({
      workspaceId: 'system', uid: actor.uid, email: actor.email || '',
      action: 'ADMIN_EMAIL_TEST_SENT', entityType: 'system', entityId: 'email-sending',
      details: { description: `Sent a test email to ${to}`, provider: result.provider, messageId: result.messageId || null },
    }, { db }).catch(() => undefined);
    return { to, provider: result.provider, messageId: result.messageId || null };
  } catch (error) {
    const plain = plainDeliveryFailure('failed', error, configuredMailProvider());
    await writeServerAuditLog({
      workspaceId: 'system', uid: actor.uid, email: actor.email || '',
      action: 'ADMIN_EMAIL_TEST_FAILED', entityType: 'system', entityId: 'email-sending',
      details: { description: `A test email to ${to} failed`, reason: plain.slice(0, 200) },
    }, { db }).catch(() => undefined);
    throw new EmailTestError(502, plain);
  }
}
