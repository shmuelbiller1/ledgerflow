import { getDateInTimezoneISO } from './calendarDate';
/**
 * E-50: Receipt e-mail inbox parser: PDF/image attachments to draft bills (staging).
 *
 * Parses standard RFC 5322 / MIME `.eml` messages in memory, validates PDF/PNG/JPEG/WebP receipt
 * attachments by real byte signatures (mirroring `storedFileCheck.ts`), extracts bilingual EN/HE
 * amounts, VAT/tax, currency, supplier reference, and vendor hints using exact `currencyDigits`
 * integer minor units, and builds non-posting `status: 'draft'` bills ready for human review.
 */
import type { Bill, Vendor } from '../types';
import { isArchivedParty } from './contacts';
import { extractEmbeddedDocumentText } from './documentLibrary';
import { currencyDigits } from './currencyMinorUnits';
import { parseReceiptAmount } from './snapReceipt';
import { MAX_RECEIPT_BYTES } from './snapReceipt';

const ALLOWED_RECEIPT_MIMES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
const EXT_TO_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

export interface StagedEmailReceiptAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  dataUrl: string;
  ocrText?: string;
  matchedVendorId?: string;
  suggestedVendorName: string;
  currency: string;
  amountCents: number;
  taxAmountCents: number;
  documentNumber?: string;
}

export interface SkippedEmailAttachment {
  filename: string;
  reason: string;
}

export interface ParsedReceiptEmail {
  fromName: string;
  fromEmail: string;
  subject: string;
  sentDate?: string;
  messageId?: string;
  bodyText: string;
  attachments: StagedEmailReceiptAttachment[];
  skippedAttachments: SkippedEmailAttachment[];
}

function decodeBase64ToBytes(raw: string): Uint8Array | null {
  try {
    const clean = raw.replace(/[^A-Za-z0-9+/=]/g, '');
    if (!clean) return new Uint8Array(0);
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function decodeQuotedPrintableToBytes(raw: string): Uint8Array {
  const softUnwrapped = raw.replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < softUnwrapped.length; i++) {
    if (softUnwrapped[i] === '=' && i + 2 < softUnwrapped.length) {
      const hex = softUnwrapped.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        out.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    out.push(softUnwrapped.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(out);
}

function decodeBytesToText(bytes: Uint8Array, charset = 'utf-8'): string {
  const norm = charset.trim().toLowerCase() || 'utf-8';
  try {
    return new TextDecoder(norm).decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

/** Decodes RFC 2047 `=?charset?B|Q?...?=` encoded words in headers and filenames. */
export function decodeMimeHeaderWords(value: string): string {
  if (!value || !value.includes('=?')) return value.trim();
  const collapsed = value.replace(/\?=\s+=\?/g, '?==?');
  return collapsed.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_full, cs: string, enc: string, payload: string) => {
    const mode = enc.toUpperCase();
    if (mode === 'B') {
      const bytes = decodeBase64ToBytes(payload);
      return bytes ? decodeBytesToText(bytes, cs) : payload;
    }
    const qPayload = payload.replace(/_/g, ' ');
    return decodeBytesToText(decodeQuotedPrintableToBytes(qPayload), cs);
  }).trim();
}

function splitHeaderAndBody(raw: string): { headerBlock: string; bodyBlock: string } {
  const crlfIdx = raw.indexOf('\r\n\r\n');
  const lfIdx = raw.indexOf('\n\n');
  if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx <= lfIdx)) {
    return { headerBlock: raw.slice(0, crlfIdx), bodyBlock: raw.slice(crlfIdx + 4) };
  }
  if (lfIdx !== -1) {
    return { headerBlock: raw.slice(0, lfIdx), bodyBlock: raw.slice(lfIdx + 2) };
  }
  return { headerBlock: raw, bodyBlock: '' };
}

function parseHeaders(headerBlock: string): Map<string, string> {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, ' ');
  const map = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    map.set(key, map.has(key) ? `${map.get(key)}, ${val}` : val);
  }
  return map;
}

function parseHeaderParam(headerVal: string | undefined, paramName: string): string | undefined {
  if (!headerVal) return undefined;
  const parts = headerVal.split(';').slice(1);
  const target = paramName.toLowerCase();
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    if (key !== target) continue;
    const rawVal = part.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1');
    return decodeMimeHeaderWords(rawVal);
  }
  return undefined;
}

