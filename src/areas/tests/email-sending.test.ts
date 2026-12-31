import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { buildSmtpMessage, sendViaSmtp, smtpSettingsFromEnv, smtpSettingsPresent, SmtpError } from '../areas/platform/server/smtpClient';
import { businessMailIdentity, parseMailbox, replyToFromWorkspace } from '../areas/platform/domain/emailIdentity';
import { checkEmailDns, deliveryFailureKind, lastEmailFailures, plainDeliveryFailure } from '../areas/platform/server/emailSending';
import { securityEmailBody } from '../areas/platform/server/securityEmail';
import { sendGridFrom } from '../server/services/mailer';
import { MemoryDb } from './helpers/commandTestUtils';

test('email sending: SMTP settings accept only port 587 or 465 and require host, user and password', () => {
  assert.equal(smtpSettingsFromEnv({}).ok, false);
  assert.equal(smtpSettingsPresent({ SMTP_HOST: 'smtp.example.com' }), true);
  assert.equal(smtpSettingsFromEnv({ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'u' }).ok, false, 'no password');
  for (const port of ['25', '2525', '4650', 'abc']) {
    const result = smtpSettingsFromEnv({ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'u', SMTP_PASSWORD: 'p', SMTP_PORT: port });
    assert.equal(result.ok, false, `port ${port} must be refused`);
    if (!result.ok) assert.match(result.problem, /587|465/);
  }
  const starttls = smtpSettingsFromEnv({ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'u', SMTP_PASSWORD: 'p' });
  assert.equal(starttls.ok, true);
  if (starttls.ok) assert.equal(starttls.settings.port, 587);
  const implicit = smtpSettingsFromEnv({ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'u', SMTP_PASSWORD: 'p', SMTP_PORT: '465' });
  assert.equal(implicit.ok, true);
  if (implicit.ok) assert.equal(implicit.settings.port, 465);
  assert.equal(smtpSettingsFromEnv({ SMTP_HOST: 'not a host', SMTP_USER: 'u', SMTP_PASSWORD: 'p' }).ok, false);
});

test('email sending: mailbox parsing and business sender use the business name and reply to the business', () => {
  assert.deepEqual(parseMailbox('Alder & Birch Joinery Ltd <invoices@example.com>'), { name: 'Alder & Birch Joinery Ltd', address: 'invoices@example.com' });
  assert.equal(parseMailbox('not-an-email'), null);
  const identity = businessMailIdentity({
    env: { EMAIL_FROM: 'Platform <no-reply@example.com>' },
    companyName: 'Alder & Birch Joinery Ltd',
    ownerEmail: 'owner@example.com',
    workspace: { branding: { replyToEmail: 'Accounts@Example.com' } },
  });
  assert.equal(identity.from, '"Alder & Birch Joinery Ltd" <no-reply@example.com>');
  assert.equal(identity.replyTo, 'accounts@example.com');
  assert.equal(replyToFromWorkspace({}, 'owner@example.com'), 'owner@example.com');
  assert.equal(replyToFromWorkspace({ businessEmail: 'billing@example.com' }, 'owner@example.com'), 'billing@example.com');
  // line breaks in a name cannot inject a header
  const safe = businessMailIdentity({ env: { EMAIL_FROM: 'no-reply@example.com' }, companyName: 'Alder\r\nBcc: x@example.com' });
  assert.equal(safe.from, '"Alder Bcc: x@example.com" <no-reply@example.com>');
});

test('email sending: SMTP message has the right headers, both text and HTML, and dot-stuffing is applied by the sender', () => {
  const { raw, messageId } = buildSmtpMessage({
    from: '"Alder & Birch Joinery Ltd" <no-reply@example.com>',
    to: 'customer@example.com',
    replyTo: 'accounts@example.com',
    subject: 'Invoice A-1042 for $125.00 USD',
    text: '.first line\nsecond line',
    html: '<p>Invoice A-1042 for $125.00 USD</p>',
    attachments: [{ filename: 'invoice_1042.pdf', content: Buffer.from('%PDF-1.4 test'), contentType: 'application/pdf' }],
  });
  assert.ok(messageId.startsWith('<') && messageId.endsWith('>'));
  assert.match(raw, /^From: "Alder & Birch Joinery Ltd" <no-reply@example.com>\r\n/);
  assert.match(raw, /^To: customer@example\.com\r\n/m);
  assert.match(raw, /^Reply-To: accounts@example\.com\r\n/m);
  assert.match(raw, /^Subject: Invoice A-1042 for \$125\.00 USD\r\n/m);
  assert.match(raw, /multipart\/mixed/);
  assert.match(raw, /multipart\/alternative/);
  assert.match(raw, /application\/pdf; name="invoice_1042\.pdf"/);
  const decoded = Buffer.from((raw.match(/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)\r\n\r\n--/) || ['', ''])[1].replace(/\r\n/g, ''), 'base64').toString('utf8');
  assert.equal(decoded, '.first line\nsecond line');
});

test('email sending: a server on port 587 without STARTTLS is refused before any sign-in or message content', async t => {
  let received = '';
  const server = net.createServer(socket => {
    socket.setEncoding('utf8');
    socket.write('220 test.local ESMTP\r\n');
    socket.on('data', chunk => {
      const text = String(chunk);
      received += text;
      const line = text.trim().split('\r\n')[0];
      if (line.startsWith('EHLO')) socket.write('250-test.local\r\n250 AUTH PLAIN LOGIN\r\n');
      if (line.startsWith('AUTH')) socket.write('235 2.7.0 Authentication successful\r\n');
      if (line.startsWith('QUIT')) socket.end('221 Bye\r\n');
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  void t;
  try {
    await assert.rejects(
      () => sendViaSmtp({ from: 'no-reply@example.com', to: 'customer@example.com', subject: 'Test', text: 'Test', html: '<p>Test</p>' }, { host: '127.0.0.1', port: 587, user: 'u', password: 'p' }, port),
      (error: unknown) => error instanceof SmtpError && error.notSent === true && /STARTTLS/.test(error.message),
    );
    assert.doesNotMatch(received, /AUTH PLAIN/, 'no password was sent without encryption');
    assert.doesNotMatch(received, /DATA/, 'no message content was sent without encryption');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('email sending: SendGrid splits a display-name sender into email and name', () => {
  assert.deepEqual(sendGridFrom('"Alder & Birch Joinery Ltd" <no-reply@example.com>'), {
    email: 'no-reply@example.com',
    name: 'Alder & Birch Joinery Ltd',
  });
  assert.deepEqual(sendGridFrom('no-reply@example.com'), { email: 'no-reply@example.com' });
});

test('email sending: domain checks read SPF, DKIM and DMARC from DNS', async () => {
  const records: Record<string, string[][]> = {
    'example.com': [['v=spf1 include:amazonses.com ~all']],
    'resend._domainkey.example.com': [['v=DKIM1; k=rsa; p=TESTKEY']],
    '_dmarc.example.com': [['v=DMARC1; p=quarantine']],
  };
  const resolveTxt = async (host: string) => records[host] || [];
  const report = await checkEmailDns('example.com', { resolveTxt, provider: 'resend', env: {} });
  assert.equal(report.spf.passes, true);
  assert.equal(report.dkim.passes, true);
  assert.equal(report.dmarc.passes, true);
  const missing = await checkEmailDns('example.org', { resolveTxt, provider: 'resend', env: {} });
  assert.equal(missing.spf.passes, false);
  assert.equal(missing.dkim.passes, false);
  assert.equal(missing.dmarc.passes, false);
  assert.match(missing.spf.detail, /No SPF/);
  assert.match(missing.dkim.detail, /resend/);
});

test('email sending: SPF on the Resend envelope-sender subdomain passes the check', async () => {
  const records: Record<string, string[][]> = {
    'send.example.com': [['v=spf1 include:amazonses.com ~all']],
    'resend._domainkey.example.com': [['v=DKIM1; k=rsa; p=TESTKEY']],
    '_dmarc.example.com': [['v=DMARC1; p=quarantine']],
  };
  const asked: string[] = [];
  const resolveTxt = async (host: string) => { asked.push(host); return records[host] || []; };
  const report = await checkEmailDns('example.com', { resolveTxt, provider: 'resend', env: {} });
  assert.ok(asked.some(host => new URL(`https://${host}`).hostname === 'send.example.com'), 'the envelope-sender domain is queried');
  assert.equal(report.spf.passes, true);
  assert.match(report.spf.detail, /send\.example\.com/);
});

test('email sending: security news has no links and never asks for a password', () => {
  for (const kind of ['newDevice', 'newPassword', 'twoStepOff', 'newApp'] as const) {
    const body = securityEmailBody(kind, { ip: '203.0.113.9', time: '2026-12-29 10:00 UTC', workspaceName: 'Alder & Birch Joinery Ltd', appName: 'Example App' });
    assert.ok(body.subject.length > 3);
    assert.doesNotMatch(body.html, /<a\b|href=/i);
    assert.doesNotMatch(body.text, /https?:\/\//i);
    assert.doesNotMatch(body.text, /enter your password|click here to sign in/i);
    assert.ok(body.text.includes('203.0.113.9') || kind === 'newPassword' || kind === 'twoStepOff' || kind === 'newApp');
  }
  const he = securityEmailBody('newDevice', { ip: '203.0.113.9', time: '2026-12-29 10:00 UTC', workspaceName: 'Alder & Birch Joinery Ltd' }, 'he');
  assert.match(he.subject, /[\u05d0-\u05ea]/);
});

test('email sending: failures become plain words without a key', () => {
  assert.equal(deliveryFailureKind('bounced', new Error('550')), 'bounced');
  assert.equal(deliveryFailureKind('complaint', new Error('spam')), 'complaint');
  assert.equal(deliveryFailureKind('failed', new Error('535 Authentication failed')), 'signIn');
  assert.equal(deliveryFailureKind('failed', new Error('self-signed certificate')), 'certificate');
  assert.equal(deliveryFailureKind('failed', new Error('connect ETIMEDOUT')), 'unreachable');
  const hidden = plainDeliveryFailure('failed', new Error('provider said no for re_abcdefgh12345678'), 'Resend');
  assert.doesNotMatch(hidden, /re_abcdefgh12345678/);
});

test('email sending: the latest failures are selected before the 100-row database limit', async () => {
  const db = new MemoryDb();
  for (let i = 0; i < 120; i++) {
    const timestamp = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
    db.seed(`emailEvents/failure-${i}`, {
      event: i % 10 === 0 ? 'bounced' : 'failed', timestamp, recipient: 'owner@example.com', subject: `Message ${i}`,
      error: '550 refused', provider: 'smtp',
    });
  }
  const failures = await lastEmailFailures(db as never, 10);
  assert.equal(failures.length, 10);
  assert.equal(failures[0].at, '2026-01-01T01:59:00.000Z');
  assert.equal(failures[9].at, '2026-01-01T01:50:00.000Z');
});
