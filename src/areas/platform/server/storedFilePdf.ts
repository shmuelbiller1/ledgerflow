/**
 * SEC-9(b) / SF-47: the PDF part of the stored-file check.
 *
 * PDFs are scanned one unpacked stream at a time inside one total limit (64 MB), so a small file
 * cannot hold many large unpacked parts in memory. Encoded names (`#xx`), filter chains and object
 * streams are decoded; an object stream that cannot be unpacked is refused, never skipped.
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
    const before = at > 0 ? chunk.charCodeAt(at - 1) : 0x20;
    const after = at + 3 < chunk.length ? chunk.charCodeAt(at + 3) : 0x20;
    if (!isPdfSpace(before) || isPdfWord(after)) { pos = at + 3; continue; }
    let i = at;
    while (i > 0 && isPdfSpace(chunk.charCodeAt(i - 1))) i--;
    if (i === at) { pos = at + 3; continue; }
    let digitsEnd = i;
    while (i > 0 && isPdfDigit(chunk.charCodeAt(i - 1))) i--;
    if (i === digitsEnd) { pos = at + 3; continue; }
    const spacesAfterSecond = i;
    while (i > 0 && isPdfSpace(chunk.charCodeAt(i - 1))) i--;
    if (i === spacesAfterSecond) { pos = at + 3; continue; }
    digitsEnd = i;
    while (i > 0 && isPdfDigit(chunk.charCodeAt(i - 1))) i--;
    if (i === digitsEnd) { pos = at + 3; continue; }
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

const PDF_SCRIPT_OR_LAUNCH = ['JavaScript', 'JS', 'Launch', 'RichMedia'];

function pdfObjectStart(text: string, streamAt: number): number {
  let from = streamAt;
  for (let tries = 0; tries < 1000; tries++) {
    const at = text.lastIndexOf('obj', from);
    if (at < 0) return -1;
    const before = at > 0 ? text.charCodeAt(at - 1) : 0x20;
    const after = at + 3 < text.length ? text.charCodeAt(at + 3) : 0x20;
    if (isPdfSpace(before) && (isPdfSpace(after) || isPdfNameDelimiter(after))) {
      let i = at - 1;
      while (i >= 0 && isPdfSpace(text.charCodeAt(i))) i--;
      const digitEnd1 = i;
      while (i >= 0 && isPdfDigit(text.charCodeAt(i))) i--;
      if (i !== digitEnd1) {
        while (i >= 0 && isPdfSpace(text.charCodeAt(i))) i--;
        const digitEnd2 = i;
        while (i >= 0 && isPdfDigit(text.charCodeAt(i))) i--;
        if (i !== digitEnd2) return at;
      }
    }
    from = at;
  }
  return -1;
}

function findPdfDictKey(text: string, key: string, start: number, end: number): number {
  const needle = `/${key}`;
  let pos = start;
  while (pos < end) {
    const at = text.indexOf(needle, pos);
    if (at < 0 || at >= end) return -1;
    const after = at + needle.length;
    if (after >= end || isPdfNameDelimiter(text.charCodeAt(after))) return at;
    pos = at + needle.length;
  }
  return -1;
}

function parsePdfFilters(text: string, at: number, end: number): string[] {
  let i = at + 7;
  const limit = Math.min(end, i + 1024);
  while (i < limit && isPdfSpace(text.charCodeAt(i))) i++;
  const filters: string[] = [];
  if (text[i] === '[') {
    i++;
    while (i < limit) {
      while (i < limit && isPdfSpace(text.charCodeAt(i))) i++;
      if (i >= limit || text[i] === ']') break;
      const read = readPdfNameAt(text, i, limit);
      if (!read) { i++; continue; }
      filters.push(read.name);
      i = read.next;
    }
  } else {
    const read = readPdfNameAt(text, i, limit);
    if (read) filters.push(read.name);
  }
  return filters;
}

interface PdfStreamMeta {
  filters: string[];
  objStm: boolean;
}

function pdfStreamMeta(text: string, streamAt: number): PdfStreamMeta {
  const objAt = pdfObjectStart(text, streamAt);
  if (objAt < 0) return { filters: [], objStm: false };
  const filterAt = findPdfDictKey(text, 'Filter', objAt, streamAt);
  const filters = filterAt >= 0 ? parsePdfFilters(text, filterAt, streamAt) : [];
  let objStm = false;
  const typeAt = findPdfDictKey(text, 'Type', objAt, streamAt);
  if (typeAt >= 0) {
    let i = typeAt + 5;
    while (i < streamAt && isPdfSpace(text.charCodeAt(i))) i++;
    const read = readPdfNameAt(text, i, streamAt);
    if (read && read.name === 'ObjStm') objStm = true;
  }
  return { filters, objStm };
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

function pdfSubtypeIsXml(body: string): boolean {
  let pos = 0;
  while (pos < body.length) {
    const at = body.indexOf('/Subtype', pos);
    if (at < 0) return false;
    const after = at + 8;
    if (after < body.length && isPdfNameDelimiter(body.charCodeAt(after))) {
      let i = after;
      while (i < body.length && isPdfSpace(body.charCodeAt(i))) i++;
      const read = readPdfNameAt(body, i, body.length);
      if (read) {
        const name = read.name.toLowerCase();
        return name === 'text/xml' || name === 'application/xml';
      }
    }
    pos = after;
  }
  return false;
}

function pdfEmbeddedIsXml(body: string, budget: { left: number }): boolean {
  if (!pdfSubtypeIsXml(body)) return false;
  const streamAt = body.indexOf('stream');
  if (streamAt < 0) return true;
  let start = streamAt + 6;
  if (body[start] === '\r' && body[start + 1] === '\n') start += 2;
  else if (body[start] === '\n') start += 1;
  const end = body.indexOf('endstream', start);
  if (end < 0) return true;
  let bytes: Buffer = Buffer.from(body.slice(start, end), 'latin1');
  while (bytes.length && (bytes[bytes.length - 1] === 0x0a || bytes[bytes.length - 1] === 0x0d)) bytes = bytes.subarray(0, bytes.length - 1);
  const filterAt = findPdfDictKey(body, 'Filter', 0, streamAt);
  const filters = filterAt >= 0 ? parsePdfFilters(body, filterAt, streamAt) : [];
  if (filters.length > 0) {
    const decoded = decodePdfStream(bytes, filters, budget);
    if (!decoded.ok) return false;
    bytes = decoded.data;
  }
  const content = bytes.toString('latin1').replace(/^\uFEFF/, '').trimStart();
  return content.startsWith('<');
}

function assertPdfStreamsSafe(b: Buffer, rawText: string, budget: { left: number }, onChunk: (chunk: string) => void): void {
  let pos = 0;
  while (pos < b.length) {
    const at = b.indexOf('stream', pos, 'latin1');
    if (at < 0) break;
    if (at >= 3 && b.subarray(at - 3, at).toString('latin1') === 'end') { pos = at + 6; continue; }
    let start = at + 6;
    if (b[start] === 0x0d && b[start + 1] === 0x0a) start += 2;
    else if (b[start] === 0x0a) start += 1;
    else { pos = at + 6; continue; }
    const end = b.indexOf('endstream', start, 'latin1');
    if (end < 0) break;
    let raw = b.subarray(start, end);
    while (raw.length && (raw[raw.length - 1] === 0x0a || raw[raw.length - 1] === 0x0d)) raw = raw.subarray(0, raw.length - 1);
    const meta = pdfStreamMeta(rawText, at);
    if (meta.filters.length > 0) {
      const decoded = decodePdfStream(raw, meta.filters, budget);
      if (!decoded.ok) {
        if (decoded.reason === 'limit') {
          throw new StoredFileRefused('This PDF holds too much unpacked data to check, so it was refused. Export it again as a plain PDF and re-attach it.');
        }
        if (meta.objStm) {
          throw new StoredFileRefused('This PDF has an object stream that cannot be unpacked, so it was refused. Export it again as a plain PDF and re-attach it.');
        }
      } else {
        onChunk(decoded.data.toString('latin1'));
      }
    }
    pos = end + 9;
  }
}

export function assertPdfSafe(b: Buffer): void {
  const rawText = b.toString('latin1');
  const budget = { left: PDF_TOTAL_INFLATE_LIMIT };
  let hasEmbeddedName = false;
  let embedded = 0;
  const attachedMessage = 'This PDF carries files inside it, so it was refused. A PDF from an e-invoice with only its XML inside is allowed; send other attachments as separate files.';
  const checkChunk = (chunk: string): void => {
    for (const token of PDF_SCRIPT_OR_LAUNCH) {
      if (pdfHasName(chunk, token)) {
        throw new StoredFileRefused('This PDF runs a script, starts a program or sends data, so it was refused. Save it as a plain exported PDF instead.');
      }
    }
    if (!pdfHasName(chunk, 'EmbeddedFile')) return;
    hasEmbeddedName = true;
    for (const body of pdfObjectBodies(chunk)) {
      if (!pdfHasName(body, 'EmbeddedFile')) continue;
      embedded++;
      if (!pdfEmbeddedIsXml(body, budget)) throw new StoredFileRefused(attachedMessage);
    }
  };
  checkChunk(rawText);
  assertPdfStreamsSafe(b, rawText, budget, checkChunk);
  if (hasEmbeddedName && embedded === 0) throw new StoredFileRefused(attachedMessage);
}
