/**
 * SEC-9(b) / SF-47: the PDF part of the stored-file check.
 *
 * PDFs are scanned in one pass from front to back. Names that count are searched only in the text
 * outside streams and in unpacked object streams (`/ObjStm`), never in pictures or other streams.
 * One total unpacked limit (64 MB) holds, and an object stream that cannot be unpacked is refused,
 * never skipped. Encoded names (`#xx`), filter chains and predictors are read with `readPdfNameAt`.
 */

import zlib from 'node:zlib';

export class StoredFileRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoredFileRefused';
  }
}

const PDF_TOTAL_INFLATE_LIMIT = 64 * 1024 * 1024;
const PDF_TRAILING_TEXT_LIMIT = 1024;

const PDF_TOO_MUCH_UNPACKED_MESSAGE = 'This PDF holds too much unpacked data to check, so it was refused. Export it again as a plain PDF and re-attach it.';
const PDF_OBJSTM_UNREADABLE_MESSAGE = 'This PDF has an object stream that cannot be unpacked, so it was refused. Export it again as a plain PDF and re-attach it.';
const PDF_ATTACHED_MESSAGE = 'This PDF carries files inside it, so it was refused. A PDF from an e-invoice with only its XML inside is allowed; send other attachments as separate files.';
const PDF_SCRIPT_MESSAGE = 'This PDF runs a script, starts a program or sends data, so it was refused. Save it as a plain exported PDF instead.';

/** The warning kept with a locked PDF (`/Encrypt` in the trailer or cross-reference stream). */
export const PDF_LOCKED_MESSAGE = 'This PDF is locked, so we could not check what is inside. Open it only if you know who sent it.';

/** A ZIP end record near the end means an archive is hidden behind the visible file. */
export function hasZipEndRecordInTail(b: Buffer): boolean {
  return b.subarray(Math.max(0, b.length - 1024)).includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
}

function isPlainPdfTail(tail: Buffer): boolean {
  if (tail.length > PDF_TRAILING_TEXT_LIMIT) return false;
  if (hasZipEndRecordInTail(tail)) return false;
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(tail); } catch { return false; }
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0 || code === 9 || code === 10 || code === 12 || code === 13) continue;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

export function assertPdfEnd(b: Buffer): void {
  const marker = Buffer.from('%%EOF');
  const at = b.lastIndexOf(marker);
  if (at < 0) {
    throw new StoredFileRefused('This PDF has another file attached after its end, or is incomplete. Export it again and re-attach it.');
  }
  const tail = b.subarray(at + marker.length);
  if (!isPlainPdfTail(tail) || hasZipEndRecordInTail(b)) {
    throw new StoredFileRefused('This PDF has another file attached after its end, or is incomplete. Export it again and re-attach it.');
  }
}

function isPdfSpace(code: number): boolean {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d) || code === 0x00;
}

function isPdfDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function isPdfWord(code: number): boolean {
  return isPdfDigit(code) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f;
}

function pdfHexNibble(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10;
  if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10;
  return -1;
}

function isPdfNameDelimiter(code: number): boolean {
  return isPdfSpace(code) || code === 0x28 || code === 0x29 || code === 0x3c || code === 0x3e
    || code === 0x5b || code === 0x5d || code === 0x7b || code === 0x7d || code === 0x2f || code === 0x25;
}

/** Reads a PDF name after `/` at `start`, decoding `#xx` escapes. */
function readPdfNameAt(text: string, start: number, end: number): { name: string; next: number } | null {
  if (start >= end || text[start] !== '/') return null;
  let i = start + 1;
  let name = '';
  while (i < end) {
    const code = text.charCodeAt(i);
    if (isPdfNameDelimiter(code)) break;
    if (code === 0x23 && i + 2 < end) {
      const hi = pdfHexNibble(text.charCodeAt(i + 1));
      const lo = pdfHexNibble(text.charCodeAt(i + 2));
      if (hi >= 0 && lo >= 0) { name += String.fromCharCode(hi * 16 + lo); i += 3; continue; }
    }
    name += text[i];
    i++;
  }
  return { name, next: i };
}

