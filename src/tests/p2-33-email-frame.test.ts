/**
 * P2-33: every email the app sends has one style, in English and in Hebrew. All builders go
 * through emailFrame.ts, so the same card, brand header, button colour and muted footer appear
 * in each message; Hebrew reads right to left. No real email is sent (test transport only).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderEmail } from '../lib/emailTemplates';
import { digestEmail, noticeEmail } from '../lib/noticeEmailBody';
import { reportEmailHtml } from '../lib/scheduledReportEmail';
import { sendErrorDigestEmail, deliverInvoiceEmail, sendSupportNotification } from '../server/services/emailService';
import { runDailyOnboardingEmails } from '../server/services/onboardingEmailService';
import { setMailTransportForTests } from '../server/services/mailer';
import type { Firestore } from '../server/db/firestore';

const FRAME_MARKERS = [
  'max-width:600px',
  'border:1px solid #e2e8f0',
  'border-radius:8px',
  'background:#ffffff',
  'color:#2563eb',
  '>LedgerFlow</p>',
];

function assertFramed(html: string, language: 'en' | 'he') {
  for (const marker of FRAME_MARKERS) assert.ok(html.includes(marker), `${language} email is missing frame marker ${marker}`);
  if (language === 'he') assert.match(html, /^<div dir="rtl"/);
  else assert.ok(!html.includes('dir="rtl"'), 'English email must not be right-to-left');
}

test('template email uses the shared frame in English and Hebrew', () => {
  const template = { subject: 'Invoice {{number}}', body: 'Hello {{customer}},\n\nPay here: {{link}}' };
  const en = renderEmail(template, { customer: 'Fern', number: 'INV-1', link: 'https://example.test/i/1' }, { language: 'en' });
  const he = renderEmail({ subject: 'חשבונית {{number}}', body: 'שלום {{customer}},\n\nלתשלום: {{link}}' }, { customer: 'דנה', number: 'INV-1', link: 'https://example.test/i/1' }, { language: 'he' });
  assertFramed(en.html, 'en');
  assertFramed(he.html, 'he');
  assert.match(he.html, /לצפייה בחשבונית/);
  assert.ok(!en.html.includes('לצפייה בחשבונית'));
});

test('notice and digest emails use the shared frame in English and Hebrew', () => {
  const notice = { workspaceName: 'Acme', title: 'Invoice overdue', message: 'Please pay' };
  const en = noticeEmail(notice, 'https://example.test');
  const he = noticeEmail({ workspaceName: 'אקמה', title: 'חשבונית באיחור', message: 'נא לשלם' }, 'https://example.test', 'he');
  assertFramed(en.html, 'en');
  assertFramed(he.html, 'he');
  const enDigest = digestEmail([notice], 'https://example.test')!;
  const heDigest = digestEmail([notice], 'https://example.test', 'he')!;
  assertFramed(enDigest.html, 'en');
  assertFramed(heDigest.html, 'he');
});

test('scheduled report email uses the shared frame in English and Hebrew', () => {
  const table = { title: 'Profit and loss', headers: ['Account', 'Amount'], rows: [{ cells: ['Sales', 100] }] };
  const en = reportEmailHtml(table, { workspaceName: 'Acme', currency: 'USD', format: n => `$${n}`, language: 'en' });
  const he = reportEmailHtml({ ...table, title: 'רווח והפסד' }, { workspaceName: 'Acme', currency: 'ILS', format: n => `₪${n}`, language: 'he' });
  assertFramed(en, 'en');
  assertFramed(he, 'he');
  assert.match(he, /רווח והפסד/);
});

test('support reply, invoice and error digest emails use the shared frame in English and Hebrew', async () => {
  const sent: Array<{ subject: string; html: string }> = [];
  setMailTransportForTests(async message => { sent.push({ subject: message.subject, html: message.html || '' }); return { delivered: true, provider: 'test' }; });
  try {
    for (const language of ['en', 'he'] as const) {
      await sendSupportNotification({ toEmail: 'person@example.test', subject: 'Re', ticketSubject: 'Help', messageBody: 'We fixed it', language });
      await deliverInvoiceEmail({ toEmail: 'customer@example.test', subject: 'Invoice', invoiceNumber: 'INV-7', customerName: 'Fern', totalFormatted: '$12.00', invoiceUrl: 'https://example.test/pay/7', language });
      await sendErrorDigestEmail({
        toEmail: 'ops@example.test', language, periodHours: 24, totalErrors: 2, uniqueErrors: 1,
        groups: [{ message: 'TypeError', count: 2, severity: 'error', source: 'frontend', firstSeen: '2026-12-01', lastSeen: '2026-12-02' }],
      });
    }
    assert.equal(sent.length, 6);
    for (const message of sent.slice(0, 3)) assertFramed(message.html, 'en');
    for (const message of sent.slice(3, 6)) assertFramed(message.html, 'he');
    assert.match(sent[3].html, /עדכון מהתמיכה/);
    assert.match(sent[4].html, /חשבונית INV-7/);
    assert.match(sent[4].html, /צפייה ותשלום החשבונית/);
    assert.match(sent[5].html, /סיכום שגיאות/);
  } finally {
    setMailTransportForTests(null);
  }
});

test('names with an apostrophe or ampersand are escaped once in invoice and support emails', async () => {
  const sent: string[] = [];
  setMailTransportForTests(async message => { sent.push(message.html || ''); return { delivered: true, provider: 'test' }; });
  try {
    for (const language of ['en', 'he'] as const) {
      await deliverInvoiceEmail({
        toEmail: 'customer@example.test', subject: 'Invoice', invoiceNumber: 'A&B-1',
        customerName: "O'Brien & Co", totalFormatted: '$12.00', invoiceUrl: 'https://example.test/pay/1', language,
      });
      await sendSupportNotification({
        toEmail: 'person@example.test', subject: 'Re', ticketSubject: "Can't open & pay",
        messageBody: 'We fixed it', language,
      });
    }
    for (const html of sent) {
      assert.ok(!html.includes('&amp;#039;'), 'apostrophe is escaped twice');
      assert.ok(!html.includes('&amp;amp;'), 'ampersand is escaped twice');
    }
    assert.ok(sent[0].includes('A&amp;B-1'));
    assert.ok(sent[0].includes('O&#039;Brien &amp; Co'));
    assert.ok(sent[1].includes('Can&#039;t open &amp; pay'));
  } finally {
    setMailTransportForTests(null);
  }
});

test('onboarding emails use the shared frame in English and Hebrew', async () => {
  for (const language of ['en', 'he'] as const) {
    const data: Record<string, unknown> = { name: 'Acme Books', uid: 'owner' };
    const doc = {
      id: 'ws-onboard', data: () => ({ ...data }),
      ref: { update: async (patch: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(patch)) {
          if (key.startsWith('onboardingEmailsSent.')) {
            const day = key.split('.')[1];
            data.onboardingEmailsSent = { ...(data.onboardingEmailsSent as Record<string, unknown> || {}), [day]: value };
          } else data[key] = value;
        }
      } },
    };
    const owner = { email: 'owner@example.test', name: 'Ari', setupEmails: { 'ws-onboard': { since: '2026-12-01T08:00:00.000Z', language } } };
    const db = {
      collection: (name: string) => name === 'users'
        ? { doc: () => ({ get: async () => ({ data: () => owner }) }) }
        : { get: async () => ({ docs: [doc] }) },
    } as unknown as Firestore;
    const mail: Array<{ html?: string }> = [];
    setMailTransportForTests(async message => { mail.push(message); return { delivered: true, provider: 'test' }; });
    try {
      assert.deepEqual(await runDailyOnboardingEmails(db, new Date('2026-12-02T08:00:00.000Z')), { sent: 1, skipped: 0 });
      assertFramed(String(mail[0]?.html), language);
    } finally {
      setMailTransportForTests(null);
    }
  }
});
