import crypto from 'node:crypto';
import type { Firestore } from '../db/firestore';
import { getTrustedAppUrl } from '../utils/urlHelper';
import { guardEffect } from '../services/sandboxEffects';
import { assertStorableName, assertStorableUpload, StoredFileRefused } from '../services/storedFileCheck';
import {
  composioError,
  composioUserIdForWorkspace,
  createComposioConnectLink,
  deleteComposioConnectedAccount,
  downloadComposioFile,
  executeComposioReadTool,
  getComposioConnectedAccount,
  COMPOSIO_READ_TOOLS,
  type ComposioConnectedAccount,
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

/**
 * #1316 L5: after Google sign-in, Composio sends the person who consented (with the link's query parameters) to this
 * address, so it must be this app: the trusted app origin (`getTrustedAppUrl`, never a request header), or a local
 * development server when this is not production. Any other HTTPS site was accepted before, so a crafted connect
 * link could send an owner's consent redirect elsewhere.
 */
export function assertSafeCallbackUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw httpErr('callbackUrl must be a valid URL', 400, 'INVALID_INPUT');
  }
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (local && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    if (process.env.NODE_ENV === 'production') throw httpErr('callbackUrl must be on this app\'s address', 400, 'INVALID_INPUT');
    return parsed.toString();
  }
  if (parsed.protocol !== 'https:') throw httpErr('callbackUrl must use HTTPS', 400, 'INVALID_INPUT');
  let trustedOrigin = '';
  try {
    trustedOrigin = new URL(getTrustedAppUrl()).origin;
  } catch {
    // no trusted address is configured: nothing can match it
  }
  if (parsed.origin !== trustedOrigin) throw httpErr('callbackUrl must be on this app\'s address', 400, 'INVALID_INPUT');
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

/**
 * The Composio account must be exactly the one this workspace started: the same id, the workspace's own Composio
 * user, the Gmail toolkit and the server's Gmail auth config. Every field must be present and match; an answer
 * that leaves one out is refused (fail closed), so a stored id can never reach another workspace's mailbox.
 */
export function assertGmailAccountIsWorkspaces(
  account: ComposioConnectedAccount,
  expected: { accountId: string; workspaceId: string; authConfigId: string },
): void {
  if (account.id !== expected.accountId) {
    throw httpErr('Composio answered for a different Gmail sign-in.', 409, 'CONNECTION_MISMATCH');
  }
  if (account.userId !== composioUserIdForWorkspace(expected.workspaceId)) {
    throw httpErr('That Gmail sign-in does not belong to this workspace.', 403, 'CONNECTION_MISMATCH');
  }
  if (account.toolkit !== 'gmail') {
    throw httpErr('That sign-in is not a Gmail connection.', 409, 'CONNECTION_MISMATCH');
  }
  if (account.authConfigId !== expected.authConfigId) {
    throw httpErr('That Gmail sign-in was made with a different app setup; connect Gmail again.', 409, 'CONNECTION_MISMATCH');
  }
}

/**
 * Makes a Composio sign-in link for this workspace's mailbox and keeps the pending connection in the vault.
 *
 * The connection is the workspace's, not the person's: the Composio user is `lf_<workspaceId>`, every owner and
 * accountant of the workspace can sync, check and disconnect it, and the mailbox's attachments land in the
 * workspace's documents. Whoever signs in consents for the workspace; their id and the time are kept in the
 * connection's metadata (`consentByUid`, `consentAt`, `consentScope: 'workspace'`), and any owner or accountant
 * can revoke it with Disconnect, which also deletes the sign-in at Composio.
 */