/** True when a name with exactly this decoded value appears (so `/J#61vaScript` matches `JavaScript`). */
function pdfHasName(text: string, name: string): boolean {
  let pos = 0;
  while (pos < text.length) {
    const slash = text.indexOf('/', pos);
    if (slash < 0) return false;
    let i = slash + 1;
    let j = 0;
    let matched = true;
    while (i < text.length) {
      const code = text.charCodeAt(i);
      if (isPdfNameDelimiter(code)) break;
      let ch = code;
      if (code === 0x23 && i + 2 < text.length) {
        const hi = pdfHexNibble(text.charCodeAt(i + 1));
        const lo = pdfHexNibble(text.charCodeAt(i + 2));
        if (hi >= 0 && lo >= 0) { ch = hi * 16 + lo; i += 3; } else i++;
      } else i++;
      if (matched) {
        if (j >= name.length || ch !== name.charCodeAt(j)) matched = false;
        j++;
      }
    }
    if (matched && j === name.length) return true;
    pos = slash + 1;
  }
  return false;
}

/** Finds `n n obj ... endobj` bodies with plain string scans, never a backtracking pattern. */
function pdfObjectBodies(chunk: string): string[] {
  const bodies: string[] = [];
  let pos = 0;
  while (pos < chunk.length) {
    const at = chunk.indexOf('obj', pos);
    if (at < 0) break;
    if (!isPdfObjectKeyword(chunk, at)) { pos = at + 3; continue; }
    let end = chunk.indexOf('endobj', at + 3);
    while (end > 0 && (isPdfWord(chunk.charCodeAt(end - 1)) || (end + 6 < chunk.length && isPdfWord(chunk.charCodeAt(end + 6))))) {
      end = chunk.indexOf('endobj', end + 6);
    }
    if (end < 0) break;
    bodies.push(chunk.slice(at + 3, end));
    pos = end + 6;
  }
  return bodies;
}

function isPdfObjectKeyword(text: string, at: number): boolean {
  if (text.slice(at, at + 3) !== 'obj') return false;
  const before = at > 0 ? text.charCodeAt(at - 1) : 0x20;
  const after = at + 3 < text.length ? text.charCodeAt(at + 3) : 0x20;
  if (!isPdfSpace(before) || isPdfWord(after)) return false;
  let i = at;
  while (i > 0 && isPdfSpace(text.charCodeAt(i - 1))) i--;
  if (i === at) return false;
  let digitsEnd = i;
  while (i > 0 && isPdfDigit(text.charCodeAt(i - 1))) i--;
  if (i === digitsEnd) return false;
  const spacesAfterSecond = i;
  while (i > 0 && isPdfSpace(text.charCodeAt(i - 1))) i--;
  if (i === spacesAfterSecond) return false;
  digitsEnd = i;
  while (i > 0 && isPdfDigit(text.charCodeAt(i - 1))) i--;
  return i !== digitsEnd;
}

const PDF_SCRIPT_OR_LAUNCH = ['JavaScript', 'JS', 'Launch', 'RichMedia'];

function skipPdfSpaceAndComments(text: string, i: number, end: number): number {
  while (i < end) {
    const code = text.charCodeAt(i);
    if (isPdfSpace(code)) { i++; continue; }
    if (code === 0x25) {
      while (i < end && text.charCodeAt(i) !== 0x0a && text.charCodeAt(i) !== 0x0d) i++;
      continue;
    }
    break;
  }
  return i;
}

