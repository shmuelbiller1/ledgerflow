/**
 * K-35 email inbox service, on an in-memory database double with a fake Resend client and the mailer's
 * test transport: a signed delivery is taken once, threads by headers inside one workspace only, keeps
 * PDFs/pictures as documents (through the injected saver — the real `document.save` is proven in
 * `email-inbox-postgres.test.ts`), refuses oversize/HTML files with a reason, and never sends anything
 * by itself. Replies go out only through `replyToConversation`, with thread headers, and land in the
 * linked invoice's email log. Role checks (viewer, non-member) live at the routes and are proven over
 * HTTP in the postgres suite. All mail is fake.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { floQualityMemoryDb } from './helpers/floQualityMemoryDb';
import { MailRejected, setMailTransportForTests, type MailMessage } from '../server/services/mailer';
import { SerialDb } from './helpers/commandTestUtils';
import { normalizeResendReceivedEmail } from '../areas/email/server/emailInboxProvider';
import {
  EmailInboxError, getConversation, getMessageHtmlDocument, handleResendInboundEvent, linkConversation,
  listConversations, refetchAttachment, replyToConversation, setEmailAddress, setEmailAddressEnabled,
  type EmailConversationRecord, type EmailMessageRecord, type ResendInboundClient, type ResendReceivedEmail, type SaveInboundDocument,
} from '../areas/email/server/emailInboxService';
import { MAX_ATTACHMENT_BYTES } from '../areas/email/domain/emailThreading';

process.env.RESEND_INBOUND_DOMAIN = 'inbox.example.test';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<<>>\n%%EOF\n');
// A real 1x1 PNG: the shared check reads a picture to its end, so magic bytes alone no longer pass.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');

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
  const saveDocument: SaveInboundDocument = async dev => { saved.push(dev); return `doc-${saved.length}`; };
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
  assert.equal((await listConversations(h.db, WS)).conversations.length, 1);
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
  assert.equal((await listConversations(h.db, WS)).conversations.length, 2);

  // Another workspace cannot read this conversation, and a header id from this workspace means nothing there.
  await assert.rejects(getConversation(h.db, OTHER_WS, one.conversationId), (err: unknown) => err instanceof EmailInboxError && err.code === 'NOT_FOUND');
  await assert.rejects(getConversation(h.db, WS, 'no-such-conversation'), (err: unknown) => err instanceof EmailInboxError);
});

test('a disabled address takes nothing in, and an unknown recipient is ignored without a retry storm', async () => {
  const h = await harness();
  h.received.set('e1', { id: 'e1', from: 'a@b.test', to: [ADDRESS], subject: 'Hi', text: 'hello' });
  await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal((await listConversations(h.db, WS)).conversations.length, 1);

  await setEmailAddressEnabled(h.db, WS, false);
  h.received.set('e2', { id: 'e2', from: 'a@b.test', to: [ADDRESS], subject: 'While off', text: 'hello' });
  const off = await handleResendInboundEvent(h.db, notice('e2'), { client: h.client, saveDocument: h.saveDocument });
  assert.deepEqual(off, { kind: 'ignored', reason: 'unknown_recipient' });

  const unknown = await handleResendInboundEvent(h.db, notice('e3', ['nobody@inbox.example.test']), { client: h.client, saveDocument: h.saveDocument });
  assert.deepEqual(unknown, { kind: 'ignored', reason: 'unknown_recipient' });
  assert.equal((await listConversations(h.db, WS)).conversations.length, 1);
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

test('the shared stored-file check decides on the real contents, whatever the name claims', async () => {
  const h = await harness();
  const lyingClient: ResendInboundClient = {
    async fetchReceived(emailId) { return h.received.get(emailId) as ResendReceivedEmail; },
    async fetchAttachmentBytes(_emailId, attachment) {
      if (attachment.filename.endsWith('.png')) return PNG;
      if (attachment.filename.endsWith('.pdf')) return Buffer.from('just some words, not a pdf');
      return PDF;
    },
  };
  h.received.set('e1', {
    id: 'e1', from: 'ap@supplier.example.test', to: [ADDRESS], subject: 'Names lie', text: 'see attached',
    headers: { 'message-id': '<m1@supplier.example.test>', 'authentication-results': 'mx.test; spf=pass; dkim=pass; dmarc=pass' },
    attachments: [
      { id: 'lying', filename: 'invoice.html', contentType: 'text/html', size: PDF.length },
      { id: 'words', filename: 'words.pdf', contentType: 'application/pdf', size: 28 },
      { id: 'sig', filename: 'signature.png', contentType: 'image/png', size: PNG.length, contentDisposition: 'inline', contentId: 'sig-1' },
    ],
  });
  const outcome = await handleResendInboundEvent(h.db, notice('e1'), { client: lyingClient, saveDocument: h.saveDocument });
  assert.equal(outcome.kind, 'stored');
  if (outcome.kind !== 'stored') return;
  const { messages } = await getConversation(h.db, WS, outcome.conversationId);
  const byId = new Map(messages[0].attachments.map(row => [row.id, row]));
  assert.equal(byId.get('lying')?.status, 'refused', 'PDF bytes under a declared HTML type are still refused: HTML is never kept');
  assert.equal(byId.get('lying')?.refusal, 'html_or_svg_never_kept');
  assert.equal(byId.get('words')?.status, 'refused', 'words named .pdf are not a PDF');
  assert.equal(byId.get('words')?.refusal, 'refused_by_storage_check');
  assert.equal(byId.get('sig')?.status, 'with_message', 'a small inline signature picture stays with the message');
  assert.ok(byId.get('sig')?.dataUri?.startsWith('data:image/png;base64,'), 'signature bytes ride on the message record');
  assert.equal(h.saved.length, 0, 'nothing refused became a document');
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
  // Both deliveries can share a millisecond, so pick the joiner by its own header id, not by position.
  const joiner = joined.messages.find(row => row.messageIdHeader === 'm2@supplier.example.test');
  assert.ok(joiner?.warnings.includes('unverified_joined_conversation'), JSON.stringify(joiner?.warnings));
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
  assert.equal((await listConversations(h.db, WS)).conversations.length, 2, 'the flooded delivery never became a conversation');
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

test('disguised files are refused by the shared check: zip, program and disk-image bytes named .pdf, a file behind a PDF, a PDF with a script', async () => {
  const h = await harness();
  // Synthetic bytes only — folder-shaped fakes that carry each disguise's signature, never real malware.
  const SCRIPT_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >>\nendobj\ntrailer\n<<>>\n%%EOF\n');
  const bytesById: Record<string, Buffer> = {
    zip: Buffer.from('PK\x03\x04fake zip payload'),
    program: Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200)]),
    disk: Buffer.concat([Buffer.from('vhdxfile'), Buffer.alloc(200)]),
    polyglot: Buffer.concat([PDF, Buffer.from('PK\x03\x04appended payload')]),
    script: SCRIPT_PDF,
  };
  const disguisedClient: ResendInboundClient = {
    async fetchReceived(emailId) { return h.received.get(emailId) as ResendReceivedEmail; },
    async fetchAttachmentBytes(_emailId, attachment) { return bytesById[attachment.id] ?? PDF; },
  };
  h.received.set('e1', {
    id: 'e1', from: 'ap@supplier.example.test', to: [ADDRESS], subject: 'Attached bills', text: 'five bills attached',
    headers: { 'message-id': '<m1@supplier.example.test>', 'authentication-results': 'mx.test; spf=pass; dkim=pass; dmarc=pass' },
    attachments: Object.keys(bytesById).map(id => ({ id, filename: `${id}.pdf`, contentType: 'application/pdf', size: 120 })),
  });
  const outcome = await handleResendInboundEvent(h.db, notice('e1'), { client: disguisedClient, saveDocument: h.saveDocument });
  assert.equal(outcome.kind, 'stored');
  if (outcome.kind !== 'stored') return;
  const { messages } = await getConversation(h.db, WS, outcome.conversationId);
  assert.equal(messages[0].attachments.length, 5);
  for (const attachment of messages[0].attachments) {
    assert.equal(attachment.status, 'refused', `${attachment.filename} must be refused`);
    assert.equal(attachment.refusal, 'refused_by_storage_check', `${attachment.filename}: ${attachment.refusal}`);
    assert.ok(attachment.refusalMessage && attachment.refusalMessage.length > 10, `${attachment.filename} carries its reason`);
    assert.equal(attachment.documentId, undefined, `${attachment.filename} never became a document`);
  }
  assert.equal(h.saved.length, 0);
  // A refused file shows its name and reason and can never be fetched anyway.
  await assert.rejects(
    refetchAttachment(h.db, WS, messages[0].id, 'zip', { client: disguisedClient, saveDocument: h.saveDocument }),
    (err: unknown) => err instanceof EmailInboxError && err.code === 'NOT_REFETCHABLE',
  );
});

test('a sender who fails the identity checks stands in Suspicious: files are held by name until a person fetches one', async () => {
  const h = await harness();
  h.received.set('e1', {
    id: 'e1', from: 'Stranger <stranger@elsewhere.example.test>', to: [ADDRESS], subject: 'Bill?', text: 'attached',
    authentication: { spf: 'fail', dkim: 'fail', dmarc: 'fail' },
    headers: { 'message-id': '<m1@elsewhere.example.test>' },
    attachments: [{ id: 'bill', filename: 'bill.pdf', contentType: 'application/pdf', size: PDF.length }],
  });
  const outcome = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(outcome.kind, 'stored');
  if (outcome.kind !== 'stored') return;
  const { conversation, messages } = await getConversation(h.db, WS, outcome.conversationId);
  assert.equal(conversation.suspicious, true, 'the thread stands separately in Suspicious');
  assert.ok(messages[0].warnings.includes('sender_auth_failed'), JSON.stringify(messages[0].warnings));
  const [held] = messages[0].attachments;
  assert.equal(held.filename, 'bill.pdf', 'the file is shown by name');
  assert.equal(held.status, 'not_fetched', 'nothing was downloaded or kept on its own');
  assert.equal(held.refusal, 'not_fetched');
  assert.match(held.refusalMessage ?? '', /did not pass/);
  assert.deepEqual(h.downloads, [], 'the bytes were never fetched');
  assert.equal(h.saved.length, 0, 'no document waits in Documents from this mail');

  // A person asks for the file: the same shared check then decides, and a kept file is saved.
  const fetched = await refetchAttachment(h.db, WS, messages[0].id, 'bill', { client: h.client, saveDocument: h.saveDocument });
  assert.equal(fetched.status, 'saved');
  assert.equal(fetched.documentId, 'doc-1');
  assert.deepEqual(h.downloads, ['bill']);
  await assert.rejects(
    refetchAttachment(h.db, WS, messages[0].id, 'bill', { client: h.client, saveDocument: h.saveDocument }),
    (err: unknown) => err instanceof EmailInboxError && err.code === 'NOT_REFETCHABLE',
    'a kept file does not need fetching again',
  );
});

test('mail pretending to be the business, a team member or a known supplier is named first, plainly', async () => {
  const h = await harness();
  await h.db.collection('workspaces').doc(WS).set({ id: WS, uid: 'owner-1', name: 'Northwind Studio', currency: 'USD', roles: {}, members: ['owner-1'] });
  await h.db.collection('users').doc('owner-1').set({ uid: 'owner-1', email: 'olivia@northwind.example', displayName: 'Olivia Owner' });
  await h.db.collection('vendors').doc('v1').set({ id: 'v1', workspaceId: WS, name: 'North Paper', email: 'ap@northpaper.example.test' });

  const deliver = async (id: string, from: string, authentication: { spf: string; dkim: string; dmarc: string }) => {
    h.received.set(id, {
      id, from, to: [ADDRESS], subject: `Mail ${id}`, text: 'hello',
      authentication, headers: { 'message-id': `<${id}@x.test>` },
      attachments: [{ id: 'att', filename: 'bill.pdf', contentType: 'application/pdf', size: PDF.length }],
    });
    const outcome = await handleResendInboundEvent(h.db, notice(id), { client: h.client, saveDocument: h.saveDocument });
    assert.equal(outcome.kind, 'stored', id);
    if (outcome.kind !== 'stored') throw new Error('not stored');
    const { messages } = await getConversation(h.db, WS, outcome.conversationId);
    return messages[0];
  };

  const asBusiness = await deliver('e1', 'Northwind Studio <ceo@evil.example.test>', { spf: 'fail', dkim: 'neutral', dmarc: 'fail' });
  assert.equal(asBusiness.warnings[0], 'sender_impostor', JSON.stringify(asBusiness.warnings));
  assert.equal(asBusiness.attachments[0].status, 'not_fetched', 'an impostor\u2019s files are held like any failing sender\u2019s');

  const asMemberDomain = await deliver('e2', 'Someone Else <other@northwind.example>', { spf: 'neutral', dkim: 'neutral', dmarc: 'neutral' });
  assert.equal(asMemberDomain.warnings[0], 'sender_impostor', JSON.stringify(asMemberDomain.warnings));

  const asSupplier = await deliver('e3', 'North Paper <payments@northpaper.example.test>', { spf: 'fail', dkim: 'fail', dmarc: 'fail' });
  assert.equal(asSupplier.warnings[0], 'sender_impostor', JSON.stringify(asSupplier.warnings));

  const proved = await deliver('e4', 'Northwind Studio <ceo@evil.example.test>', { spf: 'pass', dkim: 'pass', dmarc: 'pass' });
  assert.ok(!proved.warnings.includes('sender_impostor'), 'a clear pass is never called pretending');
  assert.equal(proved.attachments[0].status, 'saved', 'a proved sender\u2019s file is kept normally');

  const realAddress = await deliver('e5', 'olivia@northwind.example', { spf: 'fail', dkim: 'fail', dmarc: 'fail' });
  assert.ok(!realAddress.warnings.includes('sender_impostor'), 'mail really from a known address is a failed check, not pretending');
  assert.ok(realAddress.warnings.includes('sender_auth_failed'));
});

test('only this workspace\u2019s one address receives mail: made-up addresses are dropped, never a catch-all', async () => {
  const h = await harness();
  h.received.set('e1', { id: 'e1', from: 'a@b.test', to: [ADDRESS], subject: 'For us', text: 'hello', headers: { 'message-id': '<m1@b.test>' } });
  assert.equal((await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument })).kind, 'stored');

  // No fake mail exists for e2/e3: if the handler tried to fetch them, the fake client would throw.
  const madeUp = await handleResendInboundEvent(h.db, notice('e2', ['ceo@inbox.example.test']), { client: h.client, saveDocument: h.saveDocument });
  assert.deepEqual(madeUp, { kind: 'ignored', reason: 'unknown_recipient' });
  const offDomain = await handleResendInboundEvent(h.db, notice('e3', ['billing42@elsewhere.example.test']), { client: h.client, saveDocument: h.saveDocument });
  assert.deepEqual(offDomain, { kind: 'ignored', reason: 'unknown_recipient' });
  const tagged = await handleResendInboundEvent(h.db, notice('e4', ['billing42+invoice@inbox.example.test']), { client: h.client, saveDocument: h.saveDocument });
  assert.deepEqual(tagged, { kind: 'ignored', reason: 'unknown_recipient' }, 'only the one exact address receives');

  assert.equal((await listConversations(h.db, WS)).conversations.length, 1, 'nothing landed in a catch-all or the other workspace');
  assert.equal((await listConversations(h.db, OTHER_WS)).conversations.length, 0);
});

// ------------------------------------------------------------------ review fixes (AI #1 / Codex, 29 Dec)

const seedMessage = (over: Partial<EmailMessageRecord> & { id: string }): EmailMessageRecord => {
  const row: EmailMessageRecord = {
    workspaceId: WS, conversationId: '', direction: 'in', status: 'processed',
    messageIdHeader: '', inReplyTo: '', references: [], from: { address: 'a@x.test', name: '' },
    to: [ADDRESS], cc: [], subject: 's', textBody: 't', htmlBody: '', receivedAt: '2026-01-01T00:00:00.000Z',
    auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' }, warnings: [], links: [], attachments: [],
    ...over,
  };
  // Real writes carry the pagination sort key; seeds do the same so paging walks the real cursors.
  return { ...row, sortKey: over.sortKey ?? `${row.receivedAt}#${row.id}` };
};

const seedConversation = (over: Partial<EmailConversationRecord> & { id: string }): EmailConversationRecord => {
  const row: EmailConversationRecord = {
    workspaceId: WS, subject: 's', snippet: 't', lastFrom: 'a@x.test',
    lastMessageAt: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z',
    linkedCustomerId: null, linkedVendorId: null, linkedInvoiceId: null, linkedBillId: null,
    ...over,
  };
  return { ...row, sortKey: over.sortKey ?? `${row.lastMessageAt}#${row.id}` };
};

test('the provider adapter reads Resend snake_case: forwarded envelope and attachment facts', () => {
  const got = normalizeResendReceivedEmail({
    id: 'e9', from: { address: 'a@x.test', name: 'A' }, to: ['person@x.test'], cc: [], bcc: [],
    received_for: 'billing42@inbox.example.test', subject: 'Fwd', text: 'hi', html: '<p>hi</p>',
    headers: { 'message-id': '<m9@x.test>' }, message_id: 'm9@x.test',
    authentication: { spf: 'pass', dkim: 'pass', dmarc: 'gray' },
    attachments: [{ id: 'att1', filename: 'a.pdf', content_type: 'application/pdf', content_disposition: 'attachment', content_id: 'cid1', size: 42 }],
    created_at: '2026-01-01T00:00:00.000Z',
  });
  assert.deepEqual(got.receivedFor, ['billing42@inbox.example.test']);
  assert.equal(got.messageId, 'm9@x.test');
  assert.equal(got.attachments?.[0]?.contentType, 'application/pdf');
  assert.equal(got.attachments?.[0]?.contentDisposition, 'attachment');
  assert.equal(got.attachments?.[0]?.contentId, 'cid1');
  assert.equal(got.attachments?.[0]?.size, 42);
  assert.equal(got.authentication?.dmarc, 'gray');
});

test('forwarded mail whose To header names someone else is taken via the envelope address', async () => {
  const h = await harness();
  h.received.set('e1', {
    id: 'e1', from: 'A <a@x.test>', to: ['ceo@person.test'], receivedFor: [ADDRESS],
    subject: 'Fwd: hello', text: 'hi', headers: { 'message-id': '<mf@x.test>' },
  });
  const outcome = await handleResendInboundEvent(h.db, {
    type: 'email.received',
    data: { email_id: 'e1', to: ['ceo@person.test'], received_for: ADDRESS },
  }, { client: h.client, saveDocument: h.saveDocument });
  assert.equal(outcome.kind, 'stored');
});

test('one mail addressed to two businesses is delivered to both, and a replay deduplicates both', async () => {
  const h = await harness();
  const OTHER = 'other99@inbox.example.test';
  h.received.set('e1', {
    id: 'e1', from: 'A <a@x.test>', to: [ADDRESS, OTHER], subject: 'For both of you', text: 'hi',
    headers: { 'message-id': '<mb@x.test>' },
  });
  const deps = { client: h.client, saveDocument: h.saveDocument };
  const outcome = await handleResendInboundEvent(h.db, notice('e1', [ADDRESS, OTHER]), deps);
  assert.equal(outcome.kind, 'stored');
  assert.equal((await listConversations(h.db, WS)).conversations.length, 1);
  assert.equal((await listConversations(h.db, OTHER_WS)).conversations.length, 1);
  const replay = await handleResendInboundEvent(h.db, notice('e1', [ADDRESS, OTHER]), deps);
  assert.equal(replay.kind, 'deduplicated');
  assert.equal((await listConversations(h.db, WS)).conversations.length, 1);
  assert.equal((await listConversations(h.db, OTHER_WS)).conversations.length, 1);
});

test('a failed conversation write cannot strand the mail as processed: the redelivery takes it again', async () => {
  // SerialDb buffers transaction writes like the real database, so a throw mid-transaction discards them.
  const db = new SerialDb() as unknown as Harness['db'];
  await db.collection('workspaces').doc(WS).set({ id: WS, uid: 'owner-1', currency: 'USD', roles: {}, members: ['owner-1'] });
  await setEmailAddress(db, { workspaceId: WS, uid: 'owner-1', localPart: 'billing42' });
  const received = new Map<string, ResendReceivedEmail>([['e2', {
    id: 'e2', from: 'A <a@x.test>', to: [ADDRESS], subject: 'Re: s', text: 'again',
    headers: { 'message-id': '<m2@x.test>', references: '<m1@x.test>' },
  }]]);
  const client: ResendInboundClient = {
    async fetchReceived(emailId) { return received.get(emailId)!; },
    async fetchAttachmentBytes() { return PDF; },
  };
  const saveDocument: SaveInboundDocument = async () => 'doc-1';
  const bad = seedConversation({ id: 'emconv-bad', workspaceId: OTHER_WS });
  await db.collection('emailConversations').doc(bad.id).set(bad);
  const first = seedMessage({ id: 'em-first', conversationId: bad.id, messageIdHeader: 'm1@x.test' });
  await db.collection('emailMessages').doc(first.id).set(first);

  await assert.rejects(handleResendInboundEvent(db, notice('e2'), { client, saveDocument }));
  const stranded = (await db.collection('emailMessages').where('resendEmailId', '==', 'e2').limit(1).get()).docs[0]?.data() as EmailMessageRecord | undefined;
  assert.ok(stranded, 'the claim row is recorded');
  assert.notEqual(stranded.status, 'processed', 'the mail was not marked processed behind the failed conversation');

  await db.collection('emailConversations').doc(bad.id).set({ ...bad, workspaceId: WS });
  const outcome = await handleResendInboundEvent(db, notice('e2'), { client, saveDocument });
  assert.equal(outcome.kind, 'stored');
  const { messages } = await getConversation(db, WS, bad.id);
  assert.equal(messages.length, 2, 'the redelivered mail joins the repaired thread');
});

test('two deliveries racing for the last flood slot: exactly one is read in', async () => {
  const h = await harness();
  let arrived = 0;
  let release: (value?: void) => void = () => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const barrierClient: ResendInboundClient = {
    async fetchReceived(emailId) {
      arrived++;
      if (arrived === 2) release();
      await gate;
      return h.received.get(emailId)!;
    },
    fetchAttachmentBytes: h.client.fetchAttachmentBytes,
  };
  for (const id of ['r1', 'r2']) {
    h.received.set(id, {
      id, from: 'A <a@x.test>', to: [ADDRESS], subject: `Race ${id}`, text: 'hi',
      headers: { 'message-id': `<${id}@x.test>` },
    });
  }
  const deps = { client: barrierClient, saveDocument: h.saveDocument, floodLimitPerHour: 1 };
  const [a, b] = await Promise.all([
    handleResendInboundEvent(h.db, notice('r1'), deps),
    handleResendInboundEvent(h.db, notice('r2'), deps),
  ]);
  assert.deepEqual([a.kind, b.kind].sort(), ['ignored', 'stored']);
  assert.equal((await listConversations(h.db, WS)).conversations.length, 1, 'the slot went to exactly one delivery');
});

test('a thread longer than one screenful pages to its oldest mail, and replies go to its newest sender', async () => {
  const h = await harness();
  const conv = seedConversation({ id: 'emconv-long' });
  await h.db.collection('emailConversations').doc(conv.id).set(conv);
  for (let i = 1; i <= 205; i++) {
    const msg = seedMessage({
      id: `em-long-${i}`, conversationId: conv.id, messageIdHeader: `long-${i}@x.test`,
      from: { address: i === 205 ? 'newest@x.test' : 'old@x.test', name: '' },
      receivedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
    });
    await h.db.collection('emailMessages').doc(msg.id).set(msg);
  }
  const first = await getConversation(h.db, WS, conv.id);
  assert.equal(first.messages.length, 200);
  assert.equal(first.messages[0].id, 'em-long-6', 'the newest screenful, oldest of it first');
  assert.ok(first.nextBefore);
  const older = await getConversation(h.db, WS, conv.id, { before: first.nextBefore! });
  assert.equal(older.messages.length, 5);
  assert.equal(older.messages[0].id, 'em-long-1', 'the oldest mail is reachable');
  assert.equal(first.canReplyAddress, 'newest@x.test');

  await replyToConversation(h.db, { workspaceId: WS, uid: 'owner-1', conversationId: conv.id, text: 'Answering the latest.' });
  assert.equal(h.sent[h.sent.length - 1].to, 'newest@x.test', 'the reply targets the newest sender, not the oldest page');
});

test('the conversation list pages to older threads instead of hiding them', async () => {
  const h = await harness();
  for (let i = 1; i <= 55; i++) {
    const c = seedConversation({
      id: `emconv-p${i}`,
      lastMessageAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
    });
    await h.db.collection('emailConversations').doc(c.id).set(c);
  }
  const page1 = await listConversations(h.db, WS);
  assert.equal(page1.conversations.length, 50);
  assert.ok(page1.nextBefore);
  const page2 = await listConversations(h.db, WS, { before: page1.nextBefore! });
  assert.equal(page2.conversations.length, 5);
  assert.equal(page2.nextBefore, null);
  const ids = new Set([...page1.conversations, ...page2.conversations].map(c => c.id));
  assert.equal(ids.size, 55, 'every thread reachable exactly once across the pages');
});

test('a reply whose confirmation was lost replays its send intent instead of sending twice', async () => {
  const h = await harness();
  h.received.set('e1', {
    id: 'e1', from: 'A <a@x.test>', to: [ADDRESS], subject: 'Question', text: 'hi',
    headers: { 'message-id': '<mq@x.test>' },
  });
  const stored = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(stored.kind, 'stored');
  if (stored.kind !== 'stored') return;

  const keys: Array<string | undefined> = [];
  let calls = 0;
  setMailTransportForTests(async message => {
    calls++;
    keys.push(message.idempotencyKey);
    if (calls === 1) throw new Error('socket hangup before the answer');
    return { delivered: true, provider: 'test', messageId: 'provider-1' };
  });
  await assert.rejects(
    replyToConversation(h.db, { workspaceId: WS, uid: 'owner-1', conversationId: stored.conversationId, text: 'An answer.' }),
    (err: unknown) => err instanceof EmailInboxError && err.code === 'REPLY_SEND_UNKNOWN',
  );
  const mid = await getConversation(h.db, WS, stored.conversationId);
  assert.equal(mid.messages.filter(m => m.direction === 'out').length, 0, 'nothing stored from the unconfirmed attempt');

  await replyToConversation(h.db, { workspaceId: WS, uid: 'owner-1', conversationId: stored.conversationId, text: 'An answer.' });
  assert.equal(calls, 2);
  assert.ok(keys[0] && keys[0] === keys[1], 'the retry replayed the same idempotency key');
  const after = await getConversation(h.db, WS, stored.conversationId);
  assert.equal(after.messages.filter(m => m.direction === 'out').length, 1, 'exactly one outbound copy stored');
  const convRow = (await h.db.collection('emailConversations').doc(stored.conversationId).get()).data() as EmailConversationRecord;
  assert.equal(convRow.replyIntent ?? null, null, 'the intent is cleared after the confirmed send');
});

test('a definite provider refusal clears the reply intent, so an edited retry starts fresh', async () => {
  const h = await harness();
  h.received.set('e1', {
    id: 'e1', from: 'A <a@x.test>', to: [ADDRESS], subject: 'Question', text: 'hi',
    headers: { 'message-id': '<mr@x.test>' },
  });
  const stored = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(stored.kind, 'stored');
  if (stored.kind !== 'stored') return;

  const keys: Array<string | undefined> = [];
  let calls = 0;
  setMailTransportForTests(async message => {
    calls++;
    keys.push(message.idempotencyKey);
    if (calls === 1) throw new MailRejected('Resend', 422, 'invalid address');
    return { delivered: true, provider: 'test', messageId: 'provider-2' };
  });
  await assert.rejects(
    replyToConversation(h.db, { workspaceId: WS, uid: 'owner-1', conversationId: stored.conversationId, text: 'An answer.' }),
    (err: unknown) => err instanceof EmailInboxError && err.code === 'REPLY_REFUSED',
  );
  await replyToConversation(h.db, { workspaceId: WS, uid: 'owner-1', conversationId: stored.conversationId, text: 'Edited answer.' });
  assert.ok(keys[0] && keys[1] && keys[0] !== keys[1], 'the edited text went out under a fresh key');
});

test('two people fetching two files of one message at once keep both results', async () => {
  // SerialDb: transactions commit one at a time and a retried one re-reads, like the real database —
  // the re-read inside persist is what merges here (the immediate-write double cannot express it).
  const db = new SerialDb() as unknown as Harness['db'];
  await db.collection('workspaces').doc(WS).set({ id: WS, uid: 'owner-1', currency: 'USD', roles: {}, members: ['owner-1'] });
  await setEmailAddress(db, { workspaceId: WS, uid: 'owner-1', localPart: 'billing42' });
  const received = new Map<string, ResendReceivedEmail>([['e1', {
    id: 'e1', from: 'Stranger <s@elsewhere.test>', to: [ADDRESS], subject: 'Files', text: 'see attached',
    headers: {
      'message-id': '<mf2@x.test>',
      'authentication-results': 'mx.test; spf=fail smtp.mailfrom=a@x.test; dmarc=fail header.from=x.test',
    },
    attachments: [
      { id: 'att-a', filename: 'a.pdf', contentType: 'application/pdf', size: PDF.length },
      { id: 'att-b', filename: 'b.pdf', contentType: 'application/pdf', size: PDF.length },
    ],
  }]]);
  const client: ResendInboundClient = {
    async fetchReceived(emailId) { return received.get(emailId)!; },
    async fetchAttachmentBytes() { return PDF; },
  };
  const stored = await handleResendInboundEvent(db, notice('e1'), { client, saveDocument: async () => 'unused' });
  assert.equal(stored.kind, 'stored');
  if (stored.kind !== 'stored') return;

  let saves = 0;
  let release: (value?: void) => void = () => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const gatedSave: SaveInboundDocument = async dev => {
    saves++;
    if (saves === 2) release();
    await gate;
    return `doc-${dev.name}`;
  };
  const [a, b] = await Promise.all([
    refetchAttachment(db, WS, stored.messageId, 'att-a', { client, saveDocument: gatedSave }),
    refetchAttachment(db, WS, stored.messageId, 'att-b', { client, saveDocument: gatedSave }),
  ]);
  assert.equal(a.status, 'saved');
  assert.equal(b.status, 'saved');
  const row = (await db.collection('emailMessages').doc(stored.messageId).get()).data() as EmailMessageRecord;
  const byId = new Map(row.attachments.map(x => [x.id, x]));
  assert.equal(byId.get('att-a')?.status, 'saved');
  assert.equal(byId.get('att-b')?.status, 'saved');
  assert.ok(byId.get('att-a')?.documentId && byId.get('att-b')?.documentId, 'neither fetch erased the other');
});

test('clearing a link with null unlinks it; omitting the field leaves it alone', async () => {
  const h = await harness();
  await h.db.collection('customers').doc('cust-1').set({ id: 'cust-1', workspaceId: WS, name: 'Acme' });
  h.received.set('e1', {
    id: 'e1', from: 'A <a@x.test>', to: [ADDRESS], subject: 'Link me', text: 'hi',
    headers: { 'message-id': '<ml@x.test>' },
  });
  const stored = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(stored.kind, 'stored');
  if (stored.kind !== 'stored') return;

  const linked = await linkConversation(h.db, WS, stored.conversationId, { linkedCustomerId: 'cust-1' });
  assert.equal(linked.linkedCustomerId, 'cust-1');
  const untouched = await linkConversation(h.db, WS, stored.conversationId, {});
  assert.equal(untouched.linkedCustomerId, 'cust-1', 'an omitted field is not a change');
  const cleared = await linkConversation(h.db, WS, stored.conversationId, { linkedCustomerId: null });
  assert.equal(cleared.linkedCustomerId, null, 'an explicit null clears the link');
});

test('replies already sent do not consume the receiving flood allowance', async () => {
  const h = await harness();
  const nowIso = new Date().toISOString();
  for (let i = 0; i < 60; i++) {
    const out = seedMessage({ id: `em-out-${i}`, direction: 'out', conversationId: 'emconv-out', receivedAt: nowIso });
    await h.db.collection('emailMessages').doc(out.id).set(out);
  }
  h.received.set('e1', { id: 'e1', from: 'a@x.test', to: [ADDRESS], subject: 'Still arriving', text: 'hi', headers: { 'message-id': '<m1@x.test>' } });
  const outcome = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(outcome.kind, 'stored', 'sixty outbound rows must not stand in for sixty arrivals');
});

test('flood rank follows claim order even when the earlier claim finishes last', async () => {
  const h = await harness();
  h.received.set('ea', { id: 'ea', from: 'a@x.test', to: [ADDRESS], subject: 'A', text: 'a', headers: { 'message-id': '<ma@x.test>' } });
  h.received.set('eb', { id: 'eb', from: 'b@x.test', to: [ADDRESS], subject: 'B', text: 'b', headers: { 'message-id': '<mb@x.test>' } });
  let releaseB: (value?: void) => void = () => undefined;
  const gateB = new Promise<void>(resolve => { releaseB = resolve; });
  let signalB: (value?: void) => void = () => undefined;
  const bFetching = new Promise<void>(resolve => { signalB = resolve; });
  const client: ResendInboundClient = {
    async fetchReceived(emailId) {
      if (emailId === 'eb') { signalB(); await gateB; }
      return h.received.get(emailId)!;
    },
    fetchAttachmentBytes: h.client.fetchAttachmentBytes,
  };
  const deps = { client, saveDocument: h.saveDocument, floodLimitPerHour: 1 };
  const pendingB = handleResendInboundEvent(h.db, notice('eb'), deps);
  await bFetching;
  const outA = await handleResendInboundEvent(h.db, notice('ea'), deps);
  releaseB();
  const outB = await pendingB;
  assert.deepEqual([outA.kind, outB.kind].sort(), ['ignored', 'stored'], 'exactly one delivery takes the single slot');
  for (const outcome of [outA, outB]) if (outcome.kind === 'ignored') assert.equal(outcome.reason, 'flood_limited');
  assert.equal((await listConversations(h.db, WS)).conversations.length, 1);
});

test('pagination cursors carry ties: same-timestamp threads and messages are all reachable', async () => {
  const h = await harness();
  const stamp = '2026-01-01T00:00:00.000Z';
  for (let i = 1; i <= 51; i++) {
    const c = seedConversation({ id: `emconv-tie-${String(i).padStart(2, '0')}`, lastMessageAt: stamp, createdAt: stamp });
    await h.db.collection('emailConversations').doc(c.id).set(c);
  }
  const page1 = await listConversations(h.db, WS);
  assert.equal(page1.conversations.length, 50);
  assert.ok(page1.nextBefore);
  const page2 = await listConversations(h.db, WS, { before: page1.nextBefore! });
  assert.equal(page2.conversations.length, 1, 'the 51st tied thread is not skipped at the boundary');
  assert.equal(new Set([...page1.conversations, ...page2.conversations].map(c => c.id)).size, 51);

  const conv = seedConversation({ id: 'emconv-tied-thread' });
  await h.db.collection('emailConversations').doc(conv.id).set(conv);
  for (let i = 1; i <= 201; i++) {
    const msg = seedMessage({ id: `em-tied-${String(i).padStart(3, '0')}`, conversationId: conv.id, messageIdHeader: `tied-${i}@x.test`, receivedAt: stamp });
    await h.db.collection('emailMessages').doc(msg.id).set(msg);
  }
  const m1 = await getConversation(h.db, WS, conv.id);
  assert.equal(m1.messages.length, 200);
  const m2 = await getConversation(h.db, WS, conv.id, { before: m1.nextBefore! });
  assert.equal(m2.messages.length, 1, 'the 201st tied message is not skipped at the boundary');
  assert.equal(new Set([...m1.messages, ...m2.messages].map(m => m.id)).size, 201);
});

test("a reply goes to the sender's Reply-To when they gave one, not their From", async () => {
  const h = await harness();
  h.received.set('e1', {
    id: 'e1', from: 'No Reply <noreply@relay.test>', replyTo: 'Human <human@supplier.test>',
    to: [ADDRESS], subject: 'Contact form', text: 'hello', headers: { 'message-id': '<m1@relay.test>' },
  });
  const stored = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(stored.kind, 'stored');
  if (stored.kind !== 'stored') return;
  const detail = await getConversation(h.db, WS, stored.conversationId);
  assert.equal(detail.messages[0].replyTo, 'human@supplier.test');
  assert.equal(detail.canReplyAddress, 'human@supplier.test');
  await replyToConversation(h.db, { workspaceId: WS, uid: 'owner-1', conversationId: stored.conversationId, text: 'Thanks — got it.' });
  assert.equal(h.sent[h.sent.length - 1].to, 'human@supplier.test');
});

test('a replaced receiving address stays reserved: another business cannot claim it or receive its mail', async () => {
  const h = await harness();
  await setEmailAddress(h.db, { workspaceId: WS, uid: 'owner-1', localPart: 'newname1' });
  await assert.rejects(
    setEmailAddress(h.db, { workspaceId: OTHER_WS, uid: 'owner-2', localPart: 'billing42' }),
    /already uses that address name/,
    'the retired name is not free for the taking',
  );
  h.received.set('e1', { id: 'e1', from: 'a@x.test', to: [ADDRESS], subject: 'For the old name', text: 'hi', headers: { 'message-id': '<m1@x.test>' } });
  const outcome = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.deepEqual(outcome, { kind: 'ignored', reason: 'unknown_recipient' }, 'mail to a retired name is turned away, not quietly rehomed');
  assert.equal((await listConversations(h.db, WS)).conversations.length, 0);
  assert.equal((await listConversations(h.db, OTHER_WS)).conversations.length, 0);
  await setEmailAddress(h.db, { workspaceId: WS, uid: 'owner-1', localPart: 'billing42' });
  const back = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(back.kind, 'stored', 'the owner can take their own retired name back');
});

test('an inline picture kept with the message is reachable in the formatted view, resolved at serve time', async () => {
  const h = await harness();
  h.received.set('e1', {
    id: 'e1', from: 'Supplier <ap@supplier.example.test>', to: [ADDRESS], subject: 'Invoice',
    text: 'See the logo.', html: '<p>Invoice</p><img src="cid:logo1@x.test" alt="logo">',
    headers: { 'message-id': '<m1@x.test>' },
    attachments: [{ id: 'att-logo', filename: 'logo.png', contentType: 'image/png', contentDisposition: 'inline', contentId: '<logo1@x.test>', size: PNG.length }],
  });
  const stored = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(stored.kind, 'stored');
  if (stored.kind !== 'stored') return;
  const detail = await getConversation(h.db, WS, stored.conversationId);
  const attachment = detail.messages[0].attachments[0];
  assert.equal(attachment.status, 'with_message');
  assert.equal(attachment.contentId, 'logo1@x.test');
  assert.equal(h.saved.length, 0, 'an inline picture is not filed as a document');
  const off = await getMessageHtmlDocument(h.db, WS, stored.messageId, false);
  assert.ok(off.includes('data-lf-src="data:image/png;base64,'), 'kept bytes ride the inert attribute while pictures are off');
  assert.ok(!off.includes('cid:'), 'no sender-side reference survives serving');
  const on = await getMessageHtmlDocument(h.db, WS, stored.messageId, true);
  assert.ok(on.includes('src="data:image/png;base64,'), 'with pictures on, the kept picture shows');
  assert.ok(!on.includes('data-lf-src'), 'restored, not left inert');
});

test('a returning reply threads to the outbound RFC Message-ID, not the provider id', async () => {
  const h = await harness();
  setMailTransportForTests(async message => {
    h.sent.push(message);
    return { delivered: true, provider: 'test', messageId: 'api-uuid-1', rfcMessageId: '<sent-1@inbox.example.test>' };
  });
  h.received.set('e1', { id: 'e1', from: 'A <a@x.test>', to: [ADDRESS], subject: 'Invoice question', text: 'hi', headers: { 'message-id': '<m1@x.test>' } });
  const first = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(first.kind, 'stored');
  if (first.kind !== 'stored') return;
  const outbound = await replyToConversation(h.db, { workspaceId: WS, uid: 'owner-1', conversationId: first.conversationId, text: 'Answering.' });
  assert.equal(outbound.providerMessageId, 'api-uuid-1');
  assert.equal(outbound.messageIdHeader, 'sent-1@inbox.example.test');
  h.received.set('e2', {
    id: 'e2', from: 'A <a@x.test>', to: [ADDRESS], subject: 'Re: Invoice question', text: 'and thanks',
    headers: { 'message-id': '<m2@x.test>', 'in-reply-to': '<sent-1@inbox.example.test>' },
  });
  const second = await handleResendInboundEvent(h.db, notice('e2'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(second.kind, 'stored');
  if (second.kind !== 'stored') return;
  assert.equal(second.conversationId, first.conversationId, 'the returning reply joins the same thread');
});
