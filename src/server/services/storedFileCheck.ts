/**
 * SEC-9(b) / DEF-079 / SF-47: what a stored file may be.
 *
 * A file reaches the books as `document.save`'s `fileUrl`: the bytes themselves as a base64 `data:`
 * address (what every upload path writes), or an `https:` link to a file kept elsewhere. Screens
 * already refuse to render anything dangerous (`src/lib/documentUrl.ts`), but the row is shared by the
 * whole workspace and read by exports, e-mail and the API too, so the server checks the real bytes
 * before keeping them:
 *
 * - only a base64 `data:` address or an `https:` link (never `javascript:`, `http:`, `blob:`, `file:`);
 * - never a page or a script — HTML, XHTML, SVG, JavaScript — whatever the name or declared type says;
 * - never a program (Windows `MZ`, Linux ELF, macOS Mach-O), a disk image, a `.7z` or `.rar`, or the
 *   standard antivirus test file;
 * - a ZIP archive is never unpacked: only its list of names is read, and it is refused when it holds a
 *   program, a script, a shortcut, a disk image or another archive, when it is locked with a password,
 *   or when the list cannot be read;
 * - a file named `.pdf`, `.xlsx`, `.docx` or a picture must really be that format, whatever type is sent;
 * - the end is checked too: a picture, PDF or archive with another file attached behind it is refused;
 * - `.heic`, `.xls` and `.xlsx` get a real content check;
 * - a PDF that runs a script, starts a program or carries a non-XML file inside is refused (a normal
 *   e-invoice PDF with its XML inside stays allowed);
 * - real Office files, CSV and bank statement files stay allowed.
 *
 * Every way a file is kept — an upload, a supplier link, Gmail, a connected app and the e-mail inbox —
 * calls `assertStorableUpload` here. This is a content check, not a virus scanner.
 */

import zlib from 'node:zlib';

export class StoredFileRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoredFileRefused';
  }
}

const DATA_URL = /^data:([a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*)((?:;[a-z0-9=.+-]+)*);base64,([A-Za-z0-9+/=\s]*)$/i;

/** Declared types a browser would run rather than show. */
const EXECUTABLE_TYPES = new Set([
  'text/html', 'application/xhtml+xml', 'image/svg+xml', 'application/javascript', 'text/javascript',
  'application/ecmascript', 'text/ecmascript', 'application/x-javascript', 'application/xml', 'text/xml',
]);

/** File names a browser or the operating system would run rather than show. */
const EXECUTABLE_EXTENSIONS = new Set([
  'html', 'htm', 'xhtml', 'shtml', 'mht', 'mhtml', 'svg', 'svgz', 'xml', 'xsl', 'xslt', 'js', 'mjs', 'cjs',
  'hta', 'exe', 'dll', 'com', 'scr', 'msi', 'bat', 'cmd', 'ps1', 'vbs', 'vbe', 'wsf', 'jar', 'sh', 'app', 'lnk',
  'url', 'reg', 'cpl', 'msc', 'pif', 'jse', 'ws', 'wsc', 'wsh', 'vxd', 'gadget', 'inf', 'job', 'apk', 'war', 'ear',
]);

/** Disk images: refused by name and by content. */
const DISK_IMAGE_EXTENSIONS = new Set(['iso', 'img', 'vhd', 'vhdx', 'vdi', 'dmg']);

/** Archives that cannot be looked into, so they are refused outright. */
const UNREADABLE_ARCHIVE_EXTENSIONS = new Set(['7z', 'rar']);

/** Extensions inside a ZIP that make the whole archive unsafe. */
const UNSAFE_ZIP_EXTENSIONS = new Set([
  ...[...EXECUTABLE_EXTENSIONS].filter(ext => ext !== 'xml'), // Office and ODF packages are made of XML parts
  ...DISK_IMAGE_EXTENSIONS,
  ...UNREADABLE_ARCHIVE_EXTENSIONS,
  'zip', 'zipx', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'cab', 'lzh', 'arj', 'z', 'lz', 'lzma', 'zst', 'pkg',
]);

/** Bank statement text formats that carry angle-bracket tags (OFX/QFX) yet are still text files. */
const BANK_TEXT_EXTENSIONS = new Set(['qif', 'qfx', 'ofx', 'bai', 'bai2', 'sta', 'mt940']);

const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const SEVEN_ZIP_MAGIC = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);

type FileKind = 'pdf' | 'png' | 'jpeg' | 'webp' | 'gif' | 'heic' | 'xls' | 'doc' | 'xlsx' | 'docx' | 'pptx'
  | 'ods' | 'odt' | 'odp' | 'zip' | '7z' | 'rar';

