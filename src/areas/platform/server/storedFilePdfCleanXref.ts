/**
 * SF-66: read the newest cross-reference section of a PDF while cleaning it.
 *
 * Only free entries are reported. The newest section wins: an object marked free by a later
 * incremental update stays free even when an older section listed it as in-use, and object 0 is
 * always free. Classic tables and cross-reference streams are read. A file with no readable
 * `startxref` (or an unsupported filter) yields no free entries, so the cleaner keeps its older
 * scanning path for simple test PDFs and unusual files.
 */
import zlib from 'node:zlib';

export class PdfXrefLimitError extends Error {}

type XValue =
  | { kind: 'number'; value: number }
  | { kind: 'name'; value: string }
  | { kind: 'dict'; value: Map<string, XValue> }
  | { kind: 'array'; value: XValue[] }
  | { kind: 'other' };

interface Cursor { bytes: Uint8Array; at: number; end: number; }

const PDF_MAX_OBJECT_NUMBER = 8_388_607;
const MAX_ENTRIES = 1_000_000;
const MAX_SECTIONS = 256;
const MAX_XREF_STREAM_BYTES = 16 * 1024 * 1024;

function isSpace(byte: number): boolean {
  return byte === 0 || byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32;
}

function isDelimiter(byte: number): boolean {
  return byte === 0x28 || byte === 0x29 || byte === 0x3c || byte === 0x3e || byte === 0x5b
    || byte === 0x5d || byte === 0x7b || byte === 0x7d || byte === 0x2f || byte === 0x25;
}

