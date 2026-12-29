/**
 * The mail provider side of the email inbox (K-35): talking to Resend's receiving APIs and filing a
 * kept file through `document.save`. Split from `emailInboxService.ts` so the ingest/reading logic
 * stays one readable file. Bytes only ever come from Resend's own answers on its own hosts — never
 * from an address an email supplied — and a kept file waits in Documents for a person.
 */
import type { Request } from 'express';
import { safeFetch } from '../../../server/utils/safeFetch';
import { runRegisteredCommand } from '../../../server/utils/commandExecutor';
import { documentSaveCommand } from '../../../server/commands/attachments';
import { guardEffect } from '../../../server/services/sandboxEffects';
import crypto from 'node:crypto';
import { assertStorableUpload, StoredFileRefused } from '../../../server/services/storedFileCheck';
import { decideAttachment, sniffAttachmentMime, MAX_ATTACHMENT_BYTES } from '../domain/emailThreading';

export class EmailInboxError extends Error {
  constructor(readonly status: number, message: string, readonly code: string) {
    super(message);
    this.name = 'EmailInboxError';
  }
}

// ------------------------------------------------------------------ Resend fetch (never a URL from the mail)

export interface ResendAttachmentRef {
  id: string;
  filename: string;
  contentType?: string;
  size?: number;
  downloadUrl?: string;
  contentDisposition?: string;
  contentId?: string;
  downloadable?: boolean;
}

export interface ResendReceivedEmail {
  id: string;
  from: string | { address?: string; name?: string };
  to?: string[];
  cc?: string[];
  bcc?: string[];
  /** Envelope recipients from the Received headers — the address mail was forwarded to appears here, not in To. */
  receivedFor?: string[];
  replyTo?: string | string[];
  subject?: string;
  text?: string;
  html?: string;
  headers?: Record<string, string>;
  messageId?: string;
  /** Resend's own SPF/DKIM/DMARC verdicts ('pass' | 'fail' | 'gray' | 'processing_failed' | 'unknown'), or null on old mail. */
  authentication?: { spf?: string; dkim?: string; dmarc?: string } | null;
  attachments?: ResendAttachmentRef[];
  createdAt?: string;
}

export interface ResendInboundClient {
  fetchReceived(emailId: string): Promise<ResendReceivedEmail>;
  fetchAttachmentBytes(emailId: string, attachment: ResendAttachmentRef): Promise<Buffer>;
}

function resendFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) throw new EmailInboxError(503, 'Email receiving is not set up on this server yet (RESEND_API_KEY is missing).', 'INBOX_NOT_CONFIGURED');
  return safeFetch(url, {
    allowedHostnames: ['resend.com'],
    ...init,
    headers: { Authorization: `Bearer ${apiKey}`, ...(init.headers ?? {}) },
  });
}