function skipPdfLiteralString(text: string, i: number, end: number): number {
  let depth = 0;
  while (i < end) {
    const code = text.charCodeAt(i);
    if (code === 0x5c) { i += 2; continue; }
    if (code === 0x28) depth++;
    else if (code === 0x29) {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return end;
}

function skipPdfHexString(text: string, i: number, end: number): number {
  let pos = i + 1;
  while (pos < end && text.charCodeAt(pos) !== 0x3e) pos++;
  return Math.min(end, pos + 1);
}

interface PdfStreamInfo {
  appliesFilters: boolean;
  filters: string[];
  filterUnsupported: boolean;
  objStm: boolean;
  embeddedFile: boolean;
  subtypes: string[];
  predictors: number[];
  predictorUnsupported: boolean;
  encryptKey: boolean;
  xref: boolean;
}

function emptyPdfStreamInfo(): PdfStreamInfo {
  return {
    appliesFilters: false, filters: [], filterUnsupported: false,
    objStm: false, embeddedFile: false, subtypes: [], predictors: [], predictorUnsupported: false,
    encryptKey: false, xref: false,
  };
}

function parsePdfArrayNames(
  text: string, start: number, end: number, info: PdfStreamInfo,
): { next: number; names: string[]; unsupported: boolean } {
  let i = start + 1;
  const names: string[] = [];
  let unsupported = false;
  while (i < end) {
    i = skipPdfSpaceAndComments(text, i, end);
    if (i >= end) return { next: end, names, unsupported: true };
    const code = text.charCodeAt(i);
    if (code === 0x5d) return { next: i + 1, names, unsupported };
    const read = readPdfNameAt(text, i, end);
    if (read) { names.push(read.name); i = read.next; continue; }
    if (code === 0x3c && text.charCodeAt(i + 1) === 0x3c) {
      i = parsePdfDictionary(text, i, end, info, 1);
      unsupported = true;
      continue;
    }
    if (code === 0x28) { i = skipPdfLiteralString(text, i, end); unsupported = true; continue; }
    if (code === 0x3c) { i = skipPdfHexString(text, i, end); unsupported = true; continue; }
    const before = i;
    while (i < end) {
      const c = text.charCodeAt(i);
      if (isPdfSpace(c) || isPdfNameDelimiter(c)) break;
      i++;
    }
    if (i === before) i++;
    unsupported = true;
  }
  return { next: end, names, unsupported: true };
}

/** Marks filter/predictor values whose shape cannot be read safely. */
function markUnsupportedStreamValue(info: PdfStreamInfo, keyName: string): void {
  if (keyName === 'Filter') { info.appliesFilters = true; info.filterUnsupported = true; }
  if (keyName === 'Predictor') info.predictorUnsupported = true;
}

function setPdfFilterNames(info: PdfStreamInfo, names: string[]): void {
  info.appliesFilters = true;
  info.filters.push(...names);
}

function markPdfTypeInfo(info: PdfStreamInfo, name: string, xrefAtTop: boolean): void {
  if (name === 'ObjStm') info.objStm = true;
  if (name === 'EmbeddedFile') info.embeddedFile = true;
  if (xrefAtTop && name === 'XRef') info.xref = true;
}

function readPdfTokenAt(text: string, start: number, end: number): { next: number; token: string } {
  let i = start;
  while (i < end) {
    const c = text.charCodeAt(i);
    if (isPdfSpace(c) || isPdfNameDelimiter(c)) break;
    i++;
  }
  return { next: i, token: text.slice(start, i) };
}

function applyPdfPredictorToken(info: PdfStreamInfo, token: string): void {
  const n = /^\d+$/.test(token) ? Number(token) : Number.NaN;
  if (Number.isSafeInteger(n)) info.predictors.push(n);
  else info.predictorUnsupported = true;
}

/** Reads keys and values of one PDF dictionary (and nested dictionaries) with decoded names. */
function parsePdfDictionary(text: string, start: number, end: number, info: PdfStreamInfo, depth = 0): number {
  let i = start;
  if (text.charCodeAt(i) !== 0x3c || text.charCodeAt(i + 1) !== 0x3c) return i;
  i += 2;
  while (i < end) {
    i = skipPdfSpaceAndComments(text, i, end);
    if (i >= end) break;
    if (text.charCodeAt(i) === 0x3e && text.charCodeAt(i + 1) === 0x3e) return i + 2;
    const key = readPdfNameAt(text, i, end);
    if (!key) { i++; continue; }
    i = skipPdfSpaceAndComments(text, key.next, end);
    const keyName = key.name;
    if (keyName === 'Encrypt' && depth === 0) info.encryptKey = true;
    const code = i < end ? text.charCodeAt(i) : -1;
    if (code === 0x3c && text.charCodeAt(i + 1) === 0x3c) {
      markUnsupportedStreamValue(info, keyName);
      i = parsePdfDictionary(text, i, end, info, depth + 1);
    } else if (code === 0x5b) {
      const arr = parsePdfArrayNames(text, i, end, info);
      i = arr.next;
      if (keyName === 'Filter') {
        setPdfFilterNames(info, arr.names);
        if (arr.unsupported || arr.names.length === 0) info.filterUnsupported = true;
      } else if (keyName === 'Predictor') info.predictorUnsupported = true;
    } else if (code === 0x2f) {
      const value = readPdfNameAt(text, i, end);
      if (!value) {
        markUnsupportedStreamValue(info, keyName);
        i++;
        continue;
      }
      i = value.next;
      if (keyName === 'Type') markPdfTypeInfo(info, value.name, depth === 0);
      else if (keyName === 'Subtype') info.subtypes.push(value.name);
      else if (keyName === 'Filter') setPdfFilterNames(info, [value.name]);
      else if (keyName === 'Predictor') info.predictorUnsupported = true;
    } else if (code === 0x28) {
      i = skipPdfLiteralString(text, i, end);
      markUnsupportedStreamValue(info, keyName);
    } else if (code === 0x3c) {
      i = skipPdfHexString(text, i, end);
      markUnsupportedStreamValue(info, keyName);
    } else {
      const read = readPdfTokenAt(text, i, end);
      if (read.next === i) {
        i++;
        markUnsupportedStreamValue(info, keyName);
        continue;
      }
      i = read.next;
      if (keyName === 'Predictor') applyPdfPredictorToken(info, read.token);
      else if (keyName === 'Filter') markUnsupportedStreamValue(info, keyName);
    }
  }
  return i;
}

/** Fallback for malformed objects whose keys are not inside `<< >>`: still read keys with readPdfNameAt. */
function parseBarePdfKeys(text: string, start: number, end: number, info: PdfStreamInfo): void {
  let i = start;
  while (i < end) {
    const slash = text.indexOf('/', i);
    if (slash < 0 || slash >= end) return;
    const key = readPdfNameAt(text, slash, end);
    if (!key) { i = slash + 1; continue; }
    i = key.next;
    if (!['Type', 'Subtype', 'Filter', 'Predictor', 'Encrypt'].includes(key.name)) continue;
    if (key.name === 'Encrypt') { info.encryptKey = true; continue; }
    const at = skipPdfSpaceAndComments(text, i, end);
    const value = readPdfNameAt(text, at, end);
    if (value) {
      i = value.next;
      if (key.name === 'Type') markPdfTypeInfo(info, value.name, false);
      else if (key.name === 'Subtype') info.subtypes.push(value.name);
      else if (key.name === 'Filter') setPdfFilterNames(info, [value.name]);
      else if (key.name === 'Predictor') info.predictorUnsupported = true;
    } else if (key.name === 'Filter') {
      markUnsupportedStreamValue(info, key.name);
    } else if (key.name === 'Predictor') {
      const read = readPdfTokenAt(text, at, end);
      applyPdfPredictorToken(info, read.token);
      i = Math.max(read.next, at + 1);
    }
  }
}

function scanPdfSubtypeNames(text: string, start: number, end: number, info: PdfStreamInfo): void {
  let i = start;
  while (i < end) {
    const slash = text.indexOf('/', i);
    if (slash < 0 || slash >= end) return;
    const key = readPdfNameAt(text, slash, end);
    if (!key) { i = slash + 1; continue; }
    i = key.next;
    if (key.name !== 'Subtype') continue;
    const at = skipPdfSpaceAndComments(text, i, end);
    const value = readPdfNameAt(text, at, end);
    if (value) { info.subtypes.push(value.name); i = value.next; }
  }
}

/** True only for `/Encrypt` as a key of a trailer dictionary, never a comment or a string. */
function pdfTrailerIsEncrypted(chunk: string): boolean {
  let i = 0;
  while (i < chunk.length) {
    const code = chunk.charCodeAt(i);
    if (isPdfSpace(code)) { i++; continue; }
    if (code === 0x25) {
      while (i < chunk.length && chunk.charCodeAt(i) !== 0x0a && chunk.charCodeAt(i) !== 0x0d) i++;
      continue;
    }
    if (code === 0x28) { i = skipPdfLiteralString(chunk, i, chunk.length); continue; }
    if (code === 0x3c) {
      if (chunk.charCodeAt(i + 1) === 0x3c) {
        i = parsePdfDictionary(chunk, i, chunk.length, emptyPdfStreamInfo(), 1);
        continue;
      }
      i = skipPdfHexString(chunk, i, chunk.length);
      continue;
    }
    if (code === 0x2f) {
      const name = readPdfNameAt(chunk, i, chunk.length);
      i = name ? name.next : i + 1;
      continue;
    }
    const start = i;
    while (i < chunk.length) {
      const c = chunk.charCodeAt(i);
      if (isPdfSpace(c) || isPdfNameDelimiter(c)) break;
      i++;
    }
    if (i === start) { i++; continue; }
    if (chunk.slice(start, i) !== 'trailer') continue;
    const at = skipPdfSpaceAndComments(chunk, i, chunk.length);
    if (chunk.charCodeAt(at) !== 0x3c || chunk.charCodeAt(at + 1) !== 0x3c) continue;
    const info = emptyPdfStreamInfo();
    parsePdfDictionary(chunk, at, chunk.length, info, 0);
    if (info.encryptKey) return true;
  }
  return false;
}

/** Finds `n n obj <<` hidden in bytes a stream skipped; picture bytes do not spell that by chance. */
function hiddenPdfObjectStart(text: string, start: number, end: number): number {
  const raw = text.slice(start, end);
  let pos = 0;
  while (pos < raw.length) {
    const at = raw.indexOf('obj', pos);
    if (at < 0) return -1;
    if (isPdfObjectKeyword(raw, at)) {
      let i = at + 3;
      while (i < raw.length && isPdfSpace(raw.charCodeAt(i))) i++;
      if (raw.charCodeAt(i) === 0x3c && raw.charCodeAt(i + 1) === 0x3c) return start + at;
    }
    pos = at + 3;
  }
  return -1;
}

function readPdfObjectInfo(text: string, objAt: number, end: number): PdfStreamInfo {
  const info = emptyPdfStreamInfo();
  const open = text.indexOf('<<', objAt);
  if (open >= 0 && open < end) parsePdfDictionary(text, open, end, info);
  else parseBarePdfKeys(text, objAt, end, info);
  if (info.subtypes.length === 0) scanPdfSubtypeNames(text, objAt, end, info);
  return info;
}

function asciiHexDecode(data: Buffer): Buffer | null {
  const out = Buffer.allocUnsafe(Math.floor((data.length + 1) / 2));
  let o = 0;
  let hi = -1;
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (c === 0x3e) break;
    if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00) continue;
    const nib = pdfHexNibble(c);
    if (nib < 0) return null;
    if (hi < 0) hi = nib; else { out[o++] = (hi << 4) | nib; hi = -1; }
  }
  if (hi >= 0) out[o++] = hi << 4;
  return out.subarray(0, o);
}