function startsWith(bytes: Uint8Array, at: number, text: string): boolean {
  if (at < 0 || at + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

function skipSpace(c: Cursor): void {
  while (c.at < c.end) {
    const byte = c.bytes[c.at];
    if (isSpace(byte)) { c.at++; continue; }
    if (byte === 0x25) {
      while (c.at < c.end && c.bytes[c.at] !== 0x0a && c.bytes[c.at] !== 0x0d) c.at++;
      continue;
    }
    break;
  }
}

function parseUInt(c: Cursor): number | null {
  skipSpace(c);
  const start = c.at;
  let value = 0;
  while (c.at < c.end && c.bytes[c.at] >= 0x30 && c.bytes[c.at] <= 0x39) {
    value = value * 10 + (c.bytes[c.at++] - 0x30);
    if (value > PDF_MAX_OBJECT_NUMBER) return null;
  }
  return c.at > start ? value : null;
}

function readToken(c: Cursor): string | null {
  const start = c.at;
  while (c.at < c.end) {
    const byte = c.bytes[c.at];
    if (isSpace(byte) || isDelimiter(byte)) break;
    c.at++;
  }
  return c.at > start ? Buffer.from(c.bytes.buffer, c.bytes.byteOffset + start, c.at - start).toString('latin1') : null;
}

function parseName(c: Cursor): string | null {
  if (c.bytes[c.at] !== 0x2f) return null;
  c.at++;
  let out = '';
  while (c.at < c.end) {
    const byte = c.bytes[c.at];
    if (isSpace(byte) || isDelimiter(byte)) break;
    if (byte === 0x23 && c.at + 2 < c.end) {
      const hex = String.fromCharCode(c.bytes[c.at + 1], c.bytes[c.at + 2]);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) { out += String.fromCharCode(Number.parseInt(hex, 16)); c.at += 3; continue; }
    }
    out += String.fromCharCode(byte);
    c.at++;
  }
  return out;
}

function skipLiteralString(c: Cursor): boolean {
  if (c.bytes[c.at] !== 0x28) return false;
  c.at++;
  let depth = 1;
  while (c.at < c.end) {
    const byte = c.bytes[c.at++];
    if (byte === 0x5c) { if (c.at < c.end) c.at++; continue; }
    if (byte === 0x28) depth++;
    else if (byte === 0x29 && --depth === 0) return true;
  }
  return false;
}

function skipHexString(c: Cursor): boolean {
  if (c.bytes[c.at] !== 0x3c) return false;
  c.at++;
  while (c.at < c.end) {
    if (c.bytes[c.at++] === 0x3e) return true;
  }
  return false;
}

function parseValue(c: Cursor, depth = 0): XValue | null {
  if (depth > 64) return null;
  skipSpace(c);
  if (c.at >= c.end) return null;
  if (startsWith(c.bytes, c.at, '<<')) {
    c.at += 2;
    const map = new Map<string, XValue>();
    while (true) {
      skipSpace(c);
      if (c.at >= c.end) return null;
      if (startsWith(c.bytes, c.at, '>>')) { c.at += 2; return { kind: 'dict', value: map }; }
      const key = parseName(c);
      if (key === null) return null;
      const value = parseValue(c, depth + 1);
      if (!value) return null;
      map.set(key, value);
    }
  }
  if (c.bytes[c.at] === 0x5b) {
    c.at++;
    const items: XValue[] = [];
    while (true) {
      skipSpace(c);
      if (c.at >= c.end) return null;
      if (c.bytes[c.at] === 0x5d) { c.at++; return { kind: 'array', value: items }; }
      const value = parseValue(c, depth + 1);
      if (!value) return null;
      items.push(value);
    }
  }
  if (c.bytes[c.at] === 0x2f) {
    const name = parseName(c);
    return name === null ? null : { kind: 'name', value: name };
  }
  if (c.bytes[c.at] === 0x28) return skipLiteralString(c) ? { kind: 'other' } : null;
  if (c.bytes[c.at] === 0x3c) return skipHexString(c) ? { kind: 'other' } : null;
  const token = readToken(c);
  if (token === null) return null;
  if (isPdfNumberToken(token)) {
    const number = Number(token);
    const after = c.at;
    skipSpace(c);
    const second = readToken(c);
    if (second !== null && /^\d+$/.test(second)) {
      skipSpace(c);
      if (readToken(c) === 'R') return { kind: 'other' };
    }
    c.at = after;
    return Number.isFinite(number) ? { kind: 'number', value: number } : null;
  }
  return { kind: 'other' };
}

/** True for a PDF number token: optional sign, digits with at most one dot, and at least one digit. */
function isPdfNumberToken(token: string): boolean {
  let at = 0;
  if (token[0] === '+' || token[0] === '-') at++;
  let digits = 0;
  let dot = false;
  for (; at < token.length; at++) {
    const code = token.charCodeAt(at);
    if (code >= 0x30 && code <= 0x39) { digits++; continue; }
    if (code === 0x2e && !dot) { dot = true; continue; }
    return false;
  }
  return digits > 0;
}

function numberOf(value: XValue | undefined): number | null {
  return value?.kind === 'number' && Number.isSafeInteger(value.value) && value.value >= 0 ? value.value : null;
}

function dictTrailer(dict: Map<string, XValue>): { prev: number | null; xrefStm: number | null } {
  return { prev: numberOf(dict.get('Prev')), xrefStm: numberOf(dict.get('XRefStm')) };
}

type XrefTrailer = { prev: number | null; xrefStm: number | null };

/** Applies the first decision for an object number: newer sections come first, so later ones do not change it. */
function recordXrefEntry(number: number, isFree: boolean, free: Set<number>, decided: Set<number>): void {
  if (decided.has(number)) return;
  decided.add(number);
  if (isFree) free.add(number);
}

/** Shared entry limit and deadline check for both classic tables and cross-reference streams. */
function xrefEntriesExhausted(seen: number, deadline: number): boolean {
  if (seen > MAX_ENTRIES) return true;
  if ((seen & 0x3ff) === 0 && Date.now() > deadline) throw new PdfXrefLimitError();
  return false;
}

function validXrefRange(start: number, count: number): boolean {
  return count <= MAX_ENTRIES && start + count <= PDF_MAX_OBJECT_NUMBER + 1;
}

/** Reads one xref section, choosing a classic table or a cross-reference stream from its first bytes. */
function parseSection(
  bytes: Uint8Array,
  offset: number,
  free: Set<number>,
  decided: Set<number>,
  deadline: number,
): XrefTrailer | null {
  const c: Cursor = { bytes, at: offset, end: bytes.length };
  skipSpace(c);
  if (startsWith(bytes, c.at, 'xref')) {
    c.at += 4;
    return parseClassicSection(c, bytes, free, decided, deadline);
  }
  return parseStreamSection(c, bytes, free, decided, deadline);
}

function parseClassicSection(
  c: Cursor,
  bytes: Uint8Array,
  free: Set<number>,
  decided: Set<number>,
  deadline: number,
): XrefTrailer | null {
  let seen = 0;
  while (true) {
    skipSpace(c);
    if (startsWith(bytes, c.at, 'trailer')) {
      c.at += 7;
      const value = parseValue(c);
      return value?.kind === 'dict' ? dictTrailer(value.value) : null;
    }
    const start = parseUInt(c);
    const count = parseUInt(c);
    if (start === null || count === null || !validXrefRange(start, count)) return null;
    if (count > bytes.length - c.at) return null;
    for (let i = 0; i < count; i++) {
      if (xrefEntriesExhausted(++seen, deadline)) return null;
      const entryOffset = parseUInt(c);
      const generation = parseUInt(c);
      skipSpace(c);
      const type = c.bytes[c.at++];
      if (entryOffset === null || generation === null || (type !== 0x66 && type !== 0x6e)) return null;
      recordXrefEntry(start + i, type === 0x66, free, decided);
    }
  }
}

function decodeStream(bytes: Uint8Array, start: number, end: number, dict: Map<string, XValue>): Uint8Array | null {
  const filter = dict.get('Filter');
  let filterName: string | null = null;
  if (filter?.kind === 'name') filterName = filter.value;
  else if (filter?.kind === 'array') {
    if (filter.value.length !== 1 || filter.value[0]?.kind !== 'name') return null;
    filterName = filter.value[0].value;
  } else if (filter) return null;
  if (dict.get('DecodeParms')) return null;
  const raw = bytes.subarray(start, end);
  if (!filterName) return raw;
  if (filterName !== 'FlateDecode') return null;
  try {
    return zlib.inflateSync(Buffer.from(raw), { maxOutputLength: MAX_XREF_STREAM_BYTES });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ERR_BUFFER_TOO_LARGE') throw new PdfXrefLimitError();
    return null;
  }
}

function parseStreamSection(
  c: Cursor,
  bytes: Uint8Array,
  free: Set<number>,
  decided: Set<number>,
  deadline: number,
): XrefTrailer | null {
  const objectNumber = parseUInt(c);
  const generation = parseUInt(c);
  if (objectNumber === null || generation === null) return null;
  skipSpace(c);
  if (readToken(c) !== 'obj') return null;
  const value = parseValue(c);
  if (value?.kind !== 'dict') return null;
  const dict = value.value;
  skipSpace(c);
  if (!startsWith(bytes, c.at, 'stream')) return null;
  c.at += 6;
  if (bytes[c.at] === 0x0d && bytes[c.at + 1] === 0x0a) c.at += 2;
  else if (bytes[c.at] === 0x0d || bytes[c.at] === 0x0a) c.at += 1;
  const length = numberOf(dict.get('Length'));
  if (length === null || c.at + length > bytes.length) return null;
  const decoded = decodeStream(bytes, c.at, c.at + length, dict);
  if (!decoded) return null;

  const wValue = dict.get('W');
  if (wValue?.kind !== 'array' || wValue.value.length !== 3) return null;
  const widths = wValue.value.map(numberOf);
  if (widths.some(width => width === null || width > 8)) return null;
  const [w0, w1, w2] = widths as [number, number, number];
  if (w1 === null || w2 === null || w0 === null || w0 + w1 + w2 < 1) return null;
  const entryWidth = w0 + w1 + w2;

  const indexValue = dict.get('Index');
  const size = numberOf(dict.get('Size'));
  const index: number[] = [];
  if (indexValue?.kind === 'array') {
    if (indexValue.value.length % 2 !== 0) return null;
    for (const item of indexValue.value) {
      const number = numberOf(item);
      if (number === null) return null;
      index.push(number);
    }
  } else if (size !== null) {
    index.push(0, size);
  } else return null;

  const readField = (at: number, width: number): number => {
    let number = 0;
    for (let i = 0; i < width; i++) number = number * 256 + decoded[at + i];
    return number;
  };
  let at = 0;
  let seen = 0;
  for (let pair = 0; pair < index.length; pair += 2) {
    const start = index[pair];
    const count = index[pair + 1];
    if (!validXrefRange(start, count)) return null;
    if (at + count * entryWidth > decoded.length) return null;
    for (let i = 0; i < count; i++) {
      if (xrefEntriesExhausted(++seen, deadline)) return null;
      const type = w0 === 0 ? 1 : readField(at, w0);
      recordXrefEntry(start + i, type === 0, free, decided);
      at += entryWidth;
    }
  }
  return dictTrailer(dict);
}

function newestStartXref(bytes: Uint8Array): number | null {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = buffer.lastIndexOf('startxref');
  if (at < 0) return null;
  let i = at + 9;
  while (i < buffer.length && (buffer[i] === 0x0a || buffer[i] === 0x0d || buffer[i] === 0x20 || buffer[i] === 0x09)) i++;
  let value = 0;
  let digits = 0;
  while (i < buffer.length && buffer[i] >= 0x30 && buffer[i] <= 0x39) {
    value = value * 10 + (buffer[i++] - 0x30);
    digits++;
    if (value > bytes.length) return null;
  }
  return digits > 0 ? value : null;
}

/** The object numbers the newest cross-reference says are free (empty). */
export function readXrefFreeObjects(bytes: Uint8Array, deadline = Infinity): Set<number> {
  const free = new Set<number>();
  const start = newestStartXref(bytes);
  if (start === null) return free;
  const decided = new Set<number>();
  const seenOffsets = new Set<number>();
  const pending = [start];
  let sections = 0;
  while (pending.length && sections < MAX_SECTIONS) {
    const offset = pending.shift()!;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= bytes.length || seenOffsets.has(offset)) continue;
    if (Date.now() > deadline) throw new PdfXrefLimitError();
    seenOffsets.add(offset);
    sections++;
    if (startsWith(bytes, offset, 'xref')) {
      const sectionFree = new Set<number>();
      const sectionDecided = new Set<number>();
      const next = parseSection(bytes, offset, sectionFree, sectionDecided, deadline);
      if (!next) continue;
      // In a hybrid file the stream supplements the classic table at the same revision. Its entries win over the
      // classic table (old readers may list compressed objects as free), so read it before applying the table.
      if (next.xrefStm !== null && !seenOffsets.has(next.xrefStm)) {
        seenOffsets.add(next.xrefStm);
        const supplement = parseStreamSection({ bytes, at: next.xrefStm, end: bytes.length }, bytes, free, decided, deadline);
        if (supplement?.xrefStm !== null && supplement?.xrefStm !== undefined) pending.unshift(supplement.xrefStm);
        if (supplement?.prev !== null && supplement?.prev !== undefined) pending.push(supplement.prev);
      }
      for (const number of sectionDecided) {
        if (decided.has(number)) continue;
        decided.add(number);
        if (sectionFree.has(number)) free.add(number);
      }
      if (next.prev !== null) pending.push(next.prev);
      continue;
    }
    const next = parseSection(bytes, offset, free, decided, deadline);
    if (!next) continue;
    if (next.xrefStm !== null) pending.unshift(next.xrefStm);
    if (next.prev !== null) pending.push(next.prev);
  }
  return free;
}
