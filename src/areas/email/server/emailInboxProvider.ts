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
import { MAX_ATTACHMENT_BYTES } from '../domain/emailThreading';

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

const defaultResendClient: ResendInboundClient = {
  async fetchReceived(emailId) {
    // html_format=cid keeps inline pictures as references instead of base64-swollen data URIs in the stored HTML.
    const res = await resendFetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}?html_format=cid`);
    if (!res.ok) throw new Error(`Resend answering the received-email lookup failed (${res.status})`);
    return (await res.json()) as ResendReceivedEmail;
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