type PdfDecode = { ok: true; data: Buffer } | { ok: false; reason: 'limit' | 'failed' };

function decodePdfStream(raw: Buffer, filters: string[], budget: { left: number }): PdfDecode {
  let data = raw;
  for (const filter of filters) {
    if (filter === 'ASCIIHexDecode' || filter === 'AHx') {
      const decoded = asciiHexDecode(data);
      if (!decoded) return { ok: false, reason: 'failed' };
      if (decoded.length > budget.left) return { ok: false, reason: 'limit' };
      budget.left -= decoded.length;
      data = decoded;
    } else if (filter === 'FlateDecode' || filter === 'Fl') {
      if (budget.left <= 0) return { ok: false, reason: 'limit' };
      try {
        data = zlib.inflateSync(data, { maxOutputLength: budget.left });
      } catch (err) {
        if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') return { ok: false, reason: 'limit' };
        return { ok: false, reason: 'failed' };
      }
      budget.left -= data.length;
    } else {
      return { ok: false, reason: 'failed' };
    }
  }
  return { ok: true, data };
}

function isXmlSubtype(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === 'text/xml' || lower === 'application/xml';
}

function pdfEmbeddedBodyIsXml(body: string, budget: { left: number }): boolean {
  const streamAt = body.indexOf('stream');
  const dictEnd = streamAt >= 0 ? streamAt : body.length;
  const info = readPdfObjectInfo(body, 0, dictEnd);
  if (info.filterUnsupported || info.predictorUnsupported || info.predictors.some(p => p !== 1)) return false;
  if (info.subtypes.length === 0 || !info.subtypes.every(isXmlSubtype)) return false;
  if (streamAt < 0) return true;
  let start = streamAt + 6;
  if (body[start] === '\r' && body[start + 1] === '\n') start += 2;
  else if (body[start] === '\n' || body[start] === '\r') start += 1;
  const end = body.indexOf('endstream', start);
  if (end < 0) return true;
  let bytes: Buffer = Buffer.from(body.slice(start, end), 'latin1');
  while (bytes.length && (bytes[bytes.length - 1] === 0x0a || bytes[bytes.length - 1] === 0x0d)) bytes = bytes.subarray(0, bytes.length - 1);
  if (info.filters.length > 0) {
    const decoded = decodePdfStream(bytes, info.filters, budget);
    if (!decoded.ok) return false;
    bytes = decoded.data;
  }
  const content = bytes.toString('latin1').replace(/^\uFEFF/, '').trimStart();
  return content.startsWith('<');
}

function isPdfStreamKeyword(text: string, at: number): boolean {
  if (text.slice(at, at + 6) !== 'stream') return false;
  const before = at > 0 ? text.charCodeAt(at - 1) : 0x20;
  const after = at + 6 < text.length ? text.charCodeAt(at + 6) : 0x20;
  return !isPdfWord(before) && !isPdfWord(after);
}

/** Finds where to start reading the names of the dictionary before a `stream` keyword. */
function pdfStreamChunkStart(text: string, at: number, close: number, windowStart: number): number {
  const before = text.slice(windowStart, at);
  let objPos = before.lastIndexOf('obj');
  while (objPos >= 0) {
    if (isPdfObjectKeyword(text, windowStart + objPos)) return windowStart + objPos;
    objPos = before.lastIndexOf('obj', objPos - 1);
  }
  let depth = 0;
  let i = close;
  while (i >= windowStart) {
    if (text.charCodeAt(i) === 0x3e && text.charCodeAt(i + 1) === 0x3e) {
      depth++;
      i--;
    } else if (text.charCodeAt(i) === 0x3c && text.charCodeAt(i + 1) === 0x3c) {
      depth--;
      if (depth === 0) {
        let start = i;
        while (start > windowStart && text.charCodeAt(start - 1) !== 0x0a && text.charCodeAt(start - 1) !== 0x0d) start--;
        return start;
      }
      i--;
    }
    i--;
  }
  return -1;
}