function sanitizeAttachmentFilename(rawName: string | undefined, fallbackExt: string): string {
  const base = decodeMimeHeaderWords(rawName || `receipt.${fallbackExt}`)
    .split(/[\\/]/)
    .pop() || `receipt.${fallbackExt}`;
  let cleaned = '';
  for (let i = 0; i < base.length; i++) {
    const code = base.charCodeAt(i);
    const ch = base[i];
    cleaned += code <= 0x1f || code === 0x7f || '<>:"|?*'.includes(ch) ? '_' : ch;
  }
  cleaned = cleaned.replace(/^\.+/, '').trim();
  return (cleaned || `receipt.${fallbackExt}`).slice(0, 180);
}

function matchesBytes(bytes: Uint8Array, expected: number[], offset = 0): boolean {
  if (bytes.length < offset + expected.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected[i]) return false;
  }
  return true;
}

function hasValidReceiptSignature(mime: string, bytes: Uint8Array): boolean {
  if (mime === 'application/pdf') {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 1024)));
    const pdfAt = head.indexOf('%PDF-');
    const tagAt = head.indexOf('<');
    return pdfAt >= 0 && (tagAt < 0 || pdfAt < tagAt);
  }
  if (mime === 'image/png') return matchesBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (mime === 'image/jpeg') return matchesBytes(bytes, [0xff, 0xd8, 0xff]);
  if (mime === 'image/webp') {
    return matchesBytes(bytes, [0x52, 0x49, 0x46, 0x46], 0) && matchesBytes(bytes, [0x57, 0x45, 0x42, 0x50], 8);
  }
  return false;
}

function parseFromHeader(rawFrom: string): { fromName: string; fromEmail: string } {
  const decoded = decodeMimeHeaderWords(rawFrom);
  const angleOpen = decoded.lastIndexOf('<');
  const angleClose = decoded.lastIndexOf('>');
  if (angleOpen !== -1 && angleClose > angleOpen) {
    const fromEmail = decoded.slice(angleOpen + 1, angleClose).trim().toLowerCase();
    const fromName = decoded.slice(0, angleOpen).trim().replace(/^"(.*)"$/, '$1').trim();
    return { fromName: fromName || fromEmail, fromEmail };
  }
  const emailToken = decoded.split(/[\s<>]+/).find(token => {
    const at = token.indexOf('@');
    return at > 0 && at === token.lastIndexOf('@') && at < token.length - 1;
  });
  const fromEmail = emailToken?.toLowerCase() || '';
  return { fromName: decoded.replace(/^"(.*)"$/, '$1').trim() || fromEmail, fromEmail };
}

function parseEmailDateISO(rawDate: string | undefined, timezone?: string): string | undefined {
  if (!rawDate) return undefined;
  const trimmed = rawDate.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return getDateInTimezoneISO(parsed, timezone);
}

/** Extract text only; never return HTML for rendering. Drop raw script/style bodies, including malformed endings. */
function stripSimpleHtml(html: string): string {
  const text: string[] = [];
  let hidden: string | undefined;
  let i = 0;
  while (i < html.length) {
    if (html[i] !== '<') {
      if (!hidden) text.push(html[i]);
      i++;
      continue;
    }
    if (!hidden && html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end < 0 ? html.length : end + 3;
      text.push(' ');
      continue;
    }
    let cursor = i + 1;
    const closing = html[cursor] === '/';
    if (closing) cursor++;
    const start = cursor;
    while (cursor < html.length && /[a-z0-9]/i.test(html[cursor])) cursor++;
    const name = html.slice(start, cursor).toLowerCase();
    if (!name || (cursor < html.length && !/[\s/>]/.test(html[cursor]))) {
      if (!hidden) text.push('<');
      i++;
      continue;
    }
    let quote: string | undefined;
    while (cursor < html.length) {
      const ch = html[cursor++];
      if (quote) { if (ch === quote) quote = undefined; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
    }
    // An unclosed tag cannot contribute trustworthy receipt text.
    if (html[cursor - 1] !== '>' || quote) break;
    if (hidden) {
      if (closing && name === hidden) { hidden = undefined; text.push(' '); }
    } else if (!closing && (name === 'script' || name === 'style')) {
      hidden = name;
    } else {
      // Preserve block boundaries for amount labels without joining words across tags.
      text.push(['p', 'div', 'br', 'tr', 'li'].includes(name) ? '\n' : ' ');
    }
    i = cursor;
  }
  return text.join('').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/[^\S\n]+/g, ' ').trim();
}

