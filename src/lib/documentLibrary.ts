/**
 * J-7 (Agent #11): the Documents list — filtering and "what does this file belong to".
 *
 * Queue item J-7: "Documents screen: filter by type and month, show which entry or document each file
 * belongs to, open the preview; empty and error states; tests."
 *
 * The rows (`documents`, one per file) already carry everything needed: `linkedCollection` and
 * `linkedLabel` from `attachmentRecord` (K-07), `linkedTransactionId` from the Vault's own upload and
 * its receipt scan, `mimeType` and `createdAt`. `src/components/forensics/Vault.tsx` read almost none
 * of it: a free-text box and a tag button row, no type or month filter, and only a "linked to
 * transaction" icon. This module is the pure part of the fix so it can be tested without a database.
 *
 * Rules kept deliberately narrow:
 *  - a file with no usable `createdAt` is *undated*: it is shown under every month filter (never
 *    silently hidden) and counted as such, and it sorts last;
 *  - "type" is read from the record's own `linkedCollection` when it has one, else from the file's
 *    MIME type, so an invoice attachment and a loose PDF are both findable;
 *  - nothing here removes a row: filtering only decides what is shown.
 */
import type { CloudDocument } from '../model/operations';
import { byCodeUnit } from './codeUnitOrder';

export type DocumentFileType = 'pdf' | 'image' | 'spreadsheet' | 'document' | 'other';

/** The record kinds a file can be attached to, in the order the filter lists them. */
export const DOCUMENT_LINK_KINDS = [
  'invoices', 'bills', 'customers', 'vendors', 'creditNotes', 'vendorCredits', 'estimates',
  'purchaseOrders', 'supportTickets', 'chartAccounts', 'assets', 'inventory',
] as const;

export type DocumentLinkKind = typeof DOCUMENT_LINK_KINDS[number];

export interface DocumentLike {
  id: string;
  name?: string;
  fileUrl?: string;
  mimeType?: string;
  sizeBytes?: number;
  createdAt?: string;
  tags?: string[];
  notes?: string;
  description?: string;
  metadata?: Record<string, unknown>;
  linkedCollection?: string;
  linkedId?: string;
  linkedLabel?: string;
  linkedTransactionId?: string;
}

