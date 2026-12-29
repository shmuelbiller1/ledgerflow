import crypto from 'node:crypto';
import type { Firestore } from '../../../server/db/firestore';
import { assertStorableUpload, StoredFileRefused } from '../../../server/services/storedFileCheck';
import { isMailConfigured, sendMail } from '../../../server/services/mailer';
import { logEmailEvent } from '../../../server/services/documentEmailService';
import {
  EmailInboxError, activeResendInboundClient, isProviderGone, isStorageFull, saveInboundDocument,
} from './emailInboxProvider';
import type {
  ResendAttachmentRef, ResendInboundClient, ResendReceivedEmail, SaveInboundDocument,
} from './emailInboxProvider';

export { EmailInboxError, setResendInboundClientForTests } from './emailInboxProvider';
export type { ResendAttachmentRef, ResendInboundClient, ResendReceivedEmail, SaveInboundDocument } from './emailInboxProvider';
import {
  ancestorIdsOf, authFromResend, authWarningsOf, claimsKnownIdentity, decideAttachment, hasProviderAuth,
  mentionsBankDetails, normalizeMessageId, parseAuthResults, parseReferences, replySubjectOf,
  sniffAttachmentMime, MAX_ATTACHMENT_BYTES,
  type KnownIdentityClaims, type SenderAuthResults,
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

export interface EmailAttachmentRecord {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  /**
   * `with_message`: a small inline picture (a signature logo) kept on the message itself, never a document.
   * `not_fetched`: the sender did not pass the identity checks, so the bytes were never downloaded; only a
   * person pressing Fetch goes and gets them (then the same storage check decides, and a refusal is final).
   */
  status: 'saved' | 'refused' | 'with_message' | 'not_fetched';
  documentId?: string;
  /** Inline pictures only, bounded by MAX_INLINE_ATTACHMENT_BYTES — stored on the record, never served as a page. */
  dataUri?: string;
  refusal?: string;
  refusalMessage?: string;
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
  /** The CRM-ready party link (K-35): a customer id in this workspace, or null. */
  linkedCustomerId: string | null;
  linkedVendorId: string | null;
  linkedInvoiceId: string | null;
  linkedBillId: string | null;
}

const REFUSAL_MESSAGES: Record<string, string> = {
  too_many_files: 'Only the first 10 files of one email are kept; this one was not kept.',
  too_large: 'This file is larger than the 5.9 MB the inbox keeps; it was not kept.',
  html_or_svg_never_kept: 'HTML and SVG files are never kept or previewed.',
  type_not_kept: 'Only PDFs and pictures are kept from email.',
  refused_by_storage_check: 'This file was refused by the document safety check and was not kept.',
  download_failed: 'This file could not be downloaded from the mail provider and was not kept.',
  storage_full: 'This file could not be kept because the workspace storage is full. The email itself is saved; free space, then fetch the file again from here.',
  no_longer_available: 'The mail provider no longer has this file, so it cannot be fetched again.',
  not_fetched: 'Not kept yet: the sender did not pass the identity checks, so this file was never downloaded. Fetch it only if you expect it.',
};

/**
 * A safety limit, not a plan feature: one address taking more than this many emails in an hour is
 * recorded (subject-less stub, reason kept) but not read in — so a flood cannot fill the inbox or
 * switch Resend's route off. Counted in the database on every delivery.
 */
export const MAX_MESSAGES_PER_ADDRESS_PER_HOUR = 60;
/** Inline signature pictures stay with the message up to this size; bigger inline files follow the normal path. */
const MAX_INLINE_ATTACHMENT_BYTES = 64_000;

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

function headerOf(headers: Record<string, string> | undefined, name: string): string {
  if (!headers) return '';
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === wanted) return String(value ?? '');
  return '';
}

function parseSender(from: ResendReceivedEmail['from']): { address: string; name: string } {
  if (typeof from === 'string') {
    const bracketed = /<([^>]+)>/.exec(from);
    return bracketed
      ? { address: bracketed[1].trim().toLowerCase(), name: from.slice(0, bracketed.index).trim() }
      : { address: from.trim().toLowerCase(), name: '' };
  }
  return { address: (from?.address ?? '').trim().toLowerCase(), name: (from?.name ?? '').trim() };
}

