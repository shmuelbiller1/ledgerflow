import crypto from 'crypto';
import { z } from 'zod';
import type { Firestore } from '../db/firestore';
import { assertStorableName, assertStorableUpload, storedFileMarks, StoredFileRefused } from './storedFileCheck';
import { writeServerAuditLog } from './auditLogService';
import { VENDOR_UPLOADS, type VendorPortalLink } from './vendorPortalService';
import { assertStorageCapacity, PlanLimitError, writeStorageBytesCache, type StorageBytesUpdate } from './planLimitEnforcement';
import { booksAtRest } from '../../lib/scheduledWork';

/**
 * G-17 (#1207) step 2: what a vendor sends through their link (`docs/design/G-17-vendor-portal-upload.md` §2–§4).
 *
 * One upload is one file kept in the workspace's documents (tagged `inbox`, `source: 'vendor_portal'`, like
 * Gmail's inbox files) plus one `vendorUploads` row that stays `pending` until staff accept or reject it
 * (step 3). Nothing here reads or writes `transactions`, `bills` or any ledger table, and nothing the vendor
 * sends is read as money: `amountText` stays text.
 *
 * The workspace and vendor always come from the link record. Workspace or vendor ids in the body are not
 * read at all (the schema below only picks the fields it knows).
 */

export const VENDOR_UPLOAD_LIMITS = {
  /**
   * decoded file bytes: the request is JSON with the file in base64 (4/3 larger), and Vercel refuses any
   * request over 4.5 MB before it reaches the app, so 3 MB of file in a body of at most 4.4 MB
   */
  fileBytes: 3 * 1024 * 1024,
  bodyBytes: 4.4 * 1024 * 1024,
  pendingPerVendor: 50,
  pendingBytesPerWorkspace: 200 * 1024 * 1024,
  duplicateDays: 30,
  perLinkPerHour: 20,
  perIpPerHour: 60,
} as const;

/** PDF, JPEG, PNG or WebP only; `assertStorableFile` then checks the bytes really start that way. */
export const VENDOR_UPLOAD_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);

export const vendorUploadBody = z.object({
  fileName: z.string().trim().min(1).max(200),
  fileUrl: z.string().min(1),
  invoiceNumber: z.string().trim().max(64).optional(),
  amountText: z.string().trim().max(32).optional(),
  note: z.string().trim().max(500).optional(),
});

export class VendorUploadError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
    this.name = 'VendorUploadError';
  }
}

export interface VendorUploadReceipt { reference: string; duplicate: boolean }

const DATA_URL_HEAD = /^data:([a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*)(?:;[a-z0-9=.+-]+)*;base64,/i;

/**
 * A name safe to show and download: no path, no control characters, at most 120 characters. A long name loses
 * the end of its stem, never its extension, so cutting cannot turn `….html.pdf` into `….html` (audit of G-17 step 2).
 */
export function safeUploadName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const swapped = Array.from(base, ch => (ch.charCodeAt(0) < 0x20 || ch === '\u007f' || '<>:"|?*'.includes(ch) || '\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069'.includes(ch) ? '_' : ch)).join('');
  const clean = swapped.replace(/\s+/g, ' ').trim() || 'upload';
  if (clean.length <= 120) return clean;
  const dot = clean.lastIndexOf('.');
  const ext = dot > 0 && clean.length - dot <= 10 ? clean.slice(dot) : '';
  return clean.slice(0, 120 - ext.length) + ext;
}

