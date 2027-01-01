import { trimmedText, integer, nonempty, recordId, z } from '../../lib/validation';

import { ATTACHMENT_COLLECTIONS, mayRemoveAttachment } from '../../lib/attachments';
import { isPostable } from '../../lib/txFilters';
import type { Transaction } from '../../types';
import { CommandRefusal } from '../utils/commandExecutor';
import { HttpError } from '../auth/requestUser';
import type { CommandContext, CommandDefinition } from './types';
import { hasPlatformAdminOverride } from '../../areas/platform/server/platformAdminDirectory';
import { assertStorableUpload, storedFileMarks, StoredFileRefused, type StoredFileCheckResult } from '../services/storedFileCheck';
import { assertStorageCapacity, storedFileBytes, writeStorageBytesCache } from '../services/planLimitEnforcement';
import { VENDOR_UPLOADS } from '../services/vendorPortalService';

/**
 * A file kept with the books: the Vault's uploads, the receipt a person snapped, the invoice a record was attached to.
 *
 * Three screens wrote this collection with `addDoc` and one rewrote it with `updateDoc`, and every one of them sent
 * `uid`, `workspaceId` and `createdAt` from the tab. Two things that costs, both quiet:
 *
 * - the row could name another workspace, so `documents` was the one collection where a tab could file something into
 *   a book it could not otherwise write;
 * - the timestamp was the device's, which is how a receipt ends up dated before the bill it justifies.
 *
 * So there is one command for both halves of the act: a new document (`saveDocument` in the screens) and a link from
 * an existing one to the record it belongs to (`linkDocument`). The second is why `name` is optional when `id` is
 * named — linking a receipt to the draft bill it became must not require re-sending the file.
 *
 * What it is **not**: the upload. `fileUrl` is what the storage step already produced (a data URI or a signed URL);
 * this writes the row that points at it. Nothing here posts, posts nothing to the ledger, and a document never
 * carries a balance.
 */
const idSchema = recordId;
const text = (max: number) => trimmedText.max(max);

export const documentSaveInput = z.object({
  /** present when an existing document is being linked to a record; absent when a new one is written */
  id: idSchema.optional(),
  name: text(200).min(1).optional(),
  /** the storage answer: a data URI or a URL; the row points at it and never contains the file twice */
  fileUrl: text(8_000_000).min(1).optional(),
  mimeType: text(120).optional(),
  sizeBytes: integer.min(0).max(200_000_000).optional(),
  tags: z.array(text(60)).max(20).optional(),
  /** what filed it (a vault upload, a snapped receipt, an attachment), kept for the list's own grouping */
  source: text(60).optional(),
  /** the record this file belongs to: both halves, or neither */
  linkedCollection: z.enum(ATTACHMENT_COLLECTIONS).optional(),
  linkedId: text(200).optional(),
  linkedLabel: text(120).optional(),
  /** the entry a vault document was posted to, once the person injects it into the ledger */
  linkedTransactionId: text(200).optional(),
  /** E-51: bounded OCR text extracted from a scanned receipt/document, merged into metadata.ocrText without clobbering sibling metadata */
  ocrText: text(20_000).optional(),
}).strict()
  .refine(input => (input.linkedCollection === undefined) === (input.linkedId === undefined),
    'A document is linked to a record by naming both the collection and the record.')
  .refine(input => input.id !== undefined || (input.name !== undefined && input.fileUrl !== undefined),
    'A new document needs its name and the file it points at.');

type SaveInput = z.output<typeof documentSaveInput>;
const ROLES = ['owner', 'accountant', 'bookkeeper'] as const;
const EVIDENCE_ACTORS = ['owner', 'accountant'] as const;
export type DocumentSaved = { id: string; created: boolean; linkedTransactionId?: string };

