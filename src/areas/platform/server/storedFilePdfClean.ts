/**
 * SF-49: make a safe copy of a PDF that runs something.
 *
 * The cleaner reads the PDF with our own small reader (`storedFilePdfObjects.ts`, no outside package),
 * without running a script, a form or a program. Page content streams, fonts and pictures are kept
 * byte for byte. Active entries are taken out of the object dictionaries, non-XML embedded files
 * are replaced by null, and the file is written again with a fresh cross-reference table.
 *
 * Limits: input size, object count and running time. A locked, damaged, XFA-only or over-limit
 * PDF is refused. The caller runs the one shared stored-file check again on the returned bytes.
 */

import {
  PDFArray, PDFContext, PDFDict, PDFName, PDFNullValue as PDFNull, PDFNumber, PDFObject, PDFObjectParser,
  PDFRawStream, PDFRef, PDFStream, decodePDFRawStream,
} from './storedFilePdfObjects';
import { pdfBodyIsPlainXml } from './storedFilePdfText';

export type PdfCleanedItem = 'script' | 'program-start' | 'form-send' | 'start-action' | 'hidden-file' | 'xfa-form';

export interface PdfCleanLimits {
  maxBytes: number;
  maxObjects: number;
  /** Names, numbers, texts, lists and dictionaries together, also the ones inside each other. */
  maxValues: number;
  maxStreamBytes: number;
  maxMs: number;
}

export const PDF_CLEAN_LIMITS: PdfCleanLimits = {
  maxBytes: 8 * 1024 * 1024,
  maxObjects: 100_000,
  maxValues: 500_000,
  maxStreamBytes: 16 * 1024 * 1024,
  maxMs: 5_000,
};

export type PdfCleanFailure = 'locked' | 'damaged' | 'form' | 'limit';

export class PdfCleanError extends Error {
  constructor(readonly reason: PdfCleanFailure) {
    super(reason);
    this.name = 'PdfCleanError';
  }
}

export interface PdfCleanResult {
  bytes: Buffer;
  items: PdfCleanedItem[];
  signed: boolean;
}

/** The small byte reader `PDFObjectParser` expects; the same shape as pdf-lib's ByteStream. */
/** Internal parser miss; not a message for a person. */
class PdfParseMiss extends Error {}

class SyncBytes {
  idx = 0;
  line = 0;
  column = 0;
  readonly length: number;
  constructor(readonly bytes: Uint8Array) {
    this.length = bytes.length;
  }
  moveTo(offset: number): void { this.idx = offset; }
  next(): number { return this.bytes[this.idx++]; }
  assertNext(expected: number): number {
    if (this.peek() !== expected) throw new PdfParseMiss();
    return this.next();
  }
  peek(): number { return this.bytes[this.idx]; }
  peekAhead(steps: number): number { return this.bytes[this.idx + steps]; }
  peekAt(offset: number): number { return this.bytes[offset]; }
  done(): boolean { return this.idx >= this.length; }
  offset(): number { return this.idx; }
  slice(start: number, end: number): Uint8Array { return this.bytes.slice(start, end); }
  position(): { line: number; column: number; offset: number } {
    return { line: 0, column: 0, offset: this.idx };
  }
}

class SyncParser extends PDFObjectParser {
  constructor(bytes: SyncBytes, context: PDFContext) {
    super(bytes as never, context, false);
  }
  skip(): void { super.skip(); }
}


/** Only a script, a program start or an action kind kept elsewhere is active. Harmless links and form buttons stay. */
const ACTIONS: Record<string, PdfCleanedItem> = {
  JavaScript: 'script', JS: 'script',
  Launch: 'program-start', RichMedia: 'program-start',
};

const KEYS: Record<string, PdfCleanedItem> = {
  JS: 'script', JavaScript: 'script',
  Launch: 'program-start', RichMedia: 'program-start',
};

const NAMES = new Map<string, PdfCleanedItem>([
  ['JavaScript', 'script'], ['JS', 'script'],
  ['Launch', 'program-start'], ['RichMedia', 'program-start'],
]);

function nameOf(dict: PDFDict, key: string): string | null {
  const value = dict.get(PDFName.of(key));
  return value instanceof PDFName ? value.decodeText() : null;
}

function isXmlSubtype(name: string | null): boolean {
  const lower = (name ?? '').toLowerCase();
  return lower === 'text/xml' || lower === 'application/xml';
}

const PDF_RESOURCE_TYPES = new Set([
  'Font', 'FontDescriptor', 'XObject', 'ExtGState', 'ColorSpace', 'Pattern', 'Shading', 'Halftone', 'Encoding', 'CMap',
]);
const PDF_RESOURCE_SUBTYPES = new Set([
  'Image', 'Form', 'PS', 'Type1', 'MMType1', 'TrueType', 'Type3', 'Type0', 'CIDFontType0', 'CIDFontType2', 'OpenType',
]);

/** True only when the dictionary surely describes a font, a picture or another PDF resource. */
function isPdfResource(context: PDFContext, value: PDFObject | undefined): boolean {
  const resolved = value instanceof PDFRef ? context.lookup(value) : value;
  if (!(resolved instanceof PDFDict)) return false;
  const type = nameOf(resolved, 'Type');
  if (type && PDF_RESOURCE_TYPES.has(type)) return true;
  const subtype = nameOf(resolved, 'Subtype');
  return Boolean(subtype && PDF_RESOURCE_SUBTYPES.has(subtype));
}

/** A file entry has `/F`-family names or `/Type /Filespec`; it owns embedded files. */
function isPdfFileEntry(dict: PDFDict, context: PDFContext): boolean {
  if (nameOf(dict, 'Type') === 'Filespec') return true;
  const values = ['F', 'UF', 'DOS', 'Mac', 'Unix']
    .map(key => dict.get(PDFName.of(key)))
    .filter((value): value is PDFObject => value !== undefined);
  if (values.length === 0) return false;
  // A font resource map can name fonts `/F` and `/EF`; those values point at resources, not file names.
  return !values.every(value => isPdfResource(context, value));
}

/** True only when an embedded stream holds real XML, not a program that only calls itself XML. */
function isPlainXmlStream(stream: PDFStream, limits: PdfCleanLimits): boolean {
  if (!(stream instanceof PDFRawStream)) return false;
  try {
    const decoded = decodePDFRawStream(stream, limits.maxStreamBytes).decode();
    return pdfBodyIsPlainXml(Buffer.from(decoded.buffer, decoded.byteOffset, decoded.byteLength));
  } catch {
    return false;
  }
}

/** True when a dictionary (an AcroForm) has at least one ordinary form field. */
function hasOrdinaryFields(dict: PDFDict, context: PDFContext): boolean {
  const fields = context.lookup(dict.get(PDFName.of('Fields')));
  return fields instanceof PDFArray && fields.size() > 0;
}

function isSpace(byte: number): boolean {
  return byte === 0 || byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32;
}

function isWord(byte: number): boolean {
  return (byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a) || byte === 0x5f;
}

function startsWith(bytes: Uint8Array, at: number, text: string): boolean {
  if (at < 0 || at + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

/** Finds the next `n n obj` header without a backtracking pattern. */
function nextObjectStart(bytes: Uint8Array, from: number): number {
  for (let at = Math.max(0, from) + 2; at + 3 <= bytes.length; at++) {
    if (bytes[at] !== 0x6f || bytes[at + 1] !== 0x62 || bytes[at + 2] !== 0x6a) continue;
    if (at + 3 < bytes.length && isWord(bytes[at + 3])) continue;
    let i = at - 1;
    while (i >= 0 && isSpace(bytes[i])) i--;
    const genEnd = i;
    while (i >= 0 && bytes[i] >= 0x30 && bytes[i] <= 0x39) i--;
    if (i === genEnd) continue;
    while (i >= 0 && isSpace(bytes[i])) i--;
    const numEnd = i;
    while (i >= 0 && bytes[i] >= 0x30 && bytes[i] <= 0x39) i--;
    if (i === numEnd) continue;
    if (i >= 0 && isWord(bytes[i])) continue;
    return i + 1;
  }
  return -1;
}

function nextObjectStartFromText(raw: Uint8Array, from: number): number {
  return nextObjectStart(raw, from);
}

function captureTrailer(context: PDFContext, dict: PDFDict): void {
  const root = dict.get(PDFName.of('Root'));
  if (root) context.trailerInfo.Root = root;
  const info = dict.get(PDFName.of('Info'));
  if (info) context.trailerInfo.Info = info;
  const id = dict.get(PDFName.of('ID'));
  if (id) context.trailerInfo.ID = id;
  const encrypt = dict.get(PDFName.of('Encrypt'));
  if (encrypt && encrypt !== PDFNull) context.trailerInfo.Encrypt = encrypt;
}

function parseObjStm(context: PDFContext, stream: PDFRawStream, limits: PdfCleanLimits, started: number): void {
  const first = stream.dict.get(PDFName.of('First'));
  const count = stream.dict.get(PDFName.of('N'));
  if (!(first instanceof PDFNumber) || !(count instanceof PDFNumber)) throw new PdfCleanError('damaged');
  const firstOffset = first.asNumber();
  const objectCount = count.asNumber();
  if (!Number.isSafeInteger(firstOffset) || !Number.isSafeInteger(objectCount) || objectCount < 0 || objectCount > limits.maxObjects) {
    throw new PdfCleanError('limit');
  }
  let decoded: Uint8Array;
  try {
    decoded = decodePDFRawStream(stream, limits.maxStreamBytes).decode();
  } catch {
    throw new PdfCleanError('damaged');
  }
  context.unpackedBytes += decoded.length;
  if (decoded.length > limits.maxStreamBytes || context.unpackedBytes > limits.maxStreamBytes * 2) throw new PdfCleanError('limit');
  if (Date.now() - started > limits.maxMs) throw new PdfCleanError('limit');
  const bytes = new SyncBytes(decoded);
  const headerParser = new SyncParser(bytes, context);
  const offsets: Array<{ objectNumber: number; offset: number }> = [];
  for (let i = 0; i < objectCount; i++) {
    headerParser.skip();
    const objectNumber = headerParser.int();
    headerParser.skip();
    const offset = headerParser.int();
    offsets.push({ objectNumber, offset });
  }
  const objectParser = new SyncParser(bytes, context);
  for (const item of offsets) {
    if (item.offset < 0 || firstOffset + item.offset >= decoded.length) throw new PdfCleanError('damaged');
    bytes.moveTo(firstOffset + item.offset);
    const object = objectParser.parseObject();
    context.assign(PDFRef.of(item.objectNumber, 0), object);
  }
}

/** The highest object number a PDF reader takes (PDF 1.7, Annex C). */
const PDF_MAX_OBJECT_NUMBER = 8_388_607;

/** Every `N G obj <number> endobj` of the file, read once: a stream may say its length in such an object, also a later one. */
function numberObjects(bytes: Uint8Array): Map<string, number> {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  const found = new Map<string, number>();
  for (const m of text.matchAll(/(?<!\d)(\d{1,10})\s{1,8}(\d{1,5})\s{1,8}obj\s{1,8}(\d{1,10})\s{1,8}endobj/g)) {
    found.set(`${Number(m[1])} ${Number(m[2])}`, Number(m[3]));
  }
  return found;
}

/** True when `endobj` follows the `endstream` at this place, so it really ends the object. */
function endsObject(bytes: Uint8Array, endstreamAt: number): boolean {
  let i = endstreamAt + 9;
  while (i < bytes.length && (bytes[i] === 0x0a || bytes[i] === 0x0d || bytes[i] === 0x20 || bytes[i] === 0x09)) i++;
  return startsWith(bytes, i, 'endobj');
}

function readPdfContext(bytes: Uint8Array, limits: PdfCleanLimits, started: number): PDFContext {
  const context = PDFContext.create();
  let values = 0;
  context.beforeValue = () => {
    if (++values > limits.maxValues) throw new PdfCleanError('limit');
    if ((values & 0xfff) === 0 && Date.now() - started > limits.maxMs) throw new PdfCleanError('limit');
  };
  const bs = new SyncBytes(bytes);
  const parser = new SyncParser(bs, context);
  let parsed = 0;
  let numbers: Map<string, number> | null = null;
  while (!bs.done()) {
    if (Date.now() - started > limits.maxMs) throw new PdfCleanError('limit');
    if (++parsed > limits.maxObjects * 20) throw new PdfCleanError('limit');
    parser.skip();
    if (bs.done()) break;
    const at = bs.offset();
    if (startsWith(bytes, at, 'trailer')) {
      bs.moveTo(at + 7);
      parser.skip();
      const dict = parser.parseObject();
      if (dict instanceof PDFDict) captureTrailer(context, dict);
      continue;
    }
    if (startsWith(bytes, at, 'xref')) {
      // A classic cross-reference table ends at its `trailer`; jump there so its /Encrypt and /Root are read.
      const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const trailerAt = raw.indexOf('trailer', at + 4);
      if (trailerAt < 0) break;
      bs.moveTo(trailerAt);
      continue;
    }
    if (startsWith(bytes, at, 'startxref')) {
      const next = nextObjectStartFromText(bytes, at + 1);
      if (next < 0) break;
      bs.moveTo(next);
      continue;
    }
    try {
      parser.skip();
      const objectNumber = parser.int();
      parser.skip();
      const generationNumber = parser.int();
      parser.skip();
      if (!parser.keyword('obj')) throw new PdfParseMiss();
      const ref = PDFRef.of(objectNumber, generationNumber);
      parser.skip();
      let object = parser.parseObject();
      parser.skip();
      if (object instanceof PDFDict) {
        const afterDict = bs.offset();
        if (parser.keyword('stream')) {
          let start = bs.offset();
          const rawBytes = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          if (bytes[start] === 0x0d && bytes[start + 1] === 0x0a) start += 2;
          else if (bytes[start] === 0x0d || bytes[start] === 0x0a) start += 1;
          let end = -1;
          let endstreamAt = -1;
          const length = object.get(PDFName.of('Length'));
          if (length instanceof PDFRef) numbers ??= numberObjects(bytes);
          const n = length instanceof PDFNumber ? length.asNumber()
            : length instanceof PDFRef ? numbers?.get(`${length.objectNumber} ${length.generationNumber}`) : undefined;
          if (n !== undefined) {
            if (Number.isSafeInteger(n) && n >= 0 && start + n <= bytes.length) {
              let atEnd = start + n;
              while (atEnd < bytes.length && (bytes[atEnd] === 0x0a || bytes[atEnd] === 0x0d || bytes[atEnd] === 0x20)) atEnd++;
              if (startsWith(bytes, atEnd, 'endstream')) { end = start + n; endstreamAt = atEnd; }
            }
          }
          if (endstreamAt < 0) {
            endstreamAt = rawBytes.indexOf('endstream', start);
            if (endstreamAt < 0) throw new PdfParseMiss();
            // The length is missing or wrong: the word can also stand inside the page's own text. Never keep a cut page.
            if (!endsObject(bytes, endstreamAt)) throw new PdfCleanError('damaged');
            end = endstreamAt;
            if (bytes[end - 1] === 0x0a) end -= 1;
            if (bytes[end - 1] === 0x0d) end -= 1;
          }
          object.set(PDFName.of('Length'), PDFNumber.of(end - start));
          object = new PDFRawStream(object, bytes.subarray(start, end));
          bs.moveTo(endstreamAt + 9);
          parser.skip();
          parser.keyword('endobj');
        } else {
          bs.moveTo(afterDict);
          parser.keyword('endobj');
        }
      } else {
        parser.keyword('endobj');
      }
      if (object instanceof PDFRawStream) {
        const type = nameOf(object.dict, 'Type');
        if (type === 'XRef') captureTrailer(context, object.dict);
        else if (type === 'ObjStm') {
          if (context.enumerateIndirectObjects().length + 1 > limits.maxObjects) throw new PdfCleanError('limit');
          parseObjStm(context, object, limits, started);
        } else context.assign(ref, object);
      } else {
        context.assign(ref, object);
      }
      if (bs.offset() <= at) throw new PdfParseMiss();
    } catch (err) {
      if (err instanceof PdfCleanError) throw err;
      const next = nextObjectStartFromText(bytes, Math.max(at + 4, bs.offset()));
      if (next < 0) break;
      bs.moveTo(next);
    }
  }
  if (context.enumerateIndirectObjects().length > limits.maxObjects) throw new PdfCleanError('limit');
  if (!context.trailerInfo.Root) {
    const catalog = context.enumerateIndirectObjects().find(([, object]) =>
      object instanceof PDFDict && nameOf(object, 'Type') === 'Catalog');
    if (catalog) context.trailerInfo.Root = catalog[0];
  }
  if (!context.trailerInfo.Root) throw new PdfCleanError('damaged');
  const root = context.lookup(context.trailerInfo.Root);
  const pages = root instanceof PDFDict ? context.lookup(root.get(PDFName.of('Pages'))) : undefined;
  if (!(root instanceof PDFDict) || nameOf(root, 'Type') !== 'Catalog'
    || !(pages instanceof PDFDict) || nameOf(pages, 'Type') !== 'Pages') {
    throw new PdfCleanError('damaged');
  }
  if (context.trailerInfo.Encrypt) throw new PdfCleanError('locked');
  return context;
}

/**
 * Every reference that can be reached from the catalog and the trailer. It walks with a list of its own and without a depth
 * limit: 300 bookmarks point at each other in one long chain, and none of them may be lost.
 */
function reachableRefs(context: PDFContext): Set<PDFRef> {
  const refs = new Set<PDFRef>();
  const seen = new WeakSet<object>();
  const todo: Array<PDFObject | undefined> = [context.trailerInfo.Root, context.trailerInfo.Info, context.trailerInfo.ID];
  while (todo.length) {
    const value = todo.pop();
    if (!value) continue;
    if (value instanceof PDFRef) {
      if (refs.has(value)) continue;
      refs.add(value);
      todo.push(context.lookup(value));
      continue;
    }
    if (seen.has(value)) continue;
    seen.add(value);
    if (value instanceof PDFStream) todo.push(value.dict);
    else if (value instanceof PDFArray) for (const item of value.items) todo.push(item);
    else if (value instanceof PDFDict) for (const item of value.values()) todo.push(item);
  }
  return refs;
}

/** Throws when a reachable reference has no readable object, so a missing page or action cannot pass silently. */
function assertReachableRefs(context: PDFContext): void {
  for (const ref of reachableRefs(context)) if (!context.lookup(ref)) throw new PdfCleanError('damaged');
}

/** Counts real page leaves by walking the page tree; a missing or broken page node refuses the file. */
function countPages(context: PDFContext): number {
  const seenRefs = new Set<PDFRef>();
  const walk = (value: PDFObject | undefined, depth: number): number => {
    if (!value || depth > 200) throw new PdfCleanError('damaged');
    if (value instanceof PDFRef) {
      if (seenRefs.has(value)) throw new PdfCleanError('damaged');
      seenRefs.add(value);
      const target = context.lookup(value);
      if (!target) throw new PdfCleanError('damaged');
      return walk(target, depth + 1);
    }
    if (!(value instanceof PDFDict)) throw new PdfCleanError('damaged');
    const type = nameOf(value, 'Type');
    if (type === 'Page') return 1;
    if (type !== 'Pages') throw new PdfCleanError('damaged');
    const kids = context.lookup(value.get(PDFName.of('Kids')));
    if (!(kids instanceof PDFArray)) throw new PdfCleanError('damaged');
    let total = 0;
    for (let i = 0; i < kids.size(); i++) total += walk(kids.get(i), depth + 1);
    if (total < 1) throw new PdfCleanError('damaged');
    return total;
  };
  const root = context.lookup(context.trailerInfo.Root);
  if (!(root instanceof PDFDict)) throw new PdfCleanError('damaged');
  return walk(root.get(PDFName.of('Pages')), 0);
}

/** Dictionaries whose keys are names the file chose: fonts, pictures, letters of a font, states of a button, targets of a link. */
const CHOSEN_NAME_PARTS = new Set([
  'Font', 'XObject', 'ExtGState', 'ColorSpace', 'Pattern', 'Shading', 'Properties', 'CharProcs', 'RoleMap', 'ClassMap', 'Dests',
]);
const BUTTON_STATES = ['N', 'R', 'D'];
/** The keys the cleaner takes out. */
const ACTIVE_KEYS = new Set([...Object.keys(KEYS), 'S', 'AA', 'OpenAction', 'XFA']);

function collectChosenNames(object: PDFObject, context: PDFContext, found: WeakSet<object>): void {
  const add = (value: PDFObject | undefined): void => {
    const dict = context.lookup(value);
    if (dict instanceof PDFDict) found.add(dict);
  };
  const todo: Array<PDFObject | undefined> = [object];
  while (todo.length) {
    const value = todo.pop();
    if (value instanceof PDFStream) todo.push(value.dict);
    else if (value instanceof PDFArray) for (const item of value.items) todo.push(item);
    else if (value instanceof PDFDict) {
      for (const [key, item] of value.entries()) {
        const name = key.decodeText();
        if (CHOSEN_NAME_PARTS.has(name)) add(item);
        if (name === 'AP') {
          const states = context.lookup(item);
          if (states instanceof PDFDict) for (const state of BUTTON_STATES) add(states.get(state));
        }
        todo.push(item);
      }
    }
  }
}

interface SanitizeState {
  items: Set<PdfCleanedItem>;
  signed: boolean;
  form: boolean;
}

function sanitizeContext(context: PDFContext, limits: PdfCleanLimits, started: number): SanitizeState {
  const state: SanitizeState = { items: new Set(), signed: false, form: false };
  const visited = new WeakSet<object>();
  const chosenNames = new WeakSet<object>();
  const entries = context.enumerateIndirectObjects();

  for (const [ref, object] of entries) {
    if (Date.now() - started > limits.maxMs) throw new PdfCleanError('limit');
    if (!(object instanceof PDFStream)) continue;
    if (nameOf(object.dict, 'Type') !== 'EmbeddedFile') continue;
    if (isXmlSubtype(nameOf(object.dict, 'Subtype'))) continue;
    state.items.add('hidden-file');
    context.assign(ref, PDFNull);
    visited.add(object);
  }

  const record = (item: PdfCleanedItem): void => { state.items.add(item); };

  /** Looks inside a value that will be removed and records every active thing it holds. */
  const inspectActiveAction = (value: PDFObject | undefined, depth: number, seen: WeakSet<object>): boolean => {
    if (!value || depth > 200) return false;
    if (value instanceof PDFRef) {
      const target = context.lookup(value);
      return target ? inspectActiveAction(target, depth + 1, seen) : false;
    }
    if (typeof value !== 'object' || seen.has(value)) return false;
    seen.add(value);
    if (value instanceof PDFStream) return inspectActiveAction(value.dict, depth + 1, seen);
    if (value instanceof PDFArray) {
      let active = false;
      for (let i = 0; i < value.size(); i++) {
        if (inspectActiveAction(value.get(i), depth + 1, seen)) active = true;
      }
      return active;
    }
    if (!(value instanceof PDFDict)) return false;
    let active = false;
    for (const [key, item] of value.entries()) {
      const keyName = key.decodeText();
      let resolved = item;
      if (resolved instanceof PDFRef) {
        const target = context.lookup(resolved);
        if (target) resolved = target;
      }
      if (keyName === 'S') {
        if (resolved instanceof PDFName) {
          const category = ACTIONS[resolved.decodeText()];
          if (category) { record(category); active = true; }
        } else if (resolved) {
          record('script');
          active = true;
        }
        continue;
      }
      const direct = KEYS[keyName];
      if (direct) { record(direct); active = true; continue; }
      if (inspectActiveAction(item, depth + 1, seen)) active = true;
    }
    return active;
  };

  const visit = (value: PDFObject | undefined, depth: number): void => {
    // every object of the file is visited by itself below, so a reference is not followed here
    if (!value || value instanceof PDFRef || visited.has(value)) return;
    if (depth > 200) throw new PdfCleanError('damaged');
    visited.add(value);
    if (value instanceof PDFStream) {
      visit(value.dict, depth + 1);
      return;
    }
    if (value instanceof PDFArray) {
      for (let i = value.size() - 1; i >= 0; i--) {
        const item = value.get(i);
        if (item instanceof PDFName) {
          // the place in a list has a meaning (a colour called /JS): never take one out, refuse the file
          if (NAMES.has(item.decodeText())) throw new PdfCleanError('damaged');
        }
        visit(item, depth + 1);
      }
      return;
    }
    if (!(value instanceof PDFDict)) return;
    for (const [key, oldValue] of value.entries()) {
      const keyName = key.decodeText();
      // here the file chose the names itself (a font called /JS): taking it out breaks the page, keeping it could hide a script
      if (chosenNames.has(value) && ACTIVE_KEYS.has(keyName)) throw new PdfCleanError('damaged');
      let resolved = oldValue;
      if (resolved instanceof PDFRef) {
        const target = context.lookup(resolved);
        if (target) resolved = target;
      }
      if (keyName === 'XFA') {
        if (hasOrdinaryFields(value, context)) { record('xfa-form'); value.delete(key); }
        else state.form = true;
        continue;
      }
      if (keyName === 'ByteRange') state.signed = true;
      if (keyName === 'Type' && resolved instanceof PDFName && resolved.decodeText() === 'Sig') state.signed = true;
      if (keyName === 'FT' && resolved instanceof PDFName && resolved.decodeText() === 'Sig') state.signed = true;
      if (keyName === 'OpenAction' || keyName === 'AA') {
        if (inspectActiveAction(oldValue, depth + 1, new WeakSet())) {
          record('start-action');
          value.delete(key);
        }
        continue;
      }
      if (keyName === 'S') {
        if (resolved instanceof PDFName) {
          const category = ACTIONS[resolved.decodeText()];
          if (category) { record(category); value.delete(key); }
        } else if (resolved) {
          // `/S 7 0 R`: the check treats an action kind kept elsewhere as a script.
          record('script');
          value.delete(key);
        }
        continue;
      }
      const keyCategory = KEYS[keyName];
      if (keyCategory) { record(keyCategory); value.delete(key); continue; }
      if (resolved instanceof PDFName) {
        const category = NAMES.get(resolved.decodeText());
        if (category) {
          // a font or a colour may have such a name; only as the kind of a thing does it start something
          if (keyName !== 'Type' && keyName !== 'Subtype') throw new PdfCleanError('damaged');
          record(category);
          value.delete(key);
          continue;
        }
      }
      if (keyName === 'EF' && (isPdfFileEntry(value, context) || (resolved instanceof PDFDict && isPdfFileEntry(resolved, context)))) {
        const ef = resolved instanceof PDFDict ? resolved : null;
        if (ef) {
          let keepsXml = false;
          for (const [entryKey, entryValue] of [...ef.entries()]) {
            const real = entryValue instanceof PDFRef ? context.lookup(entryValue) : entryValue;
            if (entryValue instanceof PDFRef && !real) throw new PdfCleanError('damaged');
            if (real instanceof PDFStream && isXmlSubtype(nameOf(real.dict, 'Subtype')) && isPlainXmlStream(real, limits)) {
              keepsXml = true;
              continue;
            }
            record('hidden-file');
            ef.delete(entryKey);
          }
          if (!keepsXml) value.delete(key);
          continue;
        }
      }
      visit(oldValue, depth + 1);
    }
  };

  for (const [, object] of entries) collectChosenNames(object, context, chosenNames);
  for (const [, object] of entries) visit(object, 0);
  if (state.form) throw new PdfCleanError('form');
  return state;
}


/** Drops objects no longer reachable from the catalog or trailer, so removed scripts and files leave no bytes. */
function pruneUnreachable(context: PDFContext): void {
  const keep = reachableRefs(context);
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!keep.has(ref)) context.delete(ref);
  }
}