const addressesOf = (values: unknown): string[] => (Array.isArray(values) ? values : values ? [values] : [])
  .map(value => parseSender(value as never).address).filter(Boolean);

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

async function finalizeMessage(db: Firestore, message: EmailMessageRecord, leaseToken: string, ok: boolean): Promise<boolean> {
  return db.runTransaction(async tx => {
    const ref = db.collection(MESSAGES).doc(message.id);
    const current = (await tx.get(ref)).data() as EmailMessageRecord | undefined;
    if (!current || current.status !== 'processing' || current.leaseToken !== leaseToken) return false;
    tx.set(ref, { ...message, status: ok ? 'processed' : 'failed', leaseToken: null, processingStartedAt: null });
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

type AttachmentAssessment =
  | { keep: true; mimeType: string }
  | { keep: false; refusal: string; refusalMessage: string; mimeType: string };

/**
 * The bytes decision — the one shared stored-file check (SF-47), never a first-bytes guess of our own:
 * it reads the whole file (the end of a PDF or picture with another file behind it, scripts and hidden
 * files inside a PDF, programs, disk images and archives by their real contents, whatever the name or
 * declared type claims). A PDF the check had to clean — a script, a program start or a hidden file was
 * taken out — is refused here rather than kept cleaned: these bytes came from a stranger's email, not
 * from the person's own hands. The sniffed type only labels a file the check has passed, and the
 * pdf/pictures-only housekeeping rule of the inbox is applied to that label.
 */
function assessAttachmentBytes(input: { bytes: Buffer; filename: string; declaredMimeType: string }): AttachmentAssessment {
  const sniffed = sniffAttachmentMime(input.bytes);
  const mimeType = sniffed || input.declaredMimeType;
  if (input.bytes.length === 0) {
    return { keep: false, refusal: 'refused_by_storage_check', refusalMessage: 'This file is empty, so it was not kept.', mimeType };
  }
  if (input.bytes.length > MAX_ATTACHMENT_BYTES) {
    return { keep: false, refusal: 'too_large', refusalMessage: REFUSAL_MESSAGES.too_large, mimeType };
  }
  const declared = input.declaredMimeType;
  const fileUrl = `data:${declared || sniffed || 'application/octet-stream'};base64,${input.bytes.toString('base64')}`;
  let check;
  try {
    check = assertStorableUpload({ name: input.filename, fileUrl, mimeType: declared || null });
  } catch (err) {
    if (err instanceof StoredFileRefused) {
      return { keep: false, refusal: 'refused_by_storage_check', refusalMessage: err.message, mimeType };
    }
    throw err;
  }
  if (check.pdfCleaned) {
    return {
      keep: false, refusal: 'refused_by_storage_check', mimeType: 'application/pdf',
      refusalMessage: 'This PDF ran a script or carried a hidden file inside it, so no copy was kept. Ask the sender to send a plain PDF instead.',
    };
  }
  if (!sniffed) {
    return { keep: false, refusal: 'type_not_kept', refusalMessage: REFUSAL_MESSAGES.type_not_kept, mimeType: declared };
  }
  return { keep: true, mimeType: sniffed };
}

/**
 * Keeps one attachment of an incoming mail — or records exactly why it was refused. Bytes come only
 * from the Resend client (never from a URL an email supplied), and the shared stored-file check in
 * `assessAttachmentBytes` decides on the real contents. A kept file goes through `document.save` like
 * a file a person uploads by hand, and then waits in Documents for a person. Small inline pictures
 * (signature logos) stay with the message. Mail whose sender failed the identity checks (or pretends
 * to be known) never downloads a byte on its own: the file is recorded by name as `not_fetched`, and
 * only a person's Fetch runs the same assessment later. A refusal here never fails the message.
 */
async function keepInboundAttachment(input: {
  client: ResendInboundClient;
  saveDocument: SaveInboundDocument;
  workspaceId: string;
  ownerUid: string;
  emailId: string;
  ref: ResendAttachmentRef;
  index: number;
  suspicious: boolean;
}): Promise<EmailAttachmentRecord> {
  const { client, saveDocument, workspaceId, ownerUid, emailId, ref, index } = input;
  const filename = (ref.filename || `attachment-${index + 1}`).slice(0, 200);
  const declaredSize = typeof ref.size === 'number' && Number.isFinite(ref.size) ? ref.size : undefined;
  const base: EmailAttachmentRecord = { id: ref.id || newId('ematt'), filename, mimeType: '', sizeBytes: declaredSize ?? 0, status: 'refused' };
  // Housekeeping on the declared facts alone (how many files, how big, plainly-not-kept types) —
  // the bytes themselves are decided only by the shared check below.
  const meta = decideAttachment({ filename, declaredType: ref.contentType, sizeBytes: declaredSize, index });
  if (!meta.keep) {
    return { ...base, mimeType: meta.mimeType, refusal: meta.refusal, refusalMessage: REFUSAL_MESSAGES[meta.refusal ?? 'type_not_kept'] };
  }
  if (input.suspicious) {
    return { ...base, mimeType: meta.mimeType, status: 'not_fetched', refusal: 'not_fetched', refusalMessage: REFUSAL_MESSAGES.not_fetched };
  }
  let bytes: Buffer;
  try {
    bytes = await client.fetchAttachmentBytes(emailId, ref);
  } catch (err) {
    if (isProviderGone(err)) {
      return { ...base, mimeType: meta.mimeType, refusal: 'no_longer_available', refusalMessage: REFUSAL_MESSAGES.no_longer_available };
    }
    return { ...base, mimeType: meta.mimeType, refusal: 'download_failed', refusalMessage: REFUSAL_MESSAGES.download_failed };
  }
  const assessed = assessAttachmentBytes({ bytes, filename, declaredMimeType: meta.mimeType });
  if (!assessed.keep) {
    return { ...base, mimeType: assessed.mimeType, sizeBytes: bytes.length, refusal: assessed.refusal, refusalMessage: assessed.refusalMessage };
  }
  const inline = ref.contentDisposition?.trim().toLowerCase() === 'inline' || Boolean(ref.contentId?.trim());
  if (inline && assessed.mimeType.startsWith('image/') && bytes.length <= MAX_INLINE_ATTACHMENT_BYTES) {
    return { ...base, mimeType: assessed.mimeType, sizeBytes: bytes.length, status: 'with_message', dataUri: `data:${assessed.mimeType};base64,${bytes.toString('base64')}` };
  }
  try {
    if (!ownerUid) throw new Error('The workspace has no owner to file documents under');
    const fileUrl = `data:${assessed.mimeType};base64,${bytes.toString('base64')}`;
    const documentId = await saveDocument({
      workspaceId, ownerUid, name: filename, fileUrl, mimeType: assessed.mimeType, sizeBytes: bytes.length,
      operationId: `eml_${sha256(`${workspaceId}\u001f${emailId}\u001f${ref.id}`).slice(0, 40)}`,
    });
    return { ...base, mimeType: assessed.mimeType, sizeBytes: bytes.length, status: 'saved', documentId };
  } catch (err) {
    if (isStorageFull(err)) {
      return { ...base, mimeType: assessed.mimeType, sizeBytes: bytes.length, refusal: 'storage_full', refusalMessage: REFUSAL_MESSAGES.storage_full };
    }
    return { ...base, mimeType: assessed.mimeType, sizeBytes: bytes.length, refusal: 'download_failed', refusalMessage: REFUSAL_MESSAGES.download_failed };
  }
}

/**
 * Who this workspace knows as its own, for the impostor check: the business's name, its people's
 * addresses (and names where a profile carries them), and its suppliers' names, addresses and contact
 * people. Best-effort by design — a missing list only loses the plain impostor warning, never the mail.
 */
async function knownIdentityClaims(
  db: Firestore,
  workspaceId: string,
  workspace: { uid?: unknown; name?: unknown; members?: unknown } | undefined,
): Promise<KnownIdentityClaims> {
  const names: string[] = [];
  const addresses: string[] = [];
  const addName = (value: unknown) => { if (typeof value === 'string' && value.trim()) names.push(value.trim()); };
  const addAddress = (value: unknown) => { if (typeof value === 'string' && value.trim()) addresses.push(value.trim().toLowerCase()); };
  addName(workspace?.name);
  const memberIds = new Set<string>();
  if (typeof workspace?.uid === 'string' && workspace.uid) memberIds.add(workspace.uid);
  if (Array.isArray(workspace?.members)) {
    for (const member of workspace.members) if (typeof member === 'string' && member) memberIds.add(member);
  }
  for (const uid of [...memberIds].slice(0, 100)) {
    try {
      const person = (await db.collection('users').doc(uid).get()).data() as Record<string, unknown> | undefined;
      addAddress(person?.email);
      addName(person?.displayName);
      addName(person?.name);
    } catch { /* best-effort list */ }
  }
  try {
    const vendors = await db.collection('vendors').where('workspaceId', '==', workspaceId).limit(500).get();
    for (const doc of vendors.docs) {
      const vendor = doc.data() as Record<string, unknown>;
      addName(vendor.name);
      addAddress(vendor.email);
      if (Array.isArray(vendor.contacts)) {
        for (const contact of vendor.contacts.slice(0, 20)) {
          const person = contact as Record<string, unknown>;
          addAddress(person.email);
          addName(person.name);
        }
      }
    }
  } catch { /* best-effort list */ }
  return { names, addresses };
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

  let resolved: { workspaceId: string; record: EmailAddressRecord } | null = null;
  for (const recipient of recipients) {
    resolved = await resolveRecipientWorkspace(db, recipient);
    if (resolved) break;
  }
  if (!resolved) return { kind: 'ignored', reason: 'unknown_recipient' };
  const { workspaceId } = resolved;
  const ourAddress = `${resolved.record.localPart}@${resolved.record.domain}`;

  const messageId = `em_${sha256(`${workspaceId}\u001f${emailId}`).slice(0, 40)}`;
  const claim = await claimMessage(db, { id: messageId, workspaceId, resendEmailId: emailId, receivedAt: nowFn().toISOString() }, nowFn());
  if (claim.kind === 'already_processed') return { kind: 'deduplicated', messageId };
  if (claim.kind === 'in_flight') return { kind: 'in_flight', messageId };
  const leaseToken = claim.leaseToken;

  const client = activeResendInboundClient(deps.client);
  const saveDocument = deps.saveDocument ?? saveInboundDocument;
  try {
    const fetched = await client.fetchReceived(emailId);
    const fetchedRecipients = [...addressesOf(fetched.to), ...addressesOf(fetched.cc), ...addressesOf(fetched.bcc), ...addressesOf(fetched.receivedFor)];
    if (fetchedRecipients.length > 0 && !fetchedRecipients.includes(ourAddress)) {
      // The notice named our address but the fetched mail does not: trust neither, keep nothing.
      await finalizeMessage(db, {
        id: messageId, workspaceId, conversationId: '', direction: 'in', status: 'processed', resendEmailId: emailId,
        messageIdHeader: '', inReplyTo: '', references: [], from: { address: '', name: '' }, to: [], cc: [],
        subject: '', textBody: '', htmlBody: '', receivedAt: nowFn().toISOString(),
        auth: { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' }, warnings: ['recipient_mismatch'], links: [], attachments: [],
      }, leaseToken, true).catch(() => undefined);
      return { kind: 'ignored', reason: 'recipient_mismatch' };
    }

    // One address may not flood a business: past the hourly safety limit the delivery is recorded
    // (a stub carrying the reason) and answered 2xx, so Resend neither retries it nor switches the route off.
    const floodLimit = deps.floodLimitPerHour ?? MAX_MESSAGES_PER_ADDRESS_PER_HOUR;
    if (floodLimit > 0) {
      const cutoffIso = new Date(nowFn().getTime() - 3_600_000).toISOString();
      const recent = await db.collection(MESSAGES).where('workspaceId', '==', workspaceId)
        .where('receivedAt', '>=', cutoffIso).limit(floodLimit + 1).get();
      if (recent.docs.length > floodLimit) {
        await finalizeMessage(db, {
          id: messageId, workspaceId, conversationId: '', direction: 'in', status: 'processed', resendEmailId: emailId,
          messageIdHeader: '', inReplyTo: '', references: [], from: { address: '', name: '' }, to: [], cc: [],
          subject: '', textBody: '', htmlBody: '', receivedAt: nowFn().toISOString(),
          auth: { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' }, warnings: ['flood_limited'], links: [], attachments: [],
        }, leaseToken, true).catch(() => undefined);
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
    const finalized = await finalizeMessage(db, message, leaseToken, true);
    if (!finalized) return { kind: 'in_flight', messageId };

    const snippetSource = textBody.replace(/\s+/g, ' ').trim();
    const baseConversation: EmailConversationRecord = {
      id: conversationId, workspaceId, subject, suspicious,
      snippet: snippetSource.slice(0, 160),
      lastFrom: from.address || from.name,
      lastMessageAt: receivedAt,
      createdAt: receivedAt,
      linkedCustomerId: null, linkedVendorId: null, linkedInvoiceId: null, linkedBillId: null,
    };
    await db.runTransaction(async tx => {
      const ref = db.collection(CONVERSATIONS).doc(conversationId);
      const current = (await tx.get(ref)).data() as EmailConversationRecord | undefined;
      if (!current) {
        tx.set(ref, baseConversation);
      } else if (current.workspaceId !== workspaceId) {
        throw new Error('Conversation belongs to another workspace');
      } else {
        tx.set(ref, { ...current, snippet: baseConversation.snippet, lastFrom: baseConversation.lastFrom, lastMessageAt: receivedAt, suspicious });
      }
    });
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

export async function listConversations(db: Firestore, workspaceId: string, limit = 50): Promise<EmailConversationRecord[]> {
  const snap = await db.collection(CONVERSATIONS).where('workspaceId', '==', workspaceId)
    .orderBy('lastMessageAt', 'desc').limit(Math.min(Math.max(limit, 1), 100)).get();
  return snap.docs
    .map(doc => doc.data() as EmailConversationRecord)
    .filter(row => row.workspaceId === workspaceId);
}

async function conversationRow(db: Firestore, workspaceId: string, conversationId: string): Promise<EmailConversationRecord> {
  const row = (await db.collection(CONVERSATIONS).doc(conversationId).get()).data() as EmailConversationRecord | undefined;
  if (!row || row.workspaceId !== workspaceId) throw new EmailInboxError(404, 'That conversation is not in this workspace.', 'NOT_FOUND');
  return row;
}

export async function getConversation(db: Firestore, workspaceId: string, conversationId: string) {
  const conversation = await conversationRow(db, workspaceId, conversationId);
  const snap = await db.collection(MESSAGES).where('workspaceId', '==', workspaceId).where('conversationId', '==', conversationId)
    .orderBy('receivedAt', 'asc').limit(200).get();
  const messages = snap.docs.map(doc => doc.data() as EmailMessageRecord)
    .filter(row => row.workspaceId === workspaceId && row.status === 'processed');
  return { conversation, messages };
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
 * The one send path: a person pressed Send in the inbox screen. Thread headers point at the last inbound
 * message; the outbound copy joins the same conversation, and when the conversation is linked to an invoice
 * or bill the send also lands in that record's existing email log, so the reply shows there.
 */
export async function replyToConversation(
  db: Firestore,
  input: { workspaceId: string; uid: string; conversationId: string; text: string; subject?: string },
): Promise<EmailMessageRecord> {
  const { conversation, messages } = await getConversation(db, input.workspaceId, input.conversationId);
  const lastInbound = [...messages].reverse().find(row => row.direction === 'in' && row.from.address);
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

  const result = await sendMail({
    from: fromAddress,
    to: lastInbound.from.address,
    subject,
    html: `<p>${input.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</p>`,
    text: input.text,
    replyTo: replyToAddress,
    headers,
  });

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
  await db.collection(MESSAGES).doc(outbound.id).set(outbound);
  await db.collection(CONVERSATIONS).doc(conversation.id).set({ ...conversation, lastMessageAt: receivedAt });

  const linked = conversation.linkedInvoiceId
    ? { documentType: 'invoice', documentId: conversation.linkedInvoiceId }
    : conversation.linkedBillId ? { documentType: 'bill', documentId: conversation.linkedBillId } : null;
  if (linked && result.messageId) {
    await logEmailEvent(db, {
      event: 'sent', workspaceId: input.workspaceId, ...linked,
      recipient: lastInbound.from.address, messageId: result.messageId, subject,
    });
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

  const persist = async (next: EmailAttachmentRecord): Promise<EmailAttachmentRecord> => {
    const attachments = row.attachments.map(candidate => (candidate.id === attachment.id ? next : candidate));
    await db.collection(MESSAGES).doc(messageId).set({ ...row, attachments });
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