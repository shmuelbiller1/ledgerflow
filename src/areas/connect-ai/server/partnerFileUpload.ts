/**
 * Handing real files in from a connected AI.
 *
 * The app asks for a place (files.upload), sends the bytes there once, and gets a file number. The place lives on the
 * connection's own grant: it belongs to this connection and these books, works once and only for a few minutes.
 * The bytes take the same checks as a file a person uploads: the type comes from the bytes, a PDF that runs
 * something is replaced by a cleaned copy, the plan's storage limit is checked, and the same file is one document.
 * The server never fetches an address an app names.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import type { Firestore } from '../../../server/db/firestore';
import { AGENT_GRANTS_COLLECTION, AgentGrantRefused, grantMeetsTwoStep, type AgentGrantContext, type AgentGrantRecord } from '../../../server/auth/agentGrant';
import { LEDGER_WRITER_ROLES } from '../../../server/middleware/requireLedgerWriter';
import {
  PARTNER_FILE_UPLOAD_ACTIVE_MAX, PARTNER_FILE_UPLOAD_MAX_BYTES, PARTNER_FILE_UPLOAD_TTL_SECONDS,
  type PartnerFileUploadPlace,
} from '../../../lib/agentPartnerContract';
import { assertStorableName, assertStorableUpload, storedFileMarks, StoredFileRefused, type StoredFileCheckResult } from '../../../server/services/storedFileCheck';
import { assertStorageCapacity, storedFileBytes, writeStorageBytesCache } from '../../../server/services/planLimitEnforcement';
import { writeServerAuditLog } from '../../../server/services/auditLogService';

export const fileUploadPlaceSchema = z.object({
  /** The name the file will have in the books; no address, link or other field is taken. */
  name: z.string().trim().min(1).max(200).optional(),
  mimeType: z.string().trim().min(1).max(120).optional(),
}).strict();

export interface PartnerFileUploadPlaceView {
  uploadId: string;
  uploadPath: string;
  expiresAt: string;
  maxBytes: number;
  method: 'POST';
  headers: Record<string, string>;
}

const sha256 = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');

function requireWriter(context: AgentGrantContext): void {
  if (!LEDGER_WRITER_ROLES.includes(context.role)) {
    throw new AgentGrantRefused('This person’s role cannot hand in files for this grant', 403, 'ROLE_REQUIRED');
  }
  if (!grantMeetsTwoStep(context)) {
    throw new AgentGrantRefused('This workspace requires two-step sign-in. Ask an owner to sign in with two steps and connect this app again', 403, 'TWO_STEP_REQUIRED');
  }
}

/** A stored file document handed in through a connected app. */
export interface PartnerFileDocument {
  id: string;
  workspaceId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  storageBytes: number;
  fileUrl: string;
  source: string;
  metadata: Record<string, unknown>;
  [key: string]: unknown;
}