/** A short code the vendor can quote; random, so it says nothing about the workspace. */
const newReference = () => `VU-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

type Body = z.output<typeof vendorUploadBody>;

/**
 * Checks the file, then in one transaction: returns the earlier upload of the same file (same vendor, last 30
 * days), or checks the quotas and keeps the document, the inbox row and the audit line together.
 */
export async function receiveVendorUpload(db: Firestore, link: VendorPortalLink, raw: unknown, now: Date): Promise<VendorUploadReceipt> {
  const parsed = vendorUploadBody.safeParse(raw);
  if (!parsed.success) throw new VendorUploadError('Send one file with its name. The optional fields are short plain text.', 400, 'INVALID_INPUT');
  const body: Body = parsed.data;

  const head = DATA_URL_HEAD.exec(body.fileUrl);
  const type = head?.[1].toLowerCase() ?? '';
  if (!head || !VENDOR_UPLOAD_TYPES.has(type)) {
    throw new VendorUploadError('Send a PDF, JPEG, PNG or WebP file.', 415, 'UNSUPPORTED_FILE');
  }
  const originalBytes = Buffer.from(body.fileUrl.slice(head[0].length).replace(/\s+/g, ''), 'base64');
  if (originalBytes.length > VENDOR_UPLOAD_LIMITS.fileBytes) {
    throw new VendorUploadError('The file is larger than 3 MB.', 413, 'FILE_TOO_LARGE');
  }
  let fileCheck;
  try {
    fileCheck = assertStorableUpload({ name: body.fileName, fileUrl: body.fileUrl, mimeType: type });
  } catch (err) {
    if (err instanceof StoredFileRefused) throw new VendorUploadError(err.message, 415, 'UNSUPPORTED_FILE');
    throw err;
  }
  const bytes = fileCheck.cleanedBytes ?? originalBytes;

  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const name = safeUploadName(body.fileName);
  try {
    assertStorableName(name); // the stored name too, not only what was sent
  } catch (err) {
    if (err instanceof StoredFileRefused) throw new VendorUploadError(err.message, 415, 'UNSUPPORTED_FILE');
    throw err;
  }
  const fileUrl = `data:${type};base64,${bytes.toString('base64')}`;
  const nowIso = now.toISOString();
  const since = now.getTime() - VENDOR_UPLOAD_LIMITS.duplicateDays * 86_400_000;
  const actor = `vendorlink:${link.id}`;

  return db.runTransaction(async tx => {
    const vendorWs = await tx.get(db.collection('workspaces').doc(link.workspaceId));
    const wsData = vendorWs.data() as Record<string, unknown> | undefined;
    if (!vendorWs.exists || booksAtRest(wsData)) {
      throw new VendorUploadError('This upload link is not valid any more. Ask the business that sent it for a new one.', 404, 'NOT_FOUND');
    }

    const uploads = db.collection(VENDOR_UPLOADS);
    const sameFile = await tx.get(uploads.where('workspaceId', '==', link.workspaceId).where('vendorId', '==', link.vendorId).where('sha256', '==', sha256));
    const earlier = sameFile.docs
      .map(doc => doc.data() as { reference?: string; receivedAt?: string; status?: string })
      .find(row => row.status !== 'rejected' && typeof row.reference === 'string' && Date.parse(row.receivedAt ?? '') >= since);
    if (earlier) return { reference: earlier.reference!, duplicate: true };

    const pending = await tx.get(uploads.where('workspaceId', '==', link.workspaceId).where('status', '==', 'pending'));
    const rows = pending.docs.map(doc => doc.data() as { vendorId?: string; size?: number });
    if (rows.filter(row => row.vendorId === link.vendorId).length >= VENDOR_UPLOAD_LIMITS.pendingPerVendor) {
      throw new VendorUploadError('This link has too many files waiting to be looked at. Try again once the earlier ones are handled.', 429, 'INBOX_FULL');
    }
    const heldBytes = rows.reduce((sum, row) => sum + (Number.isSafeInteger(row.size) ? row.size! : 0), 0);
    if (heldBytes + bytes.length > VENDOR_UPLOAD_LIMITS.pendingBytesPerWorkspace) {
      throw new VendorUploadError('This link has too many files waiting to be looked at. Try again once the earlier ones are handled.', 429, 'INBOX_FULL');
    }

    // CR6: the workspace plan storage cap applies to vendor portal uploads as it does to Vault uploads.
    let storageCache: StorageBytesUpdate[];
    try {
      storageCache = await assertStorageCapacity(tx, db, link.workspaceId, wsData || {}, bytes.length, 0, now);
    } catch (err) {
      if (err instanceof PlanLimitError) throw new VendorUploadError('This link cannot accept more files right now. Contact the workspace owner.', err.status, err.code);
      throw err;
    }

    const reference = newReference();
    const docRef = db.collection('documents').doc();
    const documentId = (docRef as unknown as { id: string }).id;
    tx.set(docRef, {
      id: documentId,
      workspaceId: link.workspaceId,
      uid: actor,
      name,
      fileUrl,
      mimeType: type,
      ...storedFileMarks(fileCheck),
      sizeBytes: bytes.length,
      storageBytes: bytes.length,
      tags: ['inbox', 'vendor_portal'],
      source: 'vendor_portal',
      linkedCollection: 'vendors',
      linkedId: link.vendorId,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const uploadRef = uploads.doc();
    const uploadId = (uploadRef as unknown as { id: string }).id;
    tx.set(uploadRef, {
      id: uploadId,
      workspaceId: link.workspaceId,
      vendorId: link.vendorId,
      linkId: link.id,
      status: 'pending',
      reference,
      documentId,
      ...storedFileMarks(fileCheck),
      fileName: safeUploadName(body.fileName),
      sha256,
      size: bytes.length,
      type,
      invoiceNumber: body.invoiceNumber || null,
      amountText: body.amountText || null,
      note: body.note || null,
      receivedAt: nowIso,
      decidedBy: null,
      decidedAt: null,
      reason: null,
      billId: null,
    });
    await writeServerAuditLog({
      workspaceId: link.workspaceId,
      uid: actor,
      action: 'VENDOR_UPLOAD_RECEIVED',
      entityType: VENDOR_UPLOADS,
      entityId: uploadId,
      details: {
        description: `A vendor sent ${name} through their upload link`,
        linkId: link.id,
        hashPrefix: link.hashPrefix,
        vendorId: link.vendorId,
        documentId,
        size: bytes.length,
        type,
      },
    }, { db, tx: tx as never });
    writeStorageBytesCache(tx, db, storageCache);
    return { reference, duplicate: false };
  });
}
