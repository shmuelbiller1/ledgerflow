/**
 * K-35 email inbox on a real PostgreSQL database and the real HTTP app (skipped without
 * LF_TEST_DATABASE_URL): a fake signed Resend "email received" notice arrives, the PDF is filed through
 * `document.save` and waits in Documents, an owner/bookkeeper reads the conversation, a viewer and a
 * stranger get nothing, a replay is taken once, and a person's reply goes out once with thread headers
 * and lands in the linked invoice's email log. No real mail, no real provider: the Resend client and the
 * mail transport are test doubles, exactly as the service suite does (email-inbox-service.test.ts).
 */
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Firestore } from '../server/db/pgFirestore';
import { callApi, signTestJwt, startOwnerApp } from './helpers/liveApiServer';
import { setResendInboundClientForTests } from '../areas/email/server/emailInboxProvider';
import { dispatchResendInboundRequest } from '../areas/email/server/emailInboxRoutes';
import { setMailTransportForTests, type MailMessage } from '../server/services/mailer';
import { signSvixPayload } from '../areas/email/domain/resendInboundSignature';

const SECRET = `whsec_${Buffer.from('postgres-inbox-signing-key-0123456789').toString('base64')}`;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<<>>\n%%EOF\n');

describe('email inbox (real database)', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const workspaceId = `email_inbox_${crypto.randomBytes(5).toString('hex')}`;
  const foreignWorkspaceId = `email_foreign_${crypto.randomBytes(5).toString('hex')}`;
  const viewerUid = crypto.randomUUID();
  const bookkeeperUid = crypto.randomUUID();
  const strangerUid = crypto.randomUUID();
  let context: Awaited<ReturnType<typeof startOwnerApp>>;
  let db: Firestore;
  let viewerToken = '';
  let bookkeeperToken = '';
  let strangerToken = '';
  let address = '';
  let conversationId = '';
  const sent: MailMessage[] = [];
  const previousEnv: Record<string, string | undefined> = {};

  const inboxPath = (suffix = '') => `/api/v1/workspaces/${workspaceId}/email-inbox${suffix}`;
  const deliver = async (emailId: string, signWith: string = SECRET, svixId = `svix-${emailId}`, to: string[] = [address]) => {
    const raw = JSON.stringify({ type: 'email.received', data: { email_id: emailId, to } });
    const ts = Math.floor(Date.now() / 1000);
    const res = await fetch(`${context.base}/api/webhooks/resend-inbound`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'svix-id': svixId,
        'svix-timestamp': String(ts),
        'svix-signature': signSvixPayload(signWith, svixId, ts, raw),
      },
      body: raw,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> };
  };

  before(async () => {
    for (const key of ['RESEND_INBOUND_DOMAIN', 'RESEND_INBOUND_WEBHOOK_SECRET', 'RESEND_API_KEY']) previousEnv[key] = process.env[key];
    process.env.RESEND_INBOUND_DOMAIN = 'inbox.example.test';
    process.env.RESEND_INBOUND_WEBHOOK_SECRET = SECRET;
    process.env.RESEND_API_KEY = 're_test_fake_key';

    context = await startOwnerApp('email-inbox', workspaceId, { members: [], roles: {} });
    db = context.db;
    await db.collection('workspaces').doc(workspaceId).set({
      uid: context.owner, name: 'Email inbox books', currency: 'USD',
      members: [context.owner, viewerUid, bookkeeperUid],
      roles: { [viewerUid]: 'viewer', [bookkeeperUid]: 'bookkeeper' },
    });
    await db.collection('workspaces').doc(foreignWorkspaceId).set({
      uid: strangerUid, name: 'Other books', currency: 'USD', members: [strangerUid], roles: { [strangerUid]: 'owner' },
    });
    await db.pool.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
       values ($1::uuid, $2, now(), '{}'::jsonb), ($3::uuid, $4, now(), '{}'::jsonb), ($5::uuid, $6, now(), '{}'::jsonb)`,
      [viewerUid, `${viewerUid}@example.test`, bookkeeperUid, `${bookkeeperUid}@example.test`, strangerUid, `${strangerUid}@example.test`],
    );
    viewerToken = await signTestJwt({ uid: viewerUid, email: `${viewerUid}@example.test`, aal: 'aal1', userMetadata: { email_verified: true } });
    bookkeeperToken = await signTestJwt({ uid: bookkeeperUid, email: `${bookkeeperUid}@example.test`, aal: 'aal1', userMetadata: { email_verified: true } });
    strangerToken = await signTestJwt({ uid: strangerUid, email: `${strangerUid}@example.test`, aal: 'aal1', userMetadata: { email_verified: true } });

    await db.collection('invoices').doc(`${workspaceId}_invoice`).set({
      id: `${workspaceId}_invoice`, workspaceId, uid: context.owner, customerId: 'cust-fake', customerName: 'Fake Customer',
      number: 'INV-1', date: '2026-12-01', dueDate: '2026-12-15', status: 'sent', amountCents: 4200, currency: 'USD',
      items: [{ description: 'Work', quantity: 1, rateCents: 4200, amountCents: 4200 }],
    });

    setResendInboundClientForTests({
      async fetchReceived(emailId) {
        assert.equal(emailId, 'fake-email-1');
        return {
          id: emailId,
          from: 'Supplier <ap@supplier.example.test>',
          to: ['placeholder@inbox.example.test'],
          subject: 'Bill for services',
          text: 'Bill attached.',
          html: '<p>Bill attached.</p><script>alert(1)</script>',
          headers: {
            'message-id': '<bill-1@supplier.example.test>',
            'authentication-results': 'mx.test; spf=pass; dkim=pass; dmarc=pass',
          },
          attachments: [{ id: 'att-1', filename: 'bill.pdf', contentType: 'application/pdf', size: PDF.length }],
        };
      },
      async fetchAttachmentBytes() { return PDF; },
    });
    setMailTransportForTests(async message => {
      sent.push(message);
      return { delivered: true, provider: 'test', messageId: 'provider-reply-1' };
    });
  });

  after(async () => {
    setResendInboundClientForTests(null);
    setMailTransportForTests(null);
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    if (!context) return;
    for (const table of ['emailMessages', 'emailConversations', 'workspaceEmailAddresses', 'documents', 'emailEvents', 'invoices']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [workspaceId]).catch(() => undefined);
    }
    await db.collection('workspaces').doc(foreignWorkspaceId).delete().catch(() => undefined);
    await db.pool.query('delete from public.users where id = any($1::text[])', [[viewerUid, bookkeeperUid, strangerUid]]).catch(() => undefined);
    await db.pool.query('delete from auth.users where id = any($1::uuid[])', [[viewerUid, bookkeeperUid, strangerUid]]).catch(() => undefined);
    await context.stop();
  });

  test('with no webhook secret configured the dispatch refuses the delivery as not set up', async () => {
    const saved = process.env.RESEND_INBOUND_WEBHOOK_SECRET;
    delete process.env.RESEND_INBOUND_WEBHOOK_SECRET;
    try {
      const fakeRes = {
        statusCode: 0,
        status(code: number) { this.statusCode = code; return this; },
        json() { return this; },
      };
      const fakeReq = { body: Buffer.from('{}'), headers: {} };
      await dispatchResendInboundRequest(fakeReq as never, fakeRes as never);
      assert.equal(fakeRes.statusCode, 503);
    } finally {
      if (saved !== undefined) process.env.RESEND_INBOUND_WEBHOOK_SECRET = saved;
    }
  });

  test('the owner creates the address; unsigned-looking deliveries are refused', async () => {
    const created = await callApi(context.base, 'POST', inboxPath('/address'), { token: context.token, body: { localPart: 'billing42' } });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    address = (created.json as { address: string }).address;
    assert.equal(address, 'billing42@inbox.example.test');

    const unsigned = await deliver('fake-email-1', `whsec_${Buffer.from('wrong-key-wrong-key-wrong-key-00').toString('base64')}`, 'svix-bad');
    assert.equal(unsigned.status, 401);
  });

  test('mail to a made-up address on the inbox domain is dropped, never caught by a catch-all', async () => {
    const madeUp = await deliver('fake-madeup-1', SECRET, 'svix-madeup', ['ceo@inbox.example.test']);
    assert.equal(madeUp.status, 200, JSON.stringify(madeUp));
    assert.equal(madeUp.json.kind, 'ignored');
    assert.equal(madeUp.json.reason, 'unknown_recipient');
    const messages = await db.pool.query<{ n: string }>(
      `select count(*)::text as n from public."emailMessages" where workspace_id = $1`, [workspaceId],
    );
    assert.equal(messages.rows[0].n, '0', 'nothing was stored for the made-up address');
  });

  test('a fake email with a PDF arrives once, files the PDF as a waiting document, and reads back clean', async () => {
    // The fetcher double cannot know the random suffix; point its "to" at the real address by re-registering.
    setResendInboundClientForTests({
      async fetchReceived(emailId) {
        return {
          id: emailId,
          from: 'Supplier <ap@supplier.example.test>',
          to: [address],
          subject: 'Bill for services',
          text: 'Bill attached.',
          html: '<p>Bill attached.</p><script>alert(1)</script>',
          headers: {
            'message-id': '<bill-1@supplier.example.test>',
            'authentication-results': 'mx.test; spf=pass; dkim=pass; dmarc=pass',
          },
          attachments: [{ id: 'att-1', filename: 'bill.pdf', contentType: 'application/pdf', size: PDF.length }],
        };
      },
      async fetchAttachmentBytes() { return PDF; },
    });

    const delivered = await deliver('fake-email-1');
    assert.equal(delivered.status, 200, JSON.stringify(delivered));
    assert.equal(delivered.json.kind, 'stored');
    conversationId = String(delivered.json.conversationId);
    assert.ok(conversationId);

    const replay = await deliver('fake-email-1');
    assert.equal(replay.status, 200);
    assert.equal(replay.json.kind, 'deduplicated');
    const messageCount = await db.pool.query<{ n: string }>(
      `select count(*)::text as n from public."emailMessages" where workspace_id = $1`, [workspaceId],
    );
    assert.equal(messageCount.rows[0].n, '1', 'the same delivery is taken once');

    const list = await callApi(context.base, 'GET', inboxPath('/conversations'), { token: bookkeeperToken });
    assert.equal(list.status, 200, JSON.stringify(list.json));
    assert.equal(((list.json as { conversations: unknown[] }).conversations).length, 1);

    const detail = await callApi(context.base, 'GET', inboxPath(`/conversations/${conversationId}`), { token: context.token });
    assert.equal(detail.status, 200, JSON.stringify(detail.json));
    const messages = (detail.json as { messages: Array<{ attachments: Array<{ status: string; documentId?: string }> }> }).messages;
    assert.equal(messages.length, 1);
    assert.equal(messages[0].attachments[0].status, 'saved');
    const documentId = messages[0].attachments[0].documentId!;
    const stored = (await db.collection('documents').doc(documentId).get()).data() as { workspaceId?: string; source?: string; name?: string } | undefined;
    assert.equal(stored?.workspaceId, workspaceId, 'the kept PDF is a document of this workspace, waiting for a person');
    assert.equal(stored?.source, 'email-inbox');
    assert.equal(stored?.name, 'bill.pdf');

    const html = await callApi(context.base, 'GET', inboxPath(`/messages/${messages[0].attachments[0].documentId}/html`), { token: context.token });
    assert.equal(html.status, 404, 'a document id is not a message id');
  });

  test('a viewer and a stranger get nothing; the bookkeeper may read but the address stays the owner\u2019s', async () => {
    assert.equal((await callApi(context.base, 'GET', inboxPath('/conversations'), { token: viewerToken })).status, 403);
    assert.equal((await callApi(context.base, 'GET', inboxPath('/conversations'), { token: strangerToken })).status, 403);
    assert.equal((await callApi(context.base, 'GET', inboxPath(`/conversations/${conversationId}`), { token: viewerToken })).status, 403);
    assert.equal((await callApi(context.base, 'POST', inboxPath('/address'), { token: bookkeeperToken, body: {} })).status, 403);
    assert.equal((await callApi(context.base, 'GET', inboxPath('/address'), { token: bookkeeperToken })).status, 200);
  });

  test('a person links the invoice, replies once with thread headers, and the reply shows in the invoice email log', async () => {
    const linked = await callApi(context.base, 'PATCH', inboxPath(`/conversations/${conversationId}/links`), {
      token: bookkeeperToken, body: { invoiceId: `${workspaceId}_invoice` },
    });
    assert.equal(linked.status, 200, JSON.stringify(linked.json));

    const detail = await callApi(context.base, 'GET', inboxPath(`/conversations/${conversationId}`), { token: context.token });
    const messageId = (detail.json as { messages: Array<{ id: string }> }).messages[0].id;
    const html = await callApi(context.base, 'GET', inboxPath(`/messages/${messageId}/html`), { token: context.token });
    assert.equal(html.status, 200);
    const htmlText = (html.json as { html: string }).html;
    assert.ok(htmlText.includes(`default-src 'none'`));
    assert.ok(!htmlText.includes('<script>alert(1)</script>'));

    const replied = await callApi(context.base, 'POST', inboxPath(`/conversations/${conversationId}/reply`), {
      token: bookkeeperToken, body: { text: 'Received, thank you.' },
    });
    assert.equal(replied.status, 200, JSON.stringify(replied.json));
    assert.equal(sent.length, 1, 'exactly one send, by the person\u2019s press');
    assert.equal(sent[0].headers?.['In-Reply-To'], '<bill-1@supplier.example.test>');
    assert.equal(sent[0].to, 'ap@supplier.example.test');

    const events = await db.pool.query<{ data: Record<string, unknown> }>(
      `select data from public."emailEvents" where workspace_id = $1`, [workspaceId],
    );
    assert.ok(events.rows.some(row => row.data.documentType === 'invoice' && row.data.documentId === `${workspaceId}_invoice` && row.data.event === 'sent'),
      JSON.stringify(events.rows));
  });
});
