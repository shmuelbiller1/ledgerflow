/**
 * Notices by email (S-18): each person chooses no email (the default), an email for each notice, or
 * one summary a day of what they have not read. Emails are escaped; the daily summary groups by
 * workspace and covers only what came since the last one; the choice is kept by the server.
 */
import './helpers/dom';
import test, { after, afterEach, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import React from 'react';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { digestEmail, noticeEmail } from '../lib/noticeEmailBody';
import { emailMode } from '../lib/notificationEmail';
import NotificationDrawer from '../components/layout/NotificationDrawer';
import { useNotificationStore } from '../stores/useNotificationStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';
import type { Firestore } from '../server/db/pgFirestore';

import { BRAND_NAME } from '../config/brand';
const url = process.env.LF_TEST_DATABASE_URL;

describe('The emails', () => {
  test('a notice email escapes what people typed; the summary groups by workspace and says how many', () => {
    const one = noticeEmail({ workspaceName: 'Acme <b>', title: 'Invoice <script>x</script> overdue', message: 'Pay "now" & then' }, 'https://app.example');
    assert.ok(!one.html.includes('<script>') && one.html.includes('&lt;script&gt;') && one.html.includes('&quot;now&quot; &amp; then'));
    assert.equal(one.subject, 'Acme <b>: Invoice <script>x</script> overdue', 'the subject is plain text');
    const digest = digestEmail([
      { workspaceName: 'Acme', title: 'A', message: 'a' }, { workspaceName: 'Beta', title: 'B', message: 'b' }, { workspaceName: 'Acme', title: 'C', message: 'c' },
    ], 'https://app.example')!;
    assert.equal(digest.subject, `${BRAND_NAME}: 3 notices you have not read`);
    assert.match(digest.text, /Acme\n- A: a\n- C: c\n\nBeta\n- B: b/);
    assert.equal(digestEmail([], 'x'), null);
    assert.equal(emailMode('weekly'), 'off');
  });
});

describe('Who gets which email (database)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_mail_${crypto.randomBytes(4).toString('hex')}`;
  const [now1, daily, off] = [`${ws}_now`, `${ws}_daily`, `${ws}_off`];
  let db: Firestore;
  let mailer: typeof import('../server/services/mailer');
  let svc: typeof import('../server/services/notificationEmailService');
  let notifications: typeof import('../server/services/notificationService');
  const outbox: Array<{ to: string; subject: string; text: string }> = [];
  let server: Server;
  let base = '';

  before(async () => {
    process.env.DATABASE_URL = url;
    db = (await import('../server/db/firestore')).getDb();
    mailer = await import('../server/services/mailer');
    svc = await import('../server/services/notificationEmailService');
    notifications = await import('../server/services/notificationService');
    mailer.setMailTransportForTests(async m => { outbox.push({ to: m.to, subject: m.subject, text: m.text }); return { delivered: true, provider: 'test' }; });
    await db.collection('workspaces').doc(ws).set({ currency: 'USD', uid: now1, name: 'Mail Co', members: [now1, daily, off], roles: { [daily]: 'accountant', [off]: 'bookkeeper' } });
    for (const [uid, mode] of [[now1, 'immediate'], [daily, 'daily'], [off, 'off']]) {
      await db.collection('users').doc(uid).set({ uid, email: `${uid}@example.com`, notificationEmail: mode });
    }
    const express = (await import('express')).default;
    const { accountRouter } = await import('../server/routes/accountRoutes');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: off }; next(); });
    app.use('/api/v1/account', accountRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    mailer.setMailTransportForTests(null);
    for (const table of ['notifications', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    await db.pool.query('delete from public.users where id = any($1)', [[now1, daily, off]]);
    await db.terminate();
  });

  test('"each as it happens" is emailed at once, once; "one a day" waits for the summary; "off" never', async () => {
    const notice = { workspaceId: ws, kind: 'invoice.overdue' as const, title: 'Invoice INV-7 is overdue', message: 'It was due on 1 Oct.', eventKey: `overdue:${ws}:inv7` };
    assert.equal(await notifications.notify(db, notice), 3);
    assert.equal(await notifications.notify(db, notice), 0, 'the same event is not told twice');
    assert.deepEqual(outbox.map(m => [m.to, m.subject]), [[`${now1}@example.com`, 'Mail Co: Invoice INV-7 is overdue']]);

    outbox.length = 0;
    assert.equal(await svc.runNotificationDigest(db, new Date(Date.now() + 1000)), 1);
    assert.deepEqual(outbox.map(m => m.to), [`${daily}@example.com`]);
    assert.match(outbox[0].text, /Mail Co\n- Invoice INV-7 is overdue: It was due on 1 Oct\./);
    outbox.length = 0;
    assert.equal(await svc.runNotificationDigest(db, new Date(Date.now() + 2000)), 0, 'nothing new since the last summary');
  });

  test('a recipient removed after the notice was stored is not emailed', async () => {
    const removedNotice = `${ws}_removed_recipient`;
    const original = (await db.collection('workspaces').doc(ws).get()).data() || {};
    try {
      await db.collection('workspaces').doc(ws).set({
        ...original,
        // Keep a stale role key: membership is revoked by the members array, just as in the
        // workspace authorization predicate. A role key alone must not resurrect the recipient.
        members: [now1, off],
        roles: { [now1]: 'owner', [daily]: 'accountant', [off]: 'bookkeeper' },
      });
      await db.collection('notifications').doc(removedNotice).set({
        id: removedNotice, workspaceId: ws, uid: daily, kind: 'invoice.overdue',
        title: 'Removed member notice', message: 'Must not be disclosed', read: false,
        createdAt: new Date(Date.now() + 2500).toISOString(),
      });
      outbox.length = 0;
      assert.equal(await svc.runNotificationDigest(db, new Date(Date.now() + 3000)), 0);
      assert.equal(outbox.some(message => message.to === `${daily}@example.com`), false);
      assert.equal(outbox.some(message => message.text?.includes('Must not be disclosed')), false);
    } finally {
      await db.collection('workspaces').doc(ws).set(original);
      await db.collection('notifications').doc(removedNotice).delete().catch(() => {});
    }
  });

  test('one workspace at its email limit is left out of a daily digest; the other workspace is still sent', async () => {
    const digestOnly = `${ws}_digest_partial`;
    const healthyWs = `${ws}_healthy`;
    const cappedWs = `${ws}_capped`;
    const now = new Date(Date.now() + 5000);
    const createdAt = new Date(now.getTime() - 1000).toISOString();
    const month = new Date().toISOString().slice(0, 7);
    try {
      await db.collection('users').doc(digestOnly).set({
        uid: digestOnly, email: `${digestOnly}@example.com`, notificationEmail: 'daily', lastDigestAt: '2020-01-01T00:00:00.000Z',
      });
      await db.collection('workspaces').doc(healthyWs).set({ id: healthyWs, uid: digestOnly, name: 'Healthy Co', currency: 'USD', plan: 'free', members: [digestOnly], roles: { [digestOnly]: 'owner' } });
      await db.collection('workspaces').doc(cappedWs).set({ id: cappedWs, uid: digestOnly, name: 'Capped Co', currency: 'USD', plan: 'free', members: [digestOnly], roles: { [digestOnly]: 'owner' } });
      await db.collection('notifications').doc(`${healthyWs}_n1`).set({
        id: `${healthyWs}_n1`, workspaceId: healthyWs, uid: digestOnly, kind: 'invoice.overdue', title: 'Healthy notice', message: 'Still delivered', read: false, createdAt,
      });
      await db.collection('notifications').doc(`${cappedWs}_n1`).set({
        id: `${cappedWs}_n1`, workspaceId: cappedWs, uid: digestOnly, kind: 'invoice.overdue', title: 'Capped notice', message: 'Left out today', read: false, createdAt,
      });
      for (let i = 0; i < 50; i++) {
        await db.collection('emailEvents').doc(`${cappedWs}_cap_${i}`).set({
          workspaceId: cappedWs, event: 'sent', timestamp: `${month}-01T00:00:00.000Z`,
        });
      }
      outbox.length = 0;
      await svc.runNotificationDigest(db, now);
      const toMe = outbox.filter(m => m.to === `${digestOnly}@example.com`);
      assert.equal(toMe.length, 1, 'the digest is still sent for the healthy workspace');
      assert.match(toMe[0].text, /Healthy Co/);
      assert.doesNotMatch(toMe[0].text, /Capped Co/);
      // The capped workspace retains the old global checkpoint; its cursor retries it later.
      assert.equal((await db.collection('users').doc(digestOnly).get()).data()?.lastDigestAt, '2020-01-01T00:00:00.000Z');
      const logged = await db.pool.query<{ n: number }>(
        'select count(*)::int as n from public."emailEvents" where data->>\'workspaceId\' = $1 and data->>\'event\' = $2 and data->>\'kind\' = $3',
        [healthyWs, 'sent', 'digest'],
      );
      assert.equal(Number(logged.rows[0]?.n || 0), 1, 'the healthy workspace digest email is logged');
      const capped = await db.pool.query<{ n: number }>(
        'select count(*)::int as n from public."emailEvents" where data->>\'workspaceId\' = $1 and data->>\'event\' = $2',
        [cappedWs, 'sent'],
      );
      assert.equal(Number(capped.rows[0]?.n || 0), 50, 'no digest email is counted for the capped workspace');
    } finally {
      await db.pool.query('delete from public."notifications" where workspace_id = any($1::text[])', [[healthyWs, cappedWs]]);
      await db.pool.query('delete from public."emailEvents" where workspace_id = $1', [cappedWs]);
      await db.pool.query('delete from public."workspaces" where id = any($1::text[])', [[healthyWs, cappedWs]]);
      await db.pool.query('delete from public.users where id = $1', [digestOnly]);
    }
  });

  test('digest pagination and the 50-row email boundary preserve unsent notices without resending', async () => {
    const pager = `${ws}_pager`;
    const blockedWorkspace = `${ws}_blocked_page`;
    const healthyWorkspace = `${ws}_healthy_page`;
    const runAt = new Date(Date.now() + 6000);
    const pagerMessages = () => outbox.filter(message => message.to === `${pager}@example.com`);
    try {
      await db.collection('users').doc(pager).set({
        uid: pager, email: `${pager}@example.com`, notificationEmail: 'daily', lastDigestAt: '2020-01-01T00:00:00.000Z',
      });
      await db.collection('workspaces').doc(blockedWorkspace).set({
        id: blockedWorkspace, uid: `${ws}_page_owner`, name: 'Revoked page books', currency: 'USD',
        // The stale role must not make a person outside the explicit members array a recipient.
        members: [`${ws}_page_owner`], roles: { [pager]: 'accountant' },
      });
      await db.collection('workspaces').doc(healthyWorkspace).set({
        id: healthyWorkspace, uid: `${ws}_page_owner`, name: 'Healthy page books', currency: 'USD',
        members: [pager], roles: { [pager]: 'accountant' },
      });
      const batch = db.batch();
      for (let i = 0; i < 201; i++) {
        const id = `${ws}_page_${i}`;
        batch.set(db.collection('notifications').doc(id), {
          id, workspaceId: blockedWorkspace, uid: pager, kind: 'invoice.overdue',
          title: `Revoked backlog ${i}`, message: 'Do not disclose this notice', read: false,
          createdAt: new Date(runAt.getTime() - 30_000 + i * 100).toISOString(),
        });
      }
      for (let i = 0; i < 55; i++) {
        const id = `${ws}_page_current_${i}`;
        batch.set(db.collection('notifications').doc(id), {
          id, workspaceId: healthyWorkspace, uid: pager, kind: 'invoice.overdue',
          title: `Current healthy notice ${i}`, message: 'Current healthy body', read: false,
          createdAt: new Date(runAt.getTime() - 9000 + i * 100).toISOString(),
        });
      }
      await batch.commit();
      outbox.length = 0;
      assert.ok(await svc.runNotificationDigest(db, runAt) >= 1);
      assert.equal(pagerMessages().length, 1);
      assert.match(pagerMessages()[0].text, /Current healthy notice 0\b/);
      assert.match(pagerMessages()[0].text, /Current healthy notice 49\b/);
      assert.doesNotMatch(pagerMessages()[0].text, /Current healthy notice 50\b/);
      assert.doesNotMatch(pagerMessages()[0].text, /Revoked backlog/);

      await db.collection('notifications').doc(`${ws}_page_later`).set({
        id: `${ws}_page_later`, workspaceId: healthyWorkspace, uid: pager, kind: 'invoice.overdue',
        title: 'Later healthy notice', message: 'Later healthy body', read: false,
        createdAt: new Date(runAt.getTime() + 1000).toISOString(),
      });
      outbox.length = 0;
      assert.ok(await svc.runNotificationDigest(db, new Date(runAt.getTime() + 2000)) >= 1);
      assert.equal(pagerMessages().length, 1);
      assert.match(pagerMessages()[0].text, /Current healthy notice 50\b/);
      assert.match(pagerMessages()[0].text, /Later healthy notice/);
      assert.doesNotMatch(pagerMessages()[0].text, /Current healthy notice 0\b/);
      assert.doesNotMatch(pagerMessages()[0].text, /Current healthy notice 49\b/);
      assert.doesNotMatch(pagerMessages()[0].text, /Revoked backlog/);
    } finally {
      await db.pool.query('delete from public."notifications" where workspace_id = any($1::text[])', [[blockedWorkspace, healthyWorkspace]]);
      await db.pool.query('delete from public."emailEvents" where workspace_id = any($1::text[])', [[blockedWorkspace, healthyWorkspace]]);
      await db.pool.query('delete from public."workspaces" where id = any($1::text[])', [[blockedWorkspace, healthyWorkspace]]);
      await db.pool.query('delete from public.users where id = $1', [pager]);
    }
  });

  test('malformed PostgreSQL notice metadata does not block valid digest mail', async () => {
    const malformedUser = `${ws}_malformed_metadata`;
    const malformedWs = `${ws}_malformed_metadata_ws`;
    const runAt = new Date(Date.now() + 8000);
    try {
      await db.collection('users').doc(malformedUser).set({
        uid: malformedUser, email: `${malformedUser}@example.com`, notificationEmail: 'daily', lastDigestAt: '2020-01-01T00:00:00.000Z',
      });
      await db.collection('workspaces').doc(malformedWs).set({
        id: malformedWs, uid: malformedUser, name: 'Malformed metadata books', currency: 'USD',
        members: [malformedUser], roles: { [malformedUser]: 'owner' }, plan: 'pro', bypassBilling: true,
      });
      const batch = db.batch();
      batch.set(db.collection('notifications').doc(`${malformedWs}_bad_read`), {
        id: `${malformedWs}_bad_read`, workspaceId: malformedWs, uid: malformedUser, kind: 'invoice.overdue',
        title: 'Malformed read', message: 'Do not send this row', read: 'not-a-boolean',
        createdAt: new Date(runAt.getTime() - 3000).toISOString(),
      });
      batch.set(db.collection('notifications').doc(`${malformedWs}_bad_date`), {
        id: `${malformedWs}_bad_date`, workspaceId: malformedWs, uid: malformedUser, kind: 'invoice.overdue',
        title: 'Invalid timestamp', message: 'Do not send this row', read: false, createdAt: 'not-a-date',
      });
      batch.set(db.collection('notifications').doc(`${malformedWs}_good`), {
        id: `${malformedWs}_good`, workspaceId: malformedWs, uid: malformedUser, kind: 'invoice.overdue',
        title: 'Valid notice', message: 'Still deliver this notice', read: false,
        createdAt: new Date(runAt.getTime() - 1000).toISOString(),
      });
      await batch.commit();
      outbox.length = 0;
      assert.ok(await svc.runNotificationDigest(db, runAt) >= 1);
      const messages = outbox.filter(message => message.to === `${malformedUser}@example.com`);
      assert.equal(messages.length, 1);
      assert.match(messages[0].text, /Valid notice/);
      assert.doesNotMatch(messages[0].text, /Malformed read|Invalid timestamp/,
        'an unknown read value is skipped, not guessed to be unread');
    } finally {
      await db.pool.query('delete from public."notifications" where workspace_id = $1', [malformedWs]);
      await db.pool.query('delete from public."emailEvents" where workspace_id = $1', [malformedWs]);
      await db.pool.query('delete from public."workspaces" where id = $1', [malformedWs]);
      await db.pool.query('delete from public.users where id = $1', [malformedUser]);
    }
  });

  test('PostgreSQL digest keyset pages use chronological instants across mixed timestamp formats', async () => {
    const chronoUser = `${ws}_chrono_user`;
    const chronoWs = `${ws}_chrono_ws`;
    const runAt = new Date(Date.now() + 10_000);
    const messages = () => outbox.filter(message => message.to === `${chronoUser}@example.com`);
    const chronoTitles = (message: { text?: string } | undefined) =>
      [...String(message?.text || '').matchAll(/^- (.+):/gm)].map(match => match[1]);
    const rows = Array.from({ length: 205 }, (_, i) => ({
      id: `Chrono-${String(i).padStart(3, '0')}`,
      // ISO rows are earlier in time but sort after the US-formatted rows as text. The odd
      // rows share an instant, which also exercises the id tie-breaker at page boundaries.
      createdAt: i % 2 === 0
        ? new Date(Date.parse('2025-12-31T23:00:00.000Z') + i * 1000).toISOString()
        : '01/01/2026 00:00:00 UTC',
      title: `Chrono ${i}`,
    }));
    try {
      await db.collection('users').doc(chronoUser).set({
        uid: chronoUser, email: `${chronoUser}@example.com`, notificationEmail: 'daily', lastDigestAt: '2020-01-01T00:00:00.000Z',
      });
      await db.collection('workspaces').doc(chronoWs).set({
        id: chronoWs, uid: chronoUser, name: 'Chronological books', currency: 'USD', plan: 'pro', bypassBilling: true,
        members: [chronoUser], roles: { [chronoUser]: 'owner' },
      });
      const batch = db.batch();
      for (const row of rows) {
        batch.set(db.collection('notifications').doc(row.id), {
          id: row.id, workspaceId: chronoWs, uid: chronoUser, kind: 'invoice.overdue', title: row.title,
          message: `${row.title} body`, read: false, createdAt: row.createdAt,
        });
      }
      await batch.commit();
      outbox.length = 0;
      const delivered: string[] = [];
      for (let batchNumber = 0; batchNumber < 6; batchNumber++) {
        const before = messages().length;
        await svc.runNotificationDigest(db, new Date(runAt.getTime() + batchNumber * 1000));
        const sent = messages().slice(before);
        if (sent.length === 0) break;
        delivered.push(...sent.flatMap(chronoTitles));
      }
      const expected = rows.slice().sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id))
        .map(row => row.title);
      assert.equal(delivered.length, 205);
      assert.equal(new Set(delivered).size, 205, 'no mixed-format row is lost or sent twice');
      assert.deepEqual(delivered, expected);
    } finally {
      await db.pool.query('delete from public."notifications" where workspace_id = $1', [chronoWs]);
      await db.pool.query('delete from public."emailEvents" where workspace_id = $1 or data->>\'uid\' = $2', [chronoWs, chronoUser]);
      await db.pool.query('delete from public."workspaces" where id = $1', [chronoWs]);
      await db.pool.query('delete from public.users where id = $1', [chronoUser]);
    }
  });

  test('a workspace read failure retries without resending the healthy workspace digest', async () => {
    const retryUser = `${ws}_retry_user`;
    const failingWorkspace = `${ws}_failing_read`;
    const healthyWorkspace = `${ws}_retry_healthy`;
    const runAt = new Date(Date.now() + 7000);
    const retryMessages = () => outbox.filter(message => message.to === `${retryUser}@example.com`);
    const mutableDb = db as unknown as { collection: Firestore['collection'] };
    const originalCollection = db.collection.bind(db);
    let failWorkspaceRead = true;
    try {
      await db.collection('users').doc(retryUser).set({
        uid: retryUser, email: `${retryUser}@example.com`, notificationEmail: 'daily', lastDigestAt: '2020-01-01T00:00:00.000Z',
      });
      for (const [workspaceId, name] of [[failingWorkspace, 'Failing read books'], [healthyWorkspace, 'Retry healthy books']] as const) {
        await db.collection('workspaces').doc(workspaceId).set({
          id: workspaceId, uid: `${ws}_retry_owner`, name, currency: 'USD', members: [retryUser], roles: { [retryUser]: 'accountant' },
        });
      }
      const batch = db.batch();
      for (const [workspaceId, title] of [[failingWorkspace, 'Retry failed workspace notice'], [healthyWorkspace, 'Retry current healthy notice']] as const) {
        const id = `${ws}_retry_${workspaceId === failingWorkspace ? 'failed' : 'current'}`;
        batch.set(db.collection('notifications').doc(id), {
          id, workspaceId, uid: retryUser, kind: 'invoice.overdue', title, message: `${title} body`, read: false,
          createdAt: new Date(runAt.getTime() - 1000).toISOString(),
        });
      }
      await batch.commit();

      mutableDb.collection = ((name: string) => {
        const collection = originalCollection(name);
        if (name !== 'workspaces') return collection;
        const doc = collection.doc.bind(collection);
        collection.doc = (id?: string) => {
          const ref = doc(id);
          if (id === failingWorkspace && failWorkspaceRead) {
            ref.get = async () => { throw new Error('injected workspace read failure'); };
          }
          return ref;
        };
        return collection;
      }) as typeof db.collection;

      outbox.length = 0;
      assert.ok(await svc.runNotificationDigest(db, runAt) >= 1);
      assert.equal(retryMessages().length, 1);
      assert.match(retryMessages()[0].text, /Retry current healthy notice/);
      assert.doesNotMatch(retryMessages()[0].text, /Retry failed workspace notice/);

      failWorkspaceRead = false;
      await db.collection('notifications').doc(`${ws}_retry_later`).set({
        id: `${ws}_retry_later`, workspaceId: healthyWorkspace, uid: retryUser, kind: 'invoice.overdue',
        title: 'Retry later healthy notice', message: 'Retry later healthy body', read: false,
        createdAt: new Date(runAt.getTime() + 1000).toISOString(),
      });
      outbox.length = 0;
      assert.ok(await svc.runNotificationDigest(db, new Date(runAt.getTime() + 2000)) >= 1);
      assert.equal(retryMessages().length, 1);
      assert.match(retryMessages()[0].text, /Retry failed workspace notice/);
      assert.match(retryMessages()[0].text, /Retry later healthy notice/);
      assert.doesNotMatch(retryMessages()[0].text, /Retry current healthy notice/);
    } finally {
      mutableDb.collection = originalCollection;
      await db.pool.query('delete from public."notifications" where workspace_id = any($1::text[])', [[failingWorkspace, healthyWorkspace]]);
      await db.pool.query('delete from public."emailEvents" where workspace_id = any($1::text[])', [[failingWorkspace, healthyWorkspace]]);
      await db.pool.query('delete from public."workspaces" where id = any($1::text[])', [[failingWorkspace, healthyWorkspace]]);
      await db.pool.query('delete from public.users where id = $1', [retryUser]);
    }
  });

  test('the choice is read and saved by the server; an unknown one is refused', async () => {
    assert.equal(((await (await fetch(`${base}/api/v1/account/notification-email`)).json()) as { mode: string }).mode, 'off');
    const put = (mode: string) => fetch(`${base}/api/v1/account/notification-email`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode }) });
    assert.equal((await put('weekly')).status, 400);
    assert.equal((await put('daily')).status, 200);
    assert.equal(await svc.getNotificationEmail(db, off), 'daily');
  });
});

