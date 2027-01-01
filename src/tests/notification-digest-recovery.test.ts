import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import dns from 'node:dns/promises';
import https from 'node:https';
import { MemoryDb } from './helpers/commandTestUtils';
import type { Firestore } from '../server/db/firestore';
import { runNotificationDigest } from '../server/services/notificationEmailService';
import { MailRejected, setMailTransportForTests, type MailMessage } from '../server/services/mailer';

const DAY = 86_400_000;
const at = (day: number, offset = 0) => new Date(Date.parse('2026-01-01T00:00:00.000Z') + day * DAY + offset).toISOString();

function fixture() {
  const db = new MemoryDb();
  const uid = 'digest-person';
  const workspaceId = 'digest-books';
  db.seed(`users/${uid}`, { uid, email: 'digest@example.test', notificationEmail: 'daily', lastDigestAt: '2020-01-01T00:00:00.000Z' });
  db.seed(`workspaces/${workspaceId}`, {
    id: workspaceId, uid, name: 'Digest Books', currency: 'USD', members: [uid], roles: { [uid]: 'owner' }, plan: 'pro', bypassBilling: true,
  });
  return { db, uid, workspaceId };
}

function addNotices(db: MemoryDb, workspaceId: string, uid: string, count: number, prefix: string, start = 0, createdAt = at(1)) {
  for (let i = start; i < start + count; i++) {
    const id = `${prefix}-${String(i).padStart(3, '0')}`;
    db.seed(`notifications/${id}`, {
      workspaceId, uid, kind: 'invoice.overdue', title: `${prefix} ${i}`, message: `${prefix} body`, read: false,
      createdAt: new Date(Date.parse(createdAt) + i * 1000).toISOString(),
    });
  }
}

function captureMail(delayMs = 0) {
  const messages: MailMessage[] = [];
  setMailTransportForTests(async message => {
    if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
    messages.push(message);
    return { delivered: true as const, provider: 'test' as const, messageId: `mail-${messages.length}` };
  });
  return messages;
}

/** Keep Resend tests offline while exercising the real safeFetch/mailer request path. */
async function withMockedResend(run: (requests: Array<Record<string, unknown>>) => Promise<void>) {
  const originalLookup = dns.lookup;
  const originalRequest = https.request;
  const requests: Array<Record<string, unknown>> = [];
  (dns as unknown as { lookup: unknown }).lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  (https as unknown as { request: unknown }).request = (
    options: Record<string, unknown>,
    callback: (response: Readable & { statusCode: number; statusMessage: string; headers: Record<string, string>; complete: boolean }) => void,
  ) => {
    const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => EventEmitter };
    requests.push(options);
    req.end = () => {
      const response = Readable.from(['{}']) as Readable & {
        statusCode: number; statusMessage: string; headers: Record<string, string>; complete: boolean;
      };
      Object.assign(response, { statusCode: 200, statusMessage: 'OK', headers: { 'content-type': 'application/json' }, complete: true });
      callback(response);
    };
    req.destroy = () => req;
    return req;
  };
  try {
    await run(requests);
  } finally {
    (dns as unknown as { lookup: unknown }).lookup = originalLookup;
    (https as unknown as { request: unknown }).request = originalRequest;
  }
}

const titles = (message: MailMessage | undefined) => [...String(message?.text || '').matchAll(/^- (.+):/gm)].map(match => match[1]);
const live = (db: MemoryDb) => db as unknown as Firestore;

afterEach(() => setMailTransportForTests(null));

