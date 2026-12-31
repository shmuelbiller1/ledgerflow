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
import { parseReceiptAmount } from './snapReceipt';
import { MAX_RECEIPT_BYTES } from './snapReceipt';
import { importWords } from '../locales/areas/import-words';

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
/** ISO codes read beside an amount, exactly as written (upper case: "nok" or "Cad design" is a word). */
const AMOUNT_CODES = ['USD', 'CAD', 'AUD', 'NZD', 'HKD', 'SGD', 'MXN', 'BRL', 'TWD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'INR', 'ZAR', 'ILS', 'NIS', 'EUR', 'GBP', 'JPY', 'KWD'];
const PREFIXED_DOLLARS: Record<string, string> = { US: 'USD', CA: 'CAD', C: 'CAD', AU: 'AUD', A: 'AUD', NZ: 'NZD', HK: 'HKD', S: 'SGD', MX: 'MXN', R: 'BRL', NT: 'TWD' };
/** Currencies whose receipts write a point between thousands (1.234,56 € / 1.234 kr). */
const POINT_THOUSANDS = new Set(['EUR', 'DKK', 'NOK', 'SEK', 'PLN', 'CZK', 'BRL']);

/** The currency a sign printed beside an amount names, or undefined for an unknown sign. */
function signCurrency(sign: string | undefined, book: string): string | undefined {
  const raw = (sign || '').trim();
  if (!raw) return undefined;
  if (raw === '$') return DOLLAR_BOOKS.has(book) ? book : 'USD';
  const prefixed = /^([A-Za-z]{1,2})\$$/.exec(raw);
  if (prefixed) return PREFIXED_DOLLARS[prefixed[1].toUpperCase()];
  if (/^(?:₪|ש["״]ח)$/.test(raw)) return 'ILS';
  if (raw === '€') return 'EUR';
  if (raw === '£') return 'GBP';
  if (raw === '¥') return 'JPY';
  // an ISO code counts only as written, in capitals: "Total: 12.00 Cad design" is not Canadian dollars
  if (raw === 'NIS') return 'ILS';
  return AMOUNT_CODES.includes(raw) ? raw : undefined;
}

/**
 * The receipt's currency when the total itself carries no sign: an unambiguous sign anywhere, a
 * prefixed dollar (CA$, A$, ...), an ISO code written beside a number, a bare "$" (the book's own
 * dollar in a dollar book, USD otherwise), and with nothing at all the book's currency.
 */
function detectCurrency(text: string, fallback: string): string {
  const book = fallback.trim().toUpperCase();
  // codes count only in capitals, as in signCurrency: "12.00 Eur design" is not euros
  if (/₪|ש["״]ח|\bILS\b|\bNIS\b/.test(text)) return 'ILS';
  if (/\bKWD\b|ד\.כ/.test(text)) return 'KWD';
  if (/\bJPY\b|¥/.test(text)) return 'JPY';
  if (/\bEUR\b|€/.test(text)) return 'EUR';
  if (/\bGBP\b|£/.test(text)) return 'GBP';
  const prefixed = /\b(US|CA|C|AU|A|NZ|HK|S|MX|R|NT)\$/i.exec(text);
  if (prefixed) return PREFIXED_DOLLARS[prefixed[1].toUpperCase()];
  const coded = new RegExp(String.raw`\b(${AMOUNT_CODES.join('|')})\s?[0-9]|[0-9]\s?(${AMOUNT_CODES.join('|')})\b`).exec(text);
  if (coded) return signCurrency(coded[1] || coded[2], book) ?? book;
  if (/\$/.test(text)) return DOLLAR_BOOKS.has(book) ? book : 'USD';
  return book;
}

/**
 * The amount as "1234.56": "1.234,56", "12,50", "1,234.56", "1'234.50" and, in a currency that writes
 * a point between thousands, "1.234" all read as written on the receipt.
 */
function normalizeNumericToken(raw: string, currency: string): string {
  // Apostrophes only between groups of three (1'234.50); anything else is not an amount.
  if (raw.includes("'") && !/^\d{1,3}(?:'\d{3})+(?:[.,]\d+)?$/.test(raw)) return '';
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
  if (POINT_THOUSANDS.has(currency) && /^\d{1,3}(?:\.\d{3})+$/.test(cleaned)) return cleaned.replace(/\./g, '');
  return cleaned;
}

/**
 * The first labelled amount that reads as money, with the currency of the sign printed beside it
 * (before or after), or `currency` when it carries none. A converted figure elsewhere on the receipt
 * ("CA$ 20.00 (US$ 14.60)") does not change the total's currency.
 */
function extractLabeledAmount(text: string, labels: RegExp[], currency: string, book: string, only?: string): { cents: number; currency: string } {
  for (const labelRe of labels) {
    for (const match of text.matchAll(new RegExp(labelRe.source, labelRe.flags.includes('g') ? labelRe.flags : labelRe.flags + 'g'))) {
      if (!match[2]) continue;
      // "$12.00 USD": a bare dollar sign before the amount is named by the code after it.
      const sign = match[1] === '$' && match[3] ? match[3] : match[1] || match[3];
      const amountCurrency = signCurrency(sign, book) ?? currency;
      // a tax in another currency than the total (a converted line) is not this receipt's tax: look further
      if (only && amountCurrency !== only) continue;
      // "EUR 1.234 567" / "EUR 1.234 x 2": a point-grouped whole amount followed by a group or a count is not money
      if (POINT_THOUSANDS.has(amountCurrency) && /^\d{1,3}(?:\.\d{3})+$/.test(match[2])
        && /^(?:\s[0-9]{3}(?![0-9])|\s{0,4}[x×]\s{0,4}[$€£₪¥]?\s{0,2}[0-9])/.test(text.slice((match.index ?? 0) + match[0].length))) continue;
      const parsed = parseReceiptAmount(normalizeNumericToken(match[2], amountCurrency), amountCurrency);
      if (parsed !== null && parsed > 0) return { cents: parsed, currency: amountCurrency };
    }
  }
  return { cents: 0, currency };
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

// G3 (#1237): the sign before an amount may be a prefixed dollar (CA$, A$) or an ISO code, a sign may
// follow it ("12,50 €"), and the amount may be written the European way (1.234,56) or with apostrophes
// (1'234.50). A number that is a quantity, a date, a phone number or the start of a space-grouped
// amount ("1 234,56") is not money here: the label then finds nothing rather than a wrong figure.
const SIGN = String.raw`((?:US|CA|C|AU|A|NZ|HK|S|MX|R|NT)\$|USD|CAD|AUD|NZD|HKD|SGD|MXN|BRL|TWD|CHF|SEK|NOK|DKK|PLN|CZK|INR|ZAR|ILS|NIS|EUR|GBP|JPY|KWD|ש["״]ח|[$₪€£¥])?`;
const HEBREW_SIGN = String.raw`(ILS|NIS|ש["״]ח|₪)?`;
const MEASURES = String.raw`(?:kg|g|l|lbs?|gal|oz|ml)`;
const COUNTS = String.raw`(?:items?|pcs|units?|bags?|tickets?|פריטים|מוצרים|יח['׳]?)`;
/** The amount just read had no decimal part ("2", "1 234"), so what follows may be a count or a group. */
const WHOLE = String.raw`(?<![.,][0-9]{1,3})`;
const NOT_MONEY = String.raw`(?![0-9]|[.,'][0-9]|[-/][0-9]|\s{0,32}%|${WHOLE}\s[0-9]{3}(?![0-9])|\s{0,4}(?:${MEASURES}|${COUNTS})(?![A-Za-z\u0590-\u05FF])|${WHOLE}\s{0,4}[x×](?=\s{0,4}[$€£₪¥]?\s{0,2}[0-9])|\s{0,2}/\s{0,2}${MEASURES}(?![A-Za-z]))`;
const AMOUNT = String.raw`([0-9](?:[0-9.,']{0,24}[0-9])?)${NOT_MONEY}`;
// A trailing sign is on the amount's own line: a code on the next line names another figure (owner review #1428).
const TRAILING_SIGN = String.raw`(?:[ \t]{0,4}(?:\$[ \t]{0,2}(?=[A-Z]{3}\b))?(€|£|₪|ש["״]ח|USD|CAD|AUD|NZD|HKD|SGD|MXN|BRL|TWD|CHF|SEK|NOK|DKK|PLN|CZK|INR|ZAR|ILS|NIS|EUR|GBP|JPY|KWD)(?![A-Za-z]))?`;
const SEP = String.raw`\s{0,32}[:-]?\s{0,32}`;

const TOTAL_LABELS = [
  new RegExp(String.raw`\b(?:grand\s{1,32}total|amount\s{1,32}due|total\s{1,32}paid|amount\s{1,32}charged)\b${SEP}${SIGN}\s{0,32}${AMOUNT}${TRAILING_SIGN}`, 'i'),
  new RegExp(String.raw`(?:סה["״]כ\s{1,32}לתשלום|סה["״]כ\s{1,32}כולל\s{1,32}מע["״]מ|סכום\s{1,32}לתשלום|סה["״]כ)${SEP}${HEBREW_SIGN}\s{0,32}${AMOUNT}${TRAILING_SIGN}`, 'i'),
  new RegExp(String.raw`(?<!(?:tax|vat|gst|discount|tip|savings|shipping)[ \t]{1,4})(?<!pre-?tax[ \t]{0,4})\btotal\b${SEP}${SIGN}\s{0,32}${AMOUNT}${TRAILING_SIGN}`, 'i'),
];

const TAX_LABELS = [
  // "Total excl. VAT: 100.00" / "Total before tax" is the subtotal, not the tax.
  new RegExp(String.raw`(?<!(?:excl\.?|excluding|exclusive[ \t]{1,4}of|ex\.?|net[ \t]{1,4}of|before|without|w/o|pre)[ \t-]{0,4})\b(?:sales\s{1,32}tax|vat|gst|input\s{1,32}tax|tax)\b(?:\s{1,4}(?:total|amount)\b)?(?!\s{0,4}(?:id|no\.?|number|#)(?![A-Za-z]))${SEP}${SIGN}\s{0,32}${AMOUNT}${TRAILING_SIGN}`, 'i'),
  new RegExp(String.raw`(?<!(?:ללא|לפני|כולל|חייב[ \t]{0,4}ב)[ \t]{0,4})(?<!ב)(?:מע["״]מ)${SEP}${HEBREW_SIGN}\s{0,32}${AMOUNT}${TRAILING_SIGN}`, 'i'),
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
      skippedAttachments.push({ filename: leaf.filename || importWords.t('receiptEmailParser.inlineImage'), reason: importWords.t('receiptEmailParser.inlineImageNotReceiptAttachment') });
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
      skippedAttachments.push({ filename: safeFilename, reason: importWords.t('receiptEmailParser.unsupportedAttachmentType', { contentType: leaf.contentType || 'unknown' }) });
      continue;
    }

    const bytes = leaf.encoding === 'base64'
      ? decodeBase64ToBytes(leaf.body)
      : leaf.encoding === 'quoted-printable'
        ? decodeQuotedPrintableToBytes(leaf.body)
        : new TextEncoder().encode(leaf.body);

    if (!bytes || bytes.length === 0) {
      skippedAttachments.push({ filename: safeFilename, reason: importWords.t('receiptEmailParser.attachmentCouldNotBeDecoded') });
      continue;
    }
    if (bytes.length > MAX_RECEIPT_BYTES) {
      skippedAttachments.push({ filename: safeFilename, reason: importWords.t('receiptEmailParser.attachmentExceeds700KbReceipt') });
      continue;
    }
    if (!hasValidReceiptSignature(normalizedMime, bytes)) {
      skippedAttachments.push({ filename: safeFilename, reason: importWords.t('receiptEmailParser.attachmentContentDoesNotMatch') });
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
    const total = extractLabeledAmount(combinedText, TOTAL_LABELS, detectCurrency(combinedText, defaultCurrency), defaultCurrency);
    const currency = total.currency;
    const amountCents = total.cents;
    // A tax figure in another currency than the total (a converted line) is not this receipt's tax.
    const tax = extractLabeledAmount(combinedText, TAX_LABELS, currency, defaultCurrency, currency);
    const rawTax = tax.currency === currency ? tax.cents : 0;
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