export function assertPdfSafe(b: Buffer): { pdfLocked: boolean } {
  const rawText = b.toString('latin1');
  const budget = { left: PDF_TOTAL_INFLATE_LIMIT };
  const checkedObjStm = new Set<number>();
  let hasEmbeddedName = false;
  let embedded = 0;
  let encrypted = false;
  let deferredLimit = false;
  let deferredObjStm = false;

  const inspectObjStm = (raw: Buffer, info: PdfStreamInfo): void => {
    if (deferredLimit || deferredObjStm) return;
    if (info.filterUnsupported || info.predictorUnsupported || info.predictors.some(p => p !== 1)) {
      deferredObjStm = true;
      return;
    }
    if (info.filters.length === 0) {
      if (raw.length > budget.left) { deferredLimit = true; return; }
      budget.left -= raw.length;
      checkChunk(raw.toString('latin1'));
      return;
    }
    const decoded = decodePdfStream(raw, info.filters, budget);
    if (!decoded.ok) {
      if (decoded.reason === 'limit') deferredLimit = true;
      else deferredObjStm = true;
      return;
    }
    checkChunk(decoded.data.toString('latin1'));
  };

  const checkEmbeddedStream = (raw: Buffer, info: PdfStreamInfo): void => {
    if (info.subtypes.length === 0 || !info.subtypes.every(isXmlSubtype)
      || info.filterUnsupported || info.predictorUnsupported || info.predictors.some(p => p !== 1)) {
      throw new StoredFileRefused(PDF_ATTACHED_MESSAGE);
    }
    let bytes = raw;
    if (info.filters.length > 0) {
      const decoded = decodePdfStream(bytes, info.filters, budget);
      if (!decoded.ok) {
        if (decoded.reason === 'limit') deferredLimit = true;
        else throw new StoredFileRefused(PDF_ATTACHED_MESSAGE);
        return;
      }
      bytes = decoded.data;
    }
    const content = bytes.toString('latin1').replace(/^\uFEFF/, '').trimStart();
    if (!content.startsWith('<')) throw new StoredFileRefused(PDF_ATTACHED_MESSAGE);
    embedded++;
  };

  const checkChunk = (chunk: string): void => {
    for (const token of PDF_SCRIPT_OR_LAUNCH) {
      if (pdfHasName(chunk, token)) throw new StoredFileRefused(PDF_SCRIPT_MESSAGE);
    }
    if (!pdfHasName(chunk, 'EmbeddedFile')) return;
    hasEmbeddedName = true;
    for (const body of pdfObjectBodies(chunk)) {
      if (!pdfHasName(body, 'EmbeddedFile')) continue;
      embedded++;
      if (!pdfEmbeddedBodyIsXml(body, budget)) throw new StoredFileRefused(PDF_ATTACHED_MESSAGE);
    }
  };

  /** Finds object streams by their bytes and names, without trusting the main scan's place. */
  const sweepHiddenObjStm = (): void => {
    if (rawText.indexOf('endstream') < 0) return;
    let pos = 0;
    let nextEnd = rawText.indexOf('endstream', 0);
    let closePos = rawText.indexOf('>>', 0);
    let lastClose = -1;
    while (pos < rawText.length) {
      const at = rawText.indexOf('stream', pos);
      if (at < 0) break;
      pos = at + 6;
      while (closePos >= 0 && closePos < at) {
        lastClose = closePos;
        closePos = rawText.indexOf('>>', closePos + 2);
      }
      if (!isPdfStreamKeyword(rawText, at) || checkedObjStm.has(at)) continue;
      const windowStart = Math.max(0, at - 4096);
      if (lastClose < windowStart) continue;
      const start = pdfStreamChunkStart(rawText, at, lastClose, windowStart);
      if (start < 0) continue;
      const chunk = rawText.slice(start, at);
      if (!pdfHasName(chunk, 'ObjStm') && !(pdfHasName(chunk, 'N') && pdfHasName(chunk, 'First'))) continue;
      let contentStart = at + 6;
      if (rawText.charCodeAt(contentStart) === 0x0d && rawText.charCodeAt(contentStart + 1) === 0x0a) contentStart += 2;
      else if (rawText.charCodeAt(contentStart) === 0x0a || rawText.charCodeAt(contentStart) === 0x0d) contentStart += 1;
      else continue;
      while (nextEnd >= 0 && nextEnd < contentStart) nextEnd = rawText.indexOf('endstream', contentStart);
      if (nextEnd < 0) break;
      let raw = b.subarray(contentStart, nextEnd);
      while (raw.length && (raw[raw.length - 1] === 0x0a || raw[raw.length - 1] === 0x0d)) raw = raw.subarray(0, raw.length - 1);
      const info = readPdfObjectInfo(rawText, start, at);
      inspectObjStm(raw, info);
    }
  };

  let lastObjAt = -1;
  let textPos = 0;
  let scanPos = 0;
  let dictDepth = 0;
  let inObject = false;
  let dictReady = false;
  const reportText = (from: number, to: number): void => {
    const segment = rawText.slice(from, to);
    checkChunk(segment);
    if (pdfTrailerIsEncrypted(segment)) encrypted = true;
  };
  while (scanPos < b.length) {
    const code = rawText.charCodeAt(scanPos);
    if (isPdfSpace(code)) { scanPos++; continue; }
    if (code === 0x25) {
      scanPos++;
      while (scanPos < b.length && rawText.charCodeAt(scanPos) !== 0x0a && rawText.charCodeAt(scanPos) !== 0x0d) scanPos++;
      continue;
    }
    if (code === 0x28) { scanPos = skipPdfLiteralString(rawText, scanPos, b.length); dictReady = false; continue; }
    if (code === 0x3c) {
      if (rawText.charCodeAt(scanPos + 1) === 0x3c) { dictDepth++; dictReady = false; scanPos += 2; continue; }
      scanPos = skipPdfHexString(rawText, scanPos, b.length);
      dictReady = false;
      continue;
    }
    if (code === 0x3e) {
      if (rawText.charCodeAt(scanPos + 1) === 0x3e) {
        if (dictDepth > 0) dictDepth--;
        if (dictDepth === 0 && inObject) dictReady = true;
        scanPos += 2;
        continue;
      }
      scanPos++;
      dictReady = false;
      continue;
    }
    if (code === 0x2f) {
      const name = readPdfNameAt(rawText, scanPos, b.length);
      scanPos = name ? name.next : scanPos + 1;
      dictReady = false;
      continue;
    }
    if (code === 0x5b || code === 0x5d || code === 0x7b || code === 0x7d || code === 0x29) {
      scanPos++;
      dictReady = false;
      continue;
    }
    const tokenStart = scanPos;
    while (scanPos < b.length && !isPdfNameDelimiter(rawText.charCodeAt(scanPos))) scanPos++;
    if (scanPos === tokenStart) { scanPos++; continue; }
    const token = rawText.slice(tokenStart, scanPos);
    if (token === 'obj' && isPdfObjectKeyword(rawText, tokenStart)) {
      inObject = true;
      dictDepth = 0;
      dictReady = false;
      lastObjAt = tokenStart;
      continue;
    }
    if (token === 'endobj') {
      inObject = false;
      dictDepth = 0;
      dictReady = false;
      lastObjAt = -1;
      continue;
    }
    if (token !== 'stream' || !inObject || !dictReady) {
      dictReady = false;
      continue;
    }
    let start = scanPos;
    if (rawText.charCodeAt(start) === 0x0d && rawText.charCodeAt(start + 1) === 0x0a) start += 2;
    else if (rawText.charCodeAt(start) === 0x0a || rawText.charCodeAt(start) === 0x0d) start += 1;
    else { dictReady = false; continue; }
    const at = tokenStart;
    const end = b.indexOf('endstream', start, 'latin1');
    if (end < 0) {
      reportText(textPos, b.length);
      textPos = b.length;
      break;
    }
    reportText(textPos, at);
    let raw = b.subarray(start, end);
    while (raw.length && (raw[raw.length - 1] === 0x0a || raw[raw.length - 1] === 0x0d)) raw = raw.subarray(0, raw.length - 1);
    const hiddenAt = hiddenPdfObjectStart(rawText, start, end);
    if (hiddenAt >= 0) checkChunk(rawText.slice(hiddenAt, end));
    const objAt = lastObjAt;
    if (objAt >= 0 && objAt < at) {
      const dictText = rawText.slice(objAt, at);
      const info = readPdfObjectInfo(rawText, objAt, at);
      if (info.xref && info.encryptKey) encrypted = true;
      const isEmbedded = info.embeddedFile || pdfHasName(dictText, 'EmbeddedFile');
      if (info.objStm) {
        checkedObjStm.add(at);
        inspectObjStm(raw, info);
      } else if (isEmbedded) checkEmbeddedStream(raw, info);
    }
    textPos = end + 9;
    scanPos = end + 9;
    dictDepth = 0;
    dictReady = false;
    inObject = false;
    lastObjAt = -1;
  }
  if (textPos < b.length) reportText(textPos, b.length);
  sweepHiddenObjStm();

  // A locked PDF cannot be unpacked without its key: keep it with the warning after all visible checks.
  if (encrypted) return { pdfLocked: true };
  if (deferredLimit) throw new StoredFileRefused(PDF_TOO_MUCH_UNPACKED_MESSAGE);
  if (deferredObjStm) throw new StoredFileRefused(PDF_OBJSTM_UNREADABLE_MESSAGE);
  if (hasEmbeddedName && embedded === 0) throw new StoredFileRefused(PDF_ATTACHED_MESSAGE);
  return { pdfLocked: false };
}
