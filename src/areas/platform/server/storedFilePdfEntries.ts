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

/** Jumps over one PDF value in a dictionary; comments and strings are skipped, never read as keys. */
function skipPdfValueAt(text: string, start: number, end: number): number {
  let i = skipPdfSpaceAndComments(text, start, end);
  if (i >= end) return i;
  const code = text.charCodeAt(i);
  if (code === 0x28) return skipPdfLiteralString(text, i, end);
  if (code === 0x3c) {
    if (text.charCodeAt(i + 1) !== 0x3c) return skipPdfHexString(text, i, end);
    let depth = 1;
    i += 2;
    while (i < end && depth > 0) {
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
    while (i < end) {
      i = skipPdfSpaceAndComments(text, i, end);
      if (i >= end) break;
      if (text.charCodeAt(i) === 0x5d) { i++; break; }
      const next = skipPdfValueAt(text, i, end);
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

/** Reads the top-level keys of one `<< ... >>` dictionary. */
function parsePdfRawDict(text: string, start: number, end: number): PdfRawDictEntries | null {
  let i = skipPdfSpaceAndComments(text, start, end);
  if (text.charCodeAt(i) !== 0x3c || text.charCodeAt(i + 1) !== 0x3c) return null;
  i += 2;
  const entries: PdfRawDictEntries = new Map();
  while (i < end) {
    i = skipPdfSpaceAndComments(text, i, end);
    if (i >= end) return null;
    if (text.charCodeAt(i) === 0x3e && text.charCodeAt(i + 1) === 0x3e) return entries;
    if (text.charCodeAt(i) !== 0x2f) return null;
    const key = readPdfNameAt(text, i, end);
    if (!key) return null;
    i = skipPdfSpaceAndComments(text, key.next, end);
    const valueStart = i;
    const after = skipPdfValueAt(text, i, end);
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

/** Refs inside an `/EF` dictionary, also when `/EF` itself is an indirect dictionary. */
function efRefsInValue(directText: string, start: number, end: number, rawText: string, definitionAt: (num: string, gen: string) => number): string[] {
  const refs: string[] = [];
  const entries = parsePdfRawDict(directText, start, end);
  if (entries) {
    for (const entry of entries.values()) {
      const ref = readPdfRawReference(directText, entry.start, entry.end);
      if (ref) refs.push(ref);
    }
    return refs;
  }
  const indirect = readPdfRawReference(directText, start, end);
  if (!indirect) return refs;
  const [num, gen] = indirect.split(' ');
  const at = definitionAt(num, gen);
  if (at < 0) return refs;
  const bodyEntries = parsePdfRawDict(rawText, at, rawText.length);
  if (!bodyEntries) return refs;
  for (const entry of bodyEntries.values()) {
    const ref = readPdfRawReference(rawText, entry.start, entry.end);
    if (ref) refs.push(ref);
  }
  return refs;
}

/** Looks only at file entries: `/Type /Filespec`, or an entry with `/F` or `/UF` beside `/EF`. */
export function pdfChunkFileEntryEfRefs(chunk: string, rawText: string, definitionAt: (num: string, gen: string) => number): { found: boolean; refs: string[] } {
  const result = { found: false, refs: [] as string[] };
  if (chunk.indexOf('EF') < 0 && chunk.indexOf('#') < 0) return result;
  let pos = 0;
  while (pos < chunk.length) {
    const at = chunk.indexOf('obj', pos);
    if (at < 0) break;
    pos = at + 3;
    if (!isPdfObjectKeyword(chunk, at)) continue;
    let end = chunk.indexOf('endobj', pos);
    if (end < 0) end = chunk.length;
    const dictStart = skipPdfSpaceAndComments(chunk, pos, end);
    const entries = parsePdfRawDict(chunk, dictStart, end);
    if (!entries) continue;
    const ef = entries.get('EF');
    if (!ef) continue;
    const type = entries.get('Type');
    const typeName = type ? readPdfNameAt(chunk, skipPdfSpaceAndComments(chunk, type.start, type.end), type.end)?.name : null;
    if (typeName !== 'Filespec' && !entries.has('F') && !entries.has('UF')) continue;
    result.found = true;
    result.refs.push(...efRefsInValue(chunk, ef.start, ef.end, rawText, definitionAt));
  }
  return result;
}