const EXTENSION_KINDS: Record<string, FileKind> = {
  pdf: 'pdf', png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp', gif: 'gif', heic: 'heic', heif: 'heic',
  xls: 'xls', doc: 'doc',
  xlsx: 'xlsx', docx: 'docx', pptx: 'pptx', ods: 'ods', odt: 'odt', odp: 'odp',
  zip: 'zip', '7z': '7z', rar: 'rar',
};

const MIME_KINDS: Record<string, FileKind> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heic',
  'application/vnd.ms-excel': 'xls',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/vnd.oasis.opendocument.presentation': 'odp',
  'application/zip': 'zip',
  'application/x-zip-compressed': 'zip',
  'application/x-7z-compressed': '7z',
  'application/vnd.rar': 'rar',
  'application/x-rar-compressed': 'rar',
};

/** The extension of a name, ignoring trailing dots and spaces (Windows drops them when opening). */
function extensionOf(name: string): string {
  let end = name.length;
  while (end > 0 && (name[end - 1] === '.' || /\s/.test(name[end - 1]))) end--;
  const trimmed = name.slice(0, end);
  const dot = trimmed.lastIndexOf('.');
  if (dot < 0) return '';
  return trimmed.slice(dot + 1).toLowerCase();
}

/** Throws when the file name ends in an extension that would run, is a disk image, or an archive we cannot inspect. */
export function assertStorableName(name: string): void {
  const ext = extensionOf(name);
  if (!ext) return;
  if (EXECUTABLE_EXTENSIONS.has(ext)) {
    throw new StoredFileRefused(`Files ending in .${ext} cannot be kept, because they could run when opened. Save it as a PDF or an image instead.`);
  }
  if (DISK_IMAGE_EXTENSIONS.has(ext)) {
    throw new StoredFileRefused(`Disk images (.${ext}) cannot be kept, because they can hold a hidden program. Save the invoice as a PDF or an image instead.`);
  }
  if (UNREADABLE_ARCHIVE_EXTENSIONS.has(ext)) {
    throw new StoredFileRefused(`Archives in .${ext} format cannot be kept, because their contents cannot be checked. Send the files inside as a PDF or an image instead.`);
  }
}

/** The start of a program, whatever it is called. */
function looksLikeProgram(b: Buffer): boolean {
  if (b[0] === 0x4d && b[1] === 0x5a) return true; // MZ: Windows .exe/.dll
  if (b.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) return true; // ELF
  const magic = b.length >= 4 ? b.readUInt32BE(0) : 0;
  return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(magic); // Mach-O / universal
}

/** The kind of disk image the bytes look like, whatever the file is called. */
function looksLikeDiskImage(b: Buffer): string | null {
  if (b.length >= 8 && b.subarray(0, 8).toString('latin1') === 'vhdxfile') return 'VHDX';
  if (b.length >= 512 && b.subarray(b.length - 512, b.length - 504).toString('latin1') === 'conectix') return 'VHD';
  for (const base of [0x8000, 0x10000]) {
    if (b.length >= base + 6) {
      const sig = b.subarray(base + 1, base + 6).toString('latin1');
      if (['CD001', 'BEA01', 'NSR02', 'NSR03', 'TEA01'].includes(sig)) return 'ISO/UDF';
    }
  }
  if (b.length >= 520 && b.subarray(512, 520).toString('latin1') === 'EFI PART') return 'GPT disk image';
  if (b.length >= 512 && b[510] === 0x55 && b[511] === 0xaa) {
    const fat = b.subarray(3, 11).toString('latin1');
    if (/^(?:MSDOS5\.0|NTFS {4}|MSWIN4\.1|mkfs\.ext)/.test(fat)) return 'disk image';
    for (let i = 0; i < 4; i++) {
      const at = 446 + i * 16;
      if (b[at + 4] !== 0 && b.readUInt32LE(at + 8) > 0 && b.readUInt32LE(at + 12) > 0) return 'MBR disk image';
    }
  }
  return null;
}

function isZipMagic(b: Buffer): boolean {
  if (b.length < 4 || b[0] !== 0x50 || b[1] !== 0x4b) return false;
  const third = b[2];
  return (third === 0x03 && b[3] === 0x04) || (third === 0x05 && b[3] === 0x06) || (third === 0x07 && b[3] === 0x08);
}

function isSevenZip(b: Buffer): boolean {
  return b.length >= 6 && b.subarray(0, 6).equals(SEVEN_ZIP_MAGIC);
}

function isRar(b: Buffer): boolean {
  return b.length >= 7 && b.subarray(0, 4).toString('latin1') === 'Rar!' && b[4] === 0x1a && b[5] === 0x07;
}