interface RawMimeLeaf {
  contentType: string;
  charset: string;
  disposition: string;
  filename?: string;
  encoding: string;
  body: string;
}

function collectMimeLeaves(rawPart: string, depth = 0): RawMimeLeaf[] {
  if (depth > 8) return [];
  const { headerBlock, bodyBlock } = splitHeaderAndBody(rawPart);
  const headers = parseHeaders(headerBlock);
  const ctHeader = headers.get('content-type') || 'text/plain';
  const contentType = ctHeader.split(';')[0].trim().toLowerCase();
  if (contentType.startsWith('multipart/')) {
    const boundary = parseHeaderParam(ctHeader, 'boundary');
    if (!boundary) return [];
    const marker = `--${boundary}`;
    const segments = bodyBlock.split(marker);
    const leaves: RawMimeLeaf[] = [];
    for (let i = 1; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.startsWith('--')) break;
      const trimmedSeg = seg.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
      if (trimmedSeg.trim()) leaves.push(...collectMimeLeaves(trimmedSeg, depth + 1));
    }
    return leaves;
  }
  const dispHeader = headers.get('content-disposition') || '';
  const disposition = dispHeader.split(';')[0].trim().toLowerCase();
  const filename = parseHeaderParam(dispHeader, 'filename') || parseHeaderParam(ctHeader, 'name');
  const charset = parseHeaderParam(ctHeader, 'charset') || 'utf-8';
  const encoding = (headers.get('content-transfer-encoding') || '7bit').trim().toLowerCase();
  return [{ contentType, charset, disposition, filename, encoding, body: bodyBlock }];
}

/** Dollar currencies whose receipts often print a bare "$" (G3, #1237). */
const DOLLAR_BOOKS = new Set(['USD', 'CAD', 'AUD', 'NZD', 'HKD', 'SGD', 'MXN']);
const PREFIXED_DOLLARS: Array<[RegExp, string]> = [
  [/\bUS\$|\bUSD\b/i, 'USD'],
  [/\b(?:CA|C)\$|\bCAD\b/i, 'CAD'],
  [/\b(?:AU|A)\$|\bAUD\b/i, 'AUD'],
  [/\bNZ\$|\bNZD\b/i, 'NZD'],
  [/\bHK\$|\bHKD\b/i, 'HKD'],
  [/\bS\$|\bSGD\b/i, 'SGD'],
  [/\bMX\$|\bMXN\b/i, 'MXN'],
];
const OTHER_CODES = /\b(CHF|SEK|NOK|DKK|PLN|CZK|INR|ZAR)\b/;

/**
 * The receipt's currency. A prefixed dollar (CA$, A$, NZ$, ...) is that currency, never USD; a bare
 * "$" is the book's own currency when the book is in dollars (a Canadian shop prints "$" for CAD),
 * and USD otherwise. With no sign at all the receipt is taken to be in the book's currency.
 */
