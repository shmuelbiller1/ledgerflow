/**
 * SF-49: the small PDF object reader and writer used by the cleaner.
 *
 * It reads only the syntax the cleaner needs (objects, dictionaries, arrays, strings, names, numbers,
 * references and streams) and writes them back as plain text with the stream bytes unchanged. Node's
 * own zlib unpacks object streams; no third-party PDF library is loaded on the server.
 */
import zlib from 'node:zlib';

const DELIMITERS = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);
const isSpace = (b: number) => b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32;
const isDelimiter = (b: number) => DELIMITERS.has(b);
const isWordByte = (b: number) => (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || b === 0x5f;

export abstract class PDFObject {
  abstract toBuffer(): Buffer;
  toString(): string { return this.toBuffer().toString('latin1'); }
  sizeInBytes(): number { return this.toBuffer().length; }
  copyBytesInto(buffer: Uint8Array, offset: number): number {
    const bytes = this.toBuffer();
    buffer.set(bytes, offset);
    return bytes.length;
  }
}

const text = (value: string): Buffer => Buffer.from(value, 'latin1');

export class PDFNull extends PDFObject {
  private constructor() { super(); }
  static readonly instance = new PDFNull();
  toBuffer(): Buffer { return text('null'); }
}
export const PDFNullValue = PDFNull.instance;

export class PDFBool extends PDFObject {
  private constructor(private readonly value: boolean) { super(); }
  static readonly True = new PDFBool(true);
  static readonly False = new PDFBool(false);
  toBuffer(): Buffer { return text(this.value ? 'true' : 'false'); }
}

export class PDFNumber extends PDFObject {
  constructor(private readonly raw: string) { super(); }
  static of(value: number): PDFNumber { return new PDFNumber(String(value)); }
  asNumber(): number { return Number(this.raw); }
  toBuffer(): Buffer { return text(this.raw); }
}

export class PDFString extends PDFObject {
  constructor(readonly bytes: Uint8Array) { super(); }
  toBuffer(): Buffer {
    let hex = '';
    for (const byte of this.bytes) hex += byte.toString(16).padStart(2, '0');
    return text(`<${hex}>`);
  }
}

export class PDFName extends PDFObject {
  private constructor(readonly name: string) { super(); }
  static of(name: string): PDFName { return new PDFName(name); }
  decodeText(): string { return this.name; }
  toBuffer(): Buffer {
    let out = '/';
    for (let i = 0; i < this.name.length; i++) {
      const b = this.name.charCodeAt(i) & 0xff;
      if (b < 0x21 || b > 0x7e || b === 0x23 || isDelimiter(b)) out += `#${b.toString(16).padStart(2, '0')}`;
      else out += String.fromCharCode(b);
    }
    return text(out);
  }
}

export class PDFRef extends PDFObject {
  private static pool = new Map<string, PDFRef>();
  /** One object for each reference while `run` works (it may not wait), and nothing of it is kept afterwards. */
  static scoped<T>(run: () => T): T {
    const before = PDFRef.pool;
    PDFRef.pool = new Map();
    try { return run(); } finally { PDFRef.pool = before; }
  }
  private constructor(readonly objectNumber: number, readonly generationNumber: number) { super(); }
  static of(objectNumber: number, generationNumber = 0): PDFRef {
    const key = `${objectNumber} ${generationNumber}`;
    let ref = PDFRef.pool.get(key);
    if (!ref) { ref = new PDFRef(objectNumber, generationNumber); PDFRef.pool.set(key, ref); }
    return ref;
  }
  toBuffer(): Buffer { return text(`${this.objectNumber} ${this.generationNumber} R`); }
}

export class PDFArray extends PDFObject {
  constructor(readonly context: PDFContext, readonly items: PDFObject[] = []) { super(); }
  size(): number { return this.items.length; }
  get(index: number): PDFObject { return this.items[index]; }
  push(value: PDFObject): void { this.items.push(value); }
  remove(index: number): void { this.items.splice(index, 1); }
  toBuffer(): Buffer { return text(`[ ${this.items.map(item => item.toString()).join(' ')} ]`); }
}

export class PDFDict extends PDFObject {
  private readonly map = new Map<string, PDFObject>();
  constructor(readonly context: PDFContext) { super(); }
  static withContext(context: PDFContext): PDFDict { return new PDFDict(context); }
  get(key: PDFName | string): PDFObject | undefined {
    return this.map.get(typeof key === 'string' ? key : key.decodeText());
  }
  set(key: PDFName | string, value: PDFObject): void {
    this.map.set(typeof key === 'string' ? key : key.decodeText(), value);
  }
  delete(key: PDFName | string): void { this.map.delete(typeof key === 'string' ? key : key.decodeText()); }
  entries(): Array<[PDFName, PDFObject]> {
    return [...this.map].map(([key, value]) => [PDFName.of(key), value]);
  }
  values(): PDFObject[] { return [...this.map.values()]; }
  toBuffer(): Buffer {
    let out = '<<';
    for (const [key, value] of this.map) out += ` ${PDFName.of(key).toString()} ${value.toString()}`;
    return text(`${out} >>`);
  }
}

export class PDFStream extends PDFObject {
  constructor(readonly dict: PDFDict) { super(); }
  toBuffer(): Buffer { throw new Error('stream'); }
}

export class PDFRawStream extends PDFStream {
  constructor(dict: PDFDict, readonly raw: Uint8Array) { super(dict); }
  toBuffer(): Buffer {
    this.dict.set(PDFName.of('Length'), PDFNumber.of(this.raw.length));
    return Buffer.concat([this.dict.toBuffer(), text('\nstream\n'), Buffer.from(this.raw), text('\nendstream')]);
  }
}

export class PDFContext {
  readonly trailerInfo: { Root?: PDFObject; Info?: PDFObject; ID?: PDFObject; Encrypt?: PDFObject } = {};
  private readonly objects = new Map<number, { ref: PDFRef; object: PDFObject }>();
  /** Called before each value is made, so the cleaner can stop a small file that unpacks into millions of them. */
  beforeValue: () => void = () => {};
  /** Bytes unpacked so far from the packed objects of this file. */
  unpackedBytes = 0;
  static create(): PDFContext { return new PDFContext(); }
  assign(ref: PDFRef, object: PDFObject): void { this.objects.set(ref.objectNumber, { ref, object }); }
  lookup(ref: PDFRef | PDFObject | undefined): PDFObject | undefined { if (!ref) return undefined; return ref instanceof PDFRef ? this.objects.get(ref.objectNumber)?.object : ref; }
  delete(ref: PDFRef): void { this.objects.delete(ref.objectNumber); }
  enumerateIndirectObjects(): Array<[PDFRef, PDFObject]> {
    return [...this.objects.values()].sort((a, b) => a.ref.objectNumber - b.ref.objectNumber)
      .map(item => [item.ref, item.object]);
  }
}

interface BytesSource {
  peek(): number;
  next(): number;
  done(): boolean;
  position(): unknown;
  offset(): number;
  moveTo(offset: number): void;
  slice(start: number, end: number): Uint8Array;
}

/** Reads a PDF number token in one pass without a backtracking pattern. */
function isPdfNumberToken(token: string): boolean {
  let i = 0;
  if (token[0] === '+' || token[0] === '-') i++;
  const digit = (c: number | undefined): boolean => c !== undefined && c >= 0x30 && c <= 0x39;
  let before = 0;
  while (i < token.length && digit(token.charCodeAt(i))) { before++; i++; }
  if (token[i] === '.') {
    i++;
    let after = 0;
    while (i < token.length && digit(token.charCodeAt(i))) { after++; i++; }
    return i === token.length && (before > 0 || after > 0);
  }
  return before > 0 && i === token.length;
}

/** A longer text inside a PDF object is not read (the format itself allows 32,767; a signature needs some more). */
const MAX_TEXT_BYTES = 2_000_000;

export class PDFObjectParser {
  constructor(readonly source: BytesSource, readonly context: PDFContext, _capNumbers?: boolean) {}
  private get s(): BytesSource { return this.source; }
  private ws(): void {
    while (!this.s.done()) {
      const b = this.s.peek();
      if (isSpace(b)) { this.s.next(); continue; }
      if (b === 0x25) { while (!this.s.done() && this.s.peek() !== 0x0a && this.s.peek() !== 0x0d) this.s.next(); continue; }
      break;
    }
  }
  skip(): void { this.ws(); }
  int(): number {
    let raw = '';
    while (!this.s.done() && this.s.peek() >= 0x30 && this.s.peek() <= 0x39) raw += String.fromCharCode(this.s.next());
    if (!raw) throw new PdfParseMiss();
    return Number(raw);
  }
  keyword(word: string): boolean {
    const at = this.s.offset();
    for (let i = 0; i < word.length; i++) if (this.s.slice(at + i, at + i + 1)[0] !== word.charCodeAt(i)) return false;
    const after = this.s.slice(at + word.length, at + word.length + 1)[0];
    if (after !== undefined && isWordByte(after)) return false;
    this.s.moveTo(at + word.length);
    return true;
  }
  private readToken(): string {
    let raw = '';
    while (!this.s.done()) {
      const b = this.s.peek();
      if (isSpace(b) || isDelimiter(b)) break;
      raw += String.fromCharCode(this.s.next());
    }
    return raw;
  }
  private name(): PDFName {
    this.s.next();
    let raw = '';
    while (!this.s.done()) {
      const b = this.s.peek();
      if (isSpace(b) || isDelimiter(b)) break;
      if (b === 0x23) {
        const a = Array.from(this.s.slice(this.s.offset() + 1, this.s.offset() + 3), c => String.fromCharCode(c)).join('');
        if (/^[0-9a-fA-F]{2}$/.test(a)) { raw += String.fromCharCode(Number.parseInt(a, 16)); this.s.moveTo(this.s.offset() + 3); continue; }
      }
      raw += String.fromCharCode(this.s.next());
    }
    return PDFName.of(raw);
  }
  private literalString(): PDFObject {
    this.s.next();
    const out: number[] = [];
    let depth = 1;
    while (!this.s.done()) {
      if (out.length > MAX_TEXT_BYTES) throw new PdfParseMiss();
      const b = this.s.next();
      if (b === 0x5c) {
        if (this.s.done()) throw new PdfParseMiss();
        const e = this.s.next();
        if (e >= 0x30 && e <= 0x37) {
          let oct = String.fromCharCode(e);
          for (let i = 0; i < 2 && !this.s.done() && this.s.peek() >= 0x30 && this.s.peek() <= 0x37; i++) oct += String.fromCharCode(this.s.next());
          out.push(Number.parseInt(oct, 8) & 0xff);
        } else if (e === 0x6e) out.push(10);
        else if (e === 0x72) out.push(13);
        else if (e === 0x74) out.push(9);
        else if (e === 0x62) out.push(8);
        else if (e === 0x66) out.push(12);
        else if (e === 0x0d) { if (!this.s.done() && this.s.peek() === 0x0a) this.s.next(); }
        else if (e === 0x0a) { /* line continuation */ }
        else out.push(e);
        continue;
      }
      if (b === 0x28) { depth++; out.push(b); continue; }
      if (b === 0x29) { depth--; if (depth === 0) return new PDFString(Uint8Array.from(out)); out.push(b); continue; }
      out.push(b);
    }
    throw new PdfParseMiss();
  }
  private hexString(): PDFObject {
    this.s.next();
    let hex = '';
    while (!this.s.done()) {
      if (hex.length > MAX_TEXT_BYTES * 2) throw new PdfParseMiss();
      const b = this.s.next();
      if (b === 0x3e) break;
      const ch = String.fromCharCode(b);
      if (/[0-9a-fA-F]/.test(ch)) hex += ch;
      else if (!isSpace(b)) throw new PdfParseMiss();
    }
    if (hex.length % 2) hex += '0';
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return new PDFString(out);
  }
  parseObject(): PDFObject {
    this.context.beforeValue();
    this.ws();
    if (this.s.done()) throw new PdfParseMiss();
    const b = this.s.peek();
    if (b === 0x2f) return this.name();
    if (b === 0x28) return this.literalString();
    if (b === 0x3c) {
      if (this.s.slice(this.s.offset() + 1, this.s.offset() + 2)[0] === 0x3c) {
        this.s.moveTo(this.s.offset() + 2);
        const dict = new PDFDict(this.context);
        for (;;) {
          this.ws();
          if (this.s.done()) throw new PdfParseMiss();
          if (this.s.peek() === 0x3e && this.s.slice(this.s.offset() + 1, this.s.offset() + 2)[0] === 0x3e) { this.s.moveTo(this.s.offset() + 2); return dict; }
          if (this.s.peek() !== 0x2f) throw new PdfParseMiss();
          const key = this.name();
          dict.set(key, this.parseObject());
        }
      }
      return this.hexString();
    }
    if (b === 0x5b) {
      this.s.next();
      const arr = new PDFArray(this.context);
      for (;;) {
        this.ws();
        if (this.s.done()) throw new PdfParseMiss();
        if (this.s.peek() === 0x5d) { this.s.next(); return arr; }
        arr.push(this.parseObject());
      }
    }
    if (b === 0x2b || b === 0x2d || b === 0x2e || (b >= 0x30 && b <= 0x39)) {
      const token = this.readToken();
      if (!isPdfNumberToken(token)) throw new PdfParseMiss();
      if (/^\d+$/.test(token)) {
        const save = this.s.offset();
        this.ws();
        if (!this.s.done() && this.s.peek() >= 0x30 && this.s.peek() <= 0x39) {
          const second = this.readToken();
          if (/^\d+$/.test(second)) {
            this.ws();
            if (this.keyword('R')) return PDFRef.of(Number(token), Number(second));
          }
        }
        this.s.moveTo(save);
      }
      return new PDFNumber(token);
    }
    const word = this.readToken();
    if (word === 'true') return PDFBool.True;
    if (word === 'false') return PDFBool.False;
    if (word === 'null') return PDFNull.instance;
    throw new PdfParseMiss();
  }
}

export class PdfParseMiss extends Error {}

function filterNames(dict: PDFDict): string[] {
  const filter = dict.get(PDFName.of('Filter'));
  if (filter instanceof PDFName) return [filter.decodeText()];
  if (filter instanceof PDFArray) return filter.items.filter(item => item instanceof PDFName).map(item => (item as PDFName).decodeText());
  return [];
}

export function decodePDFRawStream(stream: PDFRawStream, maxOutputLength = 32 * 1024 * 1024): { decode(): Uint8Array } {
  return {
    decode(): Uint8Array {
      const names = filterNames(stream.dict);
      if (names.length === 0) return Uint8Array.from(stream.raw);
      if (names.length === 1 && names[0] === 'FlateDecode') {
        const input = Buffer.from(stream.raw);
        try {
          return new Uint8Array(zlib.inflateSync(input, { maxOutputLength }));
        } catch {
          return new Uint8Array(zlib.inflateRawSync(input, { maxOutputLength }));
        }
      }
      throw new Error('unsupported');
    },
  };
}
