import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { cleanDisplayName, parseMailbox } from '../domain/emailIdentity';
import { logger } from '../../../server/utils/logger';
import { preferredTlsCurve } from './cryptoPolicy';

/**
 * The fourth way to send: SMTP. Port 587 upgrades with STARTTLS before any sign-in or message
 * command; port 465 is TLS from the first byte. No other port is accepted, no plaintext fallback
 * exists, and the server certificate is always checked against the host name.
 * Host, user and password come from the environment only and are never logged or returned.
 */

export interface SmtpSettings {
  host: string;
  port: 587 | 465;
  user: string;
  password: string;
}

export type SmtpSettingsResult =
  | { ok: true; settings: SmtpSettings }
  | { ok: false; problem: string };

export interface SmtpMessage {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  attachments?: Array<{ filename: string; content: string | Buffer; contentType?: string }>;
}

export interface SmtpSendResult {
  messageId: string;
  responseSummary: string;
}

/** A failed SMTP step. `notSent` is true only when the session stopped before the message content was sent. */
export class SmtpError extends Error {
  readonly smtpCode: number;
  readonly notSent: boolean;
  constructor(message: string, smtpCode = 0, notSent = true) {
    super(message);
    this.name = 'SmtpError';
    this.smtpCode = smtpCode;
    this.notSent = notSent;
  }
}

const HOSTNAME = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const SMTP_TIMEOUT_MS = 20_000;
const SMTP_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function rfc5322Date(now: Date): string {
  const parts: Record<string, string> = {};
  for (const part of SMTP_DATE_FORMAT.formatToParts(now)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  return `${parts.weekday}, ${parts.day} ${parts.month} ${parts.year} ${parts.hour}:${parts.minute}:${parts.second} +0000`;
}

/** True when any SMTP setting is set, so a partial setup is not mistaken for "off". */
export function smtpSettingsPresent(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(
    (env.SMTP_HOST && env.SMTP_HOST.trim())
    || (env.SMTP_USER && env.SMTP_USER.trim())
    || env.SMTP_PASSWORD
    || (env.SMTP_PORT && env.SMTP_PORT.trim()),
  );
}

/** Read and check SMTP settings. A setting that is wrong is refused before any socket opens. */
export function smtpSettingsFromEnv(env: Record<string, string | undefined> = process.env): SmtpSettingsResult {
  const host = String(env.SMTP_HOST || '').trim();
  const user = String(env.SMTP_USER || '').trim();
  const password = String(env.SMTP_PASSWORD || '');
  const rawPort = String(env.SMTP_PORT || '').trim() || '587';
  if (!host && !user && !password && !env.SMTP_PORT && !env.SMTP_HOST) {
    return { ok: false, problem: 'SMTP is off: no SMTP settings are set.' };
  }
  if (!host || !user || !password) {
    return { ok: false, problem: 'SMTP is not complete: set SMTP_HOST, SMTP_USER and SMTP_PASSWORD.' };
  }
  if (!net.isIP(host) && !HOSTNAME.test(host)) {
    return { ok: false, problem: 'SMTP_HOST is not a valid host name.' };
  }
  if (rawPort !== '587' && rawPort !== '465') {
    return { ok: false, problem: 'SMTP_PORT must be 587 (STARTTLS) or 465 (TLS).' };
  }
  return { ok: true, settings: { host, port: Number(rawPort) as 587 | 465, user, password } };
}

export function smtpConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return smtpSettingsFromEnv(env).ok;
}

function cleanSubject(value: string): string {
  return [...String(value ?? '')]
    .map(ch => { const code = ch.charCodeAt(0); return code === 9 || (code >= 32 && code !== 127) ? ch : ' '; })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 998);
}