/** A download address Resend itself handed us, on its own HTTPS host — anything else is refused outright. */
function providerDownloadUrl(candidate: string | undefined): string | null {
  const trimmed = candidate?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' && (url.hostname === 'resend.com' || url.hostname.endsWith('.resend.com')) ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * Reads a provider response body with a hard cap, so a file bigger than the inbox keeps is refused by
 * size without ever being held whole in memory. `safeFetch` already refuses redirects and private hosts.
 */
async function readProviderBytes(res: Response, cap = MAX_ATTACHMENT_BYTES + 1): Promise<Buffer> {
  if (!res.body) return Buffer.from(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return Buffer.concat(chunks, total);
}

/** The provider says the thing is gone (404) — said plainly, so a person is not asked to retry forever. */
export function isProviderGone(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return /\(404\)|\b404\b|not found|no longer/i.test(text);
}

/** document.save refused for storage reasons (the plan's storage allowance) — the email is kept, the file waits. */
export function isStorageFull(err: unknown): boolean {
  if (err instanceof EmailInboxError && err.code === 'STORAGE_CAPACITY_EXCEEDED') return true;
  const text = err instanceof Error ? `${err.message} ${(err as { code?: string }).code ?? ''}` : String(err);
  return /storage|quota|capacity/i.test(text);
}

/**
 * Resend's received-email JSON, as documented, onto the shape the inbox works with. The provider speaks
 * snake_case (`received_for`, `message_id`, attachment `content_type`/`content_disposition`/`content_id`);
 * reading its answer as if it were already ours silently dropped forwarded mail (the workspace address sits
 * in `received_for`, not in To) and lost attachment facts. Fields already in our shape pass through, so the
 * adapter is safe on either.
 */
export function normalizeResendReceivedEmail(raw: unknown): ResendReceivedEmail {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : typeof value === 'string' && value ? [value] : []);
  const attachments = Array.isArray(r.attachments)
    ? r.attachments.flatMap(item => {
      if (!item || typeof item !== 'object') return [];
      const x = item as Record<string, unknown>;
      const id = str(x.id) ?? '';
      if (!id) return [];
      return [{
        id,
        filename: str(x.filename) ?? '',
        contentType: str(x.content_type) ?? str(x.contentType),
        size: typeof x.size === 'number' ? x.size : undefined,
        downloadUrl: str(x.download_url) ?? str(x.downloadUrl),
        contentDisposition: str(x.content_disposition) ?? str(x.contentDisposition),
        contentId: str(x.content_id) ?? str(x.contentId),
        downloadable: typeof x.downloadable === 'boolean' ? x.downloadable : undefined,
      }];
    })
    : undefined;
  const authentication = r.authentication && typeof r.authentication === 'object'
    ? (() => {
      const a = r.authentication as Record<string, unknown>;
      const verdict = { spf: str(a.spf), dkim: str(a.dkim), dmarc: str(a.dmarc) };
      return verdict.spf || verdict.dkim || verdict.dmarc ? verdict : null;
    })()
    : null;
  const replyTo = [...list(r.reply_to), ...list(r.replyTo)];
  return {
    id: str(r.id) ?? '',
    from: (r.from as ResendReceivedEmail['from']) ?? '',
    to: list(r.to),
    cc: list(r.cc),
    bcc: list(r.bcc),
    receivedFor: [...new Set([...list(r.received_for), ...list(r.receivedFor)])],
    replyTo: replyTo.length ? replyTo : undefined,
    subject: str(r.subject),
    text: str(r.text),
    html: str(r.html),
    headers: r.headers && typeof r.headers === 'object' ? r.headers as Record<string, string> : undefined,
    messageId: str(r.message_id) ?? str(r.messageId),
    authentication,
    attachments,
    createdAt: str(r.created_at) ?? str(r.createdAt),
  };
}

/** One header out of a provider header map, case-insensitively; '' when absent. */
export function headerOf(headers: Record<string, string> | undefined, name: string): string {
  if (!headers) return '';
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === wanted) return String(value ?? '');
  return '';
}

/** The `Name <address>` (or bare) sender strings Resend hands back, read without a backtracking regex. */
export function parseSender(from: ResendReceivedEmail['from']): { address: string; name: string } {
  if (typeof from === 'string') {
    // The first '<' with a '>' after it and something between them — scanned, not matched, so a long
    // run of '<' characters cannot make the finder try every alignment.
    let searchFrom = 0;
    for (;;) {
      const open = from.indexOf('<', searchFrom);
      if (open < 0) break;
      const close = from.indexOf('>', open + 1);
      if (close < 0) break;
      if (close > open + 1) {
        return { address: from.slice(open + 1, close).trim().toLowerCase(), name: from.slice(0, open).trim() };
      }
      searchFrom = close + 1;
    }
    return { address: from.trim().toLowerCase(), name: '' };
  }
  return { address: (from?.address ?? '').trim().toLowerCase(), name: (from?.name ?? '').trim() };
}

/** Addresses out of provider recipient fields (strings or sender objects), blanks dropped. */
export function addressesOf(values: unknown): string[] {
  return (Array.isArray(values) ? values : values ? [values] : [])
    .map(value => parseSender(value as never).address).filter(Boolean);
}

