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
import { formatMoney } from './moneyFormat';
import { readerCentsToMinor, receiptAmountText } from './snapReceipt';
import { scanDoubts } from './scanText';
import { normalizeSearchText } from './textNormalization';
import { tradeWords } from '../locales/areas/trade-words';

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
  normalizeSearchText(value.normalize('NFKC'))
    .replace(/[\u0591-\u05C7]/g, '')
    .replace(/["'`׳״]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Folds `source` with `foldSearch` semantics while mapping every folded character back to `source` UTF-16 bounds. */
function foldWithOffsets(source: string): { folded: string; startMap: number[]; endMap: number[] } {
  let folded = '';
  const startMap: number[] = [];
  const endMap: number[] = [];
  let pendingSpaceStart = -1;
  let pendingSpaceEnd = -1;
  let i = 0;
  while (i < source.length) {
    const cp = source.codePointAt(i) ?? 0;
    const step = cp > 0xffff ? 2 : 1;
    const rawPiece = source.slice(i, i + step);
    const piece = normalizeSearchText(rawPiece.normalize('NFKC'))
      .replace(/[\u0591-\u05C7]/g, '')
      .replace(/["'`׳״]/g, '');
    for (let k = 0; k < piece.length; k++) {
      const ch = piece[k];
      if (/\s/.test(ch)) {
        if (folded.length > 0) {
          if (pendingSpaceStart < 0) pendingSpaceStart = i;
          pendingSpaceEnd = i + step;
        }
      } else {
        if (pendingSpaceStart >= 0) {
          folded += ' ';
          startMap.push(pendingSpaceStart);
          endMap.push(pendingSpaceEnd);
          pendingSpaceStart = -1;
          pendingSpaceEnd = -1;
        }
        folded += ch;
        startMap.push(i);
        endMap.push(i + step);
      }
    }
    i += step;
  }
  return { folded, startMap, endMap };
}

const EMBEDDED_TEXT_CACHE = new Map<string, string>();
const MAX_EMBEDDED_CACHE = 256;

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

/** Linearly extracts literal `(...)` text operands before `Tj` or inside `[...] TJ` without regex backtracking. */
function readPdfLiteral(raw: string, start: number): { text: string; next: number } | null {
  if (raw[start] !== '(') return null;
  let out = '';
  let depth = 1;
  let i = start + 1;
  const limit = Math.min(raw.length, start + 800);
  while (i < limit && depth > 0) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < limit) {
      const esc = raw[i + 1];
      out += esc === 'n' || esc === 'r' || esc === 't' ? ' ' : esc;
      i += 2;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return { text: out, next: i + 1 };
    }
    if (depth > 0) out += ch;
    i++;
  }
  return null;
}

function skipAsciiWs(raw: string, pos: number): number {
  let i = pos;
  while (i < raw.length && (raw[i] === ' ' || raw[i] === '\t' || raw[i] === '\r' || raw[i] === '\n')) i++;
  return i;
}

function extractPdfTextOperands(raw: string): string {
  const parts: string[] = [];
  let i = 0;
  while (i < raw.length && parts.length < 2_000) {
    if (raw[i] === '(') {
      const lit = readPdfLiteral(raw, i);
      if (lit) {
        const opPos = skipAsciiWs(raw, lit.next);
        if (raw.startsWith('Tj', opPos) && !/[A-Za-z]/.test(raw[opPos + 2] || '')) {
          const clean = lit.text.trim();
          if (clean) parts.push(clean);
        }
        i = lit.next;
        continue;
      }
    } else if (raw[i] === '[') {
      const limit = Math.min(raw.length, i + 2_400);
      let seg = '';
      let j = i + 1;
      let close = -1;
      while (j < limit) {
        if (raw[j] === '(') {
          const lit = readPdfLiteral(raw, j);
          if (lit) {
            seg += lit.text;
            j = lit.next;
            continue;
          }
        } else if (raw[j] === ']') {
          close = j;
          break;
        }
        j++;
      }
      if (close > i) {
        const opPos = skipAsciiWs(raw, close + 1);
        if (raw.startsWith('TJ', opPos) && !/[A-Za-z]/.test(raw[opPos + 2] || '')) {
          const clean = seg.replace(/\s+/g, ' ').trim();
          if (clean) parts.push(clean);
        }
        i = close + 1;
        continue;
      }
    }
    i++;
  }
  return parts.join(' ').slice(0, 20_000).trim();
}

/**
 * E-51: Extracts embedded UTF-8 text from safe data-URL documents (text/csv/json/xml and
 * uncompressed PDF text literals `(...) Tj` / `[...] TJ`) so attached documents are searchable
 * across the workspace alongside persisted OCR text.
 */
export function extractEmbeddedDocumentText(fileUrl?: string, mimeType?: string): string {
  const url = String(fileUrl || '');
  if (!url.slice(0, 5).toLowerCase().startsWith('data:')) return '';
  const cacheKey = `${String(mimeType || '')}\n${url}`;
  const cached = EMBEDDED_TEXT_CACHE.get(cacheKey);
  if (cached !== undefined) return cached;
  const marker = ';base64,';
  const markerIdx = url.slice(0, 128).toLowerCase().indexOf(marker);
  if (markerIdx < 5) return '';
  const headerMime = url.slice(5, markerIdx).split(';')[0].trim();
  const mime = String(mimeType || headerMime || '').toLowerCase().split(';')[0].trim();
  const bytes = decodeBase64Bytes(url.slice(markerIdx + marker.length));
  let extracted = '';
  if (bytes && bytes.length) {
    if (mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml') {
      extracted = new TextDecoder('utf-8', { fatal: false }).decode(bytes).slice(0, 20_000).trim();
    } else if (mime === 'application/pdf') {
      extracted = extractPdfTextOperands(new TextDecoder('latin1').decode(bytes));
    }
  }
  if (EMBEDDED_TEXT_CACHE.size >= MAX_EMBEDDED_CACHE) {
    const oldest = EMBEDDED_TEXT_CACHE.keys().next().value;
    if (oldest !== undefined) EMBEDDED_TEXT_CACHE.delete(oldest);
  }
  EMBEDDED_TEXT_CACHE.set(cacheKey, extracted);
  return extracted;
}

/**
 * Builds a persisted searchable OCR string from a scanned receipt/invoice draft.
 * Amounts are formatted strictly in the receipt's own explicit ISO currency minor units
 * (never guessing a fallback currency or hardcoding 2 decimals, so JPY 4950 -> 4950 / ¥4,950
 * and KWD 18250 -> 18.250 / KWD 18.250).
 */
export function buildScannedOcrText(scan: {
  vendorName?: string | null;
  merchant?: string | null;
  documentNumber?: string | null;
  date?: string | null;
  currency?: string | null;
  totalMinor?: number | null;
  totalAmountCents?: number | null;
  needsReview?: string[] | null;
  description?: string | null;
  lines?: Array<{ description?: string | null; amountCents?: number | null }> | null;
}): string {
  const parts: string[] = [];
  const rawCurrency = typeof scan.currency === 'string' ? scan.currency.trim().toUpperCase() : '';
  const currencyUnclear = Array.isArray(scan.needsReview) && scan.needsReview.includes('currency');
  const explicitCurrency = /^[A-Z]{3}$/.test(rawCurrency) && !currencyUnclear ? rawCurrency : '';

  for (const v of [scan.vendorName, scan.merchant, scan.documentNumber, scan.date, explicitCurrency || null, scan.description]) {
    if (v && String(v).trim()) parts.push(String(v).trim());
  }
  if (explicitCurrency) {
    const minor =
      typeof scan.totalMinor === 'number' && Number.isFinite(scan.totalMinor)
        ? Math.trunc(scan.totalMinor)
        : typeof scan.totalAmountCents === 'number' && Number.isFinite(scan.totalAmountCents)
          ? readerCentsToMinor(scan.totalAmountCents, explicitCurrency)
          : null;
    if (minor !== null) {
      parts.push(receiptAmountText(minor, explicitCurrency));
      parts.push(formatMoney(minor, explicitCurrency, { locale: 'en-US' }));
    }
  }
  // readScannedText (scanText.ts) reads this text back: keep the order when it changes
  const doubts = scanDoubts(scan.needsReview);
  if (doubts && parts.length) parts.push(doubts);
  for (const line of scan.lines || []) {
    if (line?.description && String(line.description).trim()) parts.push(String(line.description).trim());
  }
  return [...new Set(parts)].join(' · ').slice(0, 20_000);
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

/** E-51: Returns a short context snippet from original display text when `query` matches inside a document's OCR/attachment text. */
export function documentOcrMatchSnippet(doc: DocumentLike, query: string): string | null {
  const needle = foldSearch(String(query || ''));
  if (!needle) return null;
  const full = documentSearchableText(doc).replace(/\s+/g, ' ').trim();
  if (!full) return null;
  const { folded, startMap, endMap } = foldWithOffsets(full);
  const idx = folded.indexOf(needle);
  if (idx < 0) return null;
  const srcStart = startMap[idx] ?? 0;
  const srcEnd = endMap[idx + needle.length - 1] ?? full.length;
  const start = Math.max(0, srcStart - 24);
  const end = Math.min(full.length, srcEnd + 48);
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
  get invoices() { return tradeWords.t('documentLibrary.invoice'); }, get bills() { return tradeWords.t('documentLibrary.bill'); }, get customers() { return tradeWords.t('documentLibrary.customer'); }, get vendors() { return tradeWords.t('documentLibrary.vendor'); },
  get creditNotes() { return tradeWords.t('documentLibrary.creditNote'); }, get vendorCredits() { return tradeWords.t('documentLibrary.vendorCredit'); }, get estimates() { return tradeWords.t('documentLibrary.estimate'); },
  get purchaseOrders() { return tradeWords.t('documentLibrary.purchaseOrder'); }, get supportTickets() { return tradeWords.t('documentLibrary.supportTicket'); }, get chartAccounts() { return tradeWords.t('documentLibrary.account'); },
  get assets() { return tradeWords.t('documentLibrary.asset'); }, get inventory() { return tradeWords.t('documentLibrary.item'); },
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
  if (doc.linkedId) return tradeWords.t('documentLibrary.record', { linkedId: doc.linkedId });
  if (doc.linkedTransactionId) return tradeWords.t('documentLibrary.entry', { linkedTransactionId: doc.linkedTransactionId });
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