export async function startGmailConnect(
  db: Firestore,
  input: { workspaceId: string; actorUid: string; callbackUrl: string; displayName?: string; now?: () => Date },
): Promise<StartGmailConnectResult> {
  const callbackUrl = assertSafeCallbackUrl(input.callbackUrl);
  guardEffect({ kind: 'integration', action: 'gmail.connect.start', target: input.workspaceId }, db);
  const authConfigId = gmailAuthConfigId();
  const userId = composioUserIdForWorkspace(input.workspaceId);
  const existing = await findGmailConnection(db, input.workspaceId);
  if (existing?.status === 'connected') {
    throw httpErr('Gmail is already connected; disconnect it before signing in again.', 409, 'ALREADY_CONNECTED');
  }
  // Reconnect (a pending sign-in whose link expired, or an ended one): the same connection takes the new Composio
  // account, so its cursor and links carry on and nothing is imported twice. A different mailbox from scratch is
  // Disconnect, then Connect: that makes a new connection with a fresh window.
  const link = await createComposioConnectLink({ authConfigId, userId, callbackUrl });
  let replaced = null as string | null;
  let connection: PublicIntegrationConnection;
  try {
    connection = await upsertIntegrationConnection(db, {
      workspaceId: input.workspaceId,
      connectionId: existing?.id,
      provider: 'gmail',
      displayName: input.displayName?.trim() || existing?.displayName || 'Gmail (receipts inbox)',
      externalAccountId: link.connectedAccountId,
      status: 'pending_auth',
      scopes: [...COMPOSIO_READ_TOOLS],
      credentials: { extra: { composioConnectedAccountId: link.connectedAccountId, composioUserId: userId, via: 'composio' } },
      metadata: {
        ...((existing?.metadata ?? {}) as Record<string, string | number | boolean | null>),
        via: 'composio',
        consentScope: 'workspace',
        consentByUid: input.actorUid,
        consentAt: (input.now ? input.now() : new Date()).toISOString(),
      },
      actorUid: input.actorUid,
      now: input.now,
      rebind: { onRebind: previous => { replaced = previous; } },
    });
  } catch (err) {
    // nothing local points at the new sign-in: remove it at Composio rather than leave it behind
    await deleteComposioConnectedAccount(link.connectedAccountId).catch(() => undefined);
    throw err;
  }
  // the sign-in this one replaced (an older link, or one a concurrent start made) is removed at Composio; it was
  // never connected here, and a failed removal must not undo the new link the person is about to open
  if (replaced && replaced !== link.connectedAccountId) {
    await deleteComposioConnectedAccount(replaced).catch(() => undefined);
  }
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
  if (!accountId) throw httpErr('This Gmail connection has no sign-in yet; connect Gmail again.', 409, 'CONNECTION_INCOMPLETE');
  const account = await getComposioConnectedAccount(accountId);
  assertGmailAccountIsWorkspaces(account, { accountId, workspaceId: input.workspaceId, authConfigId: gmailAuthConfigId() });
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
  // Which Composio sign-in to delete. Only "already disconnected / nothing stored" means there is none; a vault
  // that cannot be read (wrong encryption key, database error) falls back to the id kept in the clear on the
  // connection, and with neither the connection stays as it is, so a live sign-in is never left behind unseen.
  let accountId: string | undefined;
  try {
    const { credentials } = await getIntegrationCredentials(db, input.workspaceId, input.connectionId);
    accountId = credentials.extra?.composioConnectedAccountId || undefined;
  } catch (err) {
    if ((err as { code?: string })?.code !== 'CONNECTION_DISCONNECTED') {
      accountId = current.externalAccountId || undefined;
      if (!accountId) {
        throw httpErr(
          'The stored Gmail sign-in could not be read, so it was not removed. Nothing was changed; try again, and if it keeps failing ask whoever runs this app to check the server\'s encryption key.',
          503,
          'REVOCATION_PENDING',
        );
      }
    }
  }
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
  /** messages of the current Gmail page already imported in full (a page cut short by the budget resumes here) */
  doneIds?: string[];
  /** the message cut short in the middle, and the first of its attachments not imported yet */
  partial?: { id: string; next: number };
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
          ...(Array.isArray(c.doneIds) ? { doneIds: c.doneIds.filter((id): id is string => typeof id === 'string').slice(0, 50) } : {}),
          ...(c.partial && typeof c.partial.id === 'string' && Number.isInteger(c.partial.next) && c.partial.next >= 0
            ? { partial: { id: c.partial.id, next: c.partial.next } }
            : {}),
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

/**
 * What one call may hold in memory and spend before it hands back what it has: every file is kept as base64 in the
 * page's records until they are ingested, and a serverless call has a time limit. The rest of the Gmail page is
 * picked up by the next call (the cursor names where), so the budget never drops a file.
 */
export const GMAIL_PAGE_BUDGET = { maxBytes: 20_000_000, maxFiles: 12, maxMs: 40_000 };

export function createGmailComposioSyncAdapter(
  deps: { now?: () => Date; budget?: Partial<typeof GMAIL_PAGE_BUDGET>; clock?: () => number } = {},
): IntegrationSyncAdapter {
  const nowMs = () => (deps.now ? deps.now() : new Date()).getTime();
  const budget = { ...GMAIL_PAGE_BUDGET, ...deps.budget };
  const clock = deps.clock ?? (() => Date.now());
  return {
    async pullPage({ connection, credentials, cursor, pageSize }) {
      const startedMs = clock();
      const accountId = credentials.extra?.composioConnectedAccountId;
      const userId = composioUserIdForWorkspace(connection.workspaceId);
      if (!accountId) throw composioError('Gmail is not signed in yet; reconnect Gmail (reauth_required).', 409, 'reauth_required');
      // checked on every run, not only when connecting: the account must still be this workspace's and signed in
      const account = await getComposioConnectedAccount(accountId);
      assertGmailAccountIsWorkspaces(account, { accountId, workspaceId: connection.workspaceId, authConfigId: gmailAuthConfigId() });
      if (statusFromComposio(account.status) !== 'connected') {
        throw composioError(`Gmail access ended (${account.status}); reconnect Gmail (reauth_required).`, 409, 'reauth_required');
      }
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
      // an answer of another shape (a provider change) stops the run instead of reading as "no mail"
      if (!Array.isArray(fetched.messages)) {
        throw composioError('Gmail search answered in an unexpected shape; nothing was imported and the run will be retried.', 502, 'COMPOSIO_TOOL_FAILED');
      }
      const messages = fetched.messages.map(asObj);
      const nextPage = str(fetched.nextPageToken);

      const records: ExternalSyncItem[] = [];
      let newest = state.newest ?? state.after;
      const doneIds = new Set(state.doneIds ?? []);
      let heldBytes = 0;
      // stop before the budget is spent, never before the first file: every call makes progress
      const spent = (nextBytes: number) =>
        records.length > 0 &&
        (records.length >= budget.maxFiles || heldBytes + nextBytes > budget.maxBytes || clock() - startedMs > budget.maxMs);
      const cutShort = (partial?: { id: string; next: number }) => ({
        records,
        nextCursor: JSON.stringify({
          after: state.after,
          ...(state.page ? { page: state.page } : {}),
          newest,
          doneIds: [...doneIds],
          ...(partial ? { partial } : {}),
        }),
        hasMore: true,
      });
      for (const message of messages) {
        const messageId = str(message.messageId ?? message.id);
        if (!messageId) {
          throw composioError('Gmail answered with a message that has no id; the run will be retried.', 502, 'COMPOSIO_TOOL_FAILED');
        }
        if (doneIds.has(messageId)) continue;
        const seconds = messageSeconds(message);
        if (seconds !== null && seconds > newest) newest = seconds;
        const attachments = gmailAttachmentsOf(message);
        const from = state.partial?.id === messageId ? state.partial.next : 0;
        for (let index = from; index < attachments.length; index++) {
          const att = attachments[index];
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
          if (spent(att.sizeBytes ?? GMAIL_MAX_ATTACHMENT_BYTES)) return cutShort({ id: messageId, next: index });
          const staged = await executeComposioReadTool('GMAIL_GET_ATTACHMENT', {
            connectedAccountId: accountId,
            userId,
            arguments: { message_id: messageId, attachment_id: att.attachmentId, file_name: att.fileName, user_id: 'me' },
          });
          const file = asObj(staged.file);
          const s3url = str(file.s3url ?? staged.s3url ?? file.url);
          // a receipt that could not be staged is not skipped: the run stops, the cursor stays, and it is retried
          if (!s3url) {
            throw composioError(`Gmail did not hand over the attachment "${att.fileName.slice(0, 80)}"; the run will be retried.`, 502, 'COMPOSIO_TOOL_FAILED');
          }
          let bytes: Buffer;
          try {
            bytes = await downloadComposioFile(s3url, GMAIL_MAX_ATTACHMENT_BYTES);
          } catch (err) {
            if ((err as { code?: string })?.code === 'FILE_TOO_LARGE') continue;
            throw err;
          }
          if (mimeType.startsWith('image/') && bytes.length < GMAIL_MIN_IMAGE_BYTES) continue;
          const fileUrl = `data:${mimeType};base64,${bytes.toString('base64')}`;
          // the one shared stored-file check: a refused file is left in the mailbox, never quarantined with its bytes
          try {
            assertStorableUpload({ name: att.fileName, fileUrl, mimeType });
          } catch (err) {
            if (err instanceof StoredFileRefused) continue;
            throw err;
          }
          heldBytes += fileUrl.length;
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
        doneIds.add(messageId);
      }

      if (nextPage) {
        return { records, nextCursor: JSON.stringify({ after: state.after, page: nextPage, newest }), hasMore: true };
      }
      // the pass is over: next time, only mail after the newest one seen (a minute of overlap; links dedupe it)
      return { records, nextCursor: JSON.stringify({ after: Math.max(state.after, newest - 60) }), hasMore: false };
    },
  };
}
