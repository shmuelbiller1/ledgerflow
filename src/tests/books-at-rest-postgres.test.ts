/**
 * Books waiting to be deleted, and the old copy of books that moved to another home currency, do nothing by themselves:
 * no reminder to a customer who is dealt with elsewhere, no repeating invoice, no notice. Needs LF_TEST_DATABASE_URL.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { booksAtRest } from '../lib/scheduledWork';
import { setMailTransportForTests } from '../server/services/mailer';
import { runDailyOnboardingEmails } from '../server/services/onboardingEmailService';
import { runDailySellerMetering } from '../server/services/sellerBillingRunService';
import { emailNoticeNow, runNotificationDigest } from '../server/services/notificationEmailService';
import { DomainEventBus, sweepPendingOutboxEvents } from '../server/events/outboxDispatcher';
import { MemoryDb } from './helpers/commandTestUtils';
import type { Firestore } from '../server/db/pgFirestore';

test('which books rest', () => {
  assert.deepEqual(
    [{}, { status: 'active' }, { concurrentUserLimit: 50 }, { concurrentUserLimit: 0 }, { deletedAt: '2026-09-20' }, { status: 'pending_deletion' }, { movedTo: { workspaceId: 'x' } }, null].map(booksAtRest),
    [false, false, false, true, true, true, true, false],
  );
});

test('onboarding mail, notice digest, seller metering, and outbox sweep all skip frozen, deleted, and moved workspaces via booksAtRest', async () => {
  const sent: Array<{ to: string; subject: string; text?: string }> = [];
  process.env.APP_URL = process.env.APP_URL || 'https://app.test';
  setMailTransportForTests(async mail => {
    sent.push({ to: String(mail.to), subject: String(mail.subject), text: mail.text });
    return { delivered: true, provider: 'test', messageId: crypto.randomUUID() };
  });

  const inactive = {
    frozen: { concurrentUserLimit: 0 },
    binned: { status: 'pending_deletion', deletedAt: '2026-09-20T00:00:00Z' },
    moved: { movedTo: { workspaceId: 'new-ws', currency: 'EUR', date: '2026-09-20' } },
  } as const;

  try {
    // 1. Onboarding emails
    {
      const since = '2026-12-01T08:00:00.000Z';
      const setup: Record<string, unknown> = {};
      const wsDocs: Array<{ id: string; data: () => Record<string, unknown>; ref: { update: (p: Record<string, unknown>) => Promise<void> } }> = [];
      for (const [label, extra] of [['open', {}], ...Object.entries(inactive)] as Array<[string, Record<string, unknown>]>) {
        const ws = `onb_${label}`;
        const row: Record<string, unknown> = { uid: 'u-onb', name: `Books ${label}`, timezone: 'UTC', currency: 'USD', ...extra };
        wsDocs.push({ id: ws, data: () => ({ ...row }), ref: { update: async patch => { Object.assign(row, patch); } } });
        setup[ws] = { since, language: 'en' };
      }
      const ownerRow = { uid: 'u-onb', email: 'owner@onb.test', name: 'Owner', setupEmails: setup };
      const db = {
        collection: (name: string) => name === 'users'
          ? { doc: (id: string) => ({ get: async () => ({ data: () => id === 'u-onb' ? ownerRow : undefined }) }) }
          : { get: async () => ({ docs: wsDocs }) },
      } as unknown as Firestore;
      const res = await runDailyOnboardingEmails(db, new Date('2026-12-02T09:00:00.000Z'));
      assert.deepEqual(res, { sent: 1, skipped: 3 });
      assert.equal(sent.length, 1);
      assert.match(sent[0].subject + (sent[0].text || ''), /Books open/);
      sent.length = 0;
    }

    // 2. Notice digest & immediate notice email
    {
      const db = new MemoryDb();
      const wsExtras: Array<[string, Record<string, unknown>]> = [['open', {}], ...Object.entries(inactive)];
      for (const [label, extra] of wsExtras) {
        db.seed(`workspaces/dig_${label}`, { uid: 'u-dig', name: `Digest ${label}`, currency: 'USD', ...extra });
      }
      db.seed('users/u-dig', { uid: 'u-dig', email: 'dig@onb.test', notificationEmail: 'daily' });

      const noticeRows = wsExtras.map(([label]) => ({
        workspace_id: `dig_${label}`,
        kind: 'invoice.overdue',
        title: `Alert ${label}`,
        message: `Body ${label}`,
        created: '2026-12-02T06:00:00.000Z',
      }));
      const fakeDb = Object.assign(db, {
        tableSource: (name: string) => name,
        pool: {
          query: async (sql: string) => {
            if (sql.includes('from users')) return { rows: [{ id: 'u-dig', data: { email: 'dig@onb.test', notificationEmail: 'daily' } }] };
            if (sql.includes('from notifications')) return { rows: noticeRows };
            return { rows: [] };
          },
        },
      });
      const digestSent = await runNotificationDigest(fakeDb as unknown as Firestore, new Date('2026-12-02T09:00:00.000Z'));
      assert.equal(digestSent, 1);
      assert.equal(sent.length, 1);
      assert.match(sent[0].text || '', /Digest open/);
      for (const label of Object.keys(inactive)) {
        assert.doesNotMatch(sent[0].text || '', new RegExp(`Digest ${label}|Alert ${label}`));
      }
      sent.length = 0;

      const immSent = await emailNoticeNow(db as unknown as Firestore, [{ uid: 'u-dig', user: { email: 'dig@onb.test', notificationEmail: 'immediate' } }], {
        workspaceId: 'dig_frozen', workspace: { concurrentUserLimit: 0 }, workspaceName: 'Digest frozen', title: 'X', message: 'Y',
      });
      assert.equal(immSent, 0);
      assert.equal(sent.length, 0);
    }

    // 3. Seller metering
    {
      const db = new MemoryDb();
      const plan = { currency: 'USD', perBookMinor: 1000 };
      for (const [label, extra] of [['open', {}], ...Object.entries(inactive)] as Array<[string, Record<string, unknown>]>) {
        db.seed(`workspaces/sell_${label}`, {
          uid: 'u-sell', name: `Seller ${label}`, currency: 'USD',
          sellerBillingPlan: { autoRun: true, plan, customerId: 'cust_1' },
          ...extra,
        });
      }
      const metered = await runDailySellerMetering(new Date('2026-12-15T06:00:00.000Z'), db as unknown as Firestore);
      assert.equal(metered.created, 1);
      assert.equal(metered.skipped.length, 3);
      assert.deepEqual(metered.skipped.map(s => s.workspaceId).sort(), ['sell_binned', 'sell_frozen', 'sell_moved']);
      assert.ok(metered.skipped.every(s => s.reason === 'Workspace is at rest'));
    }

    // 4. Outbox sweep
    {
      const db = new MemoryDb();
      const deliveredFor: string[] = [];
      const bus = new DomainEventBus();
      bus.subscribe('*', 'test.sub', async env => { deliveredFor.push(env.workspaceId); });
      const now = new Date('2026-12-02T09:00:00.000Z');
      for (const [label, extra] of [['open', {}], ...Object.entries(inactive)] as Array<[string, Record<string, unknown>]>) {
        const ws = `out_${label}`;
        db.seed(`workspaces/${ws}`, { uid: 'u-out', name: `Out ${label}`, currency: 'USD', ...extra });
        db.seed(`outboxEvents/evt_${label}`, {
          id: `evt_${label}`, workspaceId: ws, type: 'invoice.created', status: 'pending',
          attempts: 0, maxAttempts: 5, nextAttemptAt: '2026-12-02T08:00:00.000Z',
          completedSubscribers: [], lastError: null, createdAt: '2026-12-02T08:00:00.000Z', updatedAt: '2026-12-02T08:00:00.000Z',
          envelope: { id: `evt_${label}`, workspaceId: ws, type: 'invoice.created', occurredAt: '2026-12-02T08:00:00.000Z', payload: {} },
        });
      }
      const summary = await sweepPendingOutboxEvents(db as unknown as Firestore, { bus, now: () => now });
      assert.deepEqual(deliveredFor, ['out_open']);
      assert.equal(summary.delivered, 1);
      assert.equal(summary.skipped, 3);
      for (const label of Object.keys(inactive)) {
        assert.equal(db.read(`outboxEvents/evt_${label}`)?.status, 'pending', `evt_${label} stays pending`);
      }
    }
  } finally {
    setMailTransportForTests(null);
  }
});

test('outbox sweep does not let a large resting-workspace backlog starve active workspaces, and delivers resting events after resume', async () => {
  const db = new MemoryDb();
  const delivered: string[] = [];
  const bus = new DomainEventBus();
  bus.subscribe('*', 'test.backlog', async env => { delivered.push(`${env.workspaceId}:${env.id}`); });

  db.seed('workspaces/ws_frozen', { uid: 'u-1', name: 'Frozen Books', currency: 'USD', concurrentUserLimit: 0 });
  db.seed('workspaces/ws_active', { uid: 'u-2', name: 'Active Books', currency: 'USD' });

  const now = new Date('2026-12-02T12:00:00.000Z');
  // 300 older pending events on the resting workspace (exceeds both the 50 test limit and the 250 daily sweep limit)
  for (let i = 0; i < 300; i++) {
    const id = `evt_rest_${String(i).padStart(3, '0')}`;
    const at = new Date(Date.parse('2026-12-01T00:00:00.000Z') + i * 1_000).toISOString();
    db.seed(`outboxEvents/${id}`, {
      id, workspaceId: 'ws_frozen', type: 'invoice.created', status: 'pending',
      attempts: 0, maxAttempts: 5, nextAttemptAt: at,
      completedSubscribers: [], lastError: null, createdAt: at, updatedAt: at,
      envelope: { id, workspaceId: 'ws_frozen', type: 'invoice.created', occurredAt: at, payload: {} },
    });
  }
  // 2 newer due events on the active workspace
  for (const id of ['evt_active_1', 'evt_active_2']) {
    const at = '2026-12-02T11:55:00.000Z';
    db.seed(`outboxEvents/${id}`, {
      id, workspaceId: 'ws_active', type: 'invoice.created', status: 'pending',
      attempts: 0, maxAttempts: 5, nextAttemptAt: at,
      completedSubscribers: [], lastError: null, createdAt: at, updatedAt: at,
      envelope: { id, workspaceId: 'ws_active', type: 'invoice.created', occurredAt: at, payload: {} },
    });
  }

  const first = await sweepPendingOutboxEvents(db as unknown as Firestore, { bus, now: () => now, limit: 50 });
  assert.equal(first.delivered, 2);
  assert.deepEqual(delivered.sort(), ['ws_active:evt_active_1', 'ws_active:evt_active_2']);
  // Resting events remain preserved as pending for a later resume
  assert.equal(db.read('outboxEvents/evt_rest_000')?.status, 'pending');
  assert.equal(db.read('outboxEvents/evt_rest_299')?.status, 'pending');

  // Once the resting workspace resumes, its preserved backlog delivers cleanly
  db.seed('workspaces/ws_frozen', { uid: 'u-1', name: 'Frozen Books', currency: 'USD' });
  delivered.length = 0;
  const resumed = await sweepPendingOutboxEvents(db as unknown as Firestore, { bus, now: () => now, limit: 50 });
  assert.equal(resumed.delivered, 50);
  assert.equal(delivered.length, 50);
  assert.equal(db.read('outboxEvents/evt_rest_000')?.status, 'delivered');
});

const url = process.env.LF_TEST_DATABASE_URL;
describe('The nightly jobs and books at rest', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const run = `rest${crypto.randomBytes(4).toString('hex')}`;
  const books = { open: {}, frozen: { concurrentUserLimit: 0 }, binned: { status: 'pending_deletion', deletedAt: '2026-09-20T00:00:00Z' }, moved: { movedTo: { workspaceId: 'new', currency: 'EUR', date: '2026-09-20' } } };
  const ids = Object.keys(books).map(name => `${run}_${name}`);
  const mails: string[] = [];
  let db: Firestore;

  before(async () => {
    process.env.DATABASE_URL = url;
    setMailTransportForTests(async mail => { mails.push(String(mail.subject)); return { delivered: true, provider: 'test', messageId: crypto.randomUUID() }; });
    db = (await import('../server/db/firestore')).getDb();
    for (const [name, extra] of Object.entries(books)) {
      const ws = `${run}_${name}`;
      await db.collection('workspaces').doc(ws).set({ uid: `${run}-owner`, name, currency: 'USD', timezone: 'UTC', reminderSettings: { enabled: true, daysAfterDue: [3] }, ...extra });
      await db.collection('customers').doc(`${ws}_c`).set({ workspaceId: ws, name: 'Harbor Cafe', email: `${ws}@rest.test` });
      await db.collection('invoices').doc(`${ws}_i`).set({ workspaceId: ws, customerId: `${ws}_c`, customerName: 'Harbor Cafe', number: name, amountCents: 5_000, currency: 'USD', status: 'sent', dueDate: '2026-09-20' });
      await db.collection('recurring').doc(`${ws}_r`).set({ workspaceId: ws, uid: `${run}-owner`, type: 'estimate', description: 'Monthly quote', frequency: 'monthly', nextOccurrence: '2026-09-01', anchorDay: 1, isActive: true, amountCents: 5_000, template: {} });
    }
  });
  after(async () => {
    setMailTransportForTests(null);
    await db.pool.query(`delete from public."emailEvents" where data->>'recipient' like '%@rest.test'`);
    for (const table of ['outboxEvents', 'recurring', 'invoices', 'customers', 'notifications', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [ids]);
    await db.terminate();
  });
  const told = async () => (await db.pool.query<{ workspace_id: string }>(`select distinct workspace_id from public.notifications where workspace_id = any($1)`, [ids])).rows.map(row => row.workspace_id);

  test('only the books in use remind their customer', async () => {
    const { runReminders } = await import('../server/services/reminderService');
    await runReminders(db, new Date('2026-09-25T12:00:00Z'), 'https://app.test');
    const ours = mails.filter(subject => /open|frozen|binned|moved/.test(subject));
    assert.equal(ours.length, 1);
    assert.match(ours[0], /open/);
  });
  test('only their schedules run, and only their people get notices', async () => {
    const { processRecurring } = await import('../server/services/recurringService');
    const { notifyNewlyOverdue } = await import('../server/services/notificationService');
    const ran: string[] = [];
    for (const id of ids) if ((await processRecurring(db, '2026-09-02', id)).details.length) ran.push(id);
    await notifyNewlyOverdue(db, new Date('2026-09-25T12:00:00Z'));
    assert.deepEqual([ran, await told()], [[ids[0]], [ids[0]]]);
    assert.equal((await db.collection('recurring').doc(`${ids[1]}_r`).get()).data()?.nextOccurrence, '2026-09-01', 'its turn is kept for when the books come back');
    assert.equal((await db.collection('recurring').doc(`${ids[2]}_r`).get()).data()?.nextOccurrence, '2026-09-01', 'its turn is kept for when the books come back');
  });
  test('outbox sweep on Postgres excludes resting backlogs before applying limit and preserves resting events for resume', async () => {
    const openWs = `${run}_open`;
    const frozenWs = `${run}_frozen`;
    const now = new Date('2026-09-25T12:00:00.000Z');
    const delivered: string[] = [];
    const bus = new DomainEventBus();
    bus.subscribe('*', 'pg.backlog', async env => { delivered.push(`${env.workspaceId}:${env.id}`); });

    for (let i = 0; i < 6; i++) {
      const id = `${run}_rest_${i}`;
      const at = `2026-09-20T00:00:0${i}.000Z`;
      await db.collection('outboxEvents').doc(id).set({
        id, workspaceId: frozenWs, type: 'invoice.created', status: 'pending',
        attempts: 0, maxAttempts: 5, nextAttemptAt: at,
        completedSubscribers: [], lastError: null, createdAt: at, updatedAt: at,
        envelope: { id, workspaceId: frozenWs, type: 'invoice.created', occurredAt: at, payload: {} },
      });
    }
    const activeId = `${run}_active_0`;
    const activeAt = '2026-09-25T11:59:00.000Z';
    await db.collection('outboxEvents').doc(activeId).set({
      id: activeId, workspaceId: openWs, type: 'invoice.created', status: 'pending',
      attempts: 0, maxAttempts: 5, nextAttemptAt: activeAt,
      completedSubscribers: [], lastError: null, createdAt: activeAt, updatedAt: activeAt,
      envelope: { id: activeId, workspaceId: openWs, type: 'invoice.created', occurredAt: activeAt, payload: {} },
    });

    const first = await sweepPendingOutboxEvents(db, { bus, now: () => now, limit: 2 });
    assert.ok(first.delivered >= 1);
    assert.ok(delivered.includes(`${openWs}:${activeId}`), 'active event delivered despite 6 older resting events and limit 2');
    assert.equal((await db.collection('outboxEvents').doc(`${run}_rest_0`).get()).data()?.status, 'pending');

    await db.collection('workspaces').doc(frozenWs).update({ concurrentUserLimit: 10 });
    try {
      const resumed = await sweepPendingOutboxEvents(db, { bus, now: () => now, workspaceId: frozenWs, limit: 10 });
      assert.equal(resumed.delivered, 6);
    } finally {
      await db.collection('workspaces').doc(frozenWs).update({ concurrentUserLimit: 0 });
    }
  });
});