describe('notification digest recovery', () => {
  test('only the 50 rendered rows advance and only those workspaces receive receipts', async () => {
    const { db, uid, workspaceId } = fixture();
    const blocked = 'revoked-books';
    db.seed(`workspaces/${blocked}`, { id: blocked, uid: 'owner', name: 'Revoked', currency: 'USD', members: ['owner'], roles: { [uid]: 'owner' }, plan: 'pro', bypassBilling: true });
    addNotices(db, blocked, uid, 201, 'Revoked', 0, at(1));
    addNotices(db, workspaceId, uid, 55, 'Healthy', 0, at(2));
    const mail = captureMail();

    assert.equal(await runNotificationDigest(live(db), new Date(at(3))), 1);
    assert.equal(mail.length, 1);
    assert.deepEqual(titles(mail[0]), Array.from({ length: 50 }, (_, i) => `Healthy ${i}`));
    assert.equal((db.read(`users/${uid}`)?.notificationDigestCursors as Record<string, { id: string }>)[workspaceId].id, 'Healthy-049');
    assert.equal((db.read(`users/${uid}`)?.notificationDigestDeliveryId), undefined);

    addNotices(db, workspaceId, uid, 1, 'Healthy', 55, at(3));
    assert.equal(await runNotificationDigest(live(db), new Date(at(4))), 1);
    assert.equal(mail.length, 2);
    assert.deepEqual(titles(mail[1]), [...Array.from({ length: 5 }, (_, i) => `Healthy ${i + 50}`), 'Healthy 55']);
    const receipts = db.entries('emailEvents').filter(entry => entry.data.event === 'sent');
    assert.equal(receipts.length, 2, 'one allowance receipt per actual digest, never for the revoked backlog');
    assert.ok(receipts.every(entry => entry.data.workspaceId === workspaceId));
  });

  test('a deferred workspace survives a newer global timestamp without duplicating the healthy digest', async () => {
    const { db, uid, workspaceId } = fixture();
    const deferred = 'deferred-books';
    for (const id of [workspaceId, deferred]) {
      db.seed(`workspaces/${id}`, { id, uid, name: id, currency: 'USD', members: [uid], roles: { [uid] : 'owner' }, plan: 'pro', bypassBilling: true });
    }
    addNotices(db, workspaceId, uid, 1, 'Healthy', 0, at(1));
    addNotices(db, deferred, uid, 1, 'Deferred', 0, at(1));
    const originalCollection = db.collection.bind(db);
    let failDeferred = true;
    db.collection = ((name: string) => {
      const collection = originalCollection(name);
      if (name !== 'workspaces') return collection;
      const doc = collection.doc.bind(collection);
      collection.doc = (id?: string) => {
        const ref = doc(id);
        if (id === deferred && failDeferred) ref.get = async () => { throw new Error('injected read failure'); };
        return ref;
      };
      return collection;
    }) as typeof db.collection;
    const mail = captureMail();
    try {
      assert.equal(await runNotificationDigest(live(db), new Date(at(2))), 1);
      assert.deepEqual(titles(mail[0]), ['Healthy 0']);
      // The failed workspace keeps the old global checkpoint; its per-workspace recovery
      // cursor is what makes the deferred notice eligible on the next run.
      assert.equal((db.read(`users/${uid}`)?.lastDigestAt), '2020-01-01T00:00:00.000Z');
      failDeferred = false;
      db.collection = originalCollection;
      addNotices(db, workspaceId, uid, 1, 'Healthy', 1, at(3));
      assert.equal(await runNotificationDigest(live(db), new Date(at(4))), 1);
      assert.deepEqual(titles(mail[1]), ['Deferred 0', 'Healthy 1']);
      assert.equal(mail.length, 2);
    } finally {
      db.collection = originalCollection;
    }
  });

  test('a sent delivery with a failed checkpoint finalizes receipts without sending again', async () => {
    const { db, uid, workspaceId } = fixture();
    addNotices(db, workspaceId, uid, 1, 'Once', 0, at(1));
    const mail = captureMail();
    const original = db.runTransaction.bind(db);
    let transactions = 0;
    db.runTransaction = (async (fn: Parameters<typeof original>[0]) => {
      transactions++;
      // claim, intent, sending, sent, then the post-send checkpoint
      if (transactions === 5) throw new Error('injected checkpoint failure');
      return original(fn);
    }) as typeof db.runTransaction;
    try {
      assert.equal(await runNotificationDigest(live(db), new Date(at(2))), 1);
      assert.equal(mail.length, 1);
      assert.ok(db.read(`users/${uid}`)?.notificationDigestDeliveryId);
      assert.equal(db.read(`users/${uid}`)?.lastDigestAt, '2020-01-01T00:00:00.000Z');
    } finally {
      db.runTransaction = original;
    }

    assert.equal(await runNotificationDigest(live(db), new Date(at(3))), 0);
    assert.equal(mail.length, 1, 'the sent payload is finalized, not sent a second time');
    assert.equal(db.read(`users/${uid}`)?.notificationDigestDeliveryId, undefined);
    // Finalizing restores the exact payload checkpoint. With no newer eligible row, the
    // no-eligible branch must not invent a newer timestamp.
    assert.equal(db.read(`users/${uid}`)?.lastDigestAt, at(2));
    assert.equal(db.entries('emailEvents').filter(entry => entry.data.event === 'sent').length, 1);
    assert.equal(await runNotificationDigest(live(db), new Date(at(4))), 0);
    assert.equal(mail.length, 1);
  });

  test('a known-unsent retry rechecks access and never reuses stale private content', async () => {
    const { db, uid, workspaceId } = fixture();
    addNotices(db, workspaceId, uid, 1, 'Private', 0, at(1));
    const attempts: MailMessage[] = [];
    let refuse = true;
    setMailTransportForTests(async message => {
      attempts.push(message);
      if (refuse) throw new MailRejected('test', 422, 'temporary refusal', true);
      return { delivered: true as const, provider: 'test' as const, messageId: `mail-${attempts.length}` };
    });

    assert.equal(await runNotificationDigest(live(db), new Date(at(2))), 0);
    assert.equal(attempts.length, 1);
    const pendingId = db.read(`users/${uid}`)?.notificationDigestDeliveryId;
    assert.equal(typeof pendingId, 'string');
    assert.equal(db.read(`emailEvents/${pendingId}`)?.deliveryStatus, 'failed');

    db.seed(`workspaces/${workspaceId}`, {
      ...db.read(`workspaces/${workspaceId}`)!,
      uid: 'another-owner', members: ['another-owner'], roles: { 'another-owner': 'owner' },
    });
    refuse = false;
    assert.equal(await runNotificationDigest(live(db), new Date(at(3))), 0);
    assert.equal(attempts.length, 1, 'the removed recipient must not receive the saved payload');
    assert.equal(db.read(`users/${uid}`)?.notificationDigestDeliveryId, undefined);

    db.seed(`workspaces/${workspaceId}`, {
      ...db.read(`workspaces/${workspaceId}`)!,
      uid, members: [uid], roles: { [uid]: 'owner' },
    });
    db.seed(`notifications/Private-000`, {
      workspaceId, uid, kind: 'invoice.overdue', title: 'Private changed', message: 'fresh body', read: false, createdAt: at(1),
    });
    addNotices(db, workspaceId, uid, 1, 'Private', 1, at(2));
    assert.equal(await runNotificationDigest(live(db), new Date(at(4))), 1);
    assert.equal(attempts.length, 2);
    assert.deepEqual(titles(attempts[1]), ['Private changed', 'Private 1']);
    assert.match(String(attempts[1].text), /Private changed: fresh body/);
    assert.doesNotMatch(String(attempts[1].text), /Private 0/, 'the old rendered title was not replayed');
  });

  test('a role demotion cancels a known-unsent retry', async () => {
    const { db, uid, workspaceId } = fixture();
    addNotices(db, workspaceId, uid, 1, 'Demoted', 0, at(1));
    const attempts: MailMessage[] = [];
    let refuse = true;
    setMailTransportForTests(async message => {
      attempts.push(message);
      if (refuse) throw new MailRejected('test', 422, 'temporary refusal', true);
      return { delivered: true as const, provider: 'test' as const, messageId: `mail-${attempts.length}` };
    });
    assert.equal(await runNotificationDigest(live(db), new Date(at(2))), 0);
    db.seed(`workspaces/${workspaceId}`, {
      ...db.read(`workspaces/${workspaceId}`)!,
      uid: 'another-owner', members: [uid, 'another-owner'],
      roles: { 'another-owner': 'owner', [uid]: 'viewer' },
    });
    refuse = false;
    assert.equal(await runNotificationDigest(live(db), new Date(at(3))), 0);
    assert.equal(attempts.length, 1);
    assert.equal(db.read(`users/${uid}`)?.notificationDigestDeliveryId, undefined);
  });

  test('a pending prepared retry rechecks membership in every saved workspace', async () => {
    const { db, uid, workspaceId } = fixture();
    const second = 'second-books';
    db.seed(`workspaces/${second}`, {
      id: second, uid, name: 'Second Books', currency: 'USD', members: [uid, 'co-owner'],
      roles: { [uid]: 'owner', 'co-owner': 'owner' }, plan: 'pro', bypassBilling: true,
    });
    addNotices(db, workspaceId, uid, 1, 'First', 0, at(1));
    addNotices(db, second, uid, 1, 'Second', 0, at(1));
    const attempts: MailMessage[] = [];
    let refuse = true;
    setMailTransportForTests(async message => {
      attempts.push(message);
      if (refuse) throw new MailRejected('test', 422, 'temporary refusal', true);
      return { delivered: true as const, provider: 'test' as const, messageId: `mail-${attempts.length}` };
    });
    assert.equal(await runNotificationDigest(live(db), new Date(at(2))), 0);
    assert.equal(attempts.length, 1);
    const pendingId = db.read(`users/${uid}`)?.notificationDigestDeliveryId;
    assert.equal(typeof pendingId, 'string');
    // A crash before the provider call leaves a prepared intent with both workspaces rendered.
    db.seed(`emailEvents/${pendingId}`, { ...db.read(`emailEvents/${pendingId}`)!, deliveryStatus: 'prepared' });

    db.seed(`workspaces/${second}`, {
      ...db.read(`workspaces/${second}`)!,
      uid: 'co-owner', members: ['co-owner'], roles: { 'co-owner': 'owner' },
    });
    refuse = false;
    assert.equal(await runNotificationDigest(live(db), new Date(at(3))), 0);
    assert.equal(attempts.length, 1, 'the removed workspace cancels the saved payload');
    assert.equal(db.read(`users/${uid}`)?.notificationDigestDeliveryId, undefined);

    assert.equal(await runNotificationDigest(live(db), new Date(at(4))), 1);
    assert.equal(attempts.length, 2);
    assert.deepEqual(titles(attempts[1]), ['First 0']);
    assert.doesNotMatch(String(attempts[1].text), /Second 0/, 'fresh scan omits the workspace the person left');
  });

  test('a known-unsent retry keeps the original payload while eligibility is unchanged', async () => {
    const { db, uid, workspaceId } = fixture();
    addNotices(db, workspaceId, uid, 1, 'Retry', 0, at(1));
    const attempts: MailMessage[] = [];
    let refuse = true;
    setMailTransportForTests(async message => {
      attempts.push(message);
      if (refuse) throw new MailRejected('test', 422, 'temporary refusal', true);
      return { delivered: true as const, provider: 'test' as const, messageId: `mail-${attempts.length}` };
    });

    assert.equal(await runNotificationDigest(live(db), new Date(at(2))), 0);
    refuse = false;
    assert.equal(await runNotificationDigest(live(db), new Date(at(3))), 1);
    assert.equal(attempts.length, 2);
    assert.equal(attempts[1].idempotencyKey, attempts[0].idempotencyKey);
    assert.equal(attempts[1].text, attempts[0].text);
    assert.equal(db.read(`users/${uid}`)?.notificationDigestDeliveryId, undefined);
  });

  test('separate handles cannot send the same person’s digest concurrently', async () => {
    const { db, uid, workspaceId } = fixture();
    addNotices(db, workspaceId, uid, 1, 'Concurrent', 0, at(1));
    const mail = captureMail(20);
    const tail: { current: Promise<unknown> } = { current: Promise.resolve() };
    const handle = () => {
      const other = Object.create(db) as MemoryDb;
      const original = db.runTransaction.bind(db);
      other.runTransaction = ((fn: Parameters<typeof original>[0]) => {
        const next = tail.current.then(() => original(fn));
        tail.current = next.catch(() => undefined);
        return next;
      }) as typeof db.runTransaction;
      return other;
    };
    const [first, second] = await Promise.all([
      runNotificationDigest(live(handle()), new Date(at(2))),
      runNotificationDigest(live(handle()), new Date(at(2))),
    ]);
    assert.deepEqual([first, second].sort(), [0, 1]);
    assert.equal(mail.length, 1);
    assert.equal(db.entries('emailEvents').filter(entry => entry.data.event === 'sent').length, 1);
  });

  test('invalid saved timestamps and a malformed notice do not block valid mail', async () => {
    const { db, uid, workspaceId } = fixture();
    db.seed(`users/${uid}`, {
      ...db.read(`users/${uid}`)!,
      lastDigestAt: 'not-a-date',
      notificationDigestCursors: { [workspaceId]: { createdAt: 'not-a-date', id: 'broken' } },
    });
    db.seed(`notifications/broken`, {
      workspaceId, uid, kind: 'invoice.overdue', title: 'Broken metadata', message: 'must not render', read: false, createdAt: 'not-a-date',
    });
    db.seed(`notifications/malformed-read`, {
      workspaceId, uid, kind: 'invoice.overdue', title: 'Malformed read', message: 'must not render', read: 'not-a-boolean', createdAt: at(2),
    });
    addNotices(db, workspaceId, uid, 1, 'Valid', 0, at(2));
    const mail = captureMail();
    assert.equal(await runNotificationDigest(live(db), new Date(at(3))), 1);
    assert.deepEqual(titles(mail[0]), ['Valid 0']);
    assert.doesNotMatch(String(mail[0].text), /Broken metadata|Malformed read/);
    assert.equal(db.read(`users/${uid}`)?.lastDigestAt, at(3));
    assert.equal(await runNotificationDigest(live(db), new Date(at(4))), 0);
    assert.equal(mail.length, 1);
  });

  test('an active lease suppresses a competing run and an expired lease recovers', async () => {
    const { db, uid, workspaceId } = fixture();
    addNotices(db, workspaceId, uid, 1, 'Lease', 0, at(1));
    const mail = captureMail();
    db.seed(`users/${uid}`, {
      ...db.read(`users/${uid}`)!,
      notificationDigestLock: { token: 'another-worker', expiresAt: new Date(Date.now() + 60_000).toISOString() },
    });
    assert.equal(await runNotificationDigest(live(db), new Date(at(2))), 0);
    assert.equal(mail.length, 0);
    db.seed(`users/${uid}`, {
      ...db.read(`users/${uid}`)!,
      notificationDigestLock: { token: 'crashed-worker', expiresAt: new Date(Date.now() - 1).toISOString() },
    });
    assert.equal(await runNotificationDigest(live(db), new Date(at(3))), 1);
    assert.equal(mail.length, 1);
    assert.equal(db.read(`users/${uid}`)?.notificationDigestLock, undefined);
  });

  test('same-timestamp rows and more than 200 eligible notices drain once in order', async () => {
    const { db, uid, workspaceId } = fixture();
    for (let i = 0; i < 205; i++) {
      const id = `Same-${String(i).padStart(3, '0')}`;
      db.seed(`notifications/${id}`, {
        workspaceId, uid, kind: 'invoice.overdue', title: `Same ${i}`, message: 'same timestamp body', read: false,
        createdAt: at(1),
      });
    }
    const mail = captureMail();
    const delivered: string[] = [];
    for (let batch = 0; batch < 5; batch++) {
      assert.equal(await runNotificationDigest(live(db), new Date(at(2 + batch))), 1);
      assert.equal(mail.length, batch + 1);
      const batchTitles = titles(mail[batch]);
      assert.ok(batchTitles.length <= 50);
      delivered.push(...batchTitles);
    }
    assert.equal(delivered.length, 205);
    assert.equal(new Set(delivered).size, 205, 'no notice is sent twice across batch boundaries');
    assert.deepEqual(delivered, Array.from({ length: 205 }, (_, i) => `Same ${i}`));
    assert.equal(await runNotificationDigest(live(db), new Date(at(7))), 0);
    assert.equal(mail.length, 5);
  });

  test('a mixed kind backlog retries an older row without resending the row already emailed', async () => {
    const { db, uid, workspaceId } = fixture();
    db.seed(`workspaces/${workspaceId}`, {
      ...db.read(`workspaces/${workspaceId}`)!,
      uid: 'another-owner', members: [uid], roles: { [uid]: 'viewer' },
    });
    db.seed('notifications/older-ineligible', {
      workspaceId, uid, kind: 'invoice.overdue', title: 'Older ineligible', message: 'retry me', read: false, createdAt: at(1),
    });
    db.seed('notifications/newer-eligible', {
      workspaceId, uid, kind: 'member.role_changed', title: 'Newer eligible', message: 'send once', read: false, createdAt: at(2),
    });
    const mail = captureMail();
    assert.equal(await runNotificationDigest(live(db), new Date(at(3))), 1);
    assert.match(String(mail[0].text), /Newer eligible/);
    assert.doesNotMatch(String(mail[0].text), /Older ineligible/);

    db.seed(`workspaces/${workspaceId}`, {
      ...db.read(`workspaces/${workspaceId}`)!,
      roles: { [uid]: 'owner' },
    });
    assert.equal(await runNotificationDigest(live(db), new Date(at(4))), 1);
    assert.equal(mail.length, 2);
    assert.match(String(mail[1].text), /Older ineligible/);
    assert.doesNotMatch(String(mail[1].text), /Newer eligible/, 'the already-sent row was not replayed');
    assert.deepEqual((db.read(`users/${uid}`)?.notificationDigestCursors as Record<string, { createdAt: string; id: string }>)[workspaceId], {
      createdAt: at(2), id: 'newer-eligible',
    }, 'an older retry does not move the delivery high-water mark backward');
  });

  test('a legacy timestamp advances after a complete batch even when older unread rows exist', async () => {
    const { db, uid, workspaceId } = fixture();
    db.seed(`users/${uid}`, {
      ...db.read(`users/${uid}`)!,
      lastDigestAt: at(2),
    });
    db.seed('notifications/legacy-old', {
      workspaceId, uid, kind: 'invoice.overdue', title: 'Already covered', message: 'old', read: false, createdAt: at(1),
    });
    db.seed('notifications/legacy-new', {
      workspaceId, uid, kind: 'invoice.overdue', title: 'New after legacy checkpoint', message: 'new', read: false, createdAt: at(3),
    });
    const mail = captureMail();
    assert.equal(await runNotificationDigest(live(db), new Date(at(4))), 1);
    assert.deepEqual(titles(mail[0]), ['New after legacy checkpoint']);
    assert.equal(db.read(`users/${uid}`)?.lastDigestAt, at(4));
    assert.equal(await runNotificationDigest(live(db), new Date(at(5))), 0);
    assert.equal(mail.length, 1);
  });

  test('an entirely ineligible backlog does not advance the checkpoint or hide it after membership returns', async () => {
    const { db, uid, workspaceId } = fixture();
    db.seed(`workspaces/${workspaceId}`, {
      ...db.read(`workspaces/${workspaceId}`)!,
      uid: 'someone-else', members: ['someone-else'], roles: { 'someone-else': 'owner', [uid]: 'owner' },
    });
    addNotices(db, workspaceId, uid, 201, 'Blocked', 0, at(1));
    const mail = captureMail();
    assert.equal(await runNotificationDigest(live(db), new Date(at(2))), 0);
    assert.equal(mail.length, 0);
    assert.equal(db.read(`users/${uid}`)?.lastDigestAt, '2020-01-01T00:00:00.000Z');

    db.seed(`workspaces/${workspaceId}`, {
      ...db.read(`workspaces/${workspaceId}`)!,
      members: [uid], roles: { [uid]: 'owner' },
    });
    assert.equal(await runNotificationDigest(live(db), new Date(at(3))), 1);
    assert.equal(mail.length, 1);
    assert.equal(titles(mail[0]).length, 50);
    assert.match(mail[0].subject, /50 notices/);
    assert.doesNotMatch(mail[0].subject, /201 notices/);
  });

  test('a stored retry survives a newer workspace batch without resending the delivered row', async () => {
    const { db, uid, workspaceId } = fixture();
    const deferred = 'deferred-books';
    for (const id of [workspaceId, deferred]) {
      db.seed(`workspaces/${id}`, { id, uid, name: id, currency: 'USD', members: [uid], roles: { [uid]: 'owner' }, plan: 'pro', bypassBilling: true });
    }
    addNotices(db, deferred, uid, 1, 'Deferred', 0, at(1));
    addNotices(db, workspaceId, uid, 1, 'Healthy', 0, at(4));
    db.seed(`users/${uid}`, {
      ...db.read(`users/${uid}`)!,
      lastDigestAt: at(3),
      notificationDigestScanCursors: { [deferred]: { createdAt: at(2), id: 'scan-boundary' } },
      notificationDigestRetry: [{ workspaceId: deferred, createdAt: at(1), id: 'Deferred-000' }],
    });
    const originalCollection = db.collection.bind(db);
    let failDeferred = true;
    db.collection = ((name: string) => {
      const collection = originalCollection(name);
      if (name !== 'workspaces') return collection;
      const doc = collection.doc.bind(collection);
      collection.doc = (id?: string) => {
        const ref = doc(id);
        if (id === deferred && failDeferred) ref.get = async () => { throw new Error('injected read failure'); };
        return ref;
      };
      return collection;
    }) as typeof db.collection;
    const mail = captureMail();
    try {
      assert.equal(await runNotificationDigest(live(db), new Date(at(5))), 1);
      assert.deepEqual(titles(mail[0]), ['Healthy 0']);
      const retry = (db.read(`users/${uid}`)?.notificationDigestRetry as Array<Record<string, unknown>>) || [];
      assert.deepEqual(retry, [{ workspaceId: deferred, createdAt: at(1), id: 'Deferred-000' }]);

      failDeferred = false;
      db.collection = originalCollection;
      addNotices(db, workspaceId, uid, 1, 'Healthy', 1, at(6));
      assert.equal(await runNotificationDigest(live(db), new Date(at(7))), 1);
      assert.deepEqual(titles(mail[1]), ['Deferred 0', 'Healthy 1']);
      assert.equal(mail.length, 2);
      assert.doesNotMatch(String(mail[1].text), /Healthy 0/, 'the first healthy delivery was not repeated');
      assert.equal(await runNotificationDigest(live(db), new Date(at(8))), 0);
      assert.equal(mail.length, 2);
    } finally {
      db.collection = originalCollection;
    }
  });

  test('valid timestamp formats are ordered by their instant, including across email batches', async () => {
    const { db, uid, workspaceId } = fixture();
    const rows = Array.from({ length: 55 }, (_, i) => ({
      id: `Format-${String(i).padStart(3, '0')}`,
      // The lexical order of these valid values is deliberately different from their instant
      // order: the US-formatted rows sort before the ISO rows in SQL text order.
      createdAt: i % 2 === 0
        ? new Date(Date.parse('2025-12-31T23:00:00.000Z') + i * 1000).toISOString()
        : `01/01/2026 00:${String(30 + Math.floor(i / 2)).padStart(2, '0')}:00 UTC`,
      title: `Format ${i}`,
    }));
    for (const row of rows) {
      db.seed(`notifications/${row.id}`, {
        workspaceId, uid, kind: 'invoice.overdue', title: row.title, message: `${row.title} body`, read: false,
        createdAt: row.createdAt,
      });
    }
    const mail = captureMail();
    const delivered: string[] = [];
    for (let batch = 0; batch < 2; batch++) {
      assert.equal(await runNotificationDigest(live(db), new Date(at(2 + batch))), 1, `batch ${batch}, messages ${mail.length}`);
      delivered.push(...titles(mail[batch]));
    }
    assert.equal(delivered.length, 55);
    assert.equal(new Set(delivered).size, 55, 'mixed-format cursors must not resend or lose rows');
    const expected = rows.slice().sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id))
      .map(row => row.title);
    assert.deepEqual(delivered, expected);
  });

  test('saved per-type preferences filter each digest batch', async () => {
    const { db, uid, workspaceId } = fixture();
    db.seed(`users/${uid}`, {
      ...db.read(`users/${uid}`)!,
      notificationPrefs: { 'invoice.overdue': false },
    });
    addNotices(db, workspaceId, uid, 1, 'Overdue', 0, at(1));
    db.seed('notifications/role-change', {
      workspaceId, uid, kind: 'member.role_changed', title: 'Role 0', message: 'role body', read: false, createdAt: at(2),
    });
    const mail = captureMail();

    assert.equal(await runNotificationDigest(live(db), new Date(at(3))), 1);
    assert.deepEqual(titles(mail[0]), ['Role 0']);
    assert.doesNotMatch(String(mail[0].text), /Overdue 0/);

    db.seed(`users/${uid}`, {
      ...db.read(`users/${uid}`)!,
      notificationPrefs: { 'invoice.overdue': true, 'member.role_changed': false },
    });
    assert.equal(await runNotificationDigest(live(db), new Date(at(4))), 1);
    assert.equal(mail.length, 2);
    assert.deepEqual(titles(mail[1]), ['Overdue 0']);
    assert.doesNotMatch(String(mail[1].text), /Role 0/);
  });

  test('a 48-hour-old ambiguous Resend digest makes no provider call and stays pending reconciliation', async () => {
    const { db, uid, workspaceId } = fixture();
    addNotices(db, workspaceId, uid, 1, 'Old ambiguous', 0, at(1));
    const attempts: MailMessage[] = [];
    setMailTransportForTests(async message => {
      attempts.push(message);
      throw new Error('connection lost after the provider call');
    });

    assert.equal(await runNotificationDigest(live(db), new Date(at(2))), 0);
    assert.equal(attempts.length, 1);
    const pendingId = db.read(`users/${uid}`)?.notificationDigestDeliveryId;
    assert.equal(typeof pendingId, 'string');
    assert.equal(db.read(`emailEvents/${pendingId}`)?.deliveryStatus, 'ambiguous');
    db.seed(`emailEvents/${pendingId}`, {
      ...db.read(`emailEvents/${pendingId}`)!,
      provider: 'resend',
    });

    const previousKey = process.env.RESEND_API_KEY;
    try {
      await withMockedResend(async requests => {
        process.env.RESEND_API_KEY = 'test-only-resend-key';
        setMailTransportForTests(null);
        assert.equal(await runNotificationDigest(live(db), new Date(at(4))), 0);
        assert.equal(attempts.length, 1, 'no provider call after the retention window');
        assert.equal(requests.length, 0);
        assert.equal(db.read(`users/${uid}`)?.notificationDigestDeliveryId, pendingId);
        assert.equal(db.read(`emailEvents/${pendingId}`)?.deliveryStatus, 'ambiguous');
        assert.equal(db.read(`emailEvents/${pendingId}`)?.firstAttemptAt, at(2), 'the first attempt time is saved');
      });
    } finally {
      if (previousKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = previousKey;
      setMailTransportForTests(null);
    }
  });

  test('a known-unsent retry is cancelled when its notice kind is opted out', async () => {
    const { db, uid, workspaceId } = fixture();
    addNotices(db, workspaceId, uid, 1, 'Retry preference', 0, at(1));
    const attempts: MailMessage[] = [];
    let refuse = true;
    setMailTransportForTests(async message => {
      attempts.push(message);
      if (refuse) throw new MailRejected('test', 422, 'temporary refusal', true);
      return { delivered: true as const, provider: 'test' as const, messageId: `mail-${attempts.length}` };
    });

    assert.equal(await runNotificationDigest(live(db), new Date(at(2))), 0);
    assert.equal(attempts.length, 1);
    const pendingId = db.read(`users/${uid}`)?.notificationDigestDeliveryId;
    assert.equal(typeof pendingId, 'string');

    db.seed(`users/${uid}`, {
      ...db.read(`users/${uid}`)!,
      notificationPrefs: { 'invoice.overdue': false },
    });
    refuse = false;
    assert.equal(await runNotificationDigest(live(db), new Date(at(3))), 0);
    assert.equal(attempts.length, 1, 'an opted-out notice is not replayed');
    assert.equal(db.read(`users/${uid}`)?.notificationDigestDeliveryId, undefined);
    assert.equal(db.read(`emailEvents/${pendingId}`), undefined);

    db.seed(`users/${uid}`, {
      ...db.read(`users/${uid}`)!,
      notificationPrefs: { 'invoice.overdue': true },
    });
    assert.equal(await runNotificationDigest(live(db), new Date(at(4))), 1);
    assert.equal(attempts.length, 2, 'a later ordinary scan can create a fresh intent');
    assert.deepEqual(titles(attempts[1]), ['Retry preference 0']);
  });

  test('an ambiguous Resend retry stays pending after opt-out and reuses its key when eligible', async () => {
    const { db, uid, workspaceId } = fixture();
    addNotices(db, workspaceId, uid, 1, 'Ambiguous', 0, at(1));
    const attempts: MailMessage[] = [];
    setMailTransportForTests(async message => {
      attempts.push(message);
      throw new Error('connection lost after the provider call');
    });

    assert.equal(await runNotificationDigest(live(db), new Date(at(2))), 0);
    assert.equal(attempts.length, 1);
    const pendingId = db.read(`users/${uid}`)?.notificationDigestDeliveryId;
    assert.equal(typeof pendingId, 'string');
    assert.equal(db.read(`emailEvents/${pendingId}`)?.deliveryStatus, 'ambiguous');
    db.seed(`emailEvents/${pendingId}`, {
      ...db.read(`emailEvents/${pendingId}`)!,
      provider: 'resend',
    });
    db.seed(`users/${uid}`, {
      ...db.read(`users/${uid}`)!,
      notificationPrefs: { 'invoice.overdue': false },
    });

    const previousKey = process.env.RESEND_API_KEY;
    try {
      await withMockedResend(async requests => {
        process.env.RESEND_API_KEY = 'test-only-resend-key';
        setMailTransportForTests(null);
        assert.equal(await runNotificationDigest(live(db), new Date(at(2, 3_600_000))), 0);
        assert.equal(requests.length, 0, 'an uncertain attempt is not blindly resent after opt-out');
        assert.equal(db.read(`users/${uid}`)?.notificationDigestDeliveryId, pendingId);
        assert.equal(db.read(`emailEvents/${pendingId}`)?.deliveryStatus, 'ambiguous');

        db.seed(`users/${uid}`, {
          ...db.read(`users/${uid}`)!,
          notificationPrefs: { 'invoice.overdue': true },
        });
        assert.equal(await runNotificationDigest(live(db), new Date(at(2, 2 * 3_600_000))), 1);
        assert.equal(requests.length, 1);
        const headers = requests[0].headers as Record<string, string>;
        assert.equal(headers['idempotency-key'] || headers['Idempotency-Key'], attempts[0].idempotencyKey);
        assert.equal(db.read(`users/${uid}`)?.notificationDigestDeliveryId, undefined);
        assert.equal(db.read(`emailEvents/${pendingId}`), undefined);
      });
    } finally {
      if (previousKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = previousKey;
      setMailTransportForTests(null);
    }
  });
});
