import crypto from 'node:crypto';
import type { Firestore } from '../db/firestore';
import { guardEffect } from '../services/sandboxEffects';
import { assertStorableFile, assertStorableName, StoredFileRefused } from '../services/storedFileCheck';
import {
  composioError,
  composioUserIdForWorkspace,
  createComposioConnectLink,
  deleteComposioConnectedAccount,
  downloadComposioFile,
  executeComposioReadTool,
  getComposioConnectedAccount,
  COMPOSIO_READ_TOOLS,
} from './composioClient';
import {
  disconnectIntegrationConnection,
  getIntegrationCredentials,
  listIntegrationConnections,
  upsertIntegrationConnection,
  type IntegrationConnectionStatus,
  type PublicIntegrationConnection,
} from './connectionVault';
import type { ExternalSyncItem, IntegrationSyncAdapter } from './syncEngine';

/**
 * INT-1 pilot: Gmail through Composio. A workspace connects one mailbox; each sync looks for new mail with
 * attachments and keeps each receipt, invoice or statement as a document in the Vault (`document.save`, tagged
 * `inbox` and `gmail`). Nothing is posted to the ledger: a person still turns a document into a bill or entry.
 */

/** the largest file kept: `document.save` takes up to 8,000,000 characters of data URI (base64 adds a third) */
export const GMAIL_MAX_ATTACHMENT_BYTES = 5_900_000;
/** images smaller than this are signature logos and tracking pixels, not receipts */
export const GMAIL_MIN_IMAGE_BYTES = 12_000;
const DEFAULT_IMPORT_SINCE_DAYS = 30;
/** messages per page: each can carry several attachments, each up to ~6 MB */
const MAX_MESSAGES_PER_PAGE = 10;

const KEPT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  csv: 'text/csv',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
const KEPT_MIME = new Set(Object.values(KEPT_TYPES).concat('image/jpg'));

function httpErr(message: string, status: number, code: string): Error {
  return composioError(message, status, code);
}

function gmailAuthConfigId(): string {
  const id = process.env.COMPOSIO_GMAIL_AUTH_CONFIG_ID?.trim();
  if (!id) {
    throw httpErr('Gmail import is not set up on this server yet (COMPOSIO_GMAIL_AUTH_CONFIG_ID is missing).', 503, 'INTEGRATION_NOT_CONFIGURED');
  }
  return id;
}

function assertSafeCallbackUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw httpErr('callbackUrl must be a valid URL', 400, 'INVALID_INPUT');
  }
  const localHttp = parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (parsed.protocol !== 'https:' && !localHttp) throw httpErr('callbackUrl must use HTTPS', 400, 'INVALID_INPUT');
  return parsed.toString();
}

function statusFromComposio(status: string): IntegrationConnectionStatus {
  const s = status.toUpperCase();
  if (s === 'ACTIVE') return 'connected';
  if (s === 'INITIATED' || s === 'INITIALIZING') return 'pending_auth';
  return 'reauth_required';
}

async function findGmailConnection(db: Firestore, workspaceId: string, connectionId?: string) {
  const all = await listIntegrationConnections(db, workspaceId);
  return all.find(c => c.provider === 'gmail' && (connectionId ? c.id === connectionId : c.status !== 'disconnected'));
}

export interface StartGmailConnectResult {
  connection: PublicIntegrationConnection;
  connectUrl: string;
  expiresAt: string | null;
}

/** Makes a Composio sign-in link for this workspace's mailbox and keeps the pending connection in the vault. */
export async function startGmailConnect(
  db: Firestore,
  input: { workspaceId: string; actorUid: string; callbackUrl: string; displayName?: string; now?: () => Date },
): Promise<StartGmailConnectResult> {
  const callbackUrl = assertSafeCallbackUrl(input.callbackUrl);
  guardEffect({ kind: 'integration', action: 'gmail.connect.start', target: input.workspaceId }, db);
  const authConfigId = gmailAuthConfigId();
  const userId = composioUserIdForWorkspace(input.workspaceId);
  const existing = await findGmailConnection(db, input.workspaceId);
  const link = await createComposioConnectLink({ authConfigId, userId, callbackUrl });
  const connection = await upsertIntegrationConnection(db, {
    workspaceId: input.workspaceId,
    connectionId: existing?.id,
    provider: 'gmail',
    displayName: input.displayName?.trim() || existing?.displayName || 'Gmail (receipts inbox)',
    externalAccountId: link.connectedAccountId,
    status: 'pending_auth',
    scopes: [...COMPOSIO_READ_TOOLS],
    credentials: { extra: { composioConnectedAccountId: link.connectedAccountId, composioUserId: userId, via: 'composio' } },
    metadata: { ...((existing?.metadata ?? {}) as Record<string, string | number | boolean | null>), via: 'composio' },
    actorUid: input.actorUid,
    now: input.now,
  });
  return { connection, connectUrl: link.connectUrl, expiresAt: link.expiresAt };
}

