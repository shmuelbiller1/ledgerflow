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
