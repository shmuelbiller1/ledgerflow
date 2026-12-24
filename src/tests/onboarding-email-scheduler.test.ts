import test from 'node:test';
import assert from 'node:assert/strict';
import { runDailyOnboardingEmails } from '../server/services/onboardingEmailService';
import { setMailTransportForTests } from '../server/services/mailer';
import type { Firestore } from '../server/db/firestore';

/** An owner who asked for the emails of these books on 1 December. */
const asked = (workspaceId: string, email: string, more: Record<string, unknown> = {}, language = 'en') =>
  ({ email, name: 'Ari', setupEmails: { [workspaceId]: { since: '2026-12-01T08:00:00.000Z', language } }, ...more });
const usersOf = (users: Record<string, Record<string, unknown>>) => ({ doc: (id: string) => ({ get: async () => ({ data: () => users[id] }) }) });

test('G-8 onboarding scheduler sends due Day 1/3/7 messages once and uses provider idempotency keys', async () => {
  const data: Record<string, unknown> = { workspaceId: 'ws-onboard', name: 'Acme Books', uid: 'owner', createdAt: '2026-12-01T08:00:00.000Z' };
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
  const db = { collection: (name: string) => name === 'users' ? usersOf({ owner: asked('ws-onboard', 'owner@example.test') }) : { get: async () => ({ docs: [doc] }) } } as unknown as Firestore;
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
      ? usersOf(users)
      : { get: async () => ({ docs }) },
  } as unknown as Firestore;
}

test('#1223 only the current owner who asked gets the emails', async () => {
  const created = { createdAt: '2026-12-01T08:00:00.000Z' };
  const db = schedulerDb([
    { name: 'Transferred', uid: 'new-owner', ownerEmail: 'former@example.test', ownerName: 'Old', ...created },
    { name: 'Never asked', uid: 'quiet', ownerEmail: 'quiet@example.test', ...created },
    { name: 'Asked for other books', uid: 'other', ...created },
    { name: 'No owner known', ownerEmail: 'left@example.test', ...created },
  ], {
    'new-owner': asked('ws-0', 'successor@example.test', { name: 'New Owner' }),
    quiet: { email: 'quiet@example.test' },
    other: asked('ws-9', 'other@example.test'),
  });
  const mail: Array<{ to: string; text: string }> = [];
  setMailTransportForTests(async message => { mail.push(message); return { delivered: true, provider: 'test' }; });
  try {
    assert.deepEqual(await runDailyOnboardingEmails(db, new Date('2026-12-02T08:00:00.000Z')), { sent: 1, skipped: 3 });
    assert.deepEqual(mail.map(m => m.to), ['successor@example.test']);
    assert.match(mail[0].text, /New Owner/);
  } finally { setMailTransportForTests(null); }
});

test('#1223 the emails come in the chosen language, and the days follow the time zone of the books', async () => {
  const books = { uid: 'owner', createdAt: '2026-11-01T08:00:00.000Z' };
  // asked at 23:30 on 1 December in New York, which is already 2 December in UTC
  const db = schedulerDb([{ name: 'Bakery', timezone: 'America/New_York', ...books }], { owner: asked('ws-0', 'owner@example.test', { setupEmails: { 'ws-0': { since: '2026-12-02T04:30:00.000Z', language: 'he' } } }) });
  const mail: Array<{ subject: string; html?: string }> = [];
  setMailTransportForTests(async message => { mail.push(message); return { delivered: true, provider: 'test' }; });
  try {
    assert.equal((await runDailyOnboardingEmails(db, new Date('2026-12-02T04:45:00.000Z'))).sent, 0, 'still the same day there');
    assert.equal((await runDailyOnboardingEmails(db, new Date('2026-12-02T08:00:00.000Z'))).sent, 1, 'the next day there');
    assert.match(mail[0].subject, /^יום 1/);
    assert.match(String(mail[0].html), /^<div dir="rtl">/);
  } finally { setMailTransportForTests(null); }
});

test('#1223 days the job did not run never bring two emails at once', async () => {
  const db = schedulerDb([{ name: 'Bakery', uid: 'owner' }], { owner: asked('ws-0', 'owner@example.test') });
  const mail: Array<{ subject: string }> = [];
  setMailTransportForTests(async message => { mail.push(message); return { delivered: true, provider: 'test' }; });
  try {
    assert.equal((await runDailyOnboardingEmails(db, new Date('2026-12-09T08:00:00.000Z'))).sent, 1);
    assert.match(mail[0].subject, /^Day 1/);
  } finally { setMailTransportForTests(null); }
});

test('G-8 a failed post-send marker update does not deliver a duplicate on transports without idempotency', async () => {
  const data: Record<string, unknown> = { workspaceId: 'ws-onboard', name: 'Acme Books', uid: 'owner', createdAt: '2026-12-01T08:00:00.000Z' };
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
  const db = { collection: (name: string) => name === 'users' ? usersOf({ owner: asked('ws-onboard', 'owner@example.test') }) : { get: async () => ({ docs: [doc] }) } } as unknown as Firestore;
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
    { name: 'Broken', uid: 'first' },
    { name: 'Healthy', uid: 'second' },
  ], { first: asked('ws-0', 'broken@example.test'), second: asked('ws-1', 'healthy@example.test') });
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