/** Asks Composio whether the sign-in finished and records the answer. */
export async function refreshGmailConnect(
  db: Firestore,
  input: { workspaceId: string; connectionId: string; actorUid: string; now?: () => Date },
): Promise<{ connection: PublicIntegrationConnection }> {
  guardEffect({ kind: 'integration', action: 'gmail.connect.refresh', target: input.connectionId }, db);
  const current = await findGmailConnection(db, input.workspaceId, input.connectionId);
  if (!current) throw httpErr('Gmail connection not found in this workspace', 404, 'NOT_FOUND');
  const { credentials } = await getIntegrationCredentials(db, input.workspaceId, input.connectionId);
  const accountId = credentials.extra?.composioConnectedAccountId;
  const userId = composioUserIdForWorkspace(input.workspaceId);
  if (!accountId) throw httpErr('This Gmail connection has no sign-in yet; connect Gmail again.', 409, 'CONNECTION_INCOMPLETE');
  const account = await getComposioConnectedAccount(accountId);
  // the account must be this workspace's: a stored id can never reach another workspace's mailbox
  if (account.userId !== null && account.userId !== userId) {
    throw httpErr('That Gmail sign-in belongs to another workspace.', 403, 'CONNECTION_MISMATCH');
  }
  if (account.toolkit !== null && account.toolkit !== 'gmail') {
    throw httpErr('That sign-in is not a Gmail connection.', 409, 'CONNECTION_MISMATCH');
  }
  const status = statusFromComposio(account.status);
  const connection = await upsertIntegrationConnection(db, {
    workspaceId: input.workspaceId,
    connectionId: current.id,
    provider: 'gmail',
    displayName: current.displayName,
    externalAccountId: account.id,
    status,
    scopes: [...COMPOSIO_READ_TOOLS],
    credentials,
    metadata: { ...((current.metadata ?? {}) as Record<string, string | number | boolean | null>), composioStatus: account.status },
    actorUid: input.actorUid,
    now: input.now,
  });
  return { connection };
}

/** Removes the mailbox sign-in at Composio, then marks the connection disconnected. Imported documents stay. */
export async function disconnectGmail(
  db: Firestore,
  input: { workspaceId: string; connectionId: string; actorUid: string; now?: () => Date },
): Promise<{ connection: PublicIntegrationConnection }> {
  guardEffect({ kind: 'integration', action: 'gmail.disconnect', target: input.connectionId }, db);
  const current = await findGmailConnection(db, input.workspaceId, input.connectionId);
  if (!current) throw httpErr('Gmail connection not found in this workspace', 404, 'NOT_FOUND');
  const { credentials } = await getIntegrationCredentials(db, input.workspaceId, input.connectionId).catch(() => ({ credentials: {} as { extra?: Record<string, string> } }));
  const accountId = credentials.extra?.composioConnectedAccountId;
  if (accountId) {
    await deleteComposioConnectedAccount(accountId).catch(err => {
      // already gone at Composio is fine; anything else must not leave a live sign-in behind silently
      if ((err as { status?: number })?.status !== 404 && (err as { code?: string })?.code !== 'reauth_required') throw err;
    });
  }
  const connection = await disconnectIntegrationConnection(db, input.workspaceId, input.connectionId, input.now);
  return { connection };
}

// ---------------------------------------------------------------- sync

interface GmailCursor {
  /** epoch seconds: only mail after this is asked for */
  after: number;
  /** Gmail's page token within the current pass */
  page?: string;
  /** newest message seen in this pass, in epoch seconds; becomes `after` when the pass ends */
  newest?: number;
}