const foldSearch = (value: string): string =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u0591-\u05C7]/g, '')
    .replace(/["'`׳״]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

function decodeBase64Bytes(b64: string): Uint8Array | null {
  try {
    const clean = b64.replace(/\s+/g, '');
    if (clean.length > 1_400_000) return null;
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(clean, 'base64'));
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * E-51: Extracts embedded UTF-8 text from safe data-URL documents (text/csv/json/xml and
 * uncompressed PDF text literals `(...) Tj` / `[...] TJ`) so attached documents are searchable
 * across the workspace alongside persisted OCR text.
 */
export function extractEmbeddedDocumentText(fileUrl?: string, mimeType?: string): string {
  const url = String(fileUrl || '');
  const m = url.match(/^data:([^;,]+)(?:;charset=[^;,]+)?;base64,(.+)$/i);
  if (!m) return '';
  const mime = String(mimeType || m[1] || '').toLowerCase().split(';')[0].trim();
  const bytes = decodeBase64Bytes(m[2]);
  if (!bytes || !bytes.length) return '';
  if (mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml') {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes).slice(0, 20_000).trim();
  }
  if (mime === 'application/pdf') {
    const raw = new TextDecoder('latin1').decode(bytes);
    const parts: string[] = [];
    const unescapePdf = (s: string) => s.replace(/\\([()\\])/g, '$1').replace(/\\n/g, ' ');
    for (const tj of raw.matchAll(/\((?:\\.|[^\\()]){1,400}\)\s*Tj/g)) {
      const inner = tj[0].slice(1, tj[0].lastIndexOf(')'));
      const text = unescapePdf(inner).trim();
      if (text) parts.push(text);
    }
    for (const arr of raw.matchAll(/\[((?:\\.|[^\]]){1,1200})\]\s*TJ/g)) {
      const seg = [...arr[1].matchAll(/\((?:\\.|[^\\()]){1,400}\)/g)]
        .map(x => unescapePdf(x[0].slice(1, -1)))
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      if (seg) parts.push(seg);
    }
    return parts.join(' ').slice(0, 20_000).trim();
  }
  return '';
}

/** Builds a persisted searchable OCR string from a scanned receipt/invoice draft. */
export function buildScannedOcrText(scan: {
  vendorName?: string | null;
  merchant?: string | null;
  documentNumber?: string | null;
  date?: string | null;
  currency?: string | null;
  totalAmountCents?: number | null;
  description?: string | null;
  lines?: Array<{ description?: string | null; amountCents?: number | null }> | null;
}): string {
  const parts: string[] = [];
  for (const v of [scan.vendorName, scan.merchant, scan.documentNumber, scan.date, scan.currency, scan.description]) {
    if (v && String(v).trim()) parts.push(String(v).trim());
  }
  if (typeof scan.totalAmountCents === 'number' && Number.isFinite(scan.totalAmountCents)) {
    parts.push((scan.totalAmountCents / 100).toFixed(2));
  }
  for (const line of scan.lines || []) {
    if (line?.description && String(line.description).trim()) parts.push(String(line.description).trim());
  }
  return [...new Set(parts)].join(' · ');
}

/** E-51: Full OCR + attachment text indexed for a document row. */
export function documentSearchableText(doc: DocumentLike): string {
  const metaOcr = typeof doc.metadata?.ocrText === 'string' ? doc.metadata.ocrText : '';
  const embedded = extractEmbeddedDocumentText(doc.fileUrl, doc.mimeType);
  return [metaOcr, doc.notes, doc.description, embedded]
    .map(v => String(v || '').trim())
    .filter(Boolean)
    .join('\n');
}

/** E-51: Returns a short context snippet when `query` matches inside a document's OCR/attachment text. */
export function documentOcrMatchSnippet(doc: DocumentLike, query: string): string | null {
  const needle = foldSearch(String(query || ''));
  if (!needle) return null;
  const full = documentSearchableText(doc).replace(/\s+/g, ' ').trim();
  if (!full) return null;
  const folded = foldSearch(full);
  const idx = folded.indexOf(needle);
  if (idx < 0) return null;
  const start = Math.max(0, idx - 24);
  const end = Math.min(full.length, idx + needle.length + 48);
  return `${start > 0 ? '…' : ''}${full.slice(start, end).trim()}${end < full.length ? '…' : ''}`;
}

/** What a file is, from its MIME type (a data address is never needed for this). */
export function documentFileType(mimeType: string | undefined): DocumentFileType {
  const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  if (mime === 'application/pdf' || mime === 'application/x-pdf') return 'pdf';
  if (mime.startsWith('image/')) return 'image';
  if (/spreadsheet|ms-excel|csv/.test(mime)) return 'spreadsheet';
  if (/^application\/(msword|vnd\.openxmlformats-officedocument\.wordprocessingml|vnd\.oasis\.opendocument\.text)/.test(mime)) return 'document';
  if (mime.startsWith('text/')) return 'document';
  return 'other';
}

const LINK_LABELS: Record<DocumentLinkKind, string> = {
  invoices: 'Invoice', bills: 'Bill', customers: 'Customer', vendors: 'Vendor',
  creditNotes: 'Credit note', vendorCredits: 'Vendor credit', estimates: 'Estimate',
  purchaseOrders: 'Purchase order', supportTickets: 'Support ticket', chartAccounts: 'Account',
  assets: 'Asset', inventory: 'Item',
};

/**
 * The record a file belongs to, in words ("Invoice INV-12"), or null for a file that belongs to
 * nothing yet. A file the Vault's receipt scan linked to an entry says so instead.
 */
export function documentOwnerLabel(doc: DocumentLike): string | null {
  const label = String(doc.linkedLabel || '').trim();
  const kind = String(doc.linkedCollection || '');
  if (label && (DOCUMENT_LINK_KINDS as readonly string[]).includes(kind)) {
    return label.startsWith(LINK_LABELS[kind as DocumentLinkKind])
      ? label
      : `${LINK_LABELS[kind as DocumentLinkKind]} ${label}`;
  }
  if (label) return label;
  if (doc.linkedId) return `Record ${doc.linkedId}`;
  if (doc.linkedTransactionId) return `Entry ${doc.linkedTransactionId}`;
  return null;
}

/** The month a file belongs to, `YYYY-MM`, or null when it has no usable date. */
export function documentMonth(doc: DocumentLike): string | null {
  const value = String(doc.createdAt || '').slice(0, 10);
  return /^\d{4}-\d{2}/.test(value) ? value.slice(0, 7) : null;
}

export interface DocumentFilters {
  /** Free text over the file name, its owner label and its tags. */
  search?: string;
  /** One of documentFileType, or 'all'. */
  fileType?: DocumentFileType | 'all';
  /** One of DOCUMENT_LINK_KINDS, 'unlinked', or 'all'. */
  linkedTo?: DocumentLinkKind | 'unlinked' | 'all';
  /** `YYYY-MM`, or 'all'. Files with no usable date stay visible (see the module note). */
  month?: string | 'all';
}

export interface DocumentListResult<T extends DocumentLike = DocumentLike> {
  rows: T[];
  /** Rows with no usable date, which the month filter deliberately keeps. */
  undated: number;
}

/** Newest first; an undated file sorts last but is never dropped. */
export function applyDocumentFilters<T extends DocumentLike>(
  documents: readonly T[],
  filters: DocumentFilters = {},
): DocumentListResult<T> {
  const search = foldSearch(String(filters.search || ''));
  const fileType = filters.fileType || 'all';
  const linkedTo = filters.linkedTo || 'all';
  const month = filters.month || 'all';

  const rows = documents.filter(doc => {
    if (fileType !== 'all' && documentFileType(doc.mimeType) !== fileType) return false;
    if (linkedTo === 'unlinked') {
      if (isLinked(doc)) return false;
    } else if (linkedTo !== 'all' && String(doc.linkedCollection || '') !== linkedTo) {
      return false;
    }
    const docMonth = documentMonth(doc);
    if (month !== 'all' && docMonth !== null && docMonth !== month) return false;
    if (search) {
      const haystack = foldSearch(
        [doc.name, documentOwnerLabel(doc), ...(doc.tags || []), documentSearchableText(doc)].join(' '),
      );
      if (!haystack.includes(search)) return false;
    }
    return true;
  });

  const sortKey = (doc: DocumentLike) => String(doc.createdAt || '');
  rows.sort((a, b) => {
    const keyA = sortKey(a), keyB = sortKey(b);
    if (!keyA && !keyB) return byCodeUnit(String(a.name || ''), String(b.name || ''));
    if (!keyA) return 1;
    if (!keyB) return -1;
    return byCodeUnit(keyB, keyA); // newest first
  });
  return { rows, undated: rows.filter(doc => documentMonth(doc) === null).length };
}

/** The months present in the data, newest first, for the month picker (`YYYY-MM`). */
export function documentMonths(documents: readonly DocumentLike[]): string[] {
  return [...new Set(documents.map(documentMonth).filter((m): m is string => m !== null))].sort((a, b) => byCodeUnit(b, a));
}

/** Is this file attached to anything (a record, a record id, or a ledger entry)? */
const isLinked = (doc: DocumentLike) => Boolean(doc.linkedCollection || doc.linkedId || doc.linkedTransactionId);

/**
 * The counts the filter buttons show, over the unfiltered set. `unlinked` uses the same test as the
 * filter, so the button's number and the filter's result always agree.
 */
export function documentCounts(documents: readonly DocumentLike[]): Record<string, number> {
  const counts: Record<string, number> = { all: documents.length, unlinked: 0 };
  for (const doc of documents) {
    const type = documentFileType(doc.mimeType);
    counts[type] = (counts[type] || 0) + 1;
    if (doc.linkedCollection) counts[doc.linkedCollection] = (counts[doc.linkedCollection] || 0) + 1;
    if (!isLinked(doc)) counts.unlinked += 1;
  }
  return counts;
}

/** The attachment fields `attachmentRecord` writes, as the Vault stores them (one shape, one reader). */
export type AttachmentRow = CloudDocument;