function detectCurrency(text: string, fallback: string): string {
  if (/₪|ש["״]ח|\bILS\b|\bNIS\b/i.test(text)) return 'ILS';
  if (/\bKWD\b|ד\.כ/i.test(text)) return 'KWD';
  if (/\bJPY\b|¥/i.test(text)) return 'JPY';
  if (/\bEUR\b|€/i.test(text)) return 'EUR';
  if (/\bGBP\b|£/i.test(text)) return 'GBP';
  for (const [re, code] of PREFIXED_DOLLARS) if (re.test(text)) return code;
  const other = OTHER_CODES.exec(text.toUpperCase());
  if (other) return other[1];
  const book = fallback.trim().toUpperCase();
  if (/\$/.test(text)) return DOLLAR_BOOKS.has(book) ? book : 'USD';
  return book;
}

/**
 * The amount as "1234.56": a European "1.234,56" or "12,50", a "1,234.56", and a "1.234" in a
 * currency with fewer than three decimals (a thousands point) all read as written on the receipt.
 */
function normalizeNumericToken(raw: string, currency: string): string {
  const token = raw.replace(/[^\d.,]/g, '');
  let start = 0;
  let end = token.length;
  while (start < end && (token[start] === '.' || token[start] === ',')) start++;
  while (end > start && (token[end - 1] === '.' || token[end - 1] === ',')) end--;
  const cleaned = token.slice(start, end);
  const lastDot = cleaned.lastIndexOf('.');
  const lastComma = cleaned.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? '.' : ',';
    const group = decimal === '.' ? ',' : '.';
    const [whole, fraction, ...rest] = cleaned.split(decimal);
    if (rest.length || !new RegExp(`^\\d{1,3}(?:\\${group}\\d{3})*$`).test(whole)) return cleaned;
    return `${whole.split(group).join('')}.${fraction}`;
  }
  if (lastComma >= 0) {
    if (/^\d{1,3}(?:,\d{3})+$/.test(cleaned)) return cleaned.replace(/,/g, '');
    if (/^\d+,\d+$/.test(cleaned)) return cleaned.replace(',', '.');
    return cleaned;
  }
  if (/^\d{1,3}(?:\.\d{3}){2,}$/.test(cleaned)) return cleaned.replace(/\./g, '');
  if (/^\d{1,3}\.\d{3}$/.test(cleaned) && currencyDigits(currency) < 3) return cleaned.replace('.', '');
  return cleaned;
}

function extractLabeledAmountCents(text: string, labels: RegExp[], currency: string): number {
  for (const labelRe of labels) {
    const match = text.match(labelRe);
    if (!match?.[1]) continue;
    const cleanedNum = normalizeNumericToken(match[1], currency);
    const parsed = parseReceiptAmount(cleanedNum, currency);
    if (parsed !== null && parsed > 0) return parsed;
  }
  return 0;
}

function extractDocumentNumber(text: string): string | undefined {
  const patterns = [
    /(?:invoice|receipt|bill)\s{0,32}(?:#|no\.?|number)\s{0,32}[:-]?\s{0,32}([A-Za-z0-9][A-Za-z0-9\-/]{1,28})/i,
    /(?:חשבונית(?:\s{1,32}מס)?(?:\s{1,32}קבלה)?|קבלה)\s{0,32}(?:מס['׳]?|מספר|#)\s{0,32}[:-]?\s{0,32}([A-Za-z0-9][A-Za-z0-9\-/]{1,28})/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m?.[1]) return m[1].trim();
  }
  return undefined;
}

function matchWorkspaceVendor(fromName: string, fromEmail: string, vendors: Vendor[]): Vendor | undefined {
  const active = vendors.filter(v => !isArchivedParty(v));
  const emailLower = fromEmail.toLowerCase();
  if (emailLower) {
    const byEmail = active.find(v => (v.email || '').trim().toLowerCase() === emailLower);
    if (byEmail) return byEmail;
  }
  const nameLower = fromName.trim().toLowerCase();
  if (nameLower) {
    const byName = active.find(v => v.name.trim().toLowerCase() === nameLower);
    if (byName) return byName;
  }
  return undefined;
}

// G3 (#1237): the sign before an amount may be a prefixed dollar (CA$, A$) or another ISO code, and the
// amount may be written the European way (1.234,56); a trailing sign ("12,50 €") needs no prefix.
const SIGN = String.raw`(?:(?:US|CA|C|AU|A|NZ|HK|S|MX)\$|USD|CAD|AUD|NZD|HKD|SGD|MXN|CHF|SEK|NOK|DKK|PLN|CZK|INR|ZAR|ILS|NIS|EUR|GBP|JPY|KWD|ש["״]ח|[$₪€£¥])?`;
const HEBREW_SIGN = String.raw`(?:ILS|NIS|ש["״]ח|₪)?`;
const AMOUNT = String.raw`([0-9](?:[0-9.,]{0,24}[0-9])?)(?![0-9]|[.,][0-9]|\s{0,32}%)`;
const SEP = String.raw`\s{0,32}[:-]?\s{0,32}`;

const TOTAL_LABELS = [
  new RegExp(String.raw`\b(?:grand\s{1,32}total|amount\s{1,32}due|total\s{1,32}paid|amount\s{1,32}charged)\b${SEP}${SIGN}\s{0,32}${AMOUNT}`, 'i'),
  new RegExp(String.raw`(?:סה["״]כ\s{1,32}לתשלום|סה["״]כ\s{1,32}כולל\s{1,32}מע["״]מ|סכום\s{1,32}לתשלום|סה["״]כ)${SEP}${HEBREW_SIGN}\s{0,32}${AMOUNT}`, 'i'),
  new RegExp(String.raw`\btotal\b${SEP}${SIGN}\s{0,32}${AMOUNT}`, 'i'),
];

const TAX_LABELS = [
  new RegExp(String.raw`\b(?:sales\s{1,32}tax|vat|gst|input\s{1,32}tax|tax)\b${SEP}${SIGN}\s{0,32}${AMOUNT}`, 'i'),
  new RegExp(String.raw`(?:מע["״]מ)${SEP}${HEBREW_SIGN}\s{0,32}${AMOUNT}`, 'i'),
];

/**
 * Parses a raw `.eml` e-mail into validated receipt attachments and extracted bill staging hints.
 */
export function parseReceiptEmail(
  rawEml: string,
  options: { vendors?: Vendor[]; defaultCurrency: string; timezone?: string },
): ParsedReceiptEmail {
  const defaultCurrency = options.defaultCurrency.trim().toUpperCase();
  const vendors = options?.vendors || [];
  const { headerBlock } = splitHeaderAndBody(rawEml || '');
  const headers = parseHeaders(headerBlock);
  const { fromName, fromEmail } = parseFromHeader(headers.get('from') || '');
  const subject = decodeMimeHeaderWords(headers.get('subject') || '');
  const sentDate = parseEmailDateISO(headers.get('date'), options.timezone);
  const messageId = (headers.get('message-id') || '').trim() || undefined;

  const leaves = collectMimeLeaves(rawEml || '');
  const plainParts: string[] = [];
  const htmlParts: string[] = [];
  const attachments: StagedEmailReceiptAttachment[] = [];
  const skippedAttachments: SkippedEmailAttachment[] = [];

  for (const leaf of leaves) {
    const isTextBody = !leaf.filename && leaf.disposition !== 'attachment' && (leaf.contentType === 'text/plain' || leaf.contentType === 'text/html');
    if (isTextBody) {
      const bytes = leaf.encoding === 'base64'
        ? (decodeBase64ToBytes(leaf.body) || new Uint8Array(0))
        : leaf.encoding === 'quoted-printable'
          ? decodeQuotedPrintableToBytes(leaf.body)
          : new TextEncoder().encode(leaf.body);
      const decoded = decodeBytesToText(bytes, leaf.charset).trim();
      if (leaf.contentType === 'text/plain') plainParts.push(decoded);
      else htmlParts.push(stripSimpleHtml(decoded));
      continue;
    }

    if (leaf.disposition === 'inline' && leaf.contentType.startsWith('image/')) {
      skippedAttachments.push({ filename: leaf.filename || 'inline image', reason: 'Inline image is not a receipt attachment' });
      continue;
    }

    const isCandidateAttachment = Boolean(leaf.filename) || leaf.disposition === 'attachment' || leaf.contentType.startsWith('image/') || leaf.contentType === 'application/pdf';
    if (!isCandidateAttachment) continue;

    let normalizedMime = leaf.contentType === 'image/jpg' ? 'image/jpeg' : leaf.contentType;
    const ext = (leaf.filename || '').split('.').pop()?.toLowerCase() || '';
    if (normalizedMime === 'application/octet-stream' && EXT_TO_MIME[ext]) {
      normalizedMime = EXT_TO_MIME[ext];
    }
    const safeFilename = sanitizeAttachmentFilename(leaf.filename, EXT_TO_MIME[ext] ? ext : 'pdf');

    if (!ALLOWED_RECEIPT_MIMES.has(normalizedMime)) {
      skippedAttachments.push({ filename: safeFilename, reason: `Unsupported attachment type (${leaf.contentType || 'unknown'})` });
      continue;
    }

    const bytes = leaf.encoding === 'base64'
      ? decodeBase64ToBytes(leaf.body)
      : leaf.encoding === 'quoted-printable'
        ? decodeQuotedPrintableToBytes(leaf.body)
        : new TextEncoder().encode(leaf.body);

    if (!bytes || bytes.length === 0) {
      skippedAttachments.push({ filename: safeFilename, reason: 'Attachment could not be decoded or is empty' });
      continue;
    }
    if (bytes.length > MAX_RECEIPT_BYTES) {
      skippedAttachments.push({ filename: safeFilename, reason: 'Attachment exceeds the 700 KB receipt limit' });
      continue;
    }
    if (!hasValidReceiptSignature(normalizedMime, bytes)) {
      skippedAttachments.push({ filename: safeFilename, reason: 'Attachment content does not match its PDF/image signature' });
      continue;
    }

    const dataUrl = `data:${normalizedMime};base64,${encodeBytesToBase64(bytes)}`;
    const ocrText = normalizedMime === 'application/pdf'
      ? extractEmbeddedDocumentText(dataUrl, normalizedMime) || undefined
      : undefined;

    attachments.push({
      id: `att-${attachments.length + 1}`,
      filename: safeFilename,
      mimeType: normalizedMime,
      sizeBytes: bytes.length,
      dataUrl,
      ...(ocrText ? { ocrText } : {}),
      suggestedVendorName: fromName || fromEmail || 'Unknown vendor',
      currency: defaultCurrency,
      amountCents: 0,
      taxAmountCents: 0,
    });
  }

  const bodyText = (plainParts.join('\n').trim() || htmlParts.join('\n').trim());
  const matchedVendor = matchWorkspaceVendor(fromName, fromEmail, vendors);

  for (const att of attachments) {
    // Never copy one email-wide amount/reference to several independent receipts.
    const combinedText = att.ocrText?.trim() || (attachments.length === 1 ? [subject, bodyText].join('\n') : '');
    const currency = detectCurrency(combinedText, defaultCurrency);
    const amountCents = extractLabeledAmountCents(combinedText, TOTAL_LABELS, currency);
    const rawTax = extractLabeledAmountCents(combinedText, TAX_LABELS, currency);
    const taxAmountCents = amountCents > 0 && rawTax > 0 && rawTax < amountCents ? rawTax : 0;
    const documentNumber = extractDocumentNumber(combinedText);

    att.currency = currency;
    att.amountCents = amountCents;
    att.taxAmountCents = taxAmountCents;
    if (documentNumber) att.documentNumber = documentNumber;
    if (matchedVendor) {
      att.matchedVendorId = matchedVendor.id;
      att.suggestedVendorName = matchedVendor.name;
    }
  }

  return {
    fromName,
    fromEmail,
    subject,
    ...(sentDate ? { sentDate } : {}),
    ...(messageId ? { messageId } : {}),
    bodyText,
    attachments,
    skippedAttachments,
  };
}

export interface EmailStagedDraftBillInput {
  vendorId: string;
  vendorName: string;
  amountCents: number;
  taxAmountCents?: number;
  currency: string;
  date: string;
  documentNumber?: string;
  receiptDocId: string;
  emailFrom?: string;
  emailSubject?: string;
  emailMessageId?: string;
}

/**
 * Builds a non-posting `status: 'draft'` bill linked to the stored e-mail receipt document.
 * Uses `taxVersion: 2` when `taxAmountCents > 0` so `splits[0].amountCents` is exact net expense
 * and `amountCents` is exact gross payable when later approved.
 */
export function buildEmailStagedDraftBill(
  input: EmailStagedDraftBillInput,
): Omit<Bill, 'id' | 'uid' | 'workspaceId' | 'createdAt'> & { splits: NonNullable<Bill['splits']> } {
  const gross = Math.max(0, Math.trunc(input.amountCents));
  const tax = Math.max(0, Math.min(gross, Math.trunc(input.taxAmountCents || 0)));
  const netLine = gross - tax;

  return {
    vendorId: input.vendorId,
    vendorName: input.vendorName.trim(),
    ...(input.documentNumber ? { number: input.documentNumber.trim() } : {}),
    amountCents: gross,
    amountPaidCents: 0,
    ...(tax > 0 ? { taxAmountCents: tax, taxVersion: 2 } : {}),
    date: input.date,
    issueDate: input.date,
    dueDate: input.date,
    currency: input.currency.toUpperCase(),
    status: 'draft',
    posted: false,
    tags: ['Receipt', 'Email Inbox'],
    splits: [{
      amountCents: netLine,
      accountId: '',
      description: input.emailSubject ? `Email receipt: ${input.emailSubject.slice(0, 80)}` : 'Email receipt',
    }],
    metadata: {
      source: 'email-inbox',
      receiptDocId: input.receiptDocId,
      ...(input.emailFrom ? { emailFrom: input.emailFrom } : {}),
      ...(input.emailSubject ? { emailSubject: input.emailSubject } : {}),
      ...(input.emailMessageId ? { emailMessageId: input.emailMessageId } : {}),
    },
  };
}
