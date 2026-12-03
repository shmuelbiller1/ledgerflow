import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { restoreEnv, saveEnv, setTestEnv, type Db } from './helpers/secHarness';
import { getDb } from '../server/db/firestore';

/**
 * DEF-089 (SEC-9 replay) pin: the email-events callback records each (messageId, event,
 * recipient) triple exactly once. Email providers retry delivery reports; before the fix every
 * retry appended a duplicate `emailEvents` row (emailRoutes.ts logged unconditionally). A
 * retried report now answers success without writing again, a DIFFERENT event for the same
 * message still logs, reports without a message id cannot be deduped and are still recorded,
 * and one provider report carrying SEVERAL recipients keeps one row per address (so
 * bounce/complaint suppression stays per-address).
 */

const TAG = `def089_${Date.now()}`;
const RECIPIENT = `def089-${TAG}@example.test`;

describe('DEF-089: email-events replays are recorded once (needs LF_TEST_DATABASE_URL)', { skip: process.env.LF_TEST_DATABASE_URL ? false : 'needs LF_TEST_DATABASE_URL' }, () => {
  let savedEnv: Record<string, string | undefined> = {};
  let server: Server | undefined;
  let db: Db;

  const post = (body: unknown, header: string) =>
    fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/v1/email-events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-email-webhook-secret': header },
      body: JSON.stringify(body),
    });

  const rowsFor = async (messageId: string | null, recipient?: string) => {
    const snap = messageId
      ? await db.collection('emailEvents').where('messageId', '==', messageId).get()
      : await db.collection('emailEvents').where('recipient', '==', recipient).get();
    return snap.docs.map(d => d.data() as { event: string; messageId: string | null; recipient: string });
  };

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('def089');
    process.env.EMAIL_WEBHOOK_SECRET = 'test-def089-webhook-secret-0000000000000000000001';
    db = getDb();
    const expressDefault = (await import('express')).default;
    const { emailWebhookRouter } = await import('../server/routes/emailRoutes');
    const app = expressDefault();
    app.use(expressDefault.json());
    app.use('/api/v1/email-events', emailWebhookRouter);
    server = app.listen(0);
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (db) {
      for (const recipient of [RECIPIENT, `multi-a-${TAG}@example.test`, `multi-b-${TAG}@example.test`]) {
        const snap = await db.collection('emailEvents').where('recipient', '==', recipient).get();
        for (const doc of snap.docs) await doc.ref.delete();
      }
    }
    restoreEnv(savedEnv);
  });

  it('a retried report writes no duplicate row; a different event still logs; no-id reports still log', async () => {
    const secret = process.env.EMAIL_WEBHOOK_SECRET!;

    // First delivery report: recorded once.
    const first = await post([{ event: 'delivered', email: RECIPIENT, sg_message_id: `${TAG}-sent.abc` }], secret);
    assert.equal(first.status, 200);
    const afterFirst = await rowsFor(`${TAG}-sent`);
    assert.deepEqual(afterFirst.map(r => r.event), ['delivered']);

    // Provider retries the SAME report: answered success, but no second row (DEF-089 fix).
    const retry = await post([{ event: 'delivered', email: RECIPIENT, sg_message_id: `${TAG}-sent.abc` }], secret);
    assert.equal(retry.status, 200);
    assert.deepEqual((await rowsFor(`${TAG}-sent`)).map(r => r.event), ['delivered'], 'a retried (messageId,event) pair must not append a duplicate row');

    // A DIFFERENT event for the same message is a new fact and is recorded.
    const complaint = await post([{ event: 'spamreport', email: RECIPIENT, sg_message_id: `${TAG}-sent.abc` }], secret);
    assert.equal(complaint.status, 200);
    const events = (await rowsFor(`${TAG}-sent`)).map(r => r.event).sort();
    assert.deepEqual(events, ['complaint', 'delivered']);

    // One provider report carrying SEVERAL recipients (Resend `data.to` array): every address
    // keeps its own row — the dedupe key includes the recipient (CodeRabbit #1154).
    const multi = await post(
      { type: 'email.bounced', data: { to: [`multi-a-${TAG}@example.test`, `multi-b-${TAG}@example.test`], email_id: `${TAG}-multi` } },
      secret);
    assert.equal(multi.status, 200);
    const rowA = await rowsFor(`${TAG}-multi`);
    assert.equal(rowA.length, 2, 'both recipients of one multi-address report are logged');
    assert.deepEqual(rowA.map(r => r.recipient).sort(), [`multi-a-${TAG}@example.test`, `multi-b-${TAG}@example.test`]);
    // Retrying that same multi-recipient report: no duplicates, so suppression stays correct.
    const multiRetry = await post(
      { type: 'email.bounced', data: { to: [`multi-a-${TAG}@example.test`, `multi-b-${TAG}@example.test`], email_id: `${TAG}-multi` } },
      secret);
    assert.equal(multiRetry.status, 200);
    assert.equal((await rowsFor(`${TAG}-multi`)).length, 2, 'a retried multi-recipient report must not append rows');

    // No message id: cannot be deduped — still recorded (twice), so the log never loses a report.
    const noId = await post([{ event: 'delivered', email: RECIPIENT }], secret);
    assert.equal(noId.status, 200);
    await post([{ event: 'delivered', email: RECIPIENT }], secret);
    const noIdRows = (await rowsFor(null, RECIPIENT)).filter(r => r.messageId === null);
    assert.equal(noIdRows.length, 2, 'reports without a message id are recorded every time (no dedupe key exists)');
  });
});