function serializeContext(context: PDFContext): Buffer {
  const parts: Buffer[] = [];
  let offset = 0;
  const push = (part: Buffer): void => { parts.push(part); offset += part.length; };
  push(Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1'));
  const objects = context.enumerateIndirectObjects();
  const offsets = new Map<number, { offset: number; generation: number }>();
  let maxNumber = 0;
  for (const [ref, object] of objects) {
    offsets.set(ref.objectNumber, { offset, generation: ref.generationNumber });
    maxNumber = Math.max(maxNumber, ref.objectNumber);
    if (maxNumber > PDF_MAX_OBJECT_NUMBER) throw new PdfCleanError('limit');
    push(Buffer.from(`${ref.objectNumber} ${ref.generationNumber} obj\n`, 'latin1'));
    const size = object.sizeInBytes();
    const buffer = new Uint8Array(size);
    object.copyBytesInto(buffer, 0);
    push(Buffer.from(buffer));
    push(Buffer.from('\nendobj\n', 'latin1'));
  }
  const xrefAt = offset;
  // One part of the table for each run of numbers, so a file with one huge number does not get a line for each number below it.
  push(Buffer.from('xref\n0 1\n0000000000 65535 f \n', 'latin1'));
  const numbers = [...offsets.keys()].sort((a, b) => a - b);
  for (let from = 0; from < numbers.length;) {
    let to = from + 1;
    while (to < numbers.length && numbers[to] === numbers[to - 1] + 1) to++;
    const lines = numbers.slice(from, to).map(number => {
      const entry = offsets.get(number)!;
      return `${String(entry.offset).padStart(10, '0')} ${String(entry.generation).padStart(5, '0')} n \n`;
    });
    push(Buffer.from(`${numbers[from]} ${to - from}\n${lines.join('')}`, 'latin1'));
    from = to;
  }
  const trailer = PDFDict.withContext(context);
  trailer.set(PDFName.of('Size'), PDFNumber.of(maxNumber + 1));
  if (context.trailerInfo.Root) trailer.set(PDFName.of('Root'), context.trailerInfo.Root);
  if (context.trailerInfo.Info) trailer.set(PDFName.of('Info'), context.trailerInfo.Info);
  if (context.trailerInfo.ID) trailer.set(PDFName.of('ID'), context.trailerInfo.ID);
  push(Buffer.from(`trailer\n${trailer.toString()}\nstartxref\n${xrefAt}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}

/** Removes active content from a PDF and returns the cleaned bytes, items found and signature mark. */
export function cleanPdfBytes(bytes: Buffer, options?: { limits?: Partial<PdfCleanLimits>; verify?: (cleaned: Buffer) => void }): PdfCleanResult {
  return PDFRef.scoped(() => cleanInScope(bytes, options));
}

function cleanInScope(bytes: Buffer, options?: { limits?: Partial<PdfCleanLimits>; verify?: (cleaned: Buffer) => void }): PdfCleanResult {
  const limits = { ...PDF_CLEAN_LIMITS, ...(options?.limits ?? {}) };
  const started = Date.now();
  if (bytes.length > limits.maxBytes) throw new PdfCleanError('limit');
  const context = readPdfContext(new Uint8Array(bytes), limits, started);
  assertReachableRefs(context);
  const pagesBefore = countPages(context);
  const state = sanitizeContext(context, limits, started);
  if (Date.now() - started > limits.maxMs) throw new PdfCleanError('limit');
  pruneUnreachable(context);
  assertReachableRefs(context);
  const pagesAfter = countPages(context);
  if (pagesAfter !== pagesBefore) throw new PdfCleanError('damaged');
  const cleaned = serializeContext(context);
  if (Date.now() - started > limits.maxMs) throw new PdfCleanError('limit');
  if (cleaned.length > limits.maxBytes * 2) throw new PdfCleanError('limit');
  if (options?.verify) {
    try {
      options.verify(cleaned);
    } catch {
      throw new PdfCleanError('damaged');
    }
  }
  return { bytes: cleaned, items: [...state.items], signed: state.signed };
}
