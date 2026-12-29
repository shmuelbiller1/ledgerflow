/**
 * K-35 email inbox replies, on the shared fake-mail harness (see helpers/emailInboxHarness.ts): a reply
 * goes out only when a person presses Send, under a stored intent key the provider honours, so an
 * unconfirmed answer replays instead of double-sending; a definite refusal clears the intent. Sends
 * count against the monthly email allowance and are metered even when unlinked, and saving links
 * patches the conversation row instead of replacing it over an in-flight intent. Split out of
 * `email-inbox-service.test.ts` (the 800-line lint ceiling). All mail is fake.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { MailRejected, setMailTransportForTests } from '../server/services/mailer';
import { SerialDb } from './helpers/commandTestUtils';
import {
  EmailInboxError, getConversation, handleResendInboundEvent, linkConversation, replyToConversation, setEmailAddress,
  type EmailConversationRecord,
} from '../areas/email/server/emailInboxService';
import { ADDRESS, PASS_AUTH, WS, harness, notice, seedConversation, seedMessage, type Harness } from './helpers/emailInboxHarness';

after(() => {
  delete process.env.RESEND_INBOUND_DOMAIN;
  setMailTransportForTests(null);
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

async function seedSentEvents(db: Harness['db'], count: number): Promise<void> {
  const month = new Date().toISOString().slice(0, 7);
  for (let i = 0; i < count; i++) {
    await db.collection('emailEvents').doc(`cap-${i}`).set({ workspaceId: WS, event: 'sent', timestamp: `${month}-01T00:00:00.000Z` });
  }
}

test('replies count against the monthly allowance, and every send is metered even unlinked', async () => {
  const h = await harness();
  h.received.set('e1', {
    id: 'e1', from: 'A <a@x.test>', to: [ADDRESS], subject: 'Question', text: 'hi',
    headers: { 'message-id': '<mq-meter@x.test>', 'authentication-results': PASS_AUTH },
  });
  const stored = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(stored.kind, 'stored');
  if (stored.kind !== 'stored') return;

  await replyToConversation(h.db, { workspaceId: WS, uid: 'owner-1', conversationId: stored.conversationId, text: 'Thanks, noted.' });
  const events = (await h.db.collection('emailEvents').where('workspaceId', '==', WS).where('event', '==', 'sent').get())
    .docs.map(doc => doc.data());
  assert.equal(events.length, 1, 'the unlinked reply was metered by workspace alone');
  assert.equal(events[0].recipient, 'a@x.test');
  assert.equal(events[0].documentId, undefined);

  // The free plan allows 50 sends a month: with the metered reply plus 49 more, the next fresh
  // reply is refused before anything goes out, and no intent is left behind.
  await h.db.collection('workspaces').doc(WS).set({ id: WS, uid: 'owner-1', currency: 'USD', plan: 'free', roles: {}, members: ['owner-1'] });
  await seedSentEvents(h.db, 49);
  const sentBefore = h.sent.length;
  await assert.rejects(
    replyToConversation(h.db, { workspaceId: WS, uid: 'owner-1', conversationId: stored.conversationId, text: 'One more?' }),
    (err: unknown) => err instanceof EmailInboxError && err.status === 402 && err.code === 'EMAIL_CAPACITY_EXCEEDED',
  );
  assert.equal(h.sent.length, sentBefore, 'nothing was sent past the cap');
  const convRow = (await h.db.collection('emailConversations').doc(stored.conversationId).get()).data() as EmailConversationRecord;
  assert.equal(convRow.replyIntent ?? null, null, 'no intent was left behind');
});

test('an accepted reply replayed after an unconfirmed answer is not refused at the cap', async () => {
  const h = await harness();
  h.received.set('e1', {
    id: 'e1', from: 'A <a@x.test>', to: [ADDRESS], subject: 'Question', text: 'hi',
    headers: { 'message-id': '<mq-replay-cap@x.test>', 'authentication-results': PASS_AUTH },
  });
  const stored = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(stored.kind, 'stored');
  if (stored.kind !== 'stored') return;

  let calls = 0;
  setMailTransportForTests(async () => {
    calls++;
    if (calls === 1) throw new Error('answer lost');
    return { delivered: true, provider: 'test', messageId: 'provider-replay-1' };
  });
  await assert.rejects(
    replyToConversation(h.db, { workspaceId: WS, uid: 'owner-1', conversationId: stored.conversationId, text: 'An answer.' }),
    (err: unknown) => err instanceof EmailInboxError && err.code === 'REPLY_SEND_UNKNOWN',
  );

  // The workspace hits its cap meanwhile: a fresh text would be refused, but the replay of the
  // already-accepted send must still land, or it would be stranded unconfirmed forever.
  await h.db.collection('workspaces').doc(WS).set({ id: WS, uid: 'owner-1', currency: 'USD', plan: 'free', roles: {}, members: ['owner-1'] });
  await seedSentEvents(h.db, 50);
  await replyToConversation(h.db, { workspaceId: WS, uid: 'owner-1', conversationId: stored.conversationId, text: 'An answer.' });
  assert.equal(calls, 2);
  const { messages } = await getConversation(h.db, WS, stored.conversationId);
  assert.equal(messages.filter(m => m.direction === 'out').length, 1, 'exactly one outbound copy stored');
});

test('saving links while a reply is in flight keeps the reply intent', async () => {
  // SerialDb: transactions commit one at a time, so the link save must patch onto the row as it
  // stands then — not replace the row it read before the intent landed.
  const db = new SerialDb() as unknown as Harness['db'];
  await db.collection('workspaces').doc(WS).set({ id: WS, uid: 'owner-1', currency: 'USD', roles: {}, members: ['owner-1'] });
  await setEmailAddress(db, { workspaceId: WS, uid: 'owner-1', localPart: 'billing42' });
  await db.collection('invoices').doc('inv-1').set({ workspaceId: WS });
  const conv = seedConversation({ id: 'emconv-linkrace' });
  await db.collection('emailConversations').doc(conv.id).set(conv);
  const intent = { key: 'emreply_race1', textHash: 'hash-1', uid: 'owner-1', createdAt: '2026-01-01T00:00:00.000Z' };
  const recordIntent = db.runTransaction(async tx => {
    const ref = db.collection('emailConversations').doc(conv.id);
    const current = (await tx.get(ref)).data() as EmailConversationRecord;
    tx.set(ref, { ...current, replyIntent: intent });
  });
  const linking = linkConversation(db, WS, conv.id, { linkedInvoiceId: 'inv-1' });
  const [linked] = await Promise.all([linking, recordIntent]);
  assert.equal(linked.linkedInvoiceId, 'inv-1');
  assert.equal(linked.replyIntent?.key, intent.key, 'the in-flight reply intent survived the link save');
});

test('two fresh replies racing at the cap: the reservation admits only one', async () => {
  const serial = new SerialDb();
  const db = serial as unknown as Harness['db'];
  await db.collection('workspaces').doc(WS).set({ id: WS, uid: 'owner-1', currency: 'USD', plan: 'free', roles: {}, members: ['owner-1'] });
  await setEmailAddress(db, { workspaceId: WS, uid: 'owner-1', localPart: 'billing42' });
  for (const [convId, header] of [['emconv-race-a', 'race-a@x.test'], ['emconv-race-b', 'race-b@x.test']] as const) {
    const conv = seedConversation({ id: convId });
    await db.collection('emailConversations').doc(conv.id).set(conv);
    const msg = seedMessage({ id: `em-${convId}`, conversationId: conv.id, messageIdHeader: header, from: { address: 'a@x.test', name: '' } });
    await db.collection('emailMessages').doc(msg.id).set(msg);
  }
  await seedSentEvents(db, 49);

  let calls = 0;
  let releaseFirst: () => void = () => undefined;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  let firstEntered: () => void = () => undefined;
  const inFlight = new Promise<void>(resolve => { firstEntered = resolve; });
  setMailTransportForTests(async () => {
    calls++;
    if (calls === 1) { firstEntered(); await firstGate; }
    return { delivered: true, provider: 'test', messageId: `provider-${calls}` };
  });

  const first = replyToConversation(db, { workspaceId: WS, uid: 'owner-1', conversationId: 'emconv-race-a', text: 'Reply A.' });
  await inFlight; // A's intent and allowance reservation committed; the provider has not answered
  await assert.rejects(
    replyToConversation(db, { workspaceId: WS, uid: 'owner-1', conversationId: 'emconv-race-b', text: 'Reply B.' }),
    (err: unknown) => err instanceof EmailInboxError && err.status === 402 && err.code === 'EMAIL_CAPACITY_EXCEEDED',
  );
  releaseFirst();
  await first;
  assert.equal(calls, 1, 'only the admitted reply reached the provider');
  const sentRows = serial.entries('emailEvents').filter(e => e.data.event === 'sent' && e.data.workspaceId === WS);
  assert.equal(sentRows.length, 50, '49 seeded plus the one reconciled reservation, never 51');
  const convB = (await db.collection('emailConversations').doc('emconv-race-b').get()).data() as EmailConversationRecord;
  assert.equal(convB.replyIntent ?? null, null, 'the refused reply left no intent behind');
});

test("one person's completed send does not clear another's pending retry intent", async () => {
  const h = await harness();
  h.received.set('e1', {
    id: 'e1', from: 'A <a@x.test>', to: [ADDRESS], subject: 'Question', text: 'hi',
    headers: { 'message-id': '<mq-two-senders@x.test>', 'authentication-results': PASS_AUTH },
  });
  const stored = await handleResendInboundEvent(h.db, notice('e1'), { client: h.client, saveDocument: h.saveDocument });
  assert.equal(stored.kind, 'stored');
  if (stored.kind !== 'stored') return;

  const keys: Array<string | undefined> = [];
  let calls = 0;
  let releaseA: () => void = () => undefined;
  const gateA = new Promise<void>(resolve => { releaseA = resolve; });
  let aEntered: () => void = () => undefined;
  const inFlightA = new Promise<void>(resolve => { aEntered = resolve; });
  setMailTransportForTests(async message => {
    calls++;
    keys.push(message.idempotencyKey);
    if (calls === 1) { aEntered(); await gateA; return { delivered: true, provider: 'test', messageId: 'provider-a' }; }
    if (calls === 2) throw new Error('answer lost');
    return { delivered: true, provider: 'test', messageId: 'provider-b-retry' };
  });

  const sendA = replyToConversation(h.db, { workspaceId: WS, uid: 'owner-1', conversationId: stored.conversationId, text: 'Answer from A.' });
  await inFlightA; // A's intent recorded, its provider answer still pending
  await assert.rejects(
    replyToConversation(h.db, { workspaceId: WS, uid: 'owner-2', conversationId: stored.conversationId, text: 'Answer from B.' }),
    (err: unknown) => err instanceof EmailInboxError && err.code === 'REPLY_SEND_UNKNOWN',
  );
  releaseA();
  await sendA; // A lands — but B's newer intent must survive for its safe retry
  const mid = (await h.db.collection('emailConversations').doc(stored.conversationId).get()).data() as EmailConversationRecord;
  assert.equal(mid.replyIntent?.key, keys[1], "B's pending intent survived A's completion");

  await replyToConversation(h.db, { workspaceId: WS, uid: 'owner-2', conversationId: stored.conversationId, text: 'Answer from B.' });
  assert.equal(keys[2], keys[1], "B's retry replayed its original provider key");
  const { messages } = await getConversation(h.db, WS, stored.conversationId);
  assert.equal(messages.filter(m => m.direction === 'out').length, 2, 'one outbound copy per person, no duplicates');
  const sentRows = (await h.db.collection('emailEvents').where('workspaceId', '==', WS).where('event', '==', 'sent').get()).docs;
  assert.equal(sentRows.length, 2, 'one metered row per send: reservations reconciled, none duplicated');
});