const EVIDENCE_LINK_FIELDS = ['linkedTransactionId', 'linkedCollection', 'linkedId'] as const;
const EVIDENCE_FILE_FIELDS = ['fileUrl', 'storagePath', 'mimeType', 'sizeBytes'] as const;

/**
 * The file as it will be kept: what is sent now together with what the document already holds, so a text file cannot
 * become a `.pdf` by a rename. A file kept before a rule existed can still be renamed: only a change for the worse is refused.
 */
function checkKeptFile(fields: Pick<SaveInput, 'fileUrl' | 'mimeType' | 'name'>, existing: Record<string, unknown> | undefined): StoredFileCheckResult {
  const kept = (key: 'fileUrl' | 'mimeType' | 'name') => typeof existing?.[key] === 'string' ? existing[key] as string : undefined;
  const none = 'https://placeholder.invalid/';
  if (fields.fileUrl !== undefined) return assertStorableUpload({ name: fields.name ?? kept('name'), fileUrl: fields.fileUrl, mimeType: fields.mimeType });
  const sent = assertStorableUpload({ name: fields.name, fileUrl: none, mimeType: fields.mimeType });
  const before = { name: kept('name'), fileUrl: kept('fileUrl') ?? none, mimeType: kept('mimeType') };
  const after = { ...before, name: fields.name ?? before.name, mimeType: fields.mimeType ?? before.mimeType };
  if (after.name === before.name && after.mimeType === before.mimeType) return sent;
  try {
    return assertStorableUpload(after);
  } catch (err) {
    if (!(err instanceof StoredFileRefused)) throw err;
    try { assertStorableUpload(before); } catch { return sent; }
    throw err;
  }
}