function hasPdfHeader(b: Buffer): boolean {
  if (b.length === 0) return false;
  const at = b.subarray(0, 1024).indexOf(Buffer.from('%PDF-'));
  return at >= 0 && !b.subarray(0, at).includes(0x3c);
}

function hasPngHeader(b: Buffer): boolean {
  return b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
}

function hasJpegHeader(b: Buffer): boolean {
  return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

function hasWebpHeader(b: Buffer): boolean {
  return b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP';
}

function hasGifHeader(b: Buffer): boolean {
  return ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('latin1'));
}

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis']);

function hasHeicHeader(b: Buffer): boolean {
  if (b.length < 12 || b.subarray(4, 8).toString('latin1') !== 'ftyp') return false;
  const boxSize = b.readUInt32BE(0);
  if (boxSize < 16 || boxSize > b.length) return false;
  const major = b.subarray(8, 12).toString('latin1');
  const brands = [major];
  for (let at = 16; at + 4 <= boxSize; at += 4) brands.push(b.subarray(at, at + 4).toString('latin1'));
  return brands.some(brand => HEIC_BRANDS.has(brand));
}

function hasOleHeader(b: Buffer): boolean {
  return b.length >= 8 && b.subarray(0, 8).equals(OLE_MAGIC);
}

function headerLooksLike(kind: FileKind, b: Buffer): boolean {
  switch (kind) {
    case 'pdf': return hasPdfHeader(b);
    case 'png': return hasPngHeader(b);
    case 'jpeg': return hasJpegHeader(b);
    case 'webp': return hasWebpHeader(b);
    case 'gif': return hasGifHeader(b);
    case 'heic': return hasHeicHeader(b);
    case 'xls':
    case 'doc': return hasOleHeader(b);
    case 'xlsx':
    case 'docx':
    case 'pptx':
    case 'ods':
    case 'odt':
    case 'odp':
    case 'zip': return isZipMagic(b);
    case '7z': return isSevenZip(b);
    case 'rar': return isRar(b);
  }
}

/** The first characters of the file as a browser would read them: a byte-order mark is removed, and a
 * UTF-16 file is decoded, so a mark in front of "<html>" cannot hide the page (Codex on #1144). */
function textHead(b: Buffer, bytes: number): string {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.subarray(3, 3 + bytes).toString('utf8');
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2, 2 + bytes * 2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) {
    const body = b.subarray(2, 2 + bytes * 2);
    return Buffer.from(body.subarray(0, body.length - (body.length % 2))).swap16().toString('utf16le');
  }
  return b.subarray(0, bytes).toString('latin1');
}

/** Whatever it says it is, a file that opens like a page is a page (a PDF or image never starts with "<"). */
function startsLikePage(b: Buffer): boolean {
  const head = textHead(b, b.length).trimStart().slice(0, 512);
  return /^<(?:!doctype\s+html|html|head|body|script|svg|iframe|\?xml)\b/i.test(head);
}

/** An unmistakable page or script anywhere in the bytes: refused in every file, whatever its format. */
const UNMISTAKABLE_PAGE = /<(?:!doctype\s+html|html|script|svg|iframe)[\s>/]/i;

function looksLikePageOrScript(b: Buffer, mode: 'declared-text' | 'unknown' | 'known-binary' | 'real-pdf'): boolean {
  if (mode === 'real-pdf') return false;
  const text = textHead(b, b.length).replace(/\0/g, '');
  if (UNMISTAKABLE_PAGE.test(text)) return true;
  if (mode === 'known-binary') return false;
  if (mode === 'unknown' && !readsAsText(text.slice(0, 2048))) return false;
  const tagStart = /<[a-z!?/]/gi;
  const address = /<[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+>/iy;
  for (let m = tagStart.exec(text); m; m = tagStart.exec(text)) {
    address.lastIndex = m.index;
    if (!address.test(text)) return true;
  }
  return false;
}

/** Mostly printable characters: a text file, not a binary one that happens to contain "<a". */
function readsAsText(head: string): boolean {
  if (!head) return false;
  let control = 0;
  for (const ch of head) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 && ch !== '\t' && ch !== '\n' && ch !== '\r' && ch !== '\f') control++;
  }
  return control / head.length < 0.05;
}

/** The standard antivirus test file (EICAR): refused so a scanner test behaves like a real find. */
const EICAR_MARK = ['EICAR', 'STANDARD', 'ANTIVIRUS', 'TEST', 'FILE'].join('-');

interface ZipEntry {
  name: string;
  flags: number;
  directory: boolean;
}

class ZipProblem extends Error {
  constructor(readonly reason: 'encrypted' | 'unreadable') {
    super(reason);
  }
}

