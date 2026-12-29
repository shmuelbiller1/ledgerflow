import crypto from 'node:crypto';
import type { Firestore } from '../../../server/db/firestore';
import { MailRejected, isMailConfigured, sendMail } from '../../../server/services/mailer';
import { logEmailEvent } from '../../../server/services/documentEmailService';
import { redactForLogs } from '../../../lib/logRedaction';
import {
  EmailInboxError, REFUSAL_MESSAGES, activeResendInboundClient, addressesOf, assessAttachmentBytes, headerOf,
  isProviderGone, isStorageFull, keepInboundAttachment, parseSender, saveInboundDocument,
} from './emailInboxProvider';
import { knownIdentityClaims } from './emailInboxIdentity';
import type {
  EmailAttachmentRecord, ResendInboundClient, SaveInboundDocument,
} from './emailInboxProvider';

export type { EmailAttachmentRecord };

export { EmailInboxError, setResendInboundClientForTests } from './emailInboxProvider';
export type { ResendAttachmentRef, ResendInboundClient, ResendReceivedEmail, SaveInboundDocument } from './emailInboxProvider';
import {
  ancestorIdsOf, authFromResend, authWarningsOf, claimsKnownIdentity, hasProviderAuth,
  mentionsBankDetails, normalizeMessageId, parseAuthResults, parseReferences, replySubjectOf,
  type SenderAuthResults,
} from '../domain/emailThreading';
import { emailHtmlDocument, extractEmailLinks, sanitizeEmailHtml } from '../domain/emailHtml';

/**
 * The email inbox (K-35): one receiving address per workspace, mail fetched from Resend after its signed
 * "email received" notice, conversations grouped by Message-ID headers inside the workspace, kept files
 * filed as documents through `document.save` (like Gmail receipts in `gmailComposioService.ts`), and
 * replies sent only when a person presses Send. Nothing here posts, pays or changes a record, and mail can
 * never change bank details — there is no code path from this file to them.
 *
 * Mail text is data, never an instruction: these collections are intentionally absent from every assistant
 * read list, and no Flo/connected-app path reads them. A person may ask the assistant to draft a reply;
 * only the reply route below sends, and only on a person's explicit request.
 */

const ADDRESSES = 'workspaceEmailAddresses';
const CONVERSATIONS = 'emailConversations';
const MESSAGES = 'emailMessages';
const CLAIM_LEASE_MS = 5 * 60 * 1000;
const MAX_HTML_CHARS = 1_000_000;
const MAX_TEXT_CHARS = 256_000;

const sha256 = (value: string) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;

// ------------------------------------------------------------------ configuration

export function inboundDomain(env: NodeJS.ProcessEnv = process.env): string {
  return (env.RESEND_INBOUND_DOMAIN ?? '').trim().toLowerCase().replace(/^@/, '');
}

export interface EmailInboxConfiguration {
  domain: boolean;
  webhookSecret: boolean;
  sending: boolean;
}

export function emailInboxConfiguration(): EmailInboxConfiguration {
  return {
    domain: Boolean(inboundDomain()),
    webhookSecret: Boolean(process.env.RESEND_INBOUND_WEBHOOK_SECRET?.trim()),
    sending: isMailConfigured(),
  };
}

export const emailInboxConfigured = (config: EmailInboxConfiguration = emailInboxConfiguration()) =>
  config.domain && config.webhookSecret && Boolean(process.env.RESEND_API_KEY?.trim());

// ------------------------------------------------------------------ records

export interface EmailAddressRecord {
  id: string;
  workspaceId: string;
  localPart: string;
  domain: string;
  enabled: boolean;
  createdByUid: string;
  createdAt: string;
  updatedAt: string;
}

export interface EmailMessageRecord {
  id: string;
  workspaceId: string;
  conversationId: string;
  direction: 'in' | 'out';
  status: 'processing' | 'processed' | 'failed';
  resendEmailId?: string;
  messageIdHeader: string;
  inReplyTo: string;
  references: string[];
  from: { address: string; name: string };
  to: string[];
  cc: string[];
  subject: string;
  textBody: string;
  htmlBody: string;
  receivedAt: string;
  sentByUid?: string;
  providerMessageId?: string;
  auth: SenderAuthResults;
  warnings: string[];
  /** Http(s) links from the cleaned HTML, shown outside the sandboxed frame with their full address. */
  links: string[];
  attachments: EmailAttachmentRecord[];
  leaseToken?: string | null;
  processingStartedAt?: string | null;
}

export interface EmailConversationRecord {
  id: string;
  workspaceId: string;
  subject: string;
  snippet: string;
  lastFrom: string;
  lastMessageAt: string;
  createdAt: string;
  /** True while the newest inbound mail failed the sender checks (or pretends to be known): the thread stands in Suspicious. */
  suspicious?: boolean;
  /** A reply whose sending was not confirmed: its key is replayed on the next press, never sent twice. */
  replyIntent?: { key: string; textHash: string; uid: string; createdAt: string } | null;
  /** The CRM-ready party link (K-35): a customer id in this workspace, or null. */
  linkedCustomerId: string | null;
  linkedVendorId: string | null;
  linkedInvoiceId: string | null;
  linkedBillId: string | null;
}