export function safePartnerFileName(raw: unknown, fallback = 'file'): string {
  let name = '';
  for (const ch of String(raw ?? '')) {
    const code = ch.charCodeAt(0);
    name += code < 32 || code === 127 ? ' ' : ch;
  }
  name = name.replace(/[\\/]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  return name || fallback;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** The type as the bytes show it, never only as the sender called it. */
export function mimeTypeOfBytes(bytes: Buffer, name = '', declared = ''): string {
  const head = bytes.subarray(0, 16);
  if (head.subarray(0, 4).toString('latin1') === '%PDF') return 'application/pdf';
  if (head.length >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'image/png';
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (head.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (head.length >= 12 && head.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = head.subarray(8, 12).toString('latin1');
    if (/^(heic|heix|hevc|heim|heis|hevm|hevs|mif1|msf1)$/i.test(brand)) return 'image/heic';
  }
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b) {
    const ext = extensionOf(name);
    if (ext === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    if (ext === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (declared === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return declared;
    return declared || 'application/zip';
  }
  if (head.length >= 8 && head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) {
    return extensionOf(name) === 'xls' ? 'application/vnd.ms-excel' : (declared || 'application/octet-stream');
  }
  const sample = bytes.subarray(0, 4096);
  const text = !sample.includes(0) ? sample.toString('utf8').replace(/^\uFEFF/, '').trim() : '';
  if (text) {
    const ext = extensionOf(name);
    if (declared && declared !== 'application/octet-stream' && !declared.startsWith('image/')) return declared;
    if (ext === 'csv' || text.includes(',') || text.includes('\t') || text.includes(';')) return 'text/csv';
    return declared && declared.startsWith('text/') ? declared : 'text/plain';
  }
  return declared || 'application/octet-stream';
}

/** Bytes of a stored base64 data address (never a URL: nothing is fetched). */
export function decodeStoredBytes(fileUrl: unknown): Buffer {
  if (typeof fileUrl !== 'string') return Buffer.alloc(0);
  const match = /^data:[^,]*,([A-Za-z0-9+/=\s]*)$/i.exec(fileUrl);
  if (!match) return Buffer.alloc(0);
  return Buffer.from(match[1], 'base64');
}

/** A file number resolves only to a file handed in to these books through a connected app. */
export async function findPartnerFile(db: Firestore, context: AgentGrantContext, fileNumber: unknown): Promise<PartnerFileDocument> {
  const id = typeof fileNumber === 'string' ? fileNumber.trim() : '';
  if (!id || id.length > 200 || /[\s/]/.test(id)) {
    throw new AgentGrantRefused('That is not a file number from files.upload.', 422, 'INVALID_INPUT', { fileNumber: fileNumber ?? null });
  }
  const snap = await db.collection('documents').doc(id).get();
  const data = snap.data() as PartnerFileDocument | undefined;
  const accepted = data?.source === 'partner-upload' || data?.metadata?.partnerUploadMatched === true;
  if (!snap.exists || !data || data.workspaceId !== context.workspaceId || !accepted) {
    throw new AgentGrantRefused('That file number is not a file handed in to these books. Ask for an upload place and send the file first.', 422, 'INVALID_INPUT', { fileNumber: id });
  }
  return { ...data, id };
}

/** Ask for one place: one use, a few minutes, this connection and these books only. */
export async function requestPartnerFileUpload(
  db: Firestore,
  context: AgentGrantContext,
  rawInput: unknown,
  now = Date.now(),
): Promise<PartnerFileUploadPlaceView> {
  const parsed = fileUploadPlaceSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new AgentGrantRefused('Ask for an upload place with only a name and type. A link or address is never taken: send the bytes yourself.', 400, 'INVALID_INPUT', parsed.error.issues);
  }
  requireWriter(context);
  if (parsed.data.name) {
    try { assertStorableName(safePartnerFileName(parsed.data.name)); }
    catch (error) {
      if (error instanceof StoredFileRefused) throw new AgentGrantRefused(error.message, 400, 'INVALID_INPUT');
      throw error;
    }
  }
  const at = new Date(now).toISOString();
  const expiresAt = new Date(now + PARTNER_FILE_UPLOAD_TTL_SECONDS * 1000).toISOString();
  const uploadId = `upl_${crypto.randomBytes(18).toString('base64url')}`;
  const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id);
  const place: PartnerFileUploadPlace = {
    id: uploadId, workspaceId: context.workspaceId, grantId: context.grant.id,
    ...(parsed.data.name ? { name: safePartnerFileName(parsed.data.name) } : {}),
    ...(parsed.data.mimeType ? { mimeType: parsed.data.mimeType } : {}),
    createdAt: at, expiresAt,
  };
  await db.runTransaction(async tx => {
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== context.workspaceId) throw new AgentGrantRefused('This grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
    const active = (grant.fileUploads ?? []).filter(row => !row.usedAt && Date.parse(row.expiresAt) > now);
    if (active.length >= PARTNER_FILE_UPLOAD_ACTIVE_MAX) {
      throw new AgentGrantRefused('This connection already has enough open upload places. Use one, or wait a few minutes.', 429, 'RATE_LIMITED', { openPlaces: active.length });
    }
    // no read after a write in the transaction
    tx.set(ref, { ...grant, fileUploads: [...active, place] }, { merge: false });
  });
  return {
    uploadId,
    uploadPath: `/api/v1/agent/v1/files/uploads/${uploadId}/content`,
    expiresAt,
    maxBytes: PARTNER_FILE_UPLOAD_MAX_BYTES,
    method: 'POST',
    headers: {
      'Content-Type': parsed.data.mimeType || 'application/octet-stream',
      ...(parsed.data.name ? { 'X-File-Name': encodeURIComponent(safePartnerFileName(parsed.data.name)) } : {}),
    },
  };
}

export interface PartnerFileUploadResult {
  fileNumber: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  contentHash: string;
  duplicate: boolean;
  created: boolean;
  uploadedAt: string;
}

/** Send the bytes to a place just asked for; the place is marked used in the same transaction that keeps the file. */
export async function uploadPartnerFile(
  db: Firestore,
  context: AgentGrantContext,
  uploadId: unknown,
  bytes: Buffer | undefined,
  options: { name?: unknown; mimeType?: unknown; now?: number } = {},
): Promise<PartnerFileUploadResult> {
  const now = options.now ?? Date.now();
  requireWriter(context);
  const id = typeof uploadId === 'string' ? uploadId.trim() : '';
  if (!id) throw new AgentGrantRefused('Ask for an upload place first with files.upload.', 400, 'INVALID_INPUT');
  if (!bytes || bytes.length === 0) throw new AgentGrantRefused('Send the file bytes as the request body.', 400, 'INVALID_INPUT');
  if (bytes.length > PARTNER_FILE_UPLOAD_MAX_BYTES) {
    throw new AgentGrantRefused('A file may hold at most 4.4 MB.', 413, 'INVALID_INPUT');
  }
  const live = (await db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id).get()).data() as AgentGrantRecord | undefined;
  if (!live || live.workspaceId !== context.workspaceId) throw new AgentGrantRefused('This grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
  const open = (live.fileUploads ?? []).find(row => row.id === id);
  if (!open || open.workspaceId !== context.workspaceId || open.grantId !== context.grant.id || open.usedAt || Date.parse(open.expiresAt) <= now) {
    throw new AgentGrantRefused('This upload place has expired or was already used. Ask for a new one.', 410, 'INVALID_INPUT', { uploadId: id });
  }
  const rawName = typeof options.name === 'string' && options.name.trim() ? options.name : open.name;
  const safeName = safePartnerFileName(rawName, `upload-${id.slice(-8)}`);
  try { assertStorableName(safeName); }
  catch (error) {
    if (error instanceof StoredFileRefused) throw new AgentGrantRefused(error.message, 400, 'INVALID_INPUT');
    throw error;
  }
  const declared = typeof options.mimeType === 'string' && options.mimeType.trim()
    ? options.mimeType.trim().toLowerCase().split(';')[0]
    : (open.mimeType || '');
  const mimeType = mimeTypeOfBytes(bytes, safeName, declared);
  const dataUrl = `data:${mimeType};base64,${bytes.toString('base64')}`;
  let fileCheck: StoredFileCheckResult;
  try {
    fileCheck = assertStorableUpload({ name: safeName, fileUrl: dataUrl, mimeType });
  } catch (error) {
    if (error instanceof StoredFileRefused) throw new AgentGrantRefused(error.message, 400, 'INVALID_INPUT');
    throw error;
  }
  const storedUrl = fileCheck.cleanedFileUrl ?? dataUrl;
  const storedName = fileCheck.cleanedFileUrl ? safePartnerFileName(safeName) : safeName;
  const storedBytes = fileCheck.cleanedBytes ?? bytes;
  const sizeBytes = fileCheck.cleanedFileUrl && fileCheck.cleanedSizeBytes !== undefined ? fileCheck.cleanedSizeBytes : bytes.length;
  const contentHash = sha256(storedBytes);
  const at = new Date(now).toISOString();
  const grantRef = db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id);
  return db.runTransaction(async tx => {
    const grant = (await tx.get(grantRef)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== context.workspaceId) throw new AgentGrantRefused('This grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
    const place = (grant.fileUploads ?? []).find(row => row.id === id);
    if (!place || place.workspaceId !== context.workspaceId || place.grantId !== context.grant.id || place.usedAt || Date.parse(place.expiresAt) <= now) {
      throw new AgentGrantRefused('This upload place has expired or was already used. Ask for a new one.', 410, 'INVALID_INPUT', { uploadId: id });
    }
    // Reads first, writes after: workspace, an existing document of the same bytes, then the plan's storage total.
    const wsData = (await tx.get(db.collection('workspaces').doc(context.workspaceId))).data() as Record<string, unknown> | undefined;
    if (!wsData) throw new AgentGrantRefused('These books are not available', 404, 'NOT_FOUND');
    const storedHashMatches = (data: Record<string, unknown>) => {
      const stored = decodeStoredBytes(data.fileUrl);
      return stored.length > 0 && sha256(stored) === contentHash;
    };
    const hashed = await tx.get(db.collection('documents').where('workspaceId', '==', context.workspaceId).where('metadata.contentHash', '==', contentHash));
    const byBytes = (docs: typeof hashed.docs) => docs.map(doc => ({ id: doc.id, ref: doc.ref, data: doc.data() as Record<string, unknown> }))
      .find(doc => storedHashMatches(doc.data));
    let existing = byBytes(hashed.docs);
    if (!existing) {
      const sameSize = await tx.get(db.collection('documents')
        .where('workspaceId', '==', context.workspaceId).where('sizeBytes', '==', sizeBytes));
      existing = byBytes(sameSize.docs);
    }
    const keptPlaces = (grant.fileUploads ?? []).filter(row => row.id !== id && !row.usedAt && Date.parse(row.expiresAt) > now);
    if (existing) {
      // Same bytes known again: the same document, never a second one. A person's upload is accepted as handed in once matched.
      const existingMeta = existing.data.metadata && typeof existing.data.metadata === 'object' ? existing.data.metadata as Record<string, unknown> : {};
      if (existing.data.source !== 'partner-upload' || existingMeta.contentHash !== contentHash || existingMeta.partnerUploadMatched !== true) {
        tx.update(existing.ref, { metadata: { ...existingMeta, contentHash, partnerUploadMatched: true } });
      }
      tx.set(grantRef, { ...grant, fileUploads: keptPlaces }, { merge: false });
      return {
        fileNumber: existing.id, name: String(existing.data.name ?? storedName), mimeType: String(existing.data.mimeType ?? mimeType),
        sizeBytes: Number(existing.data.sizeBytes ?? sizeBytes), contentHash, duplicate: true, created: false, uploadedAt: at,
      };
    }
    const measuredBytes = storedFileBytes({ fileUrl: storedUrl, sizeBytes });
    const storageCache = await assertStorageCapacity(tx, db, context.workspaceId, wsData, measuredBytes, 0);
    const ref = db.collection('documents').doc();
    const fileNumber = (ref as unknown as { id: string }).id;
    tx.set(ref, {
      id: fileNumber,
      uid: context.personId,
      workspaceId: context.workspaceId,
      name: storedName,
      fileUrl: storedUrl,
      mimeType,
      sizeBytes,
      storageBytes: measuredBytes,
      source: 'partner-upload',
      tags: ['inbox', 'partner-upload'],
      metadata: {
        contentHash,
        partnerGrantId: grant.id,
        partnerClientName: grant.clientName,
        fileUploadId: id,
        uploadedBy: 'connected-app',
      },
      ...storedFileMarks(fileCheck),
      createdAt: at,
      updatedAt: at,
    });
    tx.set(grantRef, { ...grant, fileUploads: keptPlaces }, { merge: false });
    writeStorageBytesCache(tx, db, storageCache);
    return { fileNumber, name: storedName, mimeType, sizeBytes, contentHash, duplicate: false, created: true, uploadedAt: at };
  }).then(async result => {
    if (result.created) {
      await writeServerAuditLog({
        workspaceId: context.workspaceId, uid: context.personId, ...(context.grant.personEmail ? { email: context.grant.personEmail } : {}),
        action: 'PARTNER_FILE_UPLOADED', entityType: 'documents', entityId: result.fileNumber,
        details: {
          description: `${context.grant.clientName} handed in a file`,
          clientId: context.grant.clientId, clientName: context.grant.clientName, fileNumber: result.fileNumber,
          name: result.name, mimeType: result.mimeType, sizeBytes: result.sizeBytes,
        },
      }, { db }).catch(() => { /* the file is kept even if the history note could not be written */ });
    }
    return result;
  });
}