function readCursor(raw: string | null, nowMs: number, sinceDays: number): GmailCursor {
  if (raw) {
    try {
      const c = JSON.parse(raw) as Partial<GmailCursor>;
      if (typeof c.after === 'number' && Number.isFinite(c.after)) {
        return {
          after: Math.max(0, Math.floor(c.after)),
          ...(typeof c.page === 'string' && c.page ? { page: c.page } : {}),
          ...(typeof c.newest === 'number' && Number.isFinite(c.newest) ? { newest: Math.floor(c.newest) } : {}),
        };
      }
    } catch {
      // an unreadable cursor starts a fresh pass from the default window
    }
  }
  return { after: Math.floor(nowMs / 1000) - sinceDays * 86_400 };
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
}

export interface GmailAttachmentRef {
  attachmentId: string;
  fileName: string;
  mimeType: string;
  partId: string;
  sizeBytes: number | null;
}

/** Attachments of a message, from Composio's `attachmentList` or, failing that, Gmail's own `payload.parts`. */
export function gmailAttachmentsOf(message: Record<string, unknown>): GmailAttachmentRef[] {
  const out: GmailAttachmentRef[] = [];
  const list = Array.isArray(message.attachmentList) ? message.attachmentList : [];
  list.forEach((raw, index) => {
    const a = asObj(raw);
    const attachmentId = str(a.attachmentId ?? a.attachment_id ?? a.id ?? asObj(a.body).attachmentId);
    const fileName = str(a.filename ?? a.fileName ?? a.file_name ?? a.name);
    if (!attachmentId || !fileName) return;
    const size = Number(a.size ?? asObj(a.body).size);
    out.push({
      attachmentId,
      fileName,
      mimeType: str(a.mimeType ?? a.mime_type ?? a.mimetype).toLowerCase(),
      partId: str(a.partId ?? a.part_id) || `i${index}`,
      sizeBytes: Number.isFinite(size) && size > 0 ? size : null,
    });
  });
  if (out.length > 0) return out;
  const walk = (part: Record<string, unknown>) => {
    const body = asObj(part.body);
    const attachmentId = str(body.attachmentId);
    const fileName = str(part.filename);
    if (attachmentId && fileName) {
      const size = Number(body.size);
      out.push({
        attachmentId,
        fileName,
        mimeType: str(part.mimeType).toLowerCase(),
        partId: str(part.partId) || `p${out.length}`,
        sizeBytes: Number.isFinite(size) && size > 0 ? size : null,
      });
    }
    for (const child of Array.isArray(part.parts) ? part.parts : []) walk(asObj(child));
  };
  walk(asObj(message.payload));
  return out;
}

/** The type LedgerFlow keeps this attachment as, or null to leave it in the mailbox. */
export function keptTypeOf(att: Pick<GmailAttachmentRef, 'fileName' | 'mimeType'>): string | null {
  const ext = att.fileName.toLowerCase().split('.').pop() ?? '';
  const byExt = KEPT_TYPES[ext] ?? null;
  const mime = att.mimeType.split(';')[0];
  if (KEPT_MIME.has(mime)) return mime === 'image/jpg' ? 'image/jpeg' : mime;
  // mail clients often send application/octet-stream; the name decides then
  if (!mime || mime === 'application/octet-stream') return byExt;
  return null;
}

function messageSeconds(message: Record<string, unknown>): number | null {
  const internal = Number(message.internalDate);
  if (Number.isFinite(internal) && internal > 0) return Math.floor(internal / 1000);
  const ts = Date.parse(str(message.messageTimestamp));
  return Number.isFinite(ts) ? Math.floor(ts / 1000) : null;
}

function cleanQuery(raw: unknown): string {
  // a workspace may narrow the search (e.g. "label:receipts"); quotes and braces are kept, control chars are not
  return typeof raw === 'string' ? Array.from(raw, ch => (ch.charCodeAt(0) < 0x20 ? ' ' : ch)).join('').trim().slice(0, 200) : '';
}