/** Reads only the central directory (names and flags); the archive is never unpacked. */
function readZipEntries(b: Buffer): ZipEntry[] {
  if (b.length < 22) throw new ZipProblem('unreadable');
  let eocd = -1;
  const min = Math.max(0, b.length - 22 - 0xffff);
  for (let i = b.length - 22; i >= min; i--) {
    if (b.readUInt32LE(i) !== 0x06054b50) continue;
    const commentLength = b.readUInt16LE(i + 20);
    if (i + 22 + commentLength === b.length) { eocd = i; break; }
  }
  if (eocd < 0) throw new ZipProblem('unreadable');
  let count = b.readUInt16LE(eocd + 10);
  let cdSize = b.readUInt32LE(eocd + 12);
  let cdOffset = b.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locator = eocd - 20;
    if (locator < 0 || b.readUInt32LE(locator) !== 0x07064b50) throw new ZipProblem('unreadable');
    const zip64Offset = Number(b.readBigUInt64LE(locator + 8));
    if (!Number.isSafeInteger(zip64Offset) || zip64Offset + 56 > b.length || b.readUInt32LE(zip64Offset) !== 0x06064b50) {
      throw new ZipProblem('unreadable');
    }
    const bigCount = b.readBigUInt64LE(zip64Offset + 32);
    const bigSize = b.readBigUInt64LE(zip64Offset + 40);
    const bigOffset = b.readBigUInt64LE(zip64Offset + 48);
    if (bigCount > 100_000n || bigSize > BigInt(b.length) || bigOffset > BigInt(b.length)) throw new ZipProblem('unreadable');
    count = Number(bigCount);
    cdSize = Number(bigSize);
    cdOffset = Number(bigOffset);
  }
  if (count > 100_000 || cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > eocd) throw new ZipProblem('unreadable');
  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > b.length || b.readUInt32LE(pos) !== 0x02014b50) throw new ZipProblem('unreadable');
    const flags = b.readUInt16LE(pos + 8);
    if ((flags & 0x0001) !== 0 || (flags & 0x0040) !== 0) throw new ZipProblem('encrypted');
    const nameLength = b.readUInt16LE(pos + 28);
    const extraLength = b.readUInt16LE(pos + 30);
    const commentLength = b.readUInt16LE(pos + 32);
    const localOffset = b.readUInt32LE(pos + 42);
    const next = pos + 46 + nameLength + extraLength + commentLength;
    if (next > b.length) throw new ZipProblem('unreadable');
    const rawName = b.subarray(pos + 46, pos + 46 + nameLength);
    const name = (flags & 0x0800) !== 0 ? rawName.toString('utf8') : rawName.toString('latin1');
    if (localOffset + 30 > b.length || b.readUInt32LE(localOffset) !== 0x04034b50) throw new ZipProblem('unreadable');
    const localNameLength = b.readUInt16LE(localOffset + 26);
    const localExtraLength = b.readUInt16LE(localOffset + 28);
    if (localOffset + 30 + localNameLength + localExtraLength > b.length) throw new ZipProblem('unreadable');
    entries.push({ name, flags, directory: name.endsWith('/') || name.endsWith('\\') });
    pos = next;
  }
  if (pos !== cdOffset + cdSize) throw new ZipProblem('unreadable');
  return entries;
}

function assertZipListSafe(entries: ZipEntry[]): void {
  for (const entry of entries) {
    const name = entry.name.replace(/\\/g, '/');
    if (name.startsWith('/') || name.split('/').includes('..')) {
      throw new StoredFileRefused('This ZIP archive has a path that points outside it, so it was refused. Send the files as a PDF or an image instead.');
    }
    if (entry.directory) continue;
    const base = name.split('/').pop() ?? name;
    const ext = extensionOf(base);
    if (ext && UNSAFE_ZIP_EXTENSIONS.has(ext)) {
      throw new StoredFileRefused(`This ZIP archive holds "${base.slice(0, 120)}" (.${ext}), which could run or hide another file, so it was refused. Never unpack a ZIP from an unfamiliar sender.`);
    }
  }
}

function assertZipReadable(b: Buffer): ZipEntry[] {
  try {
    const entries = readZipEntries(b);
    assertZipListSafe(entries);
    return entries;
  } catch (err) {
    if (err instanceof StoredFileRefused) throw err;
    if (err instanceof ZipProblem && err.reason === 'encrypted') {
      throw new StoredFileRefused('This ZIP archive is locked with a password, so its contents cannot be checked and it was refused. Send a PDF or an image instead.');
    }
    throw new StoredFileRefused('The ZIP archive cannot be read, so its contents cannot be checked and it was refused. Export it again and re-attach it.');
  }
}