/**
 * A safety limit, not a plan feature: one address taking more than this many emails in an hour is
 * recorded (subject-less stub, reason kept) but not read in — so a flood cannot fill the inbox or
 * switch Resend's route off. Counted in the database on every delivery.
 */
export const MAX_MESSAGES_PER_ADDRESS_PER_HOUR = 60;

// ------------------------------------------------------------------ the address

export function randomLocalPart(): string {
  return `bbg-${crypto.randomBytes(9).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

const LOCAL_PART = /^[a-z0-9][a-z0-9._-]{2,39}$/;

export function normalizeLocalPart(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!LOCAL_PART.test(value)) {
    throw new EmailInboxError(400, 'The address name needs 3–40 letters, numbers, dots, underscores or hyphens, and must start with a letter or number.', 'INVALID_LOCAL_PART');
  }
  return value;
}

async function addressRecord(db: Firestore, workspaceId: string): Promise<EmailAddressRecord | null> {
  const row = (await db.collection(ADDRESSES).doc(workspaceId).get()).data() as EmailAddressRecord | undefined;
  return row && row.workspaceId === workspaceId ? row : null;
}

export async function emailAddressStatus(db: Firestore, workspaceId: string) {
  const record = await addressRecord(db, workspaceId);
  const domain = inboundDomain();
  return {
    configuration: emailInboxConfiguration(),
    address: record && domain ? `${record.localPart}@${domain}` : null,
    localPart: record?.localPart ?? null,
    enabled: Boolean(record?.enabled),
    domain: domain || null,
  };
}

/** The owner replaces the address (a fresh random name, or one they choose) and turns receiving back on. */
export async function setEmailAddress(db: Firestore, input: { workspaceId: string; uid: string; localPart?: string }): Promise<EmailAddressRecord> {
  const domain = inboundDomain();
  if (!domain) throw new EmailInboxError(503, 'Email receiving is not set up on this server yet (its domain is missing).', 'INBOX_NOT_CONFIGURED');
  const localPart = input.localPart !== undefined ? normalizeLocalPart(input.localPart) : randomLocalPart();
  const clash = await db.collection(ADDRESSES).where('localPart', '==', localPart).limit(2).get();
  if (clash.docs.some(doc => String(doc.id) !== input.workspaceId)) {
    throw new EmailInboxError(409, 'Another business already uses that address name. Choose a different one.', 'ADDRESS_TAKEN');
  }
  const now = new Date().toISOString();
  const previous = await addressRecord(db, input.workspaceId);
  const record: EmailAddressRecord = {
    id: input.workspaceId,
    workspaceId: input.workspaceId,
    localPart,
    domain,
    enabled: true,
    createdByUid: previous?.createdByUid ?? input.uid,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };
  await db.collection(ADDRESSES).doc(input.workspaceId).set(record);
  return record;
}

export async function setEmailAddressEnabled(db: Firestore, workspaceId: string, enabled: boolean): Promise<EmailAddressRecord> {
  const record = await addressRecord(db, workspaceId);
  if (!record) throw new EmailInboxError(404, 'This business has no email address yet.', 'ADDRESS_NOT_FOUND');
  const next = { ...record, enabled, updatedAt: new Date().toISOString() };
  await db.collection(ADDRESSES).doc(workspaceId).set(next);
  return next;
}

async function resolveRecipientWorkspace(db: Firestore, recipient: string): Promise<{ workspaceId: string; record: EmailAddressRecord } | null> {
  const domain = inboundDomain();
  const at = recipient.lastIndexOf('@');
  if (!domain || at < 1) return null;
  const localPart = recipient.slice(0, at).trim().toLowerCase();
  const host = recipient.slice(at + 1).trim().toLowerCase();
  if (host !== domain) return null;
  const found = await db.collection(ADDRESSES).where('localPart', '==', localPart).limit(2).get();
  if (found.docs.length !== 1) return null;
  const record = found.docs[0].data() as EmailAddressRecord;
  if (!record.enabled || record.domain !== domain || record.localPart !== localPart) return null;
  return { workspaceId: record.workspaceId, record };
}

// ------------------------------------------------------------------ ingest

export type InboundOutcome =
  | { kind: 'stored'; messageId: string; conversationId: string }
  | { kind: 'deduplicated'; messageId: string }
  | { kind: 'in_flight'; messageId: string }
  | { kind: 'ignored'; reason: string };

async function claimMessage(
  db: Firestore,
  seed: Pick<EmailMessageRecord, 'id' | 'workspaceId' | 'resendEmailId' | 'receivedAt'>,
  now: Date,
): Promise<{ kind: 'claimed'; leaseToken: string } | { kind: 'already_processed' | 'in_flight'; messageId: string }> {
  const leaseToken = newId('emlease');
  const nowIso = now.toISOString();
  const cutoffIso = new Date(now.getTime() - CLAIM_LEASE_MS).toISOString();
  return db.runTransaction(async tx => {
    const ref = db.collection(MESSAGES).doc(seed.id);
    const current = (await tx.get(ref)).data() as EmailMessageRecord | undefined;
    if (!current) {
      tx.set(ref, {
        ...seed, conversationId: '', direction: 'in', status: 'processing',
        messageIdHeader: '', inReplyTo: '', references: [], from: { address: '', name: '' },
        to: [], cc: [], subject: '', textBody: '', htmlBody: '', auth: { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' },
        warnings: [], links: [], attachments: [], leaseToken, processingStartedAt: nowIso,
      });
      return { kind: 'claimed' as const, leaseToken };
    }
    if (current.status === 'processed') return { kind: 'already_processed' as const, messageId: seed.id };
    if (current.status === 'processing' && (current.processingStartedAt ?? '') > cutoffIso) {
      return { kind: 'in_flight' as const, messageId: seed.id };
    }
    tx.set(ref, { ...current, status: 'processing', leaseToken, processingStartedAt: nowIso });
    return { kind: 'claimed' as const, leaseToken };
  });
}

/**
 * A delivery is finished only when the message and its conversation land together: one transaction,
 * so a failed conversation write can never leave the mail marked processed and invisible (a redelivery
 * then reclaims the claim instead of deduplicating into nothing). `conversation` is null for recorded
 * stubs — recipient mismatch and the flood limit — which belong to no thread.
 */
async function finalizeInboundMessage(
  db: Firestore,
  message: EmailMessageRecord,
  leaseToken: string,
  conversation: EmailConversationRecord | null,
): Promise<boolean> {
  return db.runTransaction(async tx => {
    // Every read before every write, as the transaction layer requires.
    const ref = db.collection(MESSAGES).doc(message.id);
    const current = (await tx.get(ref)).data() as EmailMessageRecord | undefined;
    if (!current || current.status !== 'processing' || current.leaseToken !== leaseToken) return false;
    const convRef = conversation ? db.collection(CONVERSATIONS).doc(conversation.id) : null;
    const existing = convRef ? (await tx.get(convRef)).data() as EmailConversationRecord | undefined : undefined;
    if (conversation && existing && existing.workspaceId !== message.workspaceId) {
      throw new Error('Conversation belongs to another workspace');
    }
    tx.set(ref, { ...message, status: 'processed', leaseToken: null, processingStartedAt: null });
    if (conversation && convRef) {
      tx.set(convRef, existing ? {
        ...existing, snippet: conversation.snippet, lastFrom: conversation.lastFrom,
        lastMessageAt: conversation.lastMessageAt, suspicious: conversation.suspicious,
      } : conversation);
    }
    return true;
  });
}

async function findConversationForAncestors(db: Firestore, workspaceId: string, ancestors: string[]): Promise<string | null> {
  for (const ancestor of ancestors.slice(0, 10)) {
    const found = await db.collection(MESSAGES).where('workspaceId', '==', workspaceId).where('messageIdHeader', '==', ancestor).limit(1).get();
    const hit = found.docs[0]?.data() as EmailMessageRecord | undefined;
    if (hit?.conversationId) return hit.conversationId;
  }
  return null;
}

export async function handleResendInboundEvent(
  db: Firestore,
  payload: unknown,
  deps: { client?: ResendInboundClient; saveDocument?: SaveInboundDocument; now?: () => Date; floodLimitPerHour?: number } = {},
): Promise<InboundOutcome> {
  const nowFn = deps.now ?? (() => new Date());
  const record = payload && typeof payload === 'object' ? payload as Record<string, unknown> : null;
  const data = record?.data && typeof record.data === 'object' ? record.data as Record<string, unknown> : null;
  const emailId = typeof data?.email_id === 'string' ? data.email_id.trim() : '';
  // Envelope recipients too: a forwarded email's To header still names the original person, not this address.
  const recipients = [...addressesOf(data?.to), ...addressesOf(data?.received_for)];
  if (!emailId || recipients.length === 0) return { kind: 'ignored', reason: 'malformed_notice' };

  // Every addressed workspace takes its own copy: one mail to two businesses is delivered to both, each
  // under its own per-workspace claim, so a replay deduplicates per workspace instead of the second
  // recipient silently never receiving anything.
  const resolvedByWorkspace = new Map<string, { workspaceId: string; record: EmailAddressRecord }>();
  for (const recipient of recipients) {
    const resolved = await resolveRecipientWorkspace(db, recipient);
    if (resolved) resolvedByWorkspace.set(resolved.workspaceId, resolved);
  }
  if (resolvedByWorkspace.size === 0) return { kind: 'ignored', reason: 'unknown_recipient' };

  const outcomes: InboundOutcome[] = [];
  for (const resolved of resolvedByWorkspace.values()) {
    outcomes.push(await ingestForWorkspace(db, resolved, emailId, deps, nowFn));
  }
  // Any in-flight copy asks Resend to retry the whole delivery; stored copies deduplicate on the retry.
  const inFlight = outcomes.find(outcome => outcome.kind === 'in_flight');
  if (inFlight) return inFlight;
  return outcomes.find(outcome => outcome.kind === 'stored')
    ?? outcomes.find(outcome => outcome.kind === 'deduplicated')
    ?? outcomes[0];
}

/**
 * Claim stamps never repeat within the process and never go backwards, so flood admission ranks
 * deliveries in arrival order even when several land inside the same millisecond (the id breaks any
 * remaining tie between processes).
 */
let lastClaimStampMs = 0;
function claimTimestamp(nowFn: () => Date): string {
  const ms = Math.max(nowFn().getTime(), lastClaimStampMs + 1);
  lastClaimStampMs = ms;
  return new Date(ms).toISOString();
}

/** One workspace's copy of a delivery: claim, read from Resend, judge, keep — under that workspace only. */
async function ingestForWorkspace(
  db: Firestore,
  resolved: { workspaceId: string; record: EmailAddressRecord },
  emailId: string,
  deps: { client?: ResendInboundClient; saveDocument?: SaveInboundDocument; floodLimitPerHour?: number },
  nowFn: () => Date,
): Promise<InboundOutcome> {
  const { workspaceId } = resolved;
  const ourAddress = `${resolved.record.localPart}@${resolved.record.domain}`;

  const messageId = `em_${sha256(`${workspaceId}\u001f${emailId}`).slice(0, 40)}`;
  const claimedAt = claimTimestamp(nowFn);
  const claim = await claimMessage(db, { id: messageId, workspaceId, resendEmailId: emailId, receivedAt: claimedAt }, nowFn());
  if (claim.kind !== 'claimed') return { kind: claim.kind === 'already_processed' ? 'deduplicated' : 'in_flight', messageId };
  const leaseToken = claim.leaseToken;

  const client = activeResendInboundClient(deps.client);
  const saveDocument = deps.saveDocument ?? saveInboundDocument;
  const stubMessage = (): EmailMessageRecord => ({
    id: messageId, workspaceId, conversationId: '', direction: 'in', status: 'processed', resendEmailId: emailId,
    messageIdHeader: '', inReplyTo: '', references: [], from: { address: '', name: '' }, to: [], cc: [],
    subject: '', textBody: '', htmlBody: '', receivedAt: nowFn().toISOString(),
    auth: { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' }, warnings: [], links: [], attachments: [],
  });
  try {
    const fetched = await client.fetchReceived(emailId);
    const fetchedRecipients = [...addressesOf(fetched.to), ...addressesOf(fetched.cc), ...addressesOf(fetched.bcc), ...addressesOf(fetched.receivedFor)];
    if (fetchedRecipients.length > 0 && !fetchedRecipients.includes(ourAddress)) {
      // The notice named our address but the fetched mail does not: trust neither, keep nothing.
      await finalizeInboundMessage(db, { ...stubMessage(), warnings: ['recipient_mismatch'] }, leaseToken, null).catch(() => undefined);
      return { kind: 'ignored', reason: 'recipient_mismatch' };
    }

    // One address may not flood a business: past the hourly safety limit the delivery is recorded
    // (a stub carrying the reason) and answered 2xx, so Resend neither retries it nor switches the route off.
    // Admission is by rank, not by head-count: of everything in the hour, the first `floodLimit`
    // deliveries by (receivedAt, id) are read in. Two deliveries racing for the last slot both see the
    // full hour, but the later-ranked one alone stands down — the earlier is kept, never both discarded.
    const floodLimit = deps.floodLimitPerHour ?? MAX_MESSAGES_PER_ADDRESS_PER_HOUR;
    if (floodLimit > 0) {
      const cutoffIso = new Date(nowFn().getTime() - 3_600_000).toISOString();
      const recent = await db.collection(MESSAGES).where('workspaceId', '==', workspaceId)
        .where('receivedAt', '>=', cutoffIso).orderBy('receivedAt', 'asc').limit(floodLimit + 2).get();
      const ahead = recent.docs.filter(doc => {
        const row = doc.data() as EmailMessageRecord;
        return row.id !== messageId && (row.receivedAt < claimedAt || (row.receivedAt === claimedAt && row.id < messageId));
      }).length;
      if (ahead >= floodLimit) {
        await finalizeInboundMessage(db, { ...stubMessage(), warnings: ['flood_limited'] }, leaseToken, null).catch(() => undefined);
        return { kind: 'ignored', reason: 'flood_limited' };
      }
    }

    const headers = fetched.headers ?? {};
    const inReplyTo = normalizeMessageId(headerOf(headers, 'in-reply-to'));
    const references = parseReferences(headerOf(headers, 'references'));
    const ownHeaderId = normalizeMessageId(fetched.messageId || headerOf(headers, 'message-id')) || `${emailId}@resend.inbound`;
    const ancestors = ancestorIdsOf(inReplyTo, references);
    const existingConversationId = await findConversationForAncestors(db, workspaceId, ancestors);
    const conversationId = existingConversationId ?? newId('emconv');

    const from = parseSender(fetched.from);
    const subject = (fetched.subject ?? '').trim().slice(0, 500) || '(no subject)';
    const textBody = (fetched.text ?? '').slice(0, MAX_TEXT_CHARS);
    const htmlBody = sanitizeEmailHtml((fetched.html ?? '').slice(0, MAX_HTML_CHARS));
    // The sender check is Resend's own verdict, computed by the receiving server — the message cannot
    // forge it. The carried Authentication-Results header is only a fallback for mail stored before
    // Resend recorded its verdicts.
    const auth = hasProviderAuth(fetched.authentication)
      ? authFromResend(fetched.authentication)
      : parseAuthResults(headerOf(headers, 'authentication-results'));
    const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() as { uid?: string; name?: string; members?: unknown } | undefined;
    const ownerUid = String(workspace?.uid ?? '');
    const warnings: string[] = [...authWarningsOf(auth)];
    // A sender who fails the checks is suspicious on its own; one who also claims to be this business,
    // one of its people or a known supplier is called out first and plainly, and his files are held.
    const impostor = claimsKnownIdentity({
      fromName: from.name, fromAddress: from.address, auth,
      known: await knownIdentityClaims(db, workspaceId, workspace),
    });
    if (impostor) warnings.unshift('sender_impostor');
    const suspicious = impostor || warnings.includes('sender_auth_failed');
    const senderUnverified = warnings.length > 0;
    const htmlText = htmlBody.replace(/<[^>]+>/g, ' ');
    if (mentionsBankDetails(`${subject}\n${textBody}\n${htmlText}`)) warnings.push('bank_details_mentioned');
    if (existingConversationId && senderUnverified) warnings.push('unverified_joined_conversation');
    const links = extractEmailLinks(htmlBody);
    const attachments: EmailAttachmentRecord[] = [];
    const refs = fetched.attachments ?? [];
    for (const [index, ref] of refs.entries()) {
      attachments.push(await keepInboundAttachment({ client, saveDocument, workspaceId, ownerUid, emailId, ref, index, suspicious }));
    }

    const receivedAt = nowFn().toISOString();
    const message: EmailMessageRecord = {
      id: messageId, workspaceId, conversationId, direction: 'in', status: 'processed', resendEmailId: emailId,
      messageIdHeader: ownHeaderId, inReplyTo, references,
      from, to: addressesOf(fetched.to), cc: addressesOf(fetched.cc),
      subject, textBody, htmlBody, receivedAt, auth, warnings, links, attachments,
    };
    const snippetSource = textBody.replace(/\s+/g, ' ').trim();
    const conversation: EmailConversationRecord = {
      id: conversationId, workspaceId, subject, suspicious,
      snippet: snippetSource.slice(0, 160),
      lastFrom: from.address || from.name,
      lastMessageAt: receivedAt,
      createdAt: receivedAt,
      linkedCustomerId: null, linkedVendorId: null, linkedInvoiceId: null, linkedBillId: null,
    };
    // Message and conversation commit together (see finalizeInboundMessage) — either both are
    // visible, or the claim stays reclaimable and the redelivery can take the mail again.
    const finalized = await finalizeInboundMessage(db, message, leaseToken, conversation);
    if (!finalized) return { kind: 'in_flight', messageId };
    return { kind: 'stored', messageId, conversationId };
  } catch (err) {
    // A failed take is retryable: mark the claim failed (reclaimable at once) and let the route answer 500.
    await db.runTransaction(async tx => {
      const ref = db.collection(MESSAGES).doc(messageId);
      const current = (await tx.get(ref)).data() as EmailMessageRecord | undefined;
      if (current?.status === 'processing' && current.leaseToken === leaseToken) {
        tx.set(ref, { ...current, status: 'failed', leaseToken: null, processingStartedAt: null });
      }
    }).catch(() => undefined);
    throw err;
  }
}

// ------------------------------------------------------------------ reading, linking, replying

export interface ConversationPage {
  conversations: EmailConversationRecord[];
  /** Pass as `before` for the next older screenful; null when the oldest mail is already showing. */
  nextBefore: string | null;
}

/** Newest first, one screenful at a time; `before` (a row's lastMessageAt) reaches the older threads. */
export async function listConversations(
  db: Firestore,
  workspaceId: string,
  options: { limit?: number; before?: string } = {},
): Promise<ConversationPage> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  let query = db.collection(CONVERSATIONS).where('workspaceId', '==', workspaceId);
  if (options.before) query = query.where('lastMessageAt', '<', options.before);
  const snap = await query.orderBy('lastMessageAt', 'desc').limit(limit + 1).get();
  const rows = snap.docs
    .map(doc => doc.data() as EmailConversationRecord)
    .filter(row => row.workspaceId === workspaceId);
  const conversations = rows.slice(0, limit);
  return {
    conversations,
    nextBefore: rows.length > limit ? conversations[conversations.length - 1]?.lastMessageAt ?? null : null,
  };
}

async function conversationRow(db: Firestore, workspaceId: string, conversationId: string): Promise<EmailConversationRecord> {
  const row = (await db.collection(CONVERSATIONS).doc(conversationId).get()).data() as EmailConversationRecord | undefined;
  if (!row || row.workspaceId !== workspaceId) throw new EmailInboxError(404, 'That conversation is not in this workspace.', 'NOT_FOUND');
  return row;
}

/** The newest inbound mail with a usable sender address, whatever page of the thread is showing. */
async function latestInboundMessage(db: Firestore, workspaceId: string, conversationId: string): Promise<EmailMessageRecord | null> {
  const snap = await db.collection(MESSAGES).where('workspaceId', '==', workspaceId)
    .where('conversationId', '==', conversationId).where('direction', '==', 'in')
    .orderBy('receivedAt', 'desc').limit(5).get();
  return snap.docs.map(doc => doc.data() as EmailMessageRecord)
    .find(row => row.workspaceId === workspaceId && row.status === 'processed' && row.from.address) ?? null;
}

/**
 * One screenful of a thread, oldest first for reading; `before` (a message's receivedAt) walks to the
 * older screenfuls, so a thread of any length stays reachable and the reply target below never depends
 * on which page happens to be loaded. `canReplyAddress` is that target's address, or null.
 */
export async function getConversation(
  db: Firestore,
  workspaceId: string,
  conversationId: string,
  options: { before?: string; limit?: number } = {},
) {
  const conversation = await conversationRow(db, workspaceId, conversationId);
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 200);
  let query = db.collection(MESSAGES).where('workspaceId', '==', workspaceId).where('conversationId', '==', conversationId);
  if (options.before) query = query.where('receivedAt', '<', options.before);
  const snap = await query.orderBy('receivedAt', 'desc').limit(limit + 1).get();
  const rows = snap.docs.map(doc => doc.data() as EmailMessageRecord)
    .filter(row => row.workspaceId === workspaceId && row.status === 'processed');
  const page = rows.slice(0, limit);
  const latestInbound = await latestInboundMessage(db, workspaceId, conversationId);
  return {
    conversation,
    messages: [...page].reverse(),
    nextBefore: rows.length > limit ? page[page.length - 1]?.receivedAt ?? null : null,
    canReplyAddress: latestInbound?.from.address ?? null,
  };
}

export async function getMessageHtmlDocument(db: Firestore, workspaceId: string, messageId: string, allowExternalImages: boolean): Promise<string> {
  const row = (await db.collection(MESSAGES).doc(messageId).get()).data() as EmailMessageRecord | undefined;
  if (!row || row.workspaceId !== workspaceId || row.status !== 'processed') {
    throw new EmailInboxError(404, 'That message is not in this workspace.', 'NOT_FOUND');
  }
  return emailHtmlDocument(row.htmlBody || '', { allowExternalImages });
}

const LINK_TARGETS = [
  ['linkedCustomerId', 'customers', 'customer'],
  ['linkedVendorId', 'vendors', 'vendor'],
  ['linkedInvoiceId', 'invoices', 'invoice'],
  ['linkedBillId', 'bills', 'bill'],
] as const;

export async function linkConversation(
  db: Firestore,
  workspaceId: string,
  conversationId: string,
  links: Partial<Record<string, string | null>>,
): Promise<EmailConversationRecord> {
  const conversation = await conversationRow(db, workspaceId, conversationId);
  const next: EmailConversationRecord = { ...conversation };
  for (const [field, collection, label] of LINK_TARGETS) {
    if (!(field in links)) continue;
    const value = links[field];
    if (value === undefined) continue; // the route sends every field; absent means "not part of this change"
    if (value === null || value === '') {
      next[field] = null;
      continue;
    }
    const target = (await db.collection(collection).doc(String(value)).get()).data() as { workspaceId?: string } | undefined;
    if (!target || target.workspaceId !== workspaceId) {
      throw new EmailInboxError(400, `That ${label} is not in this workspace.`, 'LINK_TARGET_NOT_FOUND');
    }
    next[field] = String(value);
  }
  await db.collection(CONVERSATIONS).doc(conversationId).set(next);
  return next;
}

/**
 * The one send path: a person pressed Send in the inbox screen. Thread headers point at the latest
 * inbound message (asked for directly, so a thread longer than one screenful still replies to its
 * newest sender); the outbound copy joins the same conversation, and when the conversation is linked
 * to an invoice or bill the send also lands in that record's existing email log, so the reply shows there.
 *
 * Sending is intent-first: a key for this exact text is stored on the conversation before the provider
 * is called, and the provider is asked to honour it. If its answer is lost — or our own writes fail
 * after it accepted — the next press replays the same key and gets the original send back instead of a
 * second copy. A definite refusal (the provider said no) clears the intent; an unconfirmed outcome
 * keeps it and says so, which is what makes the retry safe.
 */
export async function replyToConversation(
  db: Firestore,
  input: { workspaceId: string; uid: string; conversationId: string; text: string; subject?: string },
): Promise<EmailMessageRecord> {
  const conversation = await conversationRow(db, input.workspaceId, input.conversationId);
  const lastInbound = await latestInboundMessage(db, input.workspaceId, input.conversationId);
  if (!lastInbound) throw new EmailInboxError(409, 'There is no inbound email in this conversation to reply to.', 'NOTHING_TO_REPLY_TO');
  if (!isMailConfigured()) {
    throw new EmailInboxError(503, 'Sending email is not set up on this server yet.', 'EMAIL_NOT_CONFIGURED');
  }
  const ownerAddress = await addressRecord(db, input.workspaceId);
  const domain = inboundDomain();
  const fromAddress = ownerAddress?.enabled && domain ? `${ownerAddress.localPart}@${domain}` : undefined;
  // Replies go back to this business's receiving address, set even while the address is switched off,
  // so a person's answer still lands in the inbox once it is turned on again.
  const replyToAddress = ownerAddress && domain ? `${ownerAddress.localPart}@${domain}` : undefined;
  const subject = (input.subject?.trim() || replySubjectOf(lastInbound.subject)).slice(0, 500);
  const parentId = lastInbound.messageIdHeader;
  const references = [...new Set([...lastInbound.references, ...(parentId ? [parentId] : [])])].slice(-80);
  const headers: Record<string, string> = {};
  if (parentId) headers['In-Reply-To'] = `<${parentId}>`;
  if (references.length) headers.References = references.map(id => `<${id}>`).join(' ');

  const textHash = sha256(`${input.text}\u001f${subject}\u001f${lastInbound.from.address}`);
  const intent = await db.runTransaction(async tx => {
    const ref = db.collection(CONVERSATIONS).doc(conversation.id);
    const current = (await tx.get(ref)).data() as EmailConversationRecord | undefined;
    if (!current || current.workspaceId !== input.workspaceId) {
      throw new EmailInboxError(404, 'That conversation is not in this workspace.', 'NOT_FOUND');
    }
    const existing = current.replyIntent;
    if (existing && existing.textHash === textHash && existing.uid === input.uid) {
      return { key: existing.key, base: current };
    }
    const fresh = { key: newId('emreply'), textHash, uid: input.uid, createdAt: new Date().toISOString() };
    tx.set(ref, { ...current, replyIntent: fresh });
    return { key: fresh.key, base: current };
  });

  let result: Awaited<ReturnType<typeof sendMail>>;
  try {
    result = await sendMail({
      from: fromAddress,
      to: lastInbound.from.address,
      subject,
      html: `<p>${input.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</p>`,
      text: input.text,
      replyTo: replyToAddress,
      headers,
      idempotencyKey: intent.key,
    });
  } catch (err) {
    if (err instanceof MailRejected && err.notSent) {
      // The provider definitely did not take it: clear the intent so an edited retry starts fresh.
      await db.runTransaction(async tx => {
        const ref = db.collection(CONVERSATIONS).doc(conversation.id);
        const current = (await tx.get(ref)).data() as EmailConversationRecord | undefined;
        if (current?.replyIntent?.key === intent.key) tx.set(ref, { ...current, replyIntent: null });
      }).catch(() => undefined);
      throw new EmailInboxError(502, 'The mail provider refused to send that reply. Edit it and try again.', 'REPLY_REFUSED');
    }
    // Unconfirmed: the provider may well have taken it. The intent stays, so the next press replays its key.
    throw new EmailInboxError(502, 'We could not confirm whether that reply was sent. Pressing Send again will not send it twice.', 'REPLY_SEND_UNKNOWN');
  }

  const receivedAt = new Date().toISOString();
  const outbound: EmailMessageRecord = {
    id: newId('emout'), workspaceId: input.workspaceId, conversationId: conversation.id, direction: 'out', status: 'processed',
    messageIdHeader: result.messageId ?? newId('sent'),
    inReplyTo: parentId, references,
    from: { address: fromAddress ?? '', name: '' },
    to: [lastInbound.from.address], cc: [],
    subject, textBody: input.text, htmlBody: '', receivedAt,
    sentByUid: input.uid, providerMessageId: result.messageId,
    auth: { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' }, warnings: [], links: [], attachments: [],
  };
  // The outbound copy and the cleared intent land together: a failure here leaves the intent in place,
  // so the retry replays the provider key and arrives at this same store step, not at a second send.
  await db.runTransaction(async tx => {
    const ref = db.collection(CONVERSATIONS).doc(conversation.id);
    const current = (await tx.get(ref)).data() as EmailConversationRecord | undefined;
    tx.set(db.collection(MESSAGES).doc(outbound.id), outbound);
    tx.set(ref, { ...(current ?? intent.base), lastMessageAt: receivedAt, replyIntent: null });
  });

  const linked = intent.base.linkedInvoiceId
    ? { documentType: 'invoice', documentId: intent.base.linkedInvoiceId }
    : intent.base.linkedBillId ? { documentType: 'bill', documentId: intent.base.linkedBillId } : null;
  if (linked && result.messageId) {
    // The reply is sent and stored; a failed log write must not tell the person it failed (their retry
    // would then be a second send) — it is reported to the server log instead.
    await logEmailEvent(db, {
      event: 'sent', workspaceId: input.workspaceId, ...linked,
      recipient: lastInbound.from.address, messageId: result.messageId, subject,
    }).catch(err => console.error('[Email inbox reply log]', redactForLogs(err instanceof Error ? err.message : String(err))));
  }
  return outbound;
}

/**
 * A person fetches a file again (AI #1): the email and its words are already saved. Two kinds may be
 * fetched, both only on a person's press: a file held back because the sender failed the identity
 * checks (`not_fetched` — nothing was downloaded until now), and a file whose download hiccuped or
 * whose keeping ran out of storage (`download_failed`, `storage_full`). Either way the bytes go
 * through the same shared check as a new arrival; a content refusal is final — it comes back refused
 * with its reason and does not stay fetchable, and no path here offers a "get it anyway" override.
 */
export async function refetchAttachment(
  db: Firestore,
  workspaceId: string,
  messageId: string,
  attachmentId: string,
  deps: { client?: ResendInboundClient; saveDocument?: SaveInboundDocument } = {},
): Promise<EmailAttachmentRecord> {
  const row = (await db.collection(MESSAGES).doc(messageId).get()).data() as EmailMessageRecord | undefined;
  if (!row || row.workspaceId !== workspaceId || row.status !== 'processed') {
    throw new EmailInboxError(404, 'That message is not in this workspace.', 'NOT_FOUND');
  }
  const attachment = row.attachments.find(candidate => candidate.id === attachmentId);
  if (!attachment) throw new EmailInboxError(404, 'That file is not on this email.', 'ATTACHMENT_NOT_FOUND');
  const fetchable = attachment.status === 'not_fetched'
    || (attachment.status === 'refused' && ['download_failed', 'storage_full'].includes(attachment.refusal ?? ''));
  if (!fetchable) {
    throw new EmailInboxError(409, 'This file does not need fetching again.', 'NOT_REFETCHABLE');
  }
  const emailId = row.resendEmailId ?? '';
  if (!emailId) throw new EmailInboxError(409, 'This email cannot be fetched from the mail provider again.', 'NOT_REFETCHABLE');

  // Merge into the row as it stands now, inside a transaction: two people fetching two files of the
  // same message at once must not erase each other's result with a stale whole-row write.
  const persist = async (next: EmailAttachmentRecord): Promise<EmailAttachmentRecord> => {
    await db.runTransaction(async tx => {
      const ref = db.collection(MESSAGES).doc(messageId);
      const current = (await tx.get(ref)).data() as EmailMessageRecord | undefined;
      if (!current) throw new EmailInboxError(404, 'That message is not in this workspace.', 'NOT_FOUND');
      const attachments = (current.attachments ?? []).map(candidate => (candidate.id === attachment.id ? next : candidate));
      tx.set(ref, { ...current, attachments });
    });
    return next;
  };

  const client = activeResendInboundClient(deps.client);
  const saveDocument = deps.saveDocument ?? saveInboundDocument;
  let bytes: Buffer;
  try {
    bytes = await client.fetchAttachmentBytes(emailId, { id: attachment.id, filename: attachment.filename, contentType: attachment.mimeType });
  } catch (err) {
    if (isProviderGone(err)) {
      return persist({ ...attachment, status: 'refused', refusal: 'no_longer_available', refusalMessage: REFUSAL_MESSAGES.no_longer_available });
    }
    throw new EmailInboxError(502, 'The file could not be fetched from the mail provider just now; try again later.', 'REFETCH_FAILED');
  }
  const assessed = assessAttachmentBytes({ bytes, filename: attachment.filename, declaredMimeType: attachment.mimeType });
  if (!assessed.keep) {
    return persist({ ...attachment, status: 'refused', mimeType: assessed.mimeType, sizeBytes: bytes.length, refusal: assessed.refusal, refusalMessage: assessed.refusalMessage });
  }
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() as { uid?: string } | undefined;
  const ownerUid = String(workspace?.uid ?? '');
  try {
    if (!ownerUid) throw new Error('The workspace has no owner to file documents under');
    const fileUrl = `data:${assessed.mimeType};base64,${bytes.toString('base64')}`;
    const documentId = await saveDocument({
      workspaceId, ownerUid, name: attachment.filename, fileUrl, mimeType: assessed.mimeType, sizeBytes: bytes.length,
      operationId: `eml_${sha256(`${workspaceId}\u001f${emailId}\u001f${attachment.id}`).slice(0, 40)}`,
    });
    return persist({ ...attachment, status: 'saved', mimeType: assessed.mimeType, sizeBytes: bytes.length, documentId, refusal: undefined, refusalMessage: undefined });
  } catch (err) {
    if (isStorageFull(err)) {
      return persist({ ...attachment, status: 'refused', mimeType: assessed.mimeType, sizeBytes: bytes.length, refusal: 'storage_full', refusalMessage: REFUSAL_MESSAGES.storage_full });
    }
    throw new EmailInboxError(502, 'The file could not be kept just now; try again later.', 'REFETCH_FAILED');
  }
}