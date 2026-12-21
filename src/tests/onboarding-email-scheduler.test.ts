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

test('G-8 a failed post-send marker update does not deliver a duplicate on transports without idempotency', async () => {
  const data: Record<string, unknown> = { workspaceId: 'ws-onboard', name: 'Acme Books', ownerEmail: 'owner@example.test', ownerName: 'Ari', createdAt: '2026-12-01T08:00:00.000Z' };
  const setPath = (target: Record<string, unknown>, path: string, value: unknown) => {
    const parts = path.split('.');
    let node = target;
    for (const part of parts.slice(0, -1)) {
      if (!node[part] || typeof node[part] !== 'object') node[part] = {};
      node = node[part] as Record<string, unknown>;
    }
    node[parts[parts.length - 1]] = value;
  };
  let failSentUpdate = true;
  const doc = { id: 'ws-onboard', data: () => JSON.parse(JSON.stringify(data)) as Record<string, unknown>, ref: {
    update: async (patch: Record<string, unknown>) => {
      if (failSentUpdate && Object.keys(patch).some(key => key.startsWith('onboardingEmailsSent.'))) {
        failSentUpdate = false;
        throw new Error('workspace update failed after send');
      }
      for (const [key, value] of Object.entries(patch)) setPath(data, key, value);
    },
  } };
  const db = { collection: () => ({ get: async () => ({ docs: [doc] }) }) } as unknown as Firestore;
  const mail: Array<{ to: string; subject: string; idempotencyKey?: string }> = [];
  setMailTransportForTests(async message => { mail.push(message); return { delivered: true, provider: 'test' }; });
  try {
    const first = await runDailyOnboardingEmails(db, new Date('2026-12-02T08:00:00.000Z'));
    assert.equal(mail.length, 1, 'the first attempt was sent');
    assert.deepEqual(first, { sent: 0, skipped: 1 });
    const second = await runDailyOnboardingEmails(db, new Date('2026-12-03T08:00:00.000Z'));
    assert.equal(mail.length, 1, 'the retry must not send the same email twice');
    assert.deepEqual(second, { sent: 0, skipped: 1 });
    const attempts = data.onboardingEmailDeliveries as Record<string, { status?: string }>;
    assert.equal(attempts['1']?.status, 'ambiguous');
    assert.equal(data.onboardingEmailsSent, undefined);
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
