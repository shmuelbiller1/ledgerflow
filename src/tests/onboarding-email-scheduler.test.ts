import test from 'node:test';
import assert from 'node:assert/strict';
import { runDailyOnboardingEmails } from '../server/services/onboardingEmailService';
import { setMailTransportForTests } from '../server/services/mailer';
import type { Firestore } from '../server/db/firestore';

test('G-8 onboarding scheduler sends due Day 1/3/7 messages once and uses provider idempotency keys', async () => {
  const data: Record<string, unknown> = { workspaceId: 'ws-onboard', name: 'Acme Books', ownerEmail: 'owner@example.test', ownerName: 'Ari', createdAt: '2026-12-01T08:00:00.000Z' };
  const updates: Record<string, unknown>[] = [];
  const doc = { id: 'ws-onboard', data: () => ({ ...data }), ref: { update: async (patch: Record<string, unknown>) => {
    updates.push(patch);
    for (const [key, value] of Object.entries(patch)) {
      if (key.startsWith('onboardingEmailsSent.')) {
        const day = key.split('.')[1];
        data.onboardingEmailsSent = { ...(data.onboardingEmailsSent as Record<string, unknown> || {}), [day]: value };
      } else data[key] = value;
    }
  } } };
  const db = { collection: () => ({ get: async () => ({ docs: [doc] }) }) } as unknown as Firestore;
  const mail: Array<{ to: string; subject: string; text: string; idempotencyKey?: string }> = [];
  setMailTransportForTests(async message => { mail.push(message); return { delivered: true, provider: 'test' }; });
  try {
    assert.deepEqual(await runDailyOnboardingEmails(db, new Date('2026-12-02T08:00:00.000Z')), { sent: 1, skipped: 0 });
    assert.equal(mail[0].idempotencyKey, 'onboarding:ws-onboard:day-1-chart-and-company');
    assert.match(mail[0].text, /Ari/);
    assert.deepEqual(await runDailyOnboardingEmails(db, new Date('2026-12-04T08:00:00.000Z')), { sent: 1, skipped: 0 });
    assert.deepEqual(await runDailyOnboardingEmails(db, new Date('2026-12-08T08:00:00.000Z')), { sent: 1, skipped: 0 });
    assert.equal(mail.length, 3);
    assert.deepEqual(await runDailyOnboardingEmails(db, new Date('2026-12-09T08:00:00.000Z')), { sent: 0, skipped: 0 });
  } finally { setMailTransportForTests(null); }
});

function schedulerDb(workspaces: Array<Record<string, unknown>>, users: Record<string, Record<string, unknown>> = {}) {
  const docs = workspaces.map((data, i) => ({ id: `ws-${i}`, data: () => ({ ...data }), ref: { update: async () => {} } }));
  return {
    collection: (name: string) => name === 'users'
      ? { doc: (id: string) => ({ get: async () => ({ data: () => users[id] }) }) }
      : { get: async () => ({ docs }) },
  } as unknown as Firestore;
}

test('G-8 onboarding mail follows the current owner and skips explicit opt-outs', async () => {
  const db = schedulerDb([
    { name: 'Transferred', uid: 'new-owner', ownerEmail: 'former@example.test', ownerName: 'Old', createdAt: '2026-12-01T08:00:00.000Z' },
    { name: 'Opted Out', ownerEmail: 'out@example.test', createdAt: '2026-12-01T08:00:00.000Z', onboardingEmailsEnabled: false },
  ], { 'new-owner': { email: 'successor@example.test', name: 'New Owner' } });
  const mail: Array<{ to: string; text: string }> = [];
  setMailTransportForTests(async message => { mail.push(message); return { delivered: true, provider: 'test' }; });
  try {
    const result = await runDailyOnboardingEmails(db, new Date('2026-12-02T08:00:00.000Z'));
    assert.equal(result.sent, 1);
    assert.equal(result.skipped, 1);
    assert.deepEqual(mail.map(m => m.to), ['successor@example.test']);
    assert.match(mail[0].text, /New Owner/);
  } finally { setMailTransportForTests(null); }
});

test('G-8 one workspace failure does not stop later workspaces and links come from the configured app URL', async () => {
  const previousUrl = process.env.APP_URL;
  process.env.APP_URL = 'https://books.example.test/';
  const db = schedulerDb([
    { name: 'Broken', ownerEmail: 'broken@example.test', createdAt: '2026-12-01T08:00:00.000Z' },
    { name: 'Healthy', ownerEmail: 'healthy@example.test', createdAt: '2026-12-01T08:00:00.000Z' },
  ]);
  const mail: Array<{ to: string; text: string }> = [];
  setMailTransportForTests(async message => {
    if (message.to === 'broken@example.test') throw new Error('provider outage');
    mail.push(message); return { delivered: true, provider: 'test' };
  });
  try {
    const result = await runDailyOnboardingEmails(db, new Date('2026-12-02T08:00:00.000Z'));
    assert.equal(result.sent, 1);
    assert.ok(result.skipped >= 1);
    assert.equal(mail[0].to, 'healthy@example.test');
    assert.match(mail[0].text, /https:\/\/books\.example\.test\/#dashboard/);
  } finally {
    setMailTransportForTests(null);
    if (previousUrl === undefined) delete process.env.APP_URL; else process.env.APP_URL = previousUrl;
  }
});