export const documentSaveCommand: CommandDefinition<typeof documentSaveInput, DocumentSaved> = {
  name: 'document.save', apiKeyScope: 'write:transactions',
  input: documentSaveInput,
  roles: ROLES,
  async handler(ctx: CommandContext, tx, input: SaveInput) {
    const now = new Date().toISOString();
    const { id, ocrText, pdfLocked: _clientPdfLocked, pdfCleaned: _clientPdfCleaned, pdfCleanedItems: _clientPdfCleanedItems, pdfCleanedSigned: _clientPdfCleanedSigned, ...fields } = input as SaveInput & { pdfLocked?: unknown; pdfCleaned?: unknown; pdfCleanedItems?: unknown; pdfCleanedSigned?: unknown };
    let fileCheck: StoredFileCheckResult | null = null;
    const docRef = id ? ctx.db.collection('documents').doc(id) : null;
    const existingSnapshot = docRef ? await tx.get(docRef) : null;
    const existingDoc = existingSnapshot?.data() as Record<string, unknown> | undefined;
    if (docRef && (!existingSnapshot?.exists || existingDoc?.workspaceId !== ctx.workspaceId)) {
      throw Object.assign(new HttpError('This document is not in the selected workspace.', 404), { code: 'NOT_FOUND' });
    }
    // SEC-9(b) / DEF-079 / SF-47: the one shared check of the name and the real bytes before a file is kept.
    if (fields.fileUrl !== undefined || fields.mimeType !== undefined || fields.name !== undefined) {
      try {
        fileCheck = checkKeptFile(fields, existingDoc);
      } catch (err) {
        if (err instanceof StoredFileRefused) throw new CommandRefusal(err.message, 400, 'INVALID_INPUT');
        throw err;
      }
    }
    // SF-49: when the server kept a cleaned copy of a PDF, the row points at that copy, never the original.
    if (fileCheck?.cleanedFileUrl && fileCheck.cleanedSizeBytes !== undefined) {
      fields.fileUrl = fileCheck.cleanedFileUrl;
      fields.sizeBytes = fileCheck.cleanedSizeBytes;
    }
    // #912: evidence can only point at a real entry of these books
    const linkTarget = typeof fields.linkedTransactionId === 'string' ? fields.linkedTransactionId.trim() : '';
    const existingLink = typeof existingDoc?.linkedTransactionId === 'string' ? existingDoc.linkedTransactionId.trim() : '';
    const linkSent = fields.linkedTransactionId !== undefined;
    if (linkSent && linkTarget !== existingLink && !EVIDENCE_ACTORS.includes(ctx.role as (typeof EVIDENCE_ACTORS)[number]) && !hasPlatformAdminOverride(ctx.user)) {
      throw Object.assign(new HttpError('Only an owner or accountant can link accounting evidence to a journal entry.', 403), { code: 'ROLE_REQUIRED' });
    }
    if (linkTarget) {
      const entry = await tx.get(ctx.db.collection('transactions').doc(linkTarget));
      const entryData = entry.data() as Record<string, unknown> | undefined;
      if (!entry.exists || entryData?.workspaceId !== ctx.workspaceId) {
        throw Object.assign(new HttpError('That journal entry is not in this workspace.', 409), { code: 'LINK_TARGET_NOT_FOUND' });
      }
      if (entryData?.reversalEventId || !isPostable(entryData as unknown as Transaction)) {
        throw Object.assign(new HttpError('That journal entry is not posted in these books.', 409), { code: 'LINK_TARGET_NOT_FOUND' });
      }
    }
    // SEC-2e: prevent parent-child linking of an attachment to an existing record owned by another workspace
    const linkedCollection = typeof fields.linkedCollection === 'string' ? fields.linkedCollection.trim() : '';
    const linkedId = typeof fields.linkedId === 'string' ? fields.linkedId.trim() : '';
    if (linkedCollection && linkedId) {
      // The collection is a runtime enum above, not a caller-selected table name. A link must
      // resolve to an existing, explicitly workspace-owned row; missing workspace_id is not proof
      // that a record belongs to these books.
      const linkedSnap = await tx.get(ctx.db.collection(linkedCollection).doc(linkedId));
      const linkedWorkspaceId = (linkedSnap.data() as Record<string, unknown> | undefined)?.workspaceId;
      if (!linkedSnap.exists || linkedWorkspaceId !== ctx.workspaceId) {
        throw Object.assign(new HttpError('That linked record is not in this workspace.', 409), { code: 'LINK_TARGET_NOT_FOUND' });
      }
    }
    if (!id) {
      // CR6: the plan storage cap is checked inside this transaction before the file row is kept.
      const wsData = (await tx.get(ctx.db.collection('workspaces').doc(ctx.workspaceId))).data() as Record<string, unknown> | undefined;
      const measuredBytes = storedFileBytes(fields);
      const storageCache = await assertStorageCapacity(tx, ctx.db, ctx.workspaceId, wsData || {}, measuredBytes, 0);
      const ref = ctx.db.collection('documents').doc();
      const rowId = (ref as unknown as { id: string }).id;
      tx.set(ref, {
        ...fields,
        ...storedFileMarks(fileCheck),
        storageBytes: measuredBytes,
        ...(ocrText !== undefined ? { metadata: { ocrText } } : {}),
        id: rowId,
        uid: ctx.actor,
        workspaceId: ctx.workspaceId,
        createdAt: now,
        updatedAt: now,
      });
      writeStorageBytesCache(tx, ctx.db, storageCache);
      return { id: rowId, created: true, ...(linkTarget ? { linkedTransactionId: linkTarget } : {}) };
    }
    const ref = docRef!;
    const existing = existingDoc!;
    const existingMeta =
      existing.metadata && typeof existing.metadata === 'object' && !Array.isArray(existing.metadata)
        ? (existing.metadata as Record<string, unknown>)
        : {};
    // #912 (and Gitar on #989): on another member's document, a bookkeeper may fill in a link that is not
    // set yet (attaching an unlinked vault file), but moving an existing link or replacing the file is an
    // owner's or accountant's decision
    if (existing.uid !== ctx.actor && ctx.role !== 'owner' && ctx.role !== 'accountant') {
      const sent = fields as Record<string, unknown>;
      const changes = (key: string) => key in sent && (sent[key] ?? null) !== (existing[key] ?? null);
      const movesLink = EVIDENCE_LINK_FIELDS.some(key => changes(key) && (existing[key] ?? null) !== null && existing[key] !== '');
      const replacesFile = EVIDENCE_FILE_FIELDS.some(changes);
      const overwritesOcr =
        ocrText !== undefined &&
        existingMeta.ocrText !== undefined &&
        existingMeta.ocrText !== '' &&
        ocrText !== existingMeta.ocrText;
      if (movesLink || replacesFile || overwritesOcr) {
        throw Object.assign(new HttpError('Only an owner or accountant can move or replace another member\'s document.', 403), { code: 'ROLE_REQUIRED' });
      }
    }
    const fileReplaced = typeof fields.fileUrl === 'string' && fields.fileUrl !== existing.fileUrl;
    if (fileReplaced) {
      await assertNotPendingVendorUpload(ctx.db, ctx.workspaceId, id, existing as AttachmentRow, tx);
    }
    const nextMeta = fileReplaced ? { ...existingMeta } : existingMeta;
    if (fileReplaced) { delete nextMeta.contentHash; delete nextMeta.partnerUploadMatched; }
    if (ocrText !== undefined) nextMeta.ocrText = ocrText;
    const metadataPatch = fileReplaced || ocrText !== undefined ? { metadata: nextMeta } : {};
    // G-17: a rejected vendor file is due for deletion (`deleteAfter`); once someone attaches it to a record it
    // is evidence and is kept (audit of #1304)
    const sentLinks = fields as Record<string, unknown>;
    const linksIt = EVIDENCE_LINK_FIELDS.some(key => typeof sentLinks[key] === 'string' && sentLinks[key] !== '');
    const keepPatch = linksIt && existing.deleteAfter != null ? { deleteAfter: null } : {};
    // the same file sent again keeps its marks: it is still the cleaned copy, and its signature still does not count
    const sameFile = fields.fileUrl === existing.fileUrl;
    const markPatch = fields.fileUrl !== undefined && !(sameFile && !fileCheck?.pdfCleaned && !fileCheck?.pdfLocked)
      ? {
        ...(fileCheck?.pdfLocked ? { pdfLocked: true } : existing?.pdfLocked === true ? { pdfLocked: false } : {}),
        ...(fileCheck?.pdfCleaned
          ? storedFileMarks(fileCheck)
          : existing?.pdfCleaned === true ? { pdfCleaned: false, pdfCleanedItems: [], pdfCleanedSigned: false } : {}),
      }
      : {};
    const replacesFile = fileReplaced;
    const resizesFile = fields.sizeBytes !== undefined && fields.sizeBytes !== existing.sizeBytes;
    let sizePatch: { sizeBytes?: number; storageBytes?: number } = {};
    if (replacesFile || resizesFile) {
      // When the file is replaced or its recorded size changes, the saved row's size must match the
      // resulting file, not keep a stale larger sizeBytes that would later block unrelated uploads.
      const nextFile = replacesFile
        ? { fileUrl: fields.fileUrl, ...(fields.sizeBytes !== undefined ? { sizeBytes: fields.sizeBytes } : {}) }
        : { ...existing, ...fields };
      const nextBytes = storedFileBytes(nextFile);
      const wsData = (await tx.get(ctx.db.collection('workspaces').doc(ctx.workspaceId))).data() as Record<string, unknown> | undefined;
      const storageCache = await assertStorageCapacity(tx, ctx.db, ctx.workspaceId, wsData || {}, nextBytes, storedFileBytes(existing));
      sizePatch = { sizeBytes: nextBytes, storageBytes: nextBytes };
      tx.update(ref, { ...fields, ...markPatch, ...sizePatch, ...metadataPatch, ...keepPatch, updatedAt: now });
      writeStorageBytesCache(tx, ctx.db, storageCache.filter(update => update.id !== id));
      return { id, created: false, ...(linkTarget ? { linkedTransactionId: linkTarget } : {}) };
    }
    tx.update(ref, { ...fields, ...markPatch, ...sizePatch, ...metadataPatch, ...keepPatch, updatedAt: now });
    return { id, created: false, ...(linkTarget ? { linkedTransactionId: linkTarget } : {}) };
  },
  async preview(ctx: CommandContext, input: SaveInput) {
    if (!input.id) return { title: `Keep the file “${input.name || ''}”`, lines: [input.mimeType || 'a file', input.linkedLabel ? `with ${input.linkedLabel}` : 'not linked to a record yet'] };
    const snapshot = await ctx.db.collection('documents').doc(input.id).get();
    // PR-027: a preview must not read (and reveal) a foreign workspace's document by id
    if (!snapshot.exists || (snapshot.data() as { workspaceId?: string } | undefined)?.workspaceId !== ctx.workspaceId) {
      throw new HttpError('This document is not in the selected workspace.', 404);
    }
    return { title: `Change the document ${input.id}`, lines: Object.keys(input).filter(key => key !== 'id') };
  },
  audit(_input: SaveInput, result: DocumentSaved) {
    return {
      action: result.created ? 'DOCUMENT_SAVED' : 'DOCUMENT_LINKED',
      entityType: 'documents',
      entityId: result.id,
      description: result.created ? `Kept the document ${result.id}` : `Changed the document ${result.id}`,
      ...(result.linkedTransactionId ? { details: { linkedTransactionId: result.linkedTransactionId } } : {}),
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Keep a file with the books (a vault upload, a snapped receipt, an attachment) or link an existing one to the record it belongs to; do not use it to upload — the storage step produces the file first.',
    example: { name: 'receipt.jpg', fileUrl: 'https://…/receipt.jpg', mimeType: 'image/jpeg', linkedCollection: 'bills', linkedId: 'bill_1' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A new document has no name or no file, or a link names only half of what it points at.', next: 'Send the name and the file for a new document, and both the collection and the record for a link.' },
      { code: 'NOT_FOUND', when: 'The document being changed is not in the selected workspace.', next: 'Reload the documents and choose one in this workspace.' },
      { code: 'ROLE_REQUIRED', when: 'The caller cannot keep the file or link accounting evidence.', next: 'Ask an owner, accountant or bookkeeper to keep the file; only an owner or accountant can link it to a journal entry.' },
      { code: 'STORAGE_CAPACITY_EXCEEDED', when: 'The file would exceed the workspace plan storage allowance.', next: 'Remove old files or upgrade the workspace plan in Settings → Billing & Plan.' },
    ],
    next: [{ command: 'bill.create', label: 'Record the bill it supports' }],
  },
};

const documentRemoveInput = z.object({ id: nonempty.describe('Id of the attachment row, not the linked record') }).strict();
type AttachmentRow = { uid?: string; workspaceId?: string; kind?: unknown; source?: unknown; name?: string; linkedCollection?: string; linkedId?: string; linkedLabel?: string };
type RemovedAttachment = { id: string; file: Omit<AttachmentRow, 'uid' | 'workspaceId'> };

const isVendorPortalFile = (file: AttachmentRow | undefined): boolean =>
  Boolean(file && (file.source === 'vendor_portal' || (typeof file.uid === 'string' && file.uid.startsWith('vendorlink:'))));

async function assertNotPendingVendorUpload(
  db: CommandContext['db'],
  workspaceId: string,
  documentId: string,
  file: AttachmentRow | undefined,
  tx?: Parameters<CommandDefinition<typeof documentRemoveInput, RemovedAttachment>['handler']>[1],
): Promise<void> {
  if (!isVendorPortalFile(file)) return;
  const query = db.collection(VENDOR_UPLOADS)
    .where('workspaceId', '==', workspaceId)
    .where('documentId', '==', documentId)
    .where('status', '==', 'pending')
    .limit(1);
  const snap = tx ? await tx.get(query) : await query.get();
  if (!snap.empty) {
    throw new CommandRefusal('This file is waiting in the vendor upload inbox. Accept or reject the upload first.', 409, 'PENDING_VENDOR_UPLOAD');
  }
}

function checkRemoval(ctx: Pick<CommandContext, 'workspaceId' | 'role' | 'actor'>, file: AttachmentRow | undefined) {
  if (!file || file.workspaceId !== ctx.workspaceId) {
    throw new CommandRefusal('That file is not in this workspace (already removed?)', 404, 'NOT_FOUND');
  }
  // DR1 (#1322): `documents` also holds time entries, hourly rates, journal templates, approval stages, tasks,
  // entry links and watches — each marked by `kind`. A file never has one (document.save cannot write it), so
  // only a kind-less row is a file this command may remove; the others have their own commands and checks.
  if (file.kind !== undefined && file.kind !== null && file.kind !== '') {
    throw new CommandRefusal('That is not a file; remove it from its own screen', 409, 'NOT_A_FILE');
  }
  if (!mayRemoveAttachment(ctx.role, ctx.actor, { uid: String(file.uid || '') })) {
    throw new CommandRefusal('Only the person who added it, or an owner, accountant or bookkeeper, can remove it', 403, 'NOT_UPLOADER');
  }
  return file;
}

export const documentRemoveCommand: CommandDefinition<typeof documentRemoveInput, RemovedAttachment> = {
  name: 'document.remove',
  input: documentRemoveInput,
  peopleOnly: true,
  apiKeyScope: 'write:workspaces',
  roles: [...ROLES, 'viewer'],
  async handler(ctx, tx, { id }) {
    const ref = ctx.db.collection('documents').doc(id);
    const file = checkRemoval(ctx, (await tx.get(ref)).data() as AttachmentRow | undefined);
    await assertNotPendingVendorUpload(ctx.db, ctx.workspaceId, id, file, tx);
    const { name, linkedCollection, linkedId, linkedLabel } = file;
    tx.delete(ref);
    return { id, file: { name, linkedCollection, linkedId, linkedLabel } };
  },
  async preview(ctx, { id }) {
    const file = checkRemoval(ctx, (await ctx.db.collection('documents').doc(id).get()).data() as AttachmentRow | undefined);
    await assertNotPendingVendorUpload(ctx.db, ctx.workspaceId, id, file);
    return {
      title: `Remove the file “${file.name || id}”`,
      lines: [file.linkedLabel ? `From ${file.linkedLabel}` : 'From the workspace files', 'The related record and its ledger entries are not removed.'],
    };
  },
  audit(_input, { id, file }) {
    return {
      action: 'attachment.removed',
      entityType: file.linkedCollection || 'documents',
      entityId: file.linkedId || id,
      description: `Removed the file "${file.name || id}"${file.linkedLabel ? ` from ${file.linkedLabel}` : ''}`,
      details: { attachmentId: id, name: file.name || null },
    };
  },
  risk: 'normal',
  describe: {
    sentence: 'Remove a file from the workspace or its linked record; this does not delete the invoice, bill or other record itself.',
    example: { id: 'attachment_1' },
    refusals: [
      { code: 'NOT_FOUND', when: 'The file is not in the current workspace, or was already removed.', next: 'Reload the workspace’s files.' },
      { code: 'NOT_A_FILE', when: 'The id names a time entry, rate table, template, stage, task or other non-file row.', next: 'Remove it from its own screen.' },
      { code: 'NOT_UPLOADER', when: 'A viewer tries to remove someone else’s file.', next: 'Ask the uploader or a workspace writer to remove it.' },
    ],
  },
};