describe('The choice in the bell', () => {
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('"By email too" shows the saved choice and saves a new one through the server', async () => {
    setComponentWorkspace('owner');
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      calls.push({ url: u, method: init?.method || 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      if (u.includes('/api/v1/account/notification-email')) return new Response(JSON.stringify({ status: 'success', mode: 'off' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      return new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    useNotificationStore.setState({ notifications: [], isDrawerOpen: true } as never);
    render(<NotificationDrawer />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose notifications' }));
    const select = await screen.findByLabelText('By email too') as HTMLSelectElement;
    assert.equal(select.value, 'off');
    fireEvent.change(select, { target: { value: 'daily' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    await waitFor(() => assert.ok(calls.some(c => c.method === 'PUT' && c.url.endsWith('/api/v1/account/notification-email'))));
    assert.deepEqual(calls.find(c => c.method === 'PUT' && c.url.endsWith('/notification-email'))!.body, { mode: 'daily' });
  });
});

test('an unavailable email preference is not shown as off or saved from a guess', async t => {
  setComponentWorkspace('owner');
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    if (String(input).includes('/api/v1/account/notification-email')) {
      reads++;
      return reads === 1 ? Response.json({ message: 'unavailable' }, { status: 503 }) : Response.json({ status: 'success', mode: 'daily' });
    }
    return Response.json(null);
  });
  useNotificationStore.setState({ notifications: [], isDrawerOpen: true } as never);
  render(<NotificationDrawer />);
  fireEvent.click(screen.getByRole('button', { name: 'Choose notifications' }));
  assert.match((await screen.findByRole('alert')).textContent || '', /Email notification choices could not be loaded/);
  assert.equal(screen.queryByLabelText('By email too'), null);
  assert.equal((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled, true);
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading choices' }));
  assert.equal((await screen.findByLabelText('By email too') as HTMLSelectElement).value, 'daily');
  cleanup();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

test('a partial preference save never claims the email change was saved', async t => {
  setComponentWorkspace('owner');
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/api/v1/account/notification-email')) {
      return init?.method === 'PUT' ? Response.json({ message: 'unavailable' }, { status: 503 }) : Response.json({ status: 'success', mode: 'off' });
    }
    return Response.json({ status: 'success', data: {} });
  });
  useNotificationStore.setState({ notifications: [], isDrawerOpen: true } as never);
  render(<NotificationDrawer />);
  fireEvent.click(screen.getByRole('button', { name: 'Choose notifications' }));
  const select = await screen.findByLabelText('By email too') as HTMLSelectElement;
  fireEvent.change(select, { target: { value: 'daily' } });
  await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled, false));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  assert.match((await screen.findByRole('alert')).textContent || '', /In-app choices were saved, but the email choice could not be confirmed/);
  assert.equal(select.value, 'daily');
  cleanup();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});