function assertOfficeZip(b: Buffer, kind: 'xlsx' | 'docx' | 'pptx' | 'ods' | 'odt' | 'odp', name?: string): void {
  const shown = name ? `"${name.slice(0, 120)}"` : 'This file';
  const label = kind === 'xlsx' ? 'Excel workbook' : kind === 'docx' ? 'Word document' : kind.toUpperCase();
  if (!isZipMagic(b)) {
    throw new StoredFileRefused(`The file is named ${shown}, but its contents are not a real ${label}. Export it again and re-attach it.`);
  }
  const entries = assertZipReadable(b);
  const lower = entries.map(entry => entry.name.replace(/\\/g, '/').toLowerCase());
  const required: Record<typeof kind, string[]> = {
    xlsx: ['[content_types].xml', 'xl/'],
    docx: ['[content_types].xml', 'word/'],
    pptx: ['[content_types].xml', 'ppt/'],
    ods: ['mimetype', 'content.xml'],
    odt: ['mimetype', 'content.xml'],
    odp: ['mimetype', 'content.xml'],
  };
  const hasPrefix = (prefix: string) => lower.some(entry => entry === prefix || entry.startsWith(prefix));
  const ok = required[kind].every(item => item.endsWith('/') ? hasPrefix(item) : lower.includes(item));
  if (!ok) {
    throw new StoredFileRefused(`The file is named ${shown}, but its contents are not a real ${label}. Export it again and re-attach it.`);
  }
}

function assertPdfEnd(b: Buffer): void {
  let end = b.length - 1;
  while (end >= 0 && (b[end] === 0x20 || b[end] === 0x0a || b[end] === 0x0d || b[end] === 0x09 || b[end] === 0x00)) end--;
  if (end < 4 || b.subarray(end - 4, end + 1).toString('latin1') !== '%%EOF') {
    throw new StoredFileRefused('This PDF has another file attached after its end, or is incomplete. Export it again and re-attach it.');
  }
}

function pdfInflatedTexts(b: Buffer): string[] {
  const out: string[] = [];
  let pos = 0;
  for (let seen = 0; seen < 5_000; seen++) {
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
    try {
      out.push(zlib.inflateSync(raw, { maxOutputLength: 8_000_000 }).toString('latin1'));
    } catch {
      // not a Flate stream (or not a stream at all)
    }
    pos = end + 9;
  }
  return out;
}

const PDF_NAME_END = '(?=[\\s/<>\\[\\]()%]|$)';

function pdfHasName(text: string, name: string): boolean {
  return new RegExp(`/${name}${PDF_NAME_END}`).test(text);
}

const PDF_SCRIPT_OR_LAUNCH = ['JavaScript', 'JS', 'Launch', 'RichMedia', 'SubmitForm', 'ImportData'];

function isPdfSpace(code: number): boolean {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d) || code === 0x00;
}

function isPdfDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function isPdfWord(code: number): boolean {
  return isPdfDigit(code) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f;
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

function assertPdfSafe(b: Buffer): void {
  const rawText = b.toString('latin1');
  const inflated = pdfInflatedTexts(b);
  const chunks = [rawText, ...inflated];
  for (const chunk of chunks) {
    for (const token of PDF_SCRIPT_OR_LAUNCH) {
      if (pdfHasName(chunk, token)) {
        throw new StoredFileRefused('This PDF runs a script, starts a program or sends data, so it was refused. Save it as a plain exported PDF instead.');
      }
    }
  }
  const hasEmbeddedName = chunks.some(chunk => pdfHasName(chunk, 'EmbeddedFile'));
  if (!hasEmbeddedName) return;
  let embedded = 0;
  let bad = false;
  for (const chunk of chunks) {
    for (const body of pdfObjectBodies(chunk)) {
      if (!pdfHasName(body, 'EmbeddedFile')) continue;
      embedded++;
      const xmlSubtype = /\/Subtype\s*\/(?:text|application)(?:#2F|\/)xml\b/i.test(body);
      if (!xmlSubtype) { bad = true; break; }
      const streamAt = body.indexOf('stream');
      if (streamAt >= 0) {
        let start = streamAt + 6;
        if (body[start] === '\r' && body[start + 1] === '\n') start += 2;
        else if (body[start] === '\n') start += 1;
        const end = body.indexOf('endstream', start);
        if (end >= 0) {
          let bytes = Buffer.from(body.slice(start, end), 'latin1');
          while (bytes.length && (bytes[bytes.length - 1] === 0x0a || bytes[bytes.length - 1] === 0x0d)) bytes = bytes.subarray(0, bytes.length - 1);
          if (/\/Filter\s*\/FlateDecode\b/.test(body)) {
            try { bytes = zlib.inflateSync(bytes, { maxOutputLength: 4_000_000 }); } catch { bad = true; break; }
          }
          const content = bytes.toString('latin1').replace(/^\uFEFF/, '').trimStart();
          if (!content.startsWith('<')) { bad = true; break; }
        }
      }
    }
    if (bad) break;
  }
  if (bad || embedded === 0) {
    throw new StoredFileRefused('This PDF carries files inside it, so it was refused. A PDF from an e-invoice with only its XML inside is allowed; send other attachments as separate files.');
  }
}

function assertPngEnd(b: Buffer): void {
  let pos = 8;
  let sawHeader = false;
  let sawEnd = false;
  while (pos + 12 <= b.length) {
    const length = b.readUInt32BE(pos);
    const type = b.subarray(pos + 4, pos + 8).toString('latin1');
    if (length > b.length || pos + 12 + length > b.length) break;
    if (!sawHeader && type !== 'IHDR') break;
    if (type === 'IHDR') sawHeader = true;
    pos += 12 + length;
    if (type === 'IEND') { sawEnd = true; break; }
  }
  if (!sawHeader || !sawEnd || pos > b.length) {
    throw new StoredFileRefused('This picture is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
  }
  if (pos !== b.length) {
    throw new StoredFileRefused('This picture has another file attached after its end, so it was refused. Save it again as a new picture and re-attach it.');
  }
}

function assertJpegEnd(b: Buffer): void {
  let end = b.length - 1;
  while (end >= 0 && (b[end] === 0x00 || b[end] === 0x09 || b[end] === 0x0a || b[end] === 0x0d || b[end] === 0x20)) end--;
  if (end < 3 || b[end - 1] !== 0xff || b[end] !== 0xd9) {
    throw new StoredFileRefused('This picture has another file attached after its end, or is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
  }
}

function assertWebpEnd(b: Buffer): void {
  if (b.length < 12) throw new StoredFileRefused('This picture is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
  const declared = b.readUInt32LE(4) + 8;
  if (declared !== b.length) {
    throw new StoredFileRefused('This picture has another file attached after its end, or is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
  }
}

function assertGifEnd(b: Buffer): void {
  if (b[b.length - 1] !== 0x3b) {
    throw new StoredFileRefused('This picture has another file attached after its end, or is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
  }
}

function assertHeicComplete(b: Buffer): void {
  let pos = 0;
  while (pos < b.length) {
    if (pos + 8 > b.length) throw new StoredFileRefused('This HEIC picture is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
    let size = b.readUInt32BE(pos);
    const type = b.subarray(pos + 4, pos + 8).toString('latin1');
    let header = 8;
    if (size === 1) {
      if (pos + 16 > b.length) throw new StoredFileRefused('This HEIC picture is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
      const big = b.readBigUInt64BE(pos + 8);
      if (big > BigInt(b.length)) throw new StoredFileRefused('This HEIC picture is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
      size = Number(big);
      header = 16;
    } else if (size === 0) {
      size = b.length - pos;
    }
    if (size < header || pos + size > b.length) {
      throw new StoredFileRefused('This picture has another file attached after its end, or is incomplete, so it was refused. Save it again as a new picture and re-attach it.');
    }
    if (pos === 0 && type !== 'ftyp') {
      throw new StoredFileRefused('The picture is named as HEIC but its contents are not a HEIC picture. Save it again and re-attach it.');
    }
    pos += size;
  }
}

function assertXlsContent(b: Buffer, name?: string): void {
  if (!hasOleHeader(b) || b.length < 512 || b.readUInt16LE(30) !== 9 && b.readUInt16LE(30) !== 12
    || b[28] !== 0xfe || b[29] !== 0xff
    || !(b.includes(Buffer.from('Workbook', 'utf16le')) || b.includes(Buffer.from('Book', 'utf16le')))) {
    throw new StoredFileRefused(`The file${name ? ` named "${name.slice(0, 120)}"` : ''} says it is XLS but its contents are not a real Excel workbook. Export it again and re-attach it.`);
  }
}

/**
 * Throws `StoredFileRefused` with a plain sentence when `fileUrl` may not be kept; returns quietly
 * when it may. `declaredType` is the `mimeType` the caller sent alongside, and `name` is the file's
 * name, checked together so a file named `.pdf`, `.xlsx`, `.docx` or a picture must really be one.
 */
export function assertStorableFile(fileUrl: string, declaredType?: string | null, name?: string | null): void {
  const value = fileUrl.trim();
  const declared = (declaredType || '').trim().toLowerCase().split(';')[0];
  if (declared && EXECUTABLE_TYPES.has(declared)) {
    throw new StoredFileRefused('Web pages, SVG images and scripts cannot be kept as files. Save it as a PDF or an image instead.');
  }
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (cleanName) assertStorableName(cleanName);
  if (/^https:\/\//i.test(value)) {
    try {
      new URL(value);
    } catch {
      throw new StoredFileRefused('The file link is not a valid web address.');
    }
    return;
  }
  const match = DATA_URL.exec(value);
  if (!match) {
    throw new StoredFileRefused('The file must be uploaded from this app, or be an https:// link.');
  }
  const type = match[1].toLowerCase();
  if (EXECUTABLE_TYPES.has(type)) {
    throw new StoredFileRefused('Web pages, SVG images and scripts cannot be kept as files. Save it as a PDF or an image instead.');
  }
  const bytes = Buffer.from(match[3].replace(/\s+/g, ''), 'base64');
  if (bytes.length === 0) throw new StoredFileRefused('The file is empty.');
  if (looksLikeProgram(bytes)) {
    throw new StoredFileRefused('Programs cannot be kept as files.');
  }
  if (bytes.subarray(0, 4096).toString('latin1').includes(EICAR_MARK)) {
    throw new StoredFileRefused('This file was refused because it matches a known virus test signature.');
  }
  if (isSevenZip(bytes)) {
    throw new StoredFileRefused('Archives in .7z format cannot be kept, because their contents cannot be checked. Send the files inside as a PDF or an image instead.');
  }
  if (isRar(bytes)) {
    throw new StoredFileRefused('Archives in .rar format cannot be kept, because their contents cannot be checked. Send the files inside as a PDF or an image instead.');
  }
  const diskKind = looksLikeDiskImage(bytes);
  if (diskKind) {
    throw new StoredFileRefused(`This file is a disk image (${diskKind}), which can hold a hidden program, so it was refused. Save the invoice as a PDF or an image instead.`);
  }

  const nameExt = cleanName ? extensionOf(cleanName) : '';
  const nameKind = nameExt ? EXTENSION_KINDS[nameExt] : undefined;
  const typeKind = MIME_KINDS[type];
  const declaredKind = (declared ? MIME_KINDS[declared] : undefined) ?? typeKind;

  // A declared or named format must start the way that format starts, whatever the other one says.
  if (declaredKind && (declaredKind === 'pdf' || declaredKind === 'png' || declaredKind === 'jpeg' || declaredKind === 'webp'
    || declaredKind === 'gif' || declaredKind === 'heic' || declaredKind === 'xls' || declaredKind === 'doc')) {
    if (!headerLooksLike(declaredKind, bytes)) {
      const label = declaredKind === 'jpeg' ? 'JPEG' : declaredKind === 'heic' ? 'HEIC' : declaredKind === 'xls' ? 'XLS' : declaredKind.toUpperCase();
      throw new StoredFileRefused(`The file says it is ${label} but its contents are not. Export it again and re-attach it.`);
    }
  }
  if (nameKind && (nameKind === 'pdf' || nameKind === 'png' || nameKind === 'jpeg' || nameKind === 'webp'
    || nameKind === 'gif' || nameKind === 'heic' || nameKind === 'xls' || nameKind === 'doc')) {
    if (!headerLooksLike(nameKind, bytes)) {
      throw new StoredFileRefused(`The file is named .${nameExt} but its contents are not a real ${nameExt.toUpperCase()} file. Export it again and re-attach it.`);
    }
  }

  const knownBinary = Boolean(declaredKind || nameKind)
    || hasPdfHeader(bytes) || hasPngHeader(bytes) || hasJpegHeader(bytes) || hasWebpHeader(bytes) || hasGifHeader(bytes)
    || hasHeicHeader(bytes)
    || isZipMagic(bytes)
    || bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) // zip: xlsx, docx, odt
    || hasOleHeader(bytes);
  const declaredText = type.startsWith('text/') || declared.startsWith('text/');
  const realPdf = (type === 'application/pdf' || declared === 'application/pdf' || nameKind === 'pdf')
    && hasPdfHeader(bytes) && bytes.subarray(Math.max(0, bytes.length - 2048)).includes(Buffer.from('%%EOF'));
  const mode = declaredText ? 'declared-text' : realPdf ? 'real-pdf' : knownBinary ? 'known-binary' : 'unknown';
  const bankText = BANK_TEXT_EXTENSIONS.has(nameExt);
  const pageLike = bankText
    ? UNMISTAKABLE_PAGE.test(textHead(bytes, bytes.length).replace(/\0/g, ''))
    : startsLikePage(bytes) || looksLikePageOrScript(bytes, mode);
  if (pageLike) {
    throw new StoredFileRefused('This file contains a web page or a script, which cannot be kept. Save it as a PDF or an image instead.');
  }

  // Deep checks: real content, the end of the file, and archives read only as a list of names.
  if (declaredKind === '7z' || nameKind === '7z') {
    throw new StoredFileRefused('The file says it is 7Z but its contents are not a real .7z archive, or that format cannot be checked. Send a PDF or an image instead.');
  }
  if (declaredKind === 'rar' || nameKind === 'rar') {
    throw new StoredFileRefused('The file says it is RAR but its contents are not a real .rar archive, or that format cannot be checked. Send a PDF or an image instead.');
  }
  if (declaredKind === 'xlsx' || declaredKind === 'docx' || declaredKind === 'pptx' || declaredKind === 'ods' || declaredKind === 'odt' || declaredKind === 'odp') {
    assertOfficeZip(bytes, declaredKind, cleanName || undefined);
  }
  if (nameKind === 'xlsx' || nameKind === 'docx' || nameKind === 'pptx' || nameKind === 'ods' || nameKind === 'odt' || nameKind === 'odp') {
    assertOfficeZip(bytes, nameKind, cleanName || undefined);
  }
  if (declaredKind === 'xls' || nameKind === 'xls') {
    assertXlsContent(bytes, cleanName || undefined);
  }
  if (declaredKind === 'zip' || nameKind === 'zip') {
    if (!isZipMagic(bytes)) {
      throw new StoredFileRefused('The file says it is ZIP but its contents are not a real ZIP archive. Export it again and re-attach it.');
    }
    assertZipReadable(bytes);
  }
  if (isZipMagic(bytes) && !declaredKind && !nameKind) {
    assertZipReadable(bytes);
  }
  if (declaredKind === 'pdf' || nameKind === 'pdf' || (realPdf && !declaredText)) {
    if (!hasPdfHeader(bytes)) {
      throw new StoredFileRefused('The file says it is PDF but its contents are not. Export it again and re-attach it.');
    }
    assertPdfEnd(bytes);
    assertPdfSafe(bytes);
  }
  if (nameKind === 'png' || declaredKind === 'png') {
    if (!hasPngHeader(bytes)) throw new StoredFileRefused('The file says it is PNG but its contents are not. Export it again and re-attach it.');
    assertPngEnd(bytes);
  }
  if (nameKind === 'jpeg' || declaredKind === 'jpeg') {
    if (!hasJpegHeader(bytes)) throw new StoredFileRefused('The file says it is JPEG but its contents are not. Export it again and re-attach it.');
    assertJpegEnd(bytes);
  }
  if (nameKind === 'webp' || declaredKind === 'webp') {
    if (!hasWebpHeader(bytes)) throw new StoredFileRefused('The file says it is WEBP but its contents are not. Export it again and re-attach it.');
    assertWebpEnd(bytes);
  }
  if (nameKind === 'gif' || declaredKind === 'gif') {
    if (!hasGifHeader(bytes)) throw new StoredFileRefused('The file says it is GIF but its contents are not. Export it again and re-attach it.');
    assertGifEnd(bytes);
  }
  if (nameKind === 'heic' || declaredKind === 'heic') {
    if (!hasHeicHeader(bytes)) throw new StoredFileRefused('The file says it is HEIC but its contents are not a real HEIC picture. Save it again and re-attach it.');
    assertHeicComplete(bytes);
  }
  // A real picture or PDF that did not say so through its declared type or name is still checked by its own signature.
  if (!nameKind && !declaredKind) {
    if (hasPdfHeader(bytes) && bytes.subarray(Math.max(0, bytes.length - 2048)).includes(Buffer.from('%%EOF'))) {
      assertPdfEnd(bytes);
      assertPdfSafe(bytes);
    } else if (hasPngHeader(bytes)) assertPngEnd(bytes);
    else if (hasJpegHeader(bytes)) assertJpegEnd(bytes);
    else if (hasWebpHeader(bytes)) assertWebpEnd(bytes);
    else if (hasGifHeader(bytes)) assertGifEnd(bytes);
    else if (hasHeicHeader(bytes)) assertHeicComplete(bytes);
  } else if (nameKind && !['png', 'jpeg', 'webp', 'gif', 'heic'].includes(nameKind) && !declaredKind) {
    // already checked above by name
  }
  // A real-looking PDF behind another declared type is still checked for its end and actions.
  if (hasPdfHeader(bytes) && (nameKind === 'pdf' || declaredKind === 'pdf' || type === 'application/pdf' || declared === 'application/pdf')) {
    assertPdfEnd(bytes);
    assertPdfSafe(bytes);
  }
}

/**
 * The one shared check for a stored file: its name (or its `fileUrl` and type when no name is given).
 * Uploads, the supplier link, Gmail, connected apps and the e-mail inbox all call this.
 */
export function assertStorableUpload(input: { name?: string | null; fileUrl: string; mimeType?: string | null }): void {
  if (typeof input.name === 'string' && input.name.trim()) assertStorableName(input.name.trim());
  assertStorableFile(input.fileUrl, input.mimeType, input.name);
}
