/**
 * K-35 email inbox service, on an in-memory database double with a fake Resend client and the mailer's
 * test transport: a signed delivery is taken once, threads by headers inside one workspace only, keeps
 * PDFs/pictures as documents (through the injected saver — the real `document.save` is proven in
 * `email-inbox-postgres.test.ts`), refuses oversize/HTML files with a reason, and never sends anything
 * by itself. Replies go out only through `replyToConversation`, with thread headers, and land in the
 * linked invoice's email log. Role checks (viewer, non-member) live at the routes and are proven over
 * HTTP in the postgres suite. All mail is fake.
 */
import test, { describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { floQualityMemoryDb } from './helpers/floQualityMemoryDb';
import { setMailTransportForTests, type MailMessage } from '../server/services/mailer';
import {
  EmailInboxError, getConversation, getMessageHtmlDocument, handleResendInboundEvent, linkConversation,
  listConversations, refetchAttachment, replyToConversation, setEmailAddress, setEmailAddressEnabled,
  type ResendInboundClient, type ResendReceivedEmail, type SaveInboundDocument,
} from '../areas/email/server/emailInboxService';
import { MAX_ATTACHMENT_BYTES } from '../areas/email/domain/emailThreading';

process.env.RESEND_INBOUND_DOMAIN = 'inbox.example.test';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<<>>\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

const WS = 'ws-inbox-a';
const OTHER_WS = 'ws-inbox-b';
const ADDRESS = 'billing42@inbox.example.test';

after(() => {
  delete process.env.RESEND_INBOUND_DOMAIN;
  setMailTransportForTests(null);
});

interface Harness {
  db: ReturnType<typeof floQualityMemoryDb>['db'];
  saved: Array<Parameters<SaveInboundDocument>[0]>;
  downloads: string[];
  sent: MailMessage[];
  client: ResendInboundClient;
  saveDocument: SaveInboundDocument;
  received: Map<string, ResendReceivedEmail>;
}

async function harness(): Promise<Harness> {
  const { db } = floQualityMemoryDb();
  await db.collection('workspaces').doc(WS).set({ id: WS, uid: 'owner-1', currency: 'USD', roles: {}, members: ['owner-1'] });
  await db.collection('workspaces').doc(OTHER_WS).set({ id: OTHER_WS, uid: 'owner-2', currency: 'USD', roles: {}, members: ['owner-2'] });
  await setEmailAddress(db, { workspaceId: WS, uid: 'owner-1', localPart: 'billing42' });
  await setEmailAddress(db, { workspaceId: OTHER_WS, uid: 'owner-2', localPart: 'other99' });

  const saved: Harness['saved'] = [];
  const downloads: string[] = [];
  const sent: MailMessage[] = [];
  const received = new Map<string, ResendReceivedEmail>();
  const client: ResendInboundClient = {
    async fetchReceived(emailId) {
      const found = received.get(emailId);
      if (!found) throw new Error(`unknown fake email ${emailId}`);
      return found;
    },
    async fetchAttachmentBytes(_emailId, attachment) {
      downloads.push(attachment.id);
      if (attachment.filename.endsWith('.png')) return PNG;
      if (attachment.filename.endsWith('.html')) return Buffer.from('<html><body>not a kept file</body></html>');
      if (attachment.filename.endsWith('.xlsx')) return Buffer.from('PK\x03\x04fake spreadsheet bytes');
      return PDF;
    },
  };
  const saveDocument: SaveInboundDocument = asyncDev => { saved.push(asyncDev); return `doc-${saved.length}`; };
  setMailTransportForTests(async message => {
    sent.push(message);
    return { delivered: true, provider: 'test', messageId: 'provider-sent-1' };
  });
  return { db, saved, downloads, sent, client, saveDocument, received };
}

const notice = (emailId: string, to: string[] = [ADDRESS]) => ({ type: 'email.received', data: { email_id: emailId, to } });

test('ingest stores a conversation, keeps PDF/picture files as documents, refuses the rest with reasons, and sends nothing', async () => {
  const h = await harness();
  const extraPdfs = Array.from({ length: 7 }, (_, i) => ({ id: `extra-${i}`, filename: `page-${i}.pdf`, contentType: 'application/pdf', size: 200 }));
  h.received.set('e1', {
    id: 'e1',
    from: 'Supplier One <ap@supplier.example.test>',
    to: [ADDRESS],
    subject: 'Bill 42',
    text: 'Please pay bill 42. Regards, Supplier One.',
    html: '<p>Please pay <b>bill 42</b>.</p><script>alert(1)</script><img src="https://tracker.example.test/p.png">',
    headers: {
      'message-id': '<m1@supplier.example.test>',
      'authentication-results': 'mx.test; spf=pass smtp.mailfrom=a@supplier.example.test; dkim=pass header.d=supplier.example.test; dmarc=pass header.from=supplier.example.test',
    },
    attachments: [
      { id: 'bill', filename: 'bill-42.pdf', contentType: 'application/pdf', size: PDF.length },
      { id: 'huge', filename: 'huge.png', contentType: 'image/png', size: MAX_ATTACHMENT_BYTES + 1 },
      { id: 'page', filename: 'page.html', contentType: 'text/html', size: 100 },
      { id: 'sheet', filename: 'sheet.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 100 },
      ...extraPdfs,
    ],
  });

  const outcome = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(outcome.kind, 'stored');
  if (outcome.kind !== 'stored') return;

  const { conversation, messages } = await getConversation(h.db, WS, outcome.conversationId);
  assert.equal(conversation.subject, 'Bill 42');
  assert.equal(messages.length, 1);
  const [message] = messages;
  assert.deepEqual(message.warnings, []);
  assert.equal(message.auth.dkim, 'pass');
  assert.ok(!message.htmlBody.includes('<script'), message.htmlBody);
  assert.ok(!message.htmlBody.includes(' src="https://tracker.example.test/p.png"'), message.htmlBody);

  const byId = new Map(message.attachments.map(row => [row.filename, row]));
  assert.equal(byId.get('bill-42.pdf')?.status, 'saved');
  assert.equal(byId.get('bill-42.pdf')?.documentId, 'doc-1');
  assert.equal(byId.get('huge.png')?.refusal, 'too_large');
  assert.equal(byId.get('page.html')?.refusal, 'html_or_svg_never_kept');
  assert.equal(byId.get('sheet.xlsx')?.refusal, 'type_not_kept');
  assert.equal(byId.get('page-6.pdf')?.refusal, 'too_many_files');
  assert.equal(h.saved.length, 7, 'bill + six extra PDFs kept; the oversize file was never downloaded');
  assert.ok(!h.downloads.includes('huge'), 'oversize file refused before download');
  assert.equal(h.sent.length, 0, 'an arriving email never sends anything');

  // The same delivery again: taken once, no second documents.
  const again = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(again.kind, 'deduplicated');
  assert.equal(h.saved.length, 7);
  assert.equal((await listConversations(h.db, WS)).length, 1);
});

test('threading joins by headers inside the workspace, never by subject', async () => {
  const h = await harness();
  const first = (id: string, subject: string, headers: Record<string, string>): ResendReceivedEmail => ({
    id, from: 'ap@supplier.example.test', to: [ADDRESS], subject, text: 'body', headers,
  });
  h.received.set('e1', first('e1', 'Bill 42', { 'message-id': '<m1@supplier.example.test>' }));
  h.received.set('e2', first('e2', 'Re: Bill 42', {
    'message-id': '<m2@supplier.example.test>', 'in-reply-to': '<m1@supplier.example.test>', references: '<m1@supplier.example.test>',
  }));
  h.received.set('e3', first('e3', 'Bill 42', { 'message-id': '<m9@someone-else.example.test>' }));

  const one = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  const two = await handleResendInboundEvent(h.db, notice('e2'), { client: h.client, saveDocument: h.saveDocument });
  const three = await handleResendInboundEvent(h.db, notice('e3'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(one.kind, 'stored'); assert.equal(two.kind, 'stored'); assert.equal(three.kind, 'stored');
  if (one.kind !== 'stored' || two.kind !== 'stored' || three.kind !== 'stored') return;
  assert.equal(two.conversationId, one.conversationId, 'the reply joins by In-Reply-To');
  assert.notEqual(three.conversationId, one.conversationId, 'the same subject alone never joins');
  assert.equal((await listConversations(h.db, WS)).length, 2);

  // Another workspace cannot read this conversation, and a header id from this workspace means nothing there.
  await assert.rejects(getConversation(h.db, OTHER_WS, one.conversationId), (err: unknown) => err instanceof EmailInboxError && err.code === 'NOT_FOUND');
  await assert.rejects(getConversation(h.db, WS, 'no-such-conversation'), (err: unknown) => err instanceof EmailInboxError);
});

test('a disabled address takes nothing in, and an unknown recipient is ignored without a retry storm', async () => {
  const h = await harness();
  h.received.set('e1', { id: 'e1', from: 'a@b.test', to: [ADDRESS], subject: 'Hi', text: 'hello' });
  await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal((await listConversations(h.db, WS)).length, 1);

  await setEmailAddressEnabled(h.db, WS, false);
  h.received.set('e2', { id: 'e2', from: 'a@b.test', to: [ADDRESS], subject: 'While off', text: 'hello' });
  const off = await handleResendInboundEvent(h.db, notice('e2'), { client: h.client, saveDocument: h.saveDocument });
  assert.deepEqual(off, { kind: 'ignored', reason: 'unknown_recipient' });

  const unknown = await handleResendInboundEvent(h.db, notice('e3', ['nobody@inbox.example.test']), { client: h.client, saveDocument: h.saveDocument });
  assert.deepEqual(unknown, { kind: 'ignored', reason: 'unknown_recipient' });
  assert.equal((await listConversations(h.db, WS)).length, 1);
});

test('sender failure and bank-detail talk are warnings on the stored message; the HTML document is sandboxed-service shaped', async () => {
  const h = await harness();
  h.received.set('e1', {
    id: 'e1', from: 'ap@supplier.example.test', to: [ADDRESS], subject: 'New bank details',
    text: 'Please note our new bank details for payment. Regards.',
    html: '<p>New details</p><img src="https://x.test/a.png">',
    headers: { 'message-id': '<m1@x.test>', 'authentication-results': 'mx.test; spf=fail smtp.mailfrom=a@x.test; dmarc=fail header.from=x.test' },
  });
  const outcome = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(outcome.kind, 'stored');
  if (outcome.kind !== 'stored') return;
  const { messages } = await getConversation(h.db, WS, outcome.conversationId);
  assert.ok(messages[0].warnings.includes('sender_auth_failed'), JSON.stringify(messages[0].warnings));
  assert.ok(messages[0].warnings.includes('bank_details_mentioned'), JSON.stringify(messages[0].warnings));

  const blocked = await getMessageHtmlDocument(h.db, WS, messages[0].id, false);
  assert.ok(blocked.includes(`default-src 'none'`));
  assert.ok(!blocked.includes(' src="https://x.test/a.png"'));
  const shown = await getMessageHtmlDocument(h.db, WS, messages[0].id, true);
  assert.ok(shown.includes(' src="https://x.test/a.png"'));
  await assert.rejects(getMessageHtmlDocument(h.db, OTHER_WS, messages[0].id, false), /not in this workspace/);
});

test('links validate inside the workspace; a reply sends once with thread headers and reaches the linked invoice log', async () => {
  const h = await harness();
  h.received.set('e1', {
    id: 'e1', from: 'Customer <billing@customer.example.test>', to: [ADDRESS], subject: 'Invoice question',
    text: 'What is the balance on invoice?', headers: { 'message-id': '<m1@customer.example.test>', references: '<m0@customer.example.test>' },
  });
  const stored = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(stored.kind, 'stored');
  if (stored.kind !== 'stored') return;

  await h.db.collection('invoices').doc('inv-1').set({ id: 'inv-1', workspaceId: WS, number: 'INV-1', customerId: 'cust-1' });
  await h.db.collection('invoices').doc('inv-other').set({ id: 'inv-other', workspaceId: OTHER_WS, number: 'INV-9', customerId: 'cust-9' });
  await h.db.collection('customers').doc('cust-1').set({ id: 'cust-1', workspaceId: WS, name: 'Fake Customer' });

  await assert.rejects(
    linkConversation(h.db, WS, stored.conversationId, { linkedInvoiceId: 'inv-other' }),
    (err: unknown) => err instanceof EmailInboxError && err.code === 'LINK_TARGET_NOT_FOUND',
  );
  const linked = await linkConversation(h.db, WS, stored.conversationId, { linkedInvoiceId: 'inv-1', linkedCustomerId: 'cust-1' });
  assert.equal(linked.linkedInvoiceId, 'inv-1');
  assert.equal(linked.linkedCustomerId, 'cust-1');

  const outbound = await replyToConversation(h.db, { workspaceId: WS, uid: 'owner-1', conversationId: stored.conversationId, text: 'It is paid, thank you.' });
  assert.equal(outbound.direction, 'out');
  assert.equal(h.sent.length, 1);
  const sent = h.sent[0];
  assert.equal(sent.to, 'billing@customer.example.test');
  assert.equal(sent.subject, 'Re: Invoice question');
  assert.equal(sent.headers?.['In-Reply-To'], '<m1@customer.example.test>');
  assert.equal(sent.headers?.References, '<m0@customer.example.test> <m1@customer.example.test>');
  assert.equal(sent.replyTo, ADDRESS);

  const events = (await h.db.collection('emailEvents').where('workspaceId', '==', WS).get()).docs.map(doc => doc.data());
  assert.ok(events.some(row => row.documentType === 'invoice' && row.documentId === 'inv-1' && row.event === 'sent'), JSON.stringify(events));

  const { messages } = await getConversation(h.db, WS, stored.conversationId);
  assert.equal(messages.length, 2, 'the outbound reply joins the same conversation');
});

test('the first bytes decide: a PDF named .html is kept as a PDF, text bytes in a .pdf are refused', async () => {
  const h = await harness();
  const lyingClient: ResendInboundClient = {
    async fetchReceived(emailId) { return h.received.get(emailId) as ResendReceivedEmail; },
    async fetchAttachmentBytes(_emailId, attachment) { return attachment.filename.endsWith('.png') ? PNG : PDF; },
  };
  h.received.set('e1', {
    id: 'e1', from: 'ap@supplier.example.test', to: [ADDRESS], subject: 'Lying names', text: 'see attached',
    headers: { 'message-id': '<m1@supplier.example.test>' },
    attachments: [
      { id: 'lying', filename: 'invoice.html', contentType: 'text/html', size: PDF.length },
      { id: 'sig', filename: 'signature.png', contentType: 'image/png', size: PNG.length, contentDisposition: 'inline', contentId: 'sig-1' },
    ],
  });
  const outcome = await handleResendInboundEvent(h.db, notice('e1'), { client: lyingClient, saveDocument: h.saveDocument });
  assert.equal(outcome.kind, 'stored');
  if (outcome.kind !== 'stored') return;
  const { messages } = await getConversation(h.db, WS, outcome.conversationId);
  const byId = new Map(messages[0].attachments.map(row => [row.id, row]));
  assert.equal(byId.get('lying')?.status, 'saved', 'PDF bytes under an html name are kept by their bytes');
  assert.equal(byId.get('lying')?.mimeType, 'application/pdf');
  assert.equal(byId.get('sig')?.status, 'with_message', 'a small inline signature picture stays with the message');
  assert.ok(byId.get('sig')?.dataUri?.startsWith('data:image/png;base64,'), 'signature bytes ride on the message record');
  assert.equal(h.saved.length, 1, 'the signature picture never became a document');
});

test("the provider's own authentication verdicts are used, not the message headers", async () => {
  const h = await harness();
  h.received.set('e1', {
    id: 'e1', from: 'ap@supplier.example.test', to: [ADDRESS], subject: 'Verdicts', text: 'hello',
    headers: {
      'message-id': '<m1@supplier.example.test>',
      'authentication-results': 'mx.test; spf=fail; dkim=fail; dmarc=fail',
    },
    authentication: { spf: 'pass', dkim: 'gray', dmarc: 'pass' },
  });
  const outcome = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(outcome.kind, 'stored');
  if (outcome.kind !== 'stored') return;
  const { messages } = await getConversation(h.db, WS, outcome.conversationId);
  assert.deepEqual(messages[0].auth, { spf: 'pass', dkim: 'neutral', dmarc: 'pass' }, 'Resend verdicts win over the forged header');
  assert.ok(messages[0].warnings.includes('sender_unverified'), 'gray DKIM is not a clear pass');

  // The same unverified sender now joins the existing conversation: its own extra warning.
  h.received.set('e2', {
    id: 'e2', from: 'ap@supplier.example.test', to: [ADDRESS], subject: 'Re: Verdicts', text: 'and again',
    headers: { 'message-id': '<m2@supplier.example.test>', 'in-reply-to': '<m1@supplier.example.test>' },
    authentication: { spf: 'gray', dkim: 'gray', dmarc: 'gray' },
  });
  const second = await handleResendInboundEvent(h.db, notice('e2'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(second.kind, 'stored');
  if (second.kind !== 'stored') return;
  assert.equal(second.conversationId, outcome.conversationId);
  const joined = await getConversation(h.db, WS, second.conversationId);
  assert.ok(joined.messages[1].warnings.includes('unverified_joined_conversation'), JSON.stringify(joined.messages[1].warnings));
});

test('past the hourly flood limit a delivery is recorded with the reason and answered as ignored', async () => {
  const h = await harness();
  for (const id of ['e1', 'e2', 'e3']) {
    h.received.set(id, { id, from: `flood${id}@x.test`, to: [ADDRESS], subject: `Flood ${id}`, text: 'hello', headers: { 'message-id': `<${id}@x.test>` } });
  }
  const deps = { client: h.client, saveDocument: h.saveDocument, floodLimitPerHour: 2 };
  assert.equal((await handleResendInboundEvent(h.db, notice('e1'), deps)).kind, 'stored');
  assert.equal((await handleResendInboundEvent(h.db, notice('e2'), deps)).kind, 'stored');
  const third = await handleResendInboundEvent(h.db, notice('e3'), deps);
  assert.deepEqual(third, { kind: 'ignored', reason: 'flood_limited' });
  assert.equal((await listConversations(h.db, WS)).length, 2, 'the flooded delivery never became a conversation');
  const stubs = (await h.db.collection('emailMessages').where('workspaceId', '==', WS).get()).docs.map(doc => doc.data());
  assert.ok(stubs.some(row => Array.isArray(row.warnings) && row.warnings.includes('flood_limited')), 'the reason is recorded in the database');
});

test('storage full keeps the email, records the reason, and a person can fetch the file again', async () => {
  const h = await harness();
  const fullSaver: SaveInboundDocument = async () => { throw new EmailInboxError(403, 'The file would exceed the workspace plan storage allowance.', 'STORAGE_CAPACITY_EXCEEDED'); };
  h.received.set('e1', {
    id: 'e1', from: 'ap@supplier.example.test', to: [ADDRESS], subject: 'Bill', text: 'attached',
    headers: { 'message-id': '<m1@supplier.example.test>' },
    attachments: [{ id: 'bill', filename: 'bill.pdf', contentType: 'application/pdf', size: PDF.length }],
  });
  const outcome = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: fullSaver });
  assert.equal(outcome.kind, 'stored', 'a full storage must not lose the email');
  if (outcome.kind !== 'stored') return;
  const before = await getConversation(h.db, WS, outcome.conversationId);
  assert.equal(before.messages[0].attachments[0].refusal, 'storage_full');
  assert.match(before.messages[0].attachments[0].refusalMessage ?? '', /storage is full/);

  const refetched = await refetchAttachment(h.db, WS, before.messages[0].id, 'bill', { client: h.client, saveDocument: h.saveDocument });
  assert.equal(refetched.status, 'saved');
  assert.equal(refetched.refusal, undefined);
  const after = await getConversation(h.db, WS, outcome.conversationId);
  assert.equal(after.messages[0].attachments[0].status, 'saved');

  await assert.rejects(
    refetchAttachment(h.db, OTHER_WS, before.messages[0].id, 'bill', { client: h.client, saveDocument: h.saveDocument }),
    (err: unknown) => err instanceof EmailInboxError && err.code === 'NOT_FOUND',
  );
});

test('a file the provider no longer has is said plainly when fetched again', async () => {
  const h = await harness();
  const flakyClient: ResendInboundClient = {
    async fetchReceived(emailId) { return h.received.get(emailId) as ResendReceivedEmail; },
    async fetchAttachmentBytes() { throw new Error('socket reset by peer'); },
  };
  h.received.set('e1', {
    id: 'e1', from: 'ap@supplier.example.test', to: [ADDRESS], subject: 'Bill', text: 'attached',
    headers: { 'message-id': '<m1@supplier.example.test>' },
    attachments: [{ id: 'bill', filename: 'bill.pdf', contentType: 'application/pdf', size: PDF.length }],
  });
  const outcome = await handleResendInboundEvent(h.db, notice('e1'), { client: flakyClient, saveDocument: h.saveDocument });
  assert.equal(outcome.kind, 'stored');
  if (outcome.kind !== 'stored') return;
  const before = await getConversation(h.db, WS, outcome.conversationId);
  assert.equal(before.messages[0].attachments[0].refusal, 'download_failed');

  const goneClient: ResendInboundClient = {
    async fetchReceived(emailId) { return h.received.get(emailId) as ResendReceivedEmail; },
    async fetchAttachmentBytes() { throw new Error('Looking up the file at Resend failed (404)'); },
  };
  const refetched = await refetchAttachment(h.db, WS, before.messages[0].id, 'bill', { client: goneClient, saveDocument: h.saveDocument });
  assert.equal(refetched.refusal, 'no_longer_available');
  const after = await getConversation(h.db, WS, outcome.conversationId);
  assert.equal(after.messages[0].attachments[0].refusal, 'no_longer_available');
});

test('links from the cleaned HTML are stored on the message for showing outside the frame', async () => {
  const h = await harness();
  h.received.set('e1', {
    id: 'e1', from: 'ap@supplier.example.test', to: [ADDRESS], subject: 'See the invoice',
    text: 'details at the link', html: '<p>See <a href="https://supplier.example.test/invoice/42">the invoice</a>.</p>',
    headers: { 'message-id': '<m1@supplier.example.test>' },
  });
  const outcome = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(outcome.kind, 'stored');
  if (outcome.kind !== 'stored') return;
  const { messages } = await getConversation(h.db, WS, outcome.conversationId);
  assert.deepEqual(messages[0].links, ['https://supplier.example.test/invoice/42']);
});

test('address names are unique per domain and validated', async () => {
  const h = await harness();
  await assert.rejects(setEmailAddress(h.db, { workspaceId: OTHER_WS, uid: 'owner-2', localPart: 'billing42' }), /already uses/);
  await assert.rejects(setEmailAddress(h.db, { workspaceId: WS, uid: 'owner-1', localPart: 'Bad Name!' }), (err: unknown) => err instanceof EmailInboxError && err.code === 'INVALID_LOCAL_PART');
  const replaced = await setEmailAddress(h.db, { workspaceId: WS, uid: 'owner-1' });
  assert.match(replaced.localPart, /^bbg-/);
  assert.equal(replaced.enabled, true);
});