const defaultResendClient: ResendInboundClient = {
  async fetchReceived(emailId) {
    // html_format=cid keeps inline pictures as references instead of base64-swollen data URIs in the stored HTML.
    const res = await resendFetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}?html_format=cid`);
    if (!res.ok) throw new Error(`Resend answering the received-email lookup failed (${res.status})`);
    return normalizeResendReceivedEmail(await res.json());
  },
  async fetchAttachmentBytes(emailId, attachment) {
    // The received-email object carries attachment metadata only. The bytes live behind a short-lived
    // signed download address from the Attachments API, fetched fresh here — on Resend's own host over
    // HTTPS, redirects refused by safeFetch — never at an address any email supplied.
    const direct = providerDownloadUrl(attachment.downloadUrl);
    if (direct) {
      const res = await safeFetch(direct, { allowedHostnames: ['resend.com'] });
      if (!res.ok) throw new Error(`Downloading the file from Resend failed (${res.status})`);
      return readProviderBytes(res);
    }
    const metaRes = await resendFetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}/attachments/${encodeURIComponent(attachment.id)}`);
    if (!metaRes.ok) throw new Error(`Looking up the file at Resend failed (${metaRes.status})`);
    const meta = await metaRes.json().catch(() => null) as { download_url?: string } | null;
    const url = providerDownloadUrl(meta?.download_url);
    if (!url) throw new Error('Resend did not give a download address for the file');
    const res = await safeFetch(url, { allowedHostnames: ['resend.com'] });
    if (!res.ok) throw new Error(`Downloading the file from Resend failed (${res.status})`);
    return readProviderBytes(res);
  },
};

let inboundClientForTests: ResendInboundClient | null = null;
/** Tests only: serve fake received mail instead of calling Resend (null restores the provider). */
export function setResendInboundClientForTests(client: ResendInboundClient | null): void {
  inboundClientForTests = client;
}

// ------------------------------------------------------------------ saving a kept file as a document

export type SaveInboundDocument = (input: {
  workspaceId: string; ownerUid: string; name: string; fileUrl: string; mimeType: string; sizeBytes: number; operationId: string;
}) => Promise<string>;

/** `document.save` in the workspace owner's name, with a stable operation id so a redelivery replays instead of duplicating. */
export const saveInboundDocument: SaveInboundDocument = async (input) => {
  guardEffect({ kind: 'integration', action: 'email-inbox.document.save', target: input.workspaceId });
  const headers: Record<string, string> = { 'idempotency-key': input.operationId, 'x-operation-id': input.operationId };
  const req = {
    method: 'POST',
    path: '/api/v1/commands/document.save',
    headers,
    header: (name: string) => headers[name.toLowerCase()],
    get: (name: string) => headers[name.toLowerCase()],
    params: {}, query: {},
    body: { name: input.name, fileUrl: input.fileUrl, mimeType: input.mimeType, sizeBytes: input.sizeBytes, tags: ['inbox', 'email'], source: 'email-inbox' },
    user: { uid: input.ownerUid },
  } as unknown as Request;
  const outcome = await runRegisteredCommand(req, {
    definition: documentSaveCommand,
    workspaceId: input.workspaceId,
    input: req.body,
  });
  if (!outcome.ok) throw new EmailInboxError(outcome.status, outcome.message, outcome.code ?? 'DOCUMENT_REFUSED');
  const data = outcome.data as { id?: string };
  if (!data?.id) throw new Error('document.save did not answer with the document id');
  return data.id;
};

/** The client to use: an explicit override, else the test seam, else the real Resend client. */
export function activeResendInboundClient(override?: ResendInboundClient): ResendInboundClient {
  return override ?? inboundClientForTests ?? defaultResendClient;
}

// ------------------------------------------------------------------ keeping an attachment (bytes -> shared check -> document)

const sha256 = (value: string) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;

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
  /** The mail's own content-id for an inline picture (`cid:` in the HTML), without angle brackets. */
  contentId?: string;
  /** Inline pictures only, bounded by MAX_INLINE_ATTACHMENT_BYTES — stored on the record, never served as a page. */
  dataUri?: string;
  refusal?: string;
  refusalMessage?: string;
}

export const REFUSAL_MESSAGES: Record<string, string> = {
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

/** Inline signature pictures stay with the message up to this size; bigger inline files follow the normal path. */
const MAX_INLINE_ATTACHMENT_BYTES = 64_000;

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
export function assessAttachmentBytes(input: { bytes: Buffer; filename: string; declaredMimeType: string }): AttachmentAssessment {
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
export async function keepInboundAttachment(input: {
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
  const contentId = ref.contentId?.trim().replace(/^</, '').replace(/>$/, '').trim();
  const base: EmailAttachmentRecord = { id: ref.id || newId('ematt'), filename, mimeType: '', sizeBytes: declaredSize ?? 0, status: 'refused', ...(contentId ? { contentId } : {}) };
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
