/** PDF object headers, form `/Fields` references and file-entry `/EF` scans shared by the PDF check. */

import {
  isPdfNameDelimiter, isPdfSpace, readPdfNameAt, skipPdfHexString, skipPdfLiteralString,
} from './storedFilePdfText';

export function isPdfDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

export function isPdfWord(code: number): boolean {
  return isPdfDigit(code) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f;
}

export function isPdfObjectKeyword(text: string, at: number): boolean {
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

export function skipPdfSpaceAndComments(text: string, i: number, end: number): number {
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

export function readPdfTokenAt(text: string, start: number, end: number): { next: number; token: string } {
  let i = start;
  while (i < end) {
    const c = text.charCodeAt(i);
    if (isPdfSpace(c) || isPdfNameDelimiter(c)) break;
    i++;
  }
  return { next: i, token: text.slice(start, i) };
}

function skipPdfSpaceAndCommentsInChunk(text: string, i: number): number {
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (isPdfSpace(code)) { i++; continue; }
    if (code === 0x25) {
      while (i < text.length && text.charCodeAt(i) !== 0x0a && text.charCodeAt(i) !== 0x0d) i++;
      continue;
    }
    break;
  }
  return i;
}

function fieldsArrayHasValues(text: string, openBracket: number): boolean {
  const i = skipPdfSpaceAndCommentsInChunk(text, openBracket + 1);
  return i < text.length && text.charCodeAt(i) !== 0x5d;
}

/** The `num gen` of an `obj` keyword at `at`, or null when it is not a real object header. */
export function pdfObjectRefKeyAt(text: string, at: number): string | null {
  if (!isPdfObjectKeyword(text, at)) return null;
  let i = at - 1;
  while (i >= 0 && isPdfSpace(text.charCodeAt(i))) i--;
  const genEnd = i + 1;
  while (i >= 0 && isPdfDigit(text.charCodeAt(i))) i--;
  const genStart = i + 1;
  if (genStart === genEnd) return null;
  while (i >= 0 && isPdfSpace(text.charCodeAt(i))) i--;
  const numEnd = i + 1;
  while (i >= 0 && isPdfDigit(text.charCodeAt(i))) i--;
  const numStart = i + 1;
  if (numStart === numEnd) return null;
  return `${text.slice(numStart, numEnd)} ${text.slice(genStart, genEnd)}`;
}

/** Places right after every `n g obj` header, read once and looked up in constant time. */
export function indexPdfObjectDefinitions(text: string): Map<string, number> {
  const definitions = new Map<string, number>();
  let pos = 0;
  while (pos < text.length) {
    const at = text.indexOf('obj', pos);
    if (at < 0) break;
    pos = at + 3;
    const key = pdfObjectRefKeyAt(text, at);
    if (key && !definitions.has(key)) definitions.set(key, pos);
  }
  return definitions;
}

/** Reads whether `/Fields` is a non-empty array, directly or through a reference, to tell an ordinary form from XFA-only. */
export function pdfChunkHasNonEmptyFields(chunk: string, rawText: string, definitionAt: (num: string, gen: string) => number): boolean {
  const fieldKey = /\/Fields(?![^\s\0()<>\x5B\x5D{}/%])/g;
  for (let found = fieldKey.exec(chunk); found; found = fieldKey.exec(chunk)) {
    const i = skipPdfSpaceAndCommentsInChunk(chunk, found.index + found[0].length);
    if (chunk.charCodeAt(i) === 0x5b) {
      if (fieldsArrayHasValues(chunk, i)) return true;
      continue;
    }
    const ref = /^(\d+)[\s\0]+(\d+)[\s\0]+R(?![A-Za-z0-9])/.exec(chunk.slice(i, i + 48));
    if (!ref) continue;
    const at = definitionAt(ref[1], ref[2]);
    if (at < 0) continue;
    const after = skipPdfSpaceAndCommentsInChunk(rawText, at);
    if (rawText.charCodeAt(after) === 0x5b && fieldsArrayHasValues(rawText, after)) return true;
  }
  return false;
}

/** Too many nested PDF values to read safely. */
export class PdfDepthLimitError extends Error {
  constructor() {
    super('PDF value nesting is too deep');
    this.name = 'PdfDepthLimitError';
  }
}

const PDF_VALUE_DEPTH_LIMIT = 64;

/** Jumps over one PDF value in a dictionary; comments and strings are skipped, never read as keys. */
function skipPdfValueAt(text: string, start: number, end: number, checkTime?: () => void, depth = 0): number {
  if (depth > PDF_VALUE_DEPTH_LIMIT) throw new PdfDepthLimitError();
  let i = skipPdfSpaceAndComments(text, start, end);
  if (i >= end) return i;
  const code = text.charCodeAt(i);
  if (code === 0x28) return skipPdfLiteralString(text, i, end);
  if (code === 0x3c) {
    if (text.charCodeAt(i + 1) !== 0x3c) return skipPdfHexString(text, i, end);
    let depth = 1;
    i += 2;
    while (i < end && depth > 0) {
      if (checkTime && (i & 0x3fff) === 0) checkTime();
      const c = text.charCodeAt(i);
      if (c === 0x25) {
        i++;
        while (i < end && text.charCodeAt(i) !== 0x0a && text.charCodeAt(i) !== 0x0d) i++;
        continue;
      }
      if (c === 0x28) { i = skipPdfLiteralString(text, i, end); continue; }
      if (c === 0x3c) {
        if (text.charCodeAt(i + 1) === 0x3c) { depth++; i += 2; continue; }
        i = skipPdfHexString(text, i, end);
        continue;
      }
      if (c === 0x3e && text.charCodeAt(i + 1) === 0x3e) { depth--; i += 2; continue; }
      i++;
    }
    return i;
  }
  if (code === 0x5b) {
    i++;
    let items = 0;
    while (i < end) {
      if (checkTime && (++items & 0x3ff) === 0) checkTime();
      i = skipPdfSpaceAndComments(text, i, end);
      if (i >= end) break;
      if (text.charCodeAt(i) === 0x5d) { i++; break; }
      const next = skipPdfValueAt(text, i, end, checkTime, depth + 1);
      i = next > i ? next : i + 1;
    }
    return i;
  }
  if (code === 0x2f) {
    const name = readPdfNameAt(text, i, end);
    return name ? name.next : i + 1;
  }
  const read = readPdfTokenAt(text, i, end);
  if (read.next === i) return i + 1;
  if (/^\d+$/.test(read.token)) {
    let j = skipPdfSpaceAndComments(text, read.next, end);
    const second = readPdfTokenAt(text, j, end);
    if (second.next > j && /^\d+$/.test(second.token)) {
      j = skipPdfSpaceAndComments(text, second.next, end);
      const third = readPdfTokenAt(text, j, end);
      if (third.token === 'R' && third.next > j) return third.next;
    }
  }
  return read.next;
}

type PdfRawDictEntries = Map<string, { start: number; end: number }>;

export interface PdfEfObjectInfo {
  /** True only when the value surely leads to a font, a picture or another resource. */
  resource: boolean;
  refs: string[];
}

export interface PdfEfScanOptions {
  /** Shared for the whole search: each pointed-at object is read once and looked up by object number. */
  cache?: Map<string, PdfEfObjectInfo>;
  checkTime?: () => void;
}

/** Reads the top-level keys of one `<< ... >>` dictionary. */
function parsePdfRawDict(text: string, start: number, end: number, checkTime?: () => void): PdfRawDictEntries | null {
  let i = skipPdfSpaceAndComments(text, start, end);
  if (text.charCodeAt(i) !== 0x3c || text.charCodeAt(i + 1) !== 0x3c) return null;
  i += 2;
  const entries: PdfRawDictEntries = new Map();
  let count = 0;
  while (i < end) {
    if (checkTime && (++count & 0x3ff) === 0) checkTime();
    i = skipPdfSpaceAndComments(text, i, end);
    if (i >= end) return null;
    if (text.charCodeAt(i) === 0x3e && text.charCodeAt(i + 1) === 0x3e) return entries;
    if (text.charCodeAt(i) !== 0x2f) return null;
    const key = readPdfNameAt(text, i, end);
    if (!key) return null;
    i = skipPdfSpaceAndComments(text, key.next, end);
    const valueStart = i;
    const after = skipPdfValueAt(text, i, end, checkTime);
    if (after <= i) return null;
    entries.set(key.name, { start: valueStart, end: after });
    i = after;
  }
  return null;
}

function readPdfRawReference(text: string, start: number, end: number): string | null {
  let i = skipPdfSpaceAndComments(text, start, end);
  const first = readPdfTokenAt(text, i, end);
  if (first.next === i || !/^\d+$/.test(first.token)) return null;
  i = skipPdfSpaceAndComments(text, first.next, end);
  const second = readPdfTokenAt(text, i, end);
  if (second.next === i || !/^\d+$/.test(second.token)) return null;
  i = skipPdfSpaceAndComments(text, second.next, end);
  const third = readPdfTokenAt(text, i, end);
  if (third.token !== 'R' || third.next === i) return null;
  return `${first.token} ${second.token}`;
}

const PDF_RESOURCE_TYPES = new Set([
  'Font', 'FontDescriptor', 'XObject', 'ExtGState', 'ColorSpace', 'Pattern', 'Shading', 'Halftone', 'Encoding', 'CMap',
]);
const PDF_RESOURCE_SUBTYPES = new Set([
  'Image', 'Form', 'PS', 'Type1', 'MMType1', 'TrueType', 'Type3', 'Type0', 'CIDFontType0', 'CIDFontType2', 'OpenType',
]);

function pdfDictNameValue(text: string, entries: PdfRawDictEntries, key: string): string | null {
  const entry = entries.get(key);
  if (!entry) return null;
  const at = skipPdfSpaceAndComments(text, entry.start, entry.end);
  return readPdfNameAt(text, at, entry.end)?.name ?? null;
}

const PDF_FILE_ENTRY_KEYS = ['F', 'UF', 'DOS', 'Mac', 'Unix'] as const;

function pdfRawDictHasFileEntryKeys(entries: PdfRawDictEntries): boolean {
  return PDF_FILE_ENTRY_KEYS.some(key => entries.has(key));
}

/** A file entry has `/F`-family names or `/Type /Filespec`; it is never surely a resource. */
function pdfRawDictIsFileEntry(text: string, entries: PdfRawDictEntries): boolean {
  return pdfRawDictHasFileEntryKeys(entries) || pdfDictNameValue(text, entries, 'Type') === 'Filespec';
}

/** True only when the dictionary surely describes a font, a picture or another PDF resource. */
function pdfRawDictIsResource(text: string, entries: PdfRawDictEntries, besideFileEntry = false): boolean {
  if (besideFileEntry || pdfRawDictIsFileEntry(text, entries)) return false;
  const type = pdfDictNameValue(text, entries, 'Type');
  if (type && PDF_RESOURCE_TYPES.has(type)) return true;
  const subtype = pdfDictNameValue(text, entries, 'Subtype');
  if (subtype && PDF_RESOURCE_SUBTYPES.has(subtype)) return true;
  return false;
}

function collectPdfRefsInValue(
  text: string, start: number, end: number, refs: string[], checkTime?: () => void, depth = 0,
): void {
  if (depth > 32) return;
  let i = skipPdfSpaceAndComments(text, start, end);
  if (i >= end) return;
  const code = text.charCodeAt(i);
  if (code === 0x3c && text.charCodeAt(i + 1) === 0x3c) {
    const entries = parsePdfRawDict(text, i, end, checkTime);
    if (entries) {
      for (const entry of entries.values()) {
        collectPdfRefsInValue(text, entry.start, entry.end, refs, checkTime, depth + 1);
      }
    }
    return;
  }
  if (code === 0x5b) {
    i++;
    let items = 0;
    while (i < end) {
      if (checkTime && (++items & 0x3ff) === 0) checkTime();
      i = skipPdfSpaceAndComments(text, i, end);
      if (i >= end) break;
      if (text.charCodeAt(i) === 0x5d) break;
      const next = skipPdfValueAt(text, i, end, checkTime);
      collectPdfRefsInValue(text, i, next, refs, checkTime, depth + 1);
      i = next > i ? next : i + 1;
    }
    return;
  }
  if (code === 0x2f || code === 0x28 || code === 0x3c) return;
  const ref = readPdfRawReference(text, start, end);
  if (ref) refs.push(ref);
}

function classifyPdfEfReference(
  rawText: string, refKey: string, definitionAt: (num: string, gen: string) => number,
  cache: Map<string, PdfEfObjectInfo> | undefined, checkTime: () => void, besideFileEntry: boolean,
): PdfEfObjectInfo {
  const cached = cache?.get(refKey);
  if (cached && (!besideFileEntry || !cached.resource)) return cached;
  const info: PdfEfObjectInfo = { resource: false, refs: [refKey] };
  const [num, gen] = refKey.split(' ');
  const at = definitionAt(num, gen);
  if (at >= 0) {
    const entries = parsePdfRawDict(rawText, at, rawText.length, checkTime);
    if (entries) {
      if (pdfRawDictIsResource(rawText, entries, besideFileEntry)) {
        info.resource = true;
        info.refs = [];
      } else {
        for (const entry of entries.values()) {
          collectPdfRefsInValue(rawText, entry.start, entry.end, info.refs, checkTime);
        }
      }
    }
  }
  cache?.set(refKey, info);
  return info;
}

/** Takes every `/EF` at any depth (and in unpacked object streams); only a sure resource target is left out. */
function inspectPdfEfValue(
  text: string, start: number, end: number, rawText: string, definitionAt: (num: string, gen: string) => number,
  cache: Map<string, PdfEfObjectInfo> | undefined, checkTime: () => void, besideFileEntry: boolean,
  result: { found: boolean; refs: string[] },
): void {
  const i = skipPdfSpaceAndComments(text, start, end);
  if (i >= end) { result.found = true; return; }
  const code = text.charCodeAt(i);
  if (code === 0x3c && text.charCodeAt(i + 1) === 0x3c) {
    const entries = parsePdfRawDict(text, i, end, checkTime);
    if (entries && pdfRawDictIsResource(text, entries, besideFileEntry)) return;
    result.found = true;
    if (entries) {
      for (const entry of entries.values()) collectPdfRefsInValue(text, entry.start, entry.end, result.refs, checkTime);
    } else {
      const next = skipPdfValueAt(text, i, end, checkTime);
      collectPdfRefsInValue(text, i, next, result.refs, checkTime);
    }
    return;
  }
  const ref = readPdfRawReference(text, i, end);
  if (ref) {
    const info = classifyPdfEfReference(rawText, ref, definitionAt, cache, checkTime, besideFileEntry);
    if (info.resource) return;
    result.found = true;
    result.refs.push(...info.refs);
    return;
  }
  result.found = true;
  if (code === 0x5b) collectPdfRefsInValue(text, i, end, result.refs, checkTime);
}

export function pdfChunkFileEntryEfRefs(
  chunk: string, rawText: string, definitionAt: (num: string, gen: string) => number, options?: PdfEfScanOptions,
): { found: boolean; refs: string[] } {
  const result = { found: false, refs: [] as string[] };
  if (chunk.indexOf('EF') < 0 && chunk.indexOf('#') < 0) return result;
  const cache = options?.cache;
  const checkTime = options?.checkTime ?? (() => {});
  checkTime();
  const dictStack: number[] = [];
  const outerFileEntryCache = new Map<number, boolean>();
  const enclosingIsFileEntry = (dictStart: number): boolean => {
    const known = outerFileEntryCache.get(dictStart);
    if (known !== undefined) return known;
    const entries = parsePdfRawDict(chunk, dictStart, chunk.length, checkTime);
    let isFileEntry = false;
    if (entries) {
      if (pdfDictNameValue(chunk, entries, 'Type') === 'Filespec') isFileEntry = true;
      else {
        const fileEntries = PDF_FILE_ENTRY_KEYS
          .map(key => entries.get(key))
          .filter((entry): entry is { start: number; end: number } => entry !== undefined);
        const pointsToResource = (entry: { start: number; end: number }): boolean => {
          const start = skipPdfSpaceAndComments(chunk, entry.start, entry.end);
          const ref = readPdfRawReference(chunk, start, entry.end);
          if (ref) return classifyPdfEfReference(rawText, ref, definitionAt, cache, checkTime, false).resource;
          if (chunk.charCodeAt(start) === 0x3c && chunk.charCodeAt(start + 1) === 0x3c) {
            const nested = parsePdfRawDict(chunk, start, entry.end, checkTime);
            return Boolean(nested && pdfRawDictIsResource(chunk, nested, false));
          }
          return false;
        };
        if (fileEntries.length > 0) isFileEntry = !fileEntries.every(pointsToResource);
      }
    }
    outerFileEntryCache.set(dictStart, isFileEntry);
    return isFileEntry;
  };
  let i = 0;
  while (i < chunk.length) {
    if ((i & 0x3fff) === 0) checkTime();
    const c = chunk.charCodeAt(i);
    if (isPdfSpace(c)) { i++; continue; }
    if (c === 0x25) {
      i++;
      while (i < chunk.length && chunk.charCodeAt(i) !== 0x0a && chunk.charCodeAt(i) !== 0x0d) i++;
      continue;
    }
    if (c === 0x28) { i = skipPdfLiteralString(chunk, i, chunk.length); continue; }
    if (c === 0x3e) {
      if (chunk.charCodeAt(i + 1) === 0x3e) { dictStack.pop(); i += 2; continue; }
      i++;
      continue;
    }
    if (c === 0x3c) {
      if (chunk.charCodeAt(i + 1) === 0x3c) { dictStack.push(i); i += 2; continue; }
      i = skipPdfHexString(chunk, i, chunk.length);
      continue;
    }
    if (c === 0x2f) {
      const name = readPdfNameAt(chunk, i, chunk.length);
      if (!name) { i++; continue; }
      if (name.name === 'EF') {
        checkTime();
        const outerStart = dictStack.length > 0 ? dictStack[dictStack.length - 1] : -1;
        const besideFileEntry = outerStart >= 0 ? enclosingIsFileEntry(outerStart) : false;
        const valueEnd = skipPdfValueAt(chunk, name.next, chunk.length, checkTime);
        inspectPdfEfValue(chunk, name.next, valueEnd, rawText, definitionAt, cache, checkTime, besideFileEntry, result);
      }
      i = name.next;
      continue;
    }
    i++;
  }
  return result;
}