function encodeWord(value: string): string {
  if (/^[\x20-\x7E]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

function headerFrom(value: string): string {
  const parsed = parseMailbox(value);
  if (!parsed) throw new SmtpError('The sender address is not valid.', 0, true);
  if (!parsed.name) return parsed.address;
  const name = cleanDisplayName(parsed.name);
  if (!name) return parsed.address;
  if (/^[\x20-\x7E]*$/.test(name)) return `"${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}" <${parsed.address}>`;
  return `${encodeWord(name)} <${parsed.address}>`;
}

function headerMailbox(value: string, label: string): string {
  const parsed = parseMailbox(value);
  if (!parsed) throw new SmtpError(`The ${label} address is not valid.`, 0, true);
  return parsed.address;
}

function wrapBase64(value: string | Buffer): string {
  const encoded = Buffer.isBuffer(value) ? value.toString('base64') : Buffer.from(String(value), 'utf8').toString('base64');
  const lines = encoded.match(/.{1,76}/g) || [''];
  return lines.join('\r\n');
}

function safeFilename(value: string): string {
  return cleanDisplayName(value, 180).replace(/["\\/]/g, '_') || 'attachment';
}

/** Build the RFC 5322 message, including plain text, HTML and attachments. */
export function buildSmtpMessage(message: SmtpMessage): { messageId: string; raw: string } {
  const from = parseMailbox(message.from);
  if (!from) throw new SmtpError('The sender address is not valid.', 0, true);
  const to = headerMailbox(message.to, 'recipient');
  const replyTo = message.replyTo ? headerMailbox(message.replyTo, 'reply') : '';
  const subject = encodeWord(cleanSubject(message.subject) || '(no subject)');
  const domain = from.address.split('@')[1] || 'localhost';
  const messageId = `<${crypto.randomUUID()}@${domain}>`;
  const altBoundary = `----=_Part_alt_${crypto.randomUUID()}`;
  const mixedBoundary = `----=_Part_mix_${crypto.randomUUID()}`;
  const altBody = [
    `--${altBoundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(message.text),
    '',
    `--${altBoundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(message.html),
    '',
    `--${altBoundary}--`,
  ].join('\r\n');

  const attachments = message.attachments || [];
  const headers = [
    `From: ${headerFrom(message.from)}`,
    `To: ${to}`,
    ...(replyTo ? [`Reply-To: ${replyTo}`] : []),
    `Subject: ${subject}`,
    `Date: ${rfc5322Date(new Date())}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
  ];

  let body: string;
  if (attachments.length === 0) {
    headers.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
    body = altBody;
  } else {
    headers.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);
    const parts = [
      `--${mixedBoundary}`,
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      '',
      altBody,
    ];
    for (const attachment of attachments) {
      const filename = safeFilename(attachment.filename);
      const contentType = attachment.contentType && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(attachment.contentType)
        ? attachment.contentType
        : 'application/octet-stream';
      parts.push(
        '',
        `--${mixedBoundary}`,
        `Content-Type: ${contentType}; name="${filename}"`,
        `Content-Disposition: attachment; filename="${filename}"`,
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(attachment.content),
      );
    }
    parts.push('', `--${mixedBoundary}--`);
    body = parts.join('\r\n');
  }

  const raw = `${headers.join('\r\n')}\r\n\r\n${body}`;
  return { messageId, raw };
}

/** One sequential SMTP response reader attached to the current socket. */
class SmtpSession {
  private socket: net.Socket | tls.TLSSocket | null = null;
  private buffer = '';
  private queue: string[] = [];
  private current: { resolve: (text: string) => void; reject: (error: Error) => void; lines: string[] } | null = null;
  private failure: Error | null = null;

  private readonly onData = (chunk: Buffer | string) => {
    this.buffer += chunk.toString();
    for (;;) {
      const newline = this.buffer.indexOf('\n');
      if (newline < 0) break;
      let line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      this.queue.push(line);
      if (this.queue.length > 2000) this.queue.splice(0, this.queue.length - 1000);
    }
    this.flush();
  };

  private readonly onError = (error: Error) => this.fail(error);
  private readonly onClose = () => this.fail(new Error('The mail service closed the connection.'));
  private readonly onTimeout = () => this.fail(new Error('The mail service took too long to answer.'));

  attach(socket: net.Socket | tls.TLSSocket): void {
    this.socket = socket;
    this.buffer = '';
    this.queue = [];
    this.failure = null;
    this.current = null;
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
    socket.on('timeout', this.onTimeout);
    socket.setTimeout(SMTP_TIMEOUT_MS);
  }

  detach(): net.Socket | tls.TLSSocket | null {
    const socket = this.socket;
    if (!socket) return null;
    socket.removeListener('data', this.onData);
    socket.removeListener('error', this.onError);
    socket.removeListener('close', this.onClose);
    socket.removeListener('timeout', this.onTimeout);
    this.socket = null;
    return socket;
  }

  private fail(error: Error): void {
    if (!this.failure) this.failure = error;
    if (this.current) {
      const current = this.current;
      this.current = null;
      current.reject(error);
    }
    this.queue = [];
    try { this.socket?.destroy(); } catch (error) {
      logger.warn('SMTP socket close failed after a connection error', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private flush(): void {
    while (this.current && this.queue.length) {
      const line = this.queue.shift()!;
      this.current.lines.push(line);
      if (/^\d{3} /.test(line)) {
        const done = this.current;
        this.current = null;
        done.resolve(done.lines.join('\n'));
      }
    }
  }

  readResponse(): Promise<string> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.current = { resolve, reject, lines: [] };
      this.flush();
    });
  }

  writeRaw(data: string): void {
    if (!this.socket) throw new Error('The mail service is not connected.');
    this.socket.write(data);
  }

  async command(line: string): Promise<string> {
    this.writeRaw(`${line}\r\n`);
    return this.readResponse();
  }

  destroy(): void {
    try { this.socket?.destroy(); } catch (error) {
      logger.warn('SMTP session socket close failed', { error: error instanceof Error ? error.message : String(error) });
    }
    this.socket = null;
  }
}

function responseCode(response: string): number {
  const match = /^(\d{3})[ -]/.exec(response);
  return match ? Number(match[1]) : 0;
}

function lastLine(response: string): string {
  return response.split('\n').filter(Boolean).at(-1) || '';
}

function ensure(response: string, allowed: number[], step: string, notSent: boolean): string {
  const code = responseCode(response);
  if (allowed.includes(code)) return response;
  throw new SmtpError(`${step} refused by the mail service (${code || 'no answer'}): ${lastLine(response).slice(0, 200)}`, code, notSent);
}

function capabilities(response: string): string[] {
  return response.split('\n')
    .map(line => /^\d{3}[ -](.*)$/.exec(line)?.[1]?.trim() || '')
    .filter(Boolean);
}

function hasStartTls(response: string): boolean {
  return capabilities(response).some(line => /^STARTTLS(?:\s|$)/i.test(line));
}

function authMechanisms(response: string): string[] {
  const line = capabilities(response).find(value => /^AUTH(?:\s|=)/i.test(value)) || '';
  return line.replace(/^AUTH(?:\s+|=)/i, '').trim().toUpperCase().split(/\s+/).filter(Boolean);
}

function connectPlain(host: string, port: number): net.Socket {
  return net.createConnection({ host, port });
}

function connectTls(options: { host: string; port: number; socket?: net.Socket }): tls.TLSSocket {
  const ecdhCurve = preferredTlsCurve();
  return tls.connect({
    host: options.host,
    port: options.port,
    ...(options.socket ? { socket: options.socket } : {}),
    servername: net.isIP(options.host) ? undefined : options.host,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    ...(ecdhCurve ? { ecdhCurve } : {}),
  });
}

function heloName(from: string): string {
  const domain = from.split('@')[1] || 'localhost';
  return HOSTNAME.test(domain) || net.isIP(domain) ? domain : 'localhost';
}

/** Send one message through the configured SMTP server. `connectPort` is a test seam only. */
export async function sendViaSmtp(message: SmtpMessage, settings: SmtpSettings, connectPort: number = settings.port): Promise<SmtpSendResult> {
  const { messageId, raw } = buildSmtpMessage(message);
  const session = new SmtpSession();
  let dataStarted = false;
  const notSent = () => !dataStarted;
  let socket: net.Socket | tls.TLSSocket | null = null;
  try {
    if (settings.port === 465) {
      socket = connectTls({ host: settings.host, port: connectPort });
    } else {
      socket = connectPlain(settings.host, connectPort);
    }
    session.attach(socket);
    ensure(await session.readResponse(), [220], 'Greeting', true);

    let ehlo = await session.command(`EHLO ${heloName(message.from)}`);
    ensure(ehlo, [250], 'EHLO', true);

    if (settings.port === 587) {
      if (!hasStartTls(ehlo)) {
        throw new SmtpError('The mail service on port 587 does not offer STARTTLS; the message was not sent.', 0, true);
      }
      ensure(await session.command('STARTTLS'), [220], 'STARTTLS', true);
      const plainSocket = session.detach();
      if (!plainSocket) throw new SmtpError('The encrypted connection could not start; the message was not sent.', 0, true);
      socket = connectTls({ host: settings.host, port: connectPort, socket: plainSocket });
      session.attach(socket);
      ehlo = await session.command(`EHLO ${heloName(message.from)}`);
      ensure(ehlo, [250], 'EHLO after STARTTLS', true);
    }

    const mechanisms = authMechanisms(ehlo);
    if (!mechanisms.includes('PLAIN') && !mechanisms.includes('LOGIN')) {
      throw new SmtpError('The mail service does not offer a supported sign-in method; the message was not sent.', 0, true);
    }
    if (mechanisms.includes('PLAIN')) {
      const token = Buffer.from(`\0${settings.user}\0${settings.password}`, 'utf8').toString('base64');
      const auth = await session.command(`AUTH PLAIN ${token}`);
      if (responseCode(auth) !== 235) {
        throw new SmtpError('The mail service did not accept the SMTP sign-in.', responseCode(auth), true);
      }
    } else {
      const first = await session.command('AUTH LOGIN');
      if (responseCode(first) !== 334) throw new SmtpError('The mail service did not accept the SMTP sign-in.', responseCode(first), true);
      const userStep = await session.command(Buffer.from(settings.user, 'utf8').toString('base64'));
      if (responseCode(userStep) !== 334) throw new SmtpError('The mail service did not accept the SMTP sign-in.', responseCode(userStep), true);
      const passwordStep = await session.command(Buffer.from(settings.password, 'utf8').toString('base64'));
      if (responseCode(passwordStep) !== 235) throw new SmtpError('The mail service did not accept the SMTP sign-in.', responseCode(passwordStep), true);
    }

    const from = parseMailbox(message.from);
    const to = parseMailbox(message.to);
    if (!from || !to) throw new SmtpError('The sender or recipient address is not valid.', 0, true);
    ensure(await session.command(`MAIL FROM:<${from.address}>`), [250, 251], 'Sender', true);
    const rcpt = await session.command(`RCPT TO:<${to.address}>`);
    const rcptCode = responseCode(rcpt);
    if (rcptCode !== 250 && rcptCode !== 251 && rcptCode !== 252) {
      ensure(rcpt, [250, 251, 252], 'Recipient', true);
    }
    ensure(await session.command('DATA'), [354], 'Message start', true);
    dataStarted = true;
    const stuffed = raw.replace(/(^|\r\n)\./g, '$1..');
    const payload = stuffed.endsWith('\r\n') ? stuffed : `${stuffed}\r\n`;
    session.writeRaw(`${payload}.\r\n`);
    ensure(await session.readResponse(), [250], 'Message', false);
    try { await session.command('QUIT'); } catch (error) {
      logger.warn('SMTP QUIT failed after the message was accepted', { error: error instanceof Error ? error.message : String(error) });
    }
    return { messageId, responseSummary: 'Dispatched via SMTP' };
  } catch (error) {
    if (error instanceof SmtpError) {
      if (error.notSent && dataStarted) throw new SmtpError(error.message, error.smtpCode, false);
      throw error;
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new SmtpError(`The mail service connection failed: ${detail.slice(0, 200)}`, 0, notSent());
  } finally {
    session.destroy();
    try { socket?.destroy(); } catch (error) {
      logger.warn('SMTP connection socket close failed', { error: error instanceof Error ? error.message : String(error) });
    }
  }
}