export function createGmailComposioSyncAdapter(deps: { now?: () => Date } = {}): IntegrationSyncAdapter {
  const nowMs = () => (deps.now ? deps.now() : new Date()).getTime();
  return {
    async pullPage({ connection, credentials, cursor, pageSize }) {
      const accountId = credentials.extra?.composioConnectedAccountId;
      const userId = composioUserIdForWorkspace(connection.workspaceId);
      if (!accountId) throw composioError('Gmail is not signed in yet; reconnect Gmail (reauth_required).', 409, 'reauth_required');
      const meta = asObj(connection.metadata);
      const sinceDays = Math.min(365, Math.max(1, Number(meta.importSinceDays) || DEFAULT_IMPORT_SINCE_DAYS));
      const state = readCursor(cursor, nowMs(), sinceDays);
      const extra = cleanQuery(meta.gmailQuery);
      const query = `has:attachment -in:sent -in:drafts after:${state.after}${extra ? ` ${extra}` : ''}`;

      const fetched = await executeComposioReadTool('GMAIL_FETCH_EMAILS', {
        connectedAccountId: accountId,
        userId,
        arguments: {
          query,
          max_results: Math.max(1, Math.min(pageSize, MAX_MESSAGES_PER_PAGE)),
          include_payload: true,
          ...(state.page ? { page_token: state.page } : {}),
        },
      });
      const messages = (Array.isArray(fetched.messages) ? fetched.messages : []).map(asObj);
      const nextPage = str(fetched.nextPageToken);

      const records: ExternalSyncItem[] = [];
      let newest = state.newest ?? state.after;
      for (const message of messages) {
        const messageId = str(message.messageId ?? message.id);
        if (!messageId) continue;
        const seconds = messageSeconds(message);
        if (seconds !== null && seconds > newest) newest = seconds;
        for (const att of gmailAttachmentsOf(message)) {
          const mimeType = keptTypeOf(att);
          if (!mimeType) continue;
          if (att.sizeBytes !== null && att.sizeBytes > GMAIL_MAX_ATTACHMENT_BYTES) continue;
          if (mimeType.startsWith('image/') && att.sizeBytes !== null && att.sizeBytes < GMAIL_MIN_IMAGE_BYTES) continue;
          try {
            assertStorableName(att.fileName);
          } catch (err) {
            if (err instanceof StoredFileRefused) continue;
            throw err;
          }
          const staged = await executeComposioReadTool('GMAIL_GET_ATTACHMENT', {
            connectedAccountId: accountId,
            userId,
            arguments: { message_id: messageId, attachment_id: att.attachmentId, file_name: att.fileName, user_id: 'me' },
          });
          const file = asObj(staged.file);
          const s3url = str(file.s3url ?? staged.s3url ?? file.url);
          if (!s3url) continue;
          let bytes: Buffer;
          try {
            bytes = await downloadComposioFile(s3url, GMAIL_MAX_ATTACHMENT_BYTES);
          } catch (err) {
            if ((err as { code?: string })?.code === 'FILE_TOO_LARGE') continue;
            throw err;
          }
          if (mimeType.startsWith('image/') && bytes.length < GMAIL_MIN_IMAGE_BYTES) continue;
          const fileUrl = `data:${mimeType};base64,${bytes.toString('base64')}`;
          // the same checks document.save makes: a refused file is left in the mailbox, never quarantined with its bytes
          try {
            assertStorableFile(fileUrl, mimeType);
          } catch (err) {
            if (err instanceof StoredFileRefused) continue;
            throw err;
          }
          const contentHash = crypto.createHash('sha256').update(bytes).digest('hex');
          records.push({
            entityType: 'document',
            externalId: `${messageId}:${att.partId}`,
            externalVersion: contentHash.slice(0, 16),
            contentHash,
            commandName: 'document.save',
            input: {
              name: att.fileName.slice(0, 200),
              fileUrl,
              mimeType,
              sizeBytes: bytes.length,
              tags: ['inbox', 'gmail'],
              source: 'gmail',
            },
            diagnosticPayload: { messageId, partId: att.partId, name: att.fileName, mimeType, sizeBytes: bytes.length },
          });
        }
      }

      if (nextPage) {
        return { records, nextCursor: JSON.stringify({ after: state.after, page: nextPage, newest }), hasMore: true };
      }
      // the pass is over: next time, only mail after the newest one seen (a minute of overlap; links dedupe it)
      return { records, nextCursor: JSON.stringify({ after: Math.max(state.after, newest - 60) }), hasMore: false };
    },
  };
}
