import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { assertStorableFile, assertStorableName, assertStorableUpload, StoredFileRefused } from '../server/services/storedFileCheck';
import { documentSaveCommand } from '../server/commands/attachments';
import { billCreateCommand } from '../server/commands/documents';
import { receiveVendorUpload, VendorUploadError } from '../server/services/vendorUploadService';
import { createGmailComposioSyncAdapter } from '../server/integrations/gmailComposioService';
import { setComposioFetchForTests } from '../server/integrations/composioClient';
import { buildEmailStagedDraftBill } from '../lib/receiptEmailParser';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import type { RequestUser } from '../server/auth/requestUser';
import { runStoredFileChild, samsungTail } from './helpers/storedFileFixtures';

const dataUrl = (type: string, bytes: Buffer | string) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
const refused = (fn: () => void, pattern: RegExp) => assert.throws(fn, (err: unknown) => err instanceof StoredFileRefused && pattern.test(err.message));

// ---------------------------------------------------------------- small files made here (never a real virus)

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** A small stored (not compressed) ZIP. Only its list of names is ever read by the checker. */
function makeZip(
  entries: Array<{ name: string; data?: Buffer | string; encrypted?: boolean; utf8?: boolean; localName?: string; centralExtra?: Buffer; localExtra?: Buffer }>,
  options: { trailing?: Buffer } = {},
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '', 'utf8');
    const name = Buffer.from(entry.name, 'utf8');
    const localName = Buffer.from(entry.localName ?? entry.name, 'utf8');
    const centralExtra = entry.centralExtra ?? Buffer.alloc(0);
    const localExtra = entry.localExtra ?? Buffer.alloc(0);
    const flags = entry.encrypted ? 0x0001 : entry.utf8 ? 0x0800 : 0;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(localName.length, 26);
    local.writeUInt16LE(localExtra.length, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(centralExtra.length, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    localParts.push(local, localName, localExtra, data);
    centralParts.push(central, name, centralExtra);
    offset += 30 + localName.length + localExtra.length + data.length;
  }
  const directory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(directory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, directory, eocd, ...(options.trailing ? [options.trailing] : [])]);
}

/** The Unicode name of an entry whose name in the header is `headerName` (the same one when left out). */
function unicodePathExtra(name: string, headerName = name): Buffer {
  const nameBytes = Buffer.from(name, 'utf8');
  const data = Buffer.alloc(5 + nameBytes.length);
  data[0] = 1;
  data.writeUInt32LE(crc32(Buffer.from(headerName, 'utf8')), 1);
  nameBytes.copy(data, 5);
  const extra = Buffer.alloc(4 + data.length);
  extra.writeUInt16LE(0x7075, 0);
  extra.writeUInt16LE(data.length, 2);
  data.copy(extra, 4);
  return extra;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
}

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  pngChunk('IHDR', Buffer.alloc(13)),
  pngChunk('IEND', Buffer.alloc(0)),
]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9]);
function webp(): Buffer {
  const body = Buffer.concat([Buffer.from('WEBPVP8 '), Buffer.from([0, 0, 0, 0])]);
  const buf = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), body]);
  buf.writeUInt32LE(buf.length - 8, 4);
  return buf;
}
const WEBP = webp();
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0, 0, 0, 0, 0, 0, 0, 0x3b])]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\ntrailer\n%%EOF\n');
const XLSX = makeZip([
  { name: '[Content_Types].xml', data: '<Types/>' },
  { name: 'xl/workbook.xml', data: '<workbook/>' },
]);
const DOCX = makeZip([
  { name: '[Content_Types].xml', data: '<Types/>' },
  { name: 'word/document.xml', data: '<w:document/>' },
]);
const ZIP_SAFE = makeZip([
  { name: 'scans/', data: '' },
  { name: 'scans/readme.txt', data: 'notes' },
]);
const OLE_HEADER = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
function xls(includeWorkbook = true): Buffer {
  const b = Buffer.alloc(1024, 0);
  OLE_HEADER.copy(b, 0);
  b[28] = 0xfe;
  b[29] = 0xff;
  b.writeUInt16LE(9, 30);
  if (includeWorkbook) Buffer.from('Workbook', 'utf16le').copy(b, 512);
  return b;
}
function heicBox(type: string, data: Buffer): Buffer {
  const b = Buffer.alloc(8 + data.length);
  b.writeUInt32BE(b.length, 0);
  b.write(type, 4, 'latin1');
  data.copy(b, 8);
  return b;
}
function heic(padding = 0): Buffer {
  const ftyp = heicBox('ftyp', Buffer.concat([Buffer.from('heic'), Buffer.alloc(4), Buffer.from('mif1heic')]));
  return padding > 0 ? Buffer.concat([ftyp, heicBox('free', Buffer.alloc(padding))]) : ftyp;
}
const HEIC = heic();
function pdfWithScript(): Buffer {
  return Buffer.from('%PDF-1.4\n1 0 obj << /S /JavaScript /JS (app.alert(1)) >> endobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
}
function pdfWithLaunch(): Buffer {
  return Buffer.from('%PDF-1.4\n1 0 obj << /OpenAction << /S /Launch /F (calc.exe) >> >> endobj\n%%EOF\n');
}
function pdfWithEmbeddedFile(subtype: string, name: string, bytes: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Filespec /F (${name}) /EF << /F 2 0 R >> >> endobj\n`
      + `2 0 obj << /Type /EmbeddedFile /Subtype ${subtype} >>\nstream\n`),
    bytes,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ]);
}
function isoImage(): Buffer {
  const b = Buffer.alloc(0x8006, 0);
  Buffer.from('CD001').copy(b, 0x8001);
  return b;
}
function vhdImage(): Buffer {
  const b = Buffer.alloc(1024, 0);
  Buffer.from('conectix').copy(b, b.length - 512);
  return b;
}
function zip64WithOneEntry(): Buffer {
  const base = makeZip([{ name: 'readme.txt', data: 'ok' }]);
  const eocdAt = base.length - 22;
  const count = base.readUInt16LE(eocdAt + 10);
  const cdSize = base.readUInt32LE(eocdAt + 12);
  const cdOffset = base.readUInt32LE(eocdAt + 16);
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(BigInt(count), 32);
  record.writeBigUInt64LE(BigInt(cdSize), 40);
  record.writeBigUInt64LE(BigInt(cdOffset), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(eocdAt), 8);
  locator.writeUInt32LE(1, 16);
  const eocd = Buffer.from(base.subarray(eocdAt));
  eocd.writeUInt16LE(0xffff, 10);
  eocd.writeUInt32LE(0xffffffff, 12);
  eocd.writeUInt32LE(0xffffffff, 16);
  return Buffer.concat([base.subarray(0, eocdAt), record, locator, eocd]);
}

// ---------------------------------------------------------------- existing SEC-9(b) checks, adapted to real minimal files

test('real PDFs, images, Office files, CSV and https links are kept', () => {
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', PDF), 'application/pdf'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('image/png', PNG), 'image/png', 'scan.png'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('image/jpeg', JPEG), 'image/jpeg', 'photo.jpg'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('image/webp', WEBP), 'image/webp', 'photo.webp'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('image/gif', GIF), 'image/gif', 'anim.gif'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('image/heic', HEIC), 'image/heic', 'photo.heic'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', XLSX), undefined, 'books.xlsx'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/vnd.openxmlformats-officedocument.wordprocessingml.document', DOCX), undefined, 'letter.docx'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/vnd.ms-excel', xls()), undefined, 'old.xls'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('text/csv', 'date,amount\n2026-12-01,120.00\n'), 'text/csv'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/octet-stream', Buffer.from([1, 2, 3, 4]))));
  assert.doesNotThrow(() => assertStorableFile('https://files.example.com/receipt.pdf', 'application/pdf', 'receipt.pdf'));
});

test('a file that lies about being a PDF or an image is refused', () => {
  refused(() => assertStorableFile(dataUrl('application/pdf', 'just text')), /says it is PDF/);
  refused(() => assertStorableFile(dataUrl('image/png', JPEG)), /says it is PNG/);
  refused(() => assertStorableFile(dataUrl('image/jpeg', PNG)), /says it is JPEG/);
  // a page hiding "%PDF-" in a comment is still a page (Codex on #1144)
  refused(() => assertStorableFile(dataUrl('application/pdf', '<!doctype html><html><script>alert(1)</script></html><!--%PDF-1.7-->')), /PDF|web page/);
  refused(() => assertStorableFile(dataUrl('application/pdf', '<svg/onload=alert(1)>%PDF-1.4')), /PDF|web page/);
  // a real PDF may still have a few plain bytes before its header
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', Buffer.concat([Buffer.from([0, 0, 0]), PDF]))));
});

test('pages, SVG and scripts are refused whatever they are called', () => {
  refused(() => assertStorableFile(dataUrl('text/html', '<p>hi</p>')), /Web pages, SVG/);
  refused(() => assertStorableFile(dataUrl('image/svg+xml', '<svg onload="x()"/>')), /Web pages, SVG/);
  refused(() => assertStorableFile(dataUrl('application/pdf', PDF), 'text/html'), /Web pages, SVG/);
  // named as harmless types, but the bytes are a page or script
  refused(() => assertStorableFile(dataUrl('text/plain', '<!DOCTYPE html><html><script>steal()</script>')), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('text/csv', 'a,b\n<script>alert(1)</script>')), /web page or a script/);
  // upper and mixed case is the same tag to a browser (CodeQL js/bad-tag-filter)
  refused(() => assertStorableFile(dataUrl('text/plain', 'note\n<SCRIPT SRC=//x.example/a.js></SCRIPT>')), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('text/plain', '<!DocType HTML><Html>')), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('text/plain', 'x<Svg/onload=alert(1)>')), /web page or a script/);
  // a byte-order mark in front does not hide the page, in UTF-8 or UTF-16 (Codex on #1144)
  const page = '<!doctype html><html><img src=x onerror=alert(1)></html>';
  refused(() => assertStorableFile(dataUrl('text/plain', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(page)])), 'text/plain'), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('text/plain', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(page, 'utf16le')]))), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('text/plain', Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(page, 'utf16le').swap16()]))), /web page or a script/);
  // a page after some leading text, or a handler on any tag, is still a page
  refused(() => assertStorableFile(dataUrl('text/plain', 'Receipt notes\n<html><body>hi</body></html>')), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('text/plain', 'see image <img src=x onerror=alert(1)>')), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('text/plain', 'x <iframe src=//evil.example>')), /web page or a script/);
  // ordinary text that merely mentions a tag-like word is fine
  assert.doesNotThrow(() => assertStorableFile(dataUrl('text/plain', 'Paid < 500 USD; on hold = no')));
  // an odd trailing byte does not make UTF-16 unreadable (Codex on #1144)
  refused(() => assertStorableFile(dataUrl('text/plain', Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(page, 'utf16le').swap16(), Buffer.from([0])]))), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('text/plain', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(page, 'utf16le'), Buffer.from([0])]))), /web page or a script/);
  // any markup in a text file is refused — a blocklist of tags kept being bypassed
  refused(() => assertStorableFile(dataUrl('text/plain', 'note: <math><mtext><table><mglyph><style><img src=x onerror=1>')), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('text/plain', '<a href="javascript:alert(1)">pay</a>')), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('text/plain', Buffer.from('<html><body>x</body></html>', 'utf16le'))), /web page or a script/);
  assert.doesNotThrow(() => assertStorableFile(dataUrl('text/plain', 'Paid <5 items, total < 500.00 USD')));
  // a binary file that happens to contain "<a" is not text (old Office files are recognised outright)
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/vnd.ms-excel', xls()), undefined, 'old.xls'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/octet-stream', Buffer.concat([Buffer.alloc(200, 1), Buffer.from('<a')]))));
  // padding before the page does not push it out of view (Codex on #1144)
  refused(() => assertStorableFile(dataUrl('text/plain', ' '.repeat(2048) + '<!doctype html><html><img src=x onerror=alert(1)></html>')), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('text/csv', 'a,b\n'.repeat(5000) + '<script>steal()</script>')), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('application/octet-stream', Buffer.concat([Buffer.alloc(5000, 1), Buffer.from('<html><script>x()</script>')]))), /web page or a script/);
  // a fake zip, PDF or image signature in front of a page earns no pass (Codex on #1144)
  const zipPage = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('<html><script>steal()</script></html>')]);
  refused(() => assertStorableFile(dataUrl('text/plain', zipPage)), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('application/zip', zipPage)), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('image/png', Buffer.concat([PNG, Buffer.from('<script>x()</script>')]))), /web page or a script/);
  // (a "PDF" without its end marker is not a real PDF: still scanned)
  refused(() => assertStorableFile(dataUrl('application/pdf', Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('<iframe src=//evil>')]))), /web page or a script/);
  // a text-declared file is read as text whatever its first bytes are
  refused(() => assertStorableFile(dataUrl('text/plain', Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('<a href=x>pay</a>')]))), /web page or a script/);
  // e-mail addresses in angle brackets are fine; a tag next to one is not
  assert.doesNotThrow(() => assertStorableFile(dataUrl('text/csv', 'name,email\nJohn,John <john@example.com>\n')));
  refused(() => assertStorableFile(dataUrl('text/csv', 'John <john@example.com><img src=x onerror=1>')), /web page or a script/);
  // a real PDF that quotes markup in its text is kept (Codex on #1144)
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', '%PDF-1.4\n1 0 obj\nBT (Example <script> tag) Tj ET\nendobj\ntrailer\n%%EOF\n')));
  // only real e-mail syntax is exempt, never a tag with a handler (Codex on #1144)
  refused(() => assertStorableFile(dataUrl('text/plain', 'note<body/onload=alert(1)//@x>')), /web page or a script/);
  refused(() => assertStorableFile(dataUrl('text/plain', 'a <img src=x onerror=1 a@b.co>')), /web page or a script/);
  // an address in the middle of a tag cannot hide it, and none can be cut out to join two halves
  refused(() => assertStorableFile(dataUrl('text/plain', '<scr<a@b.co>ipt>alert(1)</script>')), /web page or a script/);
  assert.doesNotThrow(() => assertStorableFile(dataUrl('text/plain', 'To: <a@b.co>, <c.d@e.example>')));
  // a plain UTF-8 CSV with a mark is still fine
  assert.doesNotThrow(() => assertStorableFile(dataUrl('text/csv', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('date,amount\n')]))));
  refused(() => assertStorableFile(dataUrl('application/octet-stream', '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>')), /web page or a script/);
});

test('programs and the antivirus test file are refused', () => {
  refused(() => assertStorableFile(dataUrl('application/octet-stream', Buffer.from([0x4d, 0x5a, 0x90, 0]))), /Programs/);
  refused(() => assertStorableFile(dataUrl('application/pdf', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2]))), /Programs/);
  // the EICAR test string, assembled here so this file is not itself flagged by a scanner
  const eicar = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$' + ['EICAR', 'STANDARD', 'ANTIVIRUS', 'TEST', 'FILE'].join('-') + '!$H+H*';
  refused(() => assertStorableFile(dataUrl('text/plain', eicar)), /virus test signature/);
});

test('only base64 data addresses and https links are accepted', () => {
  for (const bad of ['javascript:alert(1)', 'http://example.com/a.pdf', 'blob:https://x/1', 'file:///etc/passwd',
    'data:text/plain,not-base64', 'https://exa mple.com/x']) {
    assert.throws(() => assertStorableFile(bad), StoredFileRefused, bad);
  }
  refused(() => assertStorableFile('data:application/pdf;base64,'), /empty/);
});

test('names that would run when opened are refused, whatever the content', () => {
  for (const name of ['invoice.html', 'receipt.pdf.htm', 'logo.SVG', 'data.xml', 'pay.js', 'setup.exe', 'run.bat', 'go.ps1', 'x.hta', 'trailing.html. ',
    'photo.exe.', 'shortcut.lnk', 'script.vbs', 'program.jar']) {
    assert.throws(() => assertStorableName(name), StoredFileRefused, name);
  }
  for (const name of ['receipt.pdf', 'scan.jpeg', 'books.xlsx', 'statement.csv', 'notes.txt', 'no extension', 'html']) {
    assert.doesNotThrow(() => assertStorableName(name), name);
  }
});

// ---------------------------------------------------------------- SF-47 point 1: disk images by name and content

test('SF-47 (1): disk images are refused by name and by content', () => {
  for (const name of ['backup.iso', 'disk.img', 'drive.vhd', 'drive.vhdx', 'disk.vdi']) {
    refused(() => assertStorableUpload({ name, fileUrl: dataUrl('application/octet-stream', Buffer.from([1, 2, 3, 4])), mimeType: 'application/octet-stream' }), /Disk images/);
  }
  refused(() => assertStorableFile(dataUrl('application/octet-stream', isoImage())), /disk image/);
  refused(() => assertStorableFile(dataUrl('application/octet-stream', vhdImage())), /disk image/);
  refused(() => assertStorableFile(dataUrl('application/octet-stream', Buffer.concat([Buffer.from('vhdxfile'), Buffer.alloc(64)]))), /disk image/);
  // a disk image named as a harmless binary is still refused by its content
  refused(() => assertStorableUpload({ name: 'invoice.bin', fileUrl: dataUrl('application/octet-stream', isoImage()), mimeType: 'application/octet-stream' }), /disk image/);
});

// ---------------------------------------------------------------- SF-47 point 2: a zip is only listed, never unpacked

test('SF-47 (2): a zip is read only as a list of names and refused when unsafe, locked or unreadable', () => {
  assert.doesNotThrow(() => assertStorableUpload({ name: 'papers.zip', fileUrl: dataUrl('application/zip', ZIP_SAFE), mimeType: 'application/zip' }));
  for (const badName of ['setup.exe', 'run.js', 'invoice.lnk', 'notes.vbs', 'disk.iso', 'image.vhd', 'inner.zip', 'inner.7z', 'inner.rar']) {
    const zip = makeZip([{ name: 'ok/readme.txt', data: 'fine' }, { name: badName, data: 'x' }]);
    refused(() => assertStorableUpload({ name: 'papers.zip', fileUrl: dataUrl('application/zip', zip), mimeType: 'application/zip' }), /ZIP archive/);
  }
  const locked = makeZip([{ name: 'invoice.pdf', data: 'x', encrypted: true }]);
  refused(() => assertStorableUpload({ name: 'papers.zip', fileUrl: dataUrl('application/zip', locked), mimeType: 'application/zip' }), /password/);
  const unreadable = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
  refused(() => assertStorableUpload({ name: 'papers.zip', fileUrl: dataUrl('application/zip', unreadable), mimeType: 'application/zip' }), /cannot be read/);
  refused(() => assertStorableUpload({ name: 'papers.zip', fileUrl: dataUrl('application/zip', makeZip([{ name: '..\\evil.txt', data: 'x' }])), mimeType: 'application/zip' }), /path|ZIP archive/);
  refused(() => assertStorableUpload({ name: 'papers.zip', fileUrl: dataUrl('application/zip', makeZip([{ name: 'a.txt', data: 'x' }], { trailing: Buffer.from('PK\x03\x04') })), mimeType: 'application/zip' }), /cannot be read/);
  // a zip called .xlsx or .pdf with application/octet-stream is refused
  const zipWithExe = makeZip([{ name: 'setup.exe', data: 'x' }]);
  refused(() => assertStorableUpload({ name: 'books.xlsx', fileUrl: dataUrl('application/octet-stream', zipWithExe), mimeType: 'application/octet-stream' }), /ZIP archive/);
  refused(() => assertStorableUpload({ name: 'invoice.pdf', fileUrl: dataUrl('application/octet-stream', ZIP_SAFE), mimeType: 'application/octet-stream' }), /not a real PDF/);
});

// ---------------------------------------------------------------- SF-47 point 3: names must match real content

test('SF-47 (3): .pdf, .xlsx, .docx and pictures must really be those formats, whatever type is sent', () => {
  refused(() => assertStorableUpload({ name: 'invoice.pdf', fileUrl: dataUrl('application/octet-stream', ZIP_SAFE), mimeType: 'application/octet-stream' }), /not a real PDF/);
  refused(() => assertStorableUpload({ name: 'books.xlsx', fileUrl: dataUrl('application/octet-stream', makeZip([{ name: 'xl/workbook.xml', data: 'x' }])), mimeType: 'application/octet-stream' }), /not a real Excel workbook/);
  refused(() => assertStorableUpload({ name: 'letter.docx', fileUrl: dataUrl('application/pdf', PDF), mimeType: 'application/octet-stream' }), /not a real Word document/);
  refused(() => assertStorableUpload({ name: 'letter.docx', fileUrl: dataUrl('application/octet-stream', XLSX), mimeType: 'application/octet-stream' }), /not a real Word document/);
  refused(() => assertStorableUpload({ name: 'photo.png', fileUrl: dataUrl('application/octet-stream', JPEG), mimeType: 'application/octet-stream' }), /not a real PNG/);
  refused(() => assertStorableUpload({ name: 'photo.jpg', fileUrl: dataUrl('application/octet-stream', PNG), mimeType: 'application/octet-stream' }), /not a real JPG/);
  assert.doesNotThrow(() => assertStorableUpload({ name: 'invoice.pdf', fileUrl: dataUrl('application/octet-stream', PDF), mimeType: 'application/octet-stream' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'books.xlsx', fileUrl: dataUrl('application/octet-stream', XLSX), mimeType: 'application/octet-stream' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'letter.docx', fileUrl: dataUrl('application/octet-stream', DOCX), mimeType: 'application/octet-stream' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'photo.png', fileUrl: dataUrl('application/octet-stream', PNG), mimeType: 'application/octet-stream' }));
});

// ---------------------------------------------------------------- SF-47 point 4: .7z and .rar are refused

test('SF-47 (4): .7z and .rar are refused by name and by content because they cannot be looked into', () => {
  for (const name of ['files.7z', 'files.rar']) {
    refused(() => assertStorableUpload({ name, fileUrl: dataUrl('application/octet-stream', Buffer.from([1, 2, 3, 4])), mimeType: 'application/octet-stream' }), /Archives in/);
  }
  refused(() => assertStorableFile(dataUrl('application/octet-stream', Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 0]))), /\.7z format/);
  refused(() => assertStorableFile(dataUrl('application/octet-stream', Buffer.from('Rar!\x1a\x07\x00\x00', 'latin1'))), /\.rar format/);
});

// ---------------------------------------------------------------- SF-47 point 5: real Office, CSV and bank files stay allowed

test('SF-47 (5): real Office files, CSV and bank statement files stay allowed', () => {
  assert.doesNotThrow(() => assertStorableUpload({ name: 'books.xlsx', fileUrl: dataUrl('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', XLSX), mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'letter.docx', fileUrl: dataUrl('application/vnd.openxmlformats-officedocument.wordprocessingml.document', DOCX), mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'old.xls', fileUrl: dataUrl('application/vnd.ms-excel', xls()), mimeType: 'application/vnd.ms-excel' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'statement.csv', fileUrl: dataUrl('text/csv', 'date,amount\n2026-12-01,120.00\n'), mimeType: 'text/csv' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'statement.qif', fileUrl: dataUrl('application/octet-stream', '!Type:Bank\nD12/01/2026\nT-125.00\n^\n'), mimeType: 'application/octet-stream' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'statement.bai2', fileUrl: dataUrl('text/plain', '01,0000000001,0000000001,261201,1200,1,2,2,1/\n'), mimeType: 'text/plain' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'statement.ofx', fileUrl: dataUrl('application/octet-stream', '<?xml version="1.0"?>\n<OFX><BANKMSGSRSV1><STMTTRNRS><TRNUID>1</TRNUID></STMTTRNRS></BANKMSGSRSV1></OFX>'), mimeType: 'application/octet-stream' }));
});

// ---------------------------------------------------------------- SF-47 point 6: the end is checked too

test('SF-47 (6): a picture, PDF or archive with another file stuck behind it is refused', () => {
  const behind = makeZip([{ name: 'payload.exe', data: 'x' }]);
  refused(() => assertStorableUpload({ name: 'photo.png', fileUrl: dataUrl('image/png', Buffer.concat([PNG, behind])), mimeType: 'image/png' }), /another file attached/);
  refused(() => assertStorableUpload({ name: 'photo.jpg', fileUrl: dataUrl('image/jpeg', Buffer.concat([JPEG, behind])), mimeType: 'image/jpeg' }), /another file attached/);
  refused(() => assertStorableUpload({ name: 'photo.webp', fileUrl: dataUrl('image/webp', Buffer.concat([WEBP, behind])), mimeType: 'image/webp' }), /another file attached/);
  refused(() => assertStorableUpload({ name: 'anim.gif', fileUrl: dataUrl('image/gif', Buffer.concat([GIF, behind])), mimeType: 'image/gif' }), /another file attached/);
  refused(() => assertStorableUpload({ name: 'invoice.pdf', fileUrl: dataUrl('application/pdf', Buffer.concat([PDF, behind])), mimeType: 'application/pdf' }), /another file attached/);
  // a cut-short picture is refused too (the end marker is missing)
  refused(() => assertStorableUpload({ name: 'photo.png', fileUrl: dataUrl('image/png', PNG.subarray(0, PNG.length - 12)), mimeType: 'image/png' }), /incomplete/);
  // real files with the right end still pass
  assert.doesNotThrow(() => assertStorableUpload({ name: 'photo.png', fileUrl: dataUrl('image/png', PNG), mimeType: 'image/png' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'invoice.pdf', fileUrl: dataUrl('application/pdf', PDF), mimeType: 'application/pdf' }));
});

// ---------------------------------------------------------------- SF-47 point 7: HEIC, XLS and XLSX real content

test('SF-47 (7): .heic, .xls and .xlsx get a real content check', () => {
  assert.doesNotThrow(() => assertStorableUpload({ name: 'photo.heic', fileUrl: dataUrl('image/heic', HEIC), mimeType: 'image/heic' }));
  refused(() => assertStorableUpload({ name: 'photo.heic', fileUrl: dataUrl('image/heic', Buffer.concat([Buffer.from([0, 0, 0, 12]), Buffer.from('ftypavif'), Buffer.alloc(16)])), mimeType: 'image/heic' }), /HEIC/);
  assert.doesNotThrow(() => assertStorableUpload({ name: 'old.xls', fileUrl: dataUrl('application/vnd.ms-excel', xls()), mimeType: 'application/vnd.ms-excel' }));
  refused(() => assertStorableUpload({ name: 'old.xls', fileUrl: dataUrl('application/vnd.ms-excel', xls(false)), mimeType: 'application/vnd.ms-excel' }), /XLS/);
  assert.doesNotThrow(() => assertStorableUpload({ name: 'books.xlsx', fileUrl: dataUrl('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', XLSX), mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  refused(() => assertStorableUpload({ name: 'books.xlsx', fileUrl: dataUrl('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', makeZip([{ name: 'hello.txt', data: 'x' }])), mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), /Excel workbook/);
});

test('SF-47 (7): Gmail also refuses fake HEIC, XLS and XLSX and keeps the real ones', async () => {
  const oldKey = process.env.COMPOSIO_API_KEY;
  const oldConfig = process.env.COMPOSIO_GMAIL_AUTH_CONFIG_ID;
  process.env.COMPOSIO_API_KEY = 'test-composio-key';
  process.env.COMPOSIO_GMAIL_AUTH_CONFIG_ID = 'ac_sf47';
  const files: Record<string, Buffer> = {
    'bad.xlsx': makeZip([{ name: 'hello.txt', data: 'x' }]),
    'good.xlsx': XLSX,
    'bad.xls': xls(false),
    'good.xls': xls(),
    'bad.heic': Buffer.concat([Buffer.from('notheic'), Buffer.alloc(13_000, 1)]),
    'good.heic': heic(13_000),
  };
  const attachments = Object.keys(files).map((name, index) => {
    const ext = name.split('.').pop();
    const mimeType = ext === 'heic' ? 'image/heic' : ext === 'xls' ? 'application/vnd.ms-excel' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    return { attachmentId: name, filename: name, mimeType, partId: String(index) };
  });
  setComposioFetchForTests(async (input, init) => {
    if (input.includes('/connected_accounts/ca_sf47')) {
      return Response.json({ id: 'ca_sf47', status: 'ACTIVE', user_id: 'lf_ws_sf47', toolkit: { slug: 'gmail' }, auth_config: { id: 'ac_sf47' } });
    }
    if (input.endsWith('GMAIL_FETCH_EMAILS')) {
      return Response.json({ successful: true, data: { messages: [{ messageId: 'm1', messageTimestamp: '2026-12-01T10:00:00Z', attachmentList: attachments }] } });
    }
    if (input.endsWith('GMAIL_GET_ATTACHMENT')) {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { arguments?: { attachment_id?: string } }) : {};
      const id = String(body.arguments?.attachment_id);
      return Response.json({ successful: true, data: { file: { name: id, s3url: `https://files.example/${id}` } } });
    }
    if (input.startsWith('https://files.example/')) return new Response(new Uint8Array(files[input.split('/').pop()!]));
    return Response.json({ error: { message: 'unexpected' } }, { status: 500 });
  });
  try {
    const connection = { id: 'conn_sf47', workspaceId: 'ws_sf47', provider: 'gmail', metadata: {} } as never;
    const credentials = { extra: { composioConnectedAccountId: 'ca_sf47' } } as never;
    const page = await createGmailComposioSyncAdapter().pullPage({ db: {} as never, connection, credentials, cursor: null, pageSize: 10 });
    assert.deepEqual(page.records.map(r => String((r.input as { name: string }).name)).sort(), ['good.heic', 'good.xls', 'good.xlsx']);
  } finally {
    setComposioFetchForTests(null);
    if (oldKey === undefined) delete process.env.COMPOSIO_API_KEY; else process.env.COMPOSIO_API_KEY = oldKey;
    if (oldConfig === undefined) delete process.env.COMPOSIO_GMAIL_AUTH_CONFIG_ID; else process.env.COMPOSIO_GMAIL_AUTH_CONFIG_ID = oldConfig;
  }
});

// ---------------------------------------------------------------- SF-47 point 8: PDF script, program and embedded files

test('SF-47 (8): a PDF that runs a script, starts a program or carries a non-XML file is refused; e-invoice XML stays allowed', () => {
  refused(() => assertStorableUpload({ name: 'invoice.pdf', fileUrl: dataUrl('application/pdf', pdfWithScript()), mimeType: 'application/pdf' }), /runs a script/);
  refused(() => assertStorableUpload({ name: 'invoice.pdf', fileUrl: dataUrl('application/pdf', pdfWithLaunch()), mimeType: 'application/pdf' }), /starts a program/);
  // script hidden in a compressed object stream is found too
  const scriptObject = zlib.deflateSync(Buffer.from('1 0 obj << /S /JavaScript /JS (app.alert(1)) >> endobj'));
  const compressed = Buffer.concat([
    Buffer.from('%PDF-1.4\n2 0 obj << /Type /ObjStm /Filter /FlateDecode >>\nstream\n'),
    scriptObject,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ]);
  refused(() => assertStorableUpload({ name: 'invoice.pdf', fileUrl: dataUrl('application/pdf', compressed), mimeType: 'application/pdf' }), /runs a script/);
  // a non-XML embedded file (a program inside) is refused
  refused(() => assertStorableUpload({
    name: 'invoice.pdf',
    fileUrl: dataUrl('application/pdf', pdfWithEmbeddedFile('/application#2Foctet-stream', 'setup.exe', Buffer.from('MZ fake'))),
    mimeType: 'application/pdf',
  }), /carries files inside/);
  // a normal e-invoice PDF with its XML inside stays allowed
  const eInvoice = pdfWithEmbeddedFile('/text#2Fxml', 'factur-x.xml', Buffer.from('<?xml version="1.0"?><Invoice/>'));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'e-invoice.pdf', fileUrl: dataUrl('application/pdf', eInvoice), mimeType: 'application/pdf' }));
});

// ---------------------------------------------------------------- SF-47 point 9: one shared check for every way in

test('SF-47 (9): upload, supplier link, Gmail, connected apps and the inbox all call the same shared check', async () => {
  const paths = [
    'src/server/commands/attachments.ts',
    'src/server/services/vendorUploadService.ts',
    'src/server/integrations/gmailComposioService.ts',
    'src/server/commands/documents.ts',
    'src/server/integrations/evidenceIntake.ts',
  ];
  for (const path of paths) {
    const source = fs.readFileSync(path, 'utf8');
    assert.match(source, /assertStorableUpload\(/, `${path} must call the shared stored-file check`);
  }
  assert.equal(documentSaveCommand.apiKeyScope, 'write:transactions', 'connected apps call document.save through the API key route');

  // Upload: the real document.save command refuses a fake .xlsx
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId);
  const badXlsx = { name: 'books.xlsx', fileUrl: dataUrl('application/octet-stream', makeZip([{ name: 'hello.txt', data: 'x' }])), mimeType: 'application/octet-stream' };
  const upload = await runRegisteredCommand(fakeRequest(owner, badXlsx), {
    definition: documentSaveCommand, workspaceId, input: badXlsx,
  }, runnerDependencies(db));
  assert.equal(upload.ok, false);
  if (!upload.ok) { assert.equal(upload.status, 400); assert.match(upload.message, /Excel workbook/); }
  assert.equal(db.entries('documents').length, 0);

  // Connected apps: the same command through an API-key user
  const apiUser = { ...owner, developerWorkspaceId: workspaceId, usedApiKeyId: 'lf_id_ws_sf47_0123456789abcdef' } as RequestUser;
  const viaApp = await runRegisteredCommand(fakeRequest(apiUser, badXlsx), {
    definition: documentSaveCommand, workspaceId, input: badXlsx,
  }, runnerDependencies(db));
  assert.equal(viaApp.ok, false);
  if (!viaApp.ok) { assert.equal(viaApp.status, 400); assert.match(viaApp.message, /Excel workbook/); }
  assert.equal(db.entries('documents').length, 0);

  // Supplier link: a PDF with a script is refused before anything is written
  await assert.rejects(
    receiveVendorUpload({} as never, { id: 'link_sf47', workspaceId: 'ws_sf47', vendorId: 'vendor_sf47' } as never,
      { fileName: 'invoice.pdf', fileUrl: dataUrl('application/pdf', pdfWithScript()) }, new Date()),
    (err: unknown) => err instanceof VendorUploadError && err.status === 415 && /runs a script/.test(err.message),
  );

  // E-mail inbox: bill.create with a receipt PDF that has a script is refused
  const inboxDb = new MemoryDb();
  seedWorkspace(inboxDb, 'ws_inbox_sf47', { currency: 'USD', defaultCurrency: 'USD' });
  const scriptBytes = pdfWithScript();
  const billInput = {
    bill: buildEmailStagedDraftBill({
      vendorId: 'ws_inbox_sf47_v1', vendorName: 'CloudHost Inc', currency: 'USD',
      amountCents: 12_500, taxAmountCents: 0, date: '2026-11-20', receiptDocId: '',
    }),
    emailReceipt: {
      name: 'receipt.pdf', mimeType: 'application/pdf' as const, sizeBytes: scriptBytes.length,
      fileUrl: dataUrl('application/pdf', scriptBytes), messageId: '<sf47@example.test>',
    },
  };
  const inbox = await runRegisteredCommand(fakeRequest(owner, billInput), {
    definition: billCreateCommand, workspaceId: 'ws_inbox_sf47', input: billInput,
  }, runnerDependencies(inboxDb));
  assert.equal(inbox.ok, false);
  if (!inbox.ok) { assert.equal(inbox.status, 400); assert.match(inbox.message, /runs a script/); }
  assert.equal(inboxDb.entries('bills').length, 0, 'no draft bill is saved for a refused receipt');
  assert.equal(inboxDb.entries('documents').length, 0, 'no document is saved for a refused receipt');
});

// ---------------------------------------------------------------- SF-47 point 10: Vault raw link downloads, never opens as a page

test('SF-47 coverage: disk images, programs and ZIP edge cases are refused or accepted for real reasons', () => {
  // More disk-image signatures: UDF at 0x10000, GPT, FAT, MBR, plus the .dmg name.
  const udf = Buffer.alloc(0x10006, 0);
  Buffer.from('BEA01').copy(udf, 0x10001);
  refused(() => assertStorableFile(dataUrl('application/octet-stream', udf)), /disk image \(ISO\/UDF\)/);
  const gpt = Buffer.alloc(520, 0);
  Buffer.from('EFI PART').copy(gpt, 512);
  refused(() => assertStorableFile(dataUrl('application/octet-stream', gpt)), /GPT disk image/);
  const fat = Buffer.alloc(512, 0);
  Buffer.from('MSDOS5.0').copy(fat, 3);
  fat[510] = 0x55; fat[511] = 0xaa;
  refused(() => assertStorableFile(dataUrl('application/octet-stream', fat)), /disk image/);
  const mbr = Buffer.alloc(512, 0);
  mbr[446 + 4] = 0x83;
  mbr.writeUInt32LE(1, 446 + 8);
  mbr.writeUInt32LE(1, 446 + 12);
  mbr[510] = 0x55; mbr[511] = 0xaa;
  refused(() => assertStorableFile(dataUrl('application/octet-stream', mbr)), /MBR disk image/);
  refused(() => assertStorableUpload({ name: 'mac.dmg', fileUrl: dataUrl('application/octet-stream', Buffer.from([1, 2, 3, 4])), mimeType: 'application/octet-stream' }), /Disk images/);
  // Mach-O and universal program headers.
  for (const magic of [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe]) {
    const b = Buffer.alloc(16, 0);
    b.writeUInt32BE(magic, 0);
    refused(() => assertStorableFile(dataUrl('application/octet-stream', b)), /Programs/);
  }
  // The original ZIP signatures: empty (PK0506) and spanned (PK0708).
  assert.doesNotThrow(() => assertStorableUpload({ name: 'empty.zip', fileUrl: dataUrl('application/zip', makeZip([])), mimeType: 'application/zip' }));
  refused(() => assertStorableUpload({ name: 'broken.xlsx', fileUrl: dataUrl('application/octet-stream', Buffer.concat([Buffer.from([0x50, 0x4b, 0x07, 0x08]), Buffer.alloc(30)])), mimeType: 'application/octet-stream' }), /cannot be read/);
  // Every unreadable-archive extension inside a ZIP is refused, not only the common ones.
  for (const badName of ['packed.cab', 'old.lzh', 'old.arj', 'old.z', 'old.lz', 'old.lzma', 'old.zst', 'installer.pkg']) {
    const zip = makeZip([{ name: `files/${badName}`, data: 'x' }]);
    refused(() => assertStorableUpload({ name: 'bundle.zip', fileUrl: dataUrl('application/zip', zip), mimeType: 'application/zip' }), /ZIP archive/);
  }
  // UTF-8 names and a ZIP64 archive are read properly.
  const utf8Zip = makeZip([{ name: 'фактура.txt', data: 'ok', utf8: true }]);
  assert.doesNotThrow(() => assertStorableUpload({ name: 'scan.zip', fileUrl: dataUrl('application/zip', utf8Zip), mimeType: 'application/zip' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'scan.zip', fileUrl: dataUrl('application/x-zip-compressed', zip64WithOneEntry()), mimeType: 'application/x-zip-compressed' }));
  refused(() => assertStorableUpload({ name: 'broken.zip', fileUrl: dataUrl('application/zip', Buffer.from([0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), mimeType: 'application/zip' }), /cannot be read/);
  // Declared 7z/rar MIME types and the remaining Office/ODF MIME kinds.
  refused(() => assertStorableUpload({ name: 'archive.bin', fileUrl: dataUrl('application/octet-stream', Buffer.from([1, 2, 3])), mimeType: 'application/x-7z-compressed' }), /says it is 7Z/);
  refused(() => assertStorableUpload({ name: 'archive.bin', fileUrl: dataUrl('application/octet-stream', Buffer.from([1, 2, 3])), mimeType: 'application/vnd.rar' }), /says it is RAR/);
  const pptx = makeZip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: 'ppt/presentation.xml', data: '<p:presentation/>' }]);
  const ods = makeZip([{ name: 'mimetype', data: 'application/vnd.oasis.opendocument.spreadsheet' }, { name: 'content.xml', data: '<office/>' }]);
  const odt = makeZip([{ name: 'mimetype', data: 'application/vnd.oasis.opendocument.text' }, { name: 'content.xml', data: '<office/>' }]);
  const odp = makeZip([{ name: 'mimetype', data: 'application/vnd.oasis.opendocument.presentation' }, { name: 'content.xml', data: '<office/>' }]);
  assert.doesNotThrow(() => assertStorableUpload({ name: 'slides.pptx', fileUrl: dataUrl('application/vnd.openxmlformats-officedocument.presentationml.presentation', pptx), mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'sheet.ods', fileUrl: dataUrl('application/vnd.oasis.opendocument.spreadsheet', ods), mimeType: 'application/vnd.oasis.opendocument.spreadsheet' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'note.odt', fileUrl: dataUrl('application/vnd.oasis.opendocument.text', odt), mimeType: 'application/vnd.oasis.opendocument.text' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'deck.odp', fileUrl: dataUrl('application/vnd.oasis.opendocument.presentation', odp), mimeType: 'application/vnd.oasis.opendocument.presentation' }));
  refused(() => assertStorableUpload({ name: 'slides.pptx', fileUrl: dataUrl('application/octet-stream', XLSX), mimeType: 'application/octet-stream' }), /PPTX/);
  refused(() => assertStorableUpload({ name: 'sheet.ods', fileUrl: dataUrl('application/octet-stream', XLSX), mimeType: 'application/octet-stream' }), /ODS/);
  refused(() => assertStorableFile(dataUrl('application/vnd.oasis.opendocument.text', XLSX)), /ODT/);
  refused(() => assertStorableFile(dataUrl('application/vnd.oasis.opendocument.presentation', XLSX)), /ODP/);
  // Other MIME aliases and old Word documents.
  assert.doesNotThrow(() => assertStorableFile(dataUrl('image/jpg', JPEG), 'image/jpg'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('image/heif', HEIC), 'image/heif'));
  const doc = Buffer.concat([OLE_HEADER, Buffer.alloc(32)]);
  assert.doesNotThrow(() => assertStorableUpload({ name: 'old.doc', fileUrl: dataUrl('application/msword', doc), mimeType: 'application/msword' }));
  refused(() => assertStorableFile(dataUrl('application/msword', JPEG), 'application/msword'), /says it is DOC/);
  refused(() => assertStorableFile(dataUrl('application/vnd.ms-excel', JPEG), 'application/vnd.ms-excel'), /says it is XLS/);
  refused(() => assertStorableUpload({ name: 'old.doc', fileUrl: dataUrl('application/octet-stream', XLSX), mimeType: 'application/octet-stream' }), /not a real DOC/);
});

test('SF-47 coverage: image endings, HEIC boxes and XLS variants are checked completely', () => {
  // A PNG whose first chunk is not IHDR, and one with an impossible chunk length.
  refused(() => assertStorableUpload({ name: 'bad.png', fileUrl: dataUrl('image/png', Buffer.concat([PNG.subarray(0, 8), pngChunk('tEXt', Buffer.from('x')), pngChunk('IEND', Buffer.alloc(0))])), mimeType: 'image/png' }), /incomplete/);
  const hugeChunk = Buffer.alloc(16, 0);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(hugeChunk, 0);
  hugeChunk.writeUInt32BE(0xffffffff, 8);
  Buffer.from('IHDR').copy(hugeChunk, 12);
  refused(() => assertStorableUpload({ name: 'bad.png', fileUrl: dataUrl('image/png', hugeChunk), mimeType: 'image/png' }), /incomplete/);
  // JPEG allows whitespace after EOI, but refuses a cut-short file.
  assert.doesNotThrow(() => assertStorableUpload({ name: 'photo.jpg', fileUrl: dataUrl('image/jpeg', Buffer.concat([JPEG, Buffer.from(' \r\n\t')])), mimeType: 'image/jpeg' }));
  refused(() => assertStorableUpload({ name: 'photo.jpg', fileUrl: dataUrl('image/jpeg', JPEG.subarray(0, JPEG.length - 2)), mimeType: 'image/jpeg' }), /incomplete/);
  // GIF 87a and a GIF without its trailer.
  const gif87 = Buffer.concat([Buffer.from('GIF87a'), Buffer.from([0, 0, 0, 0, 0, 0, 0, 0x3b])]);
  assert.doesNotThrow(() => assertStorableUpload({ name: 'old.gif', fileUrl: dataUrl('image/gif', gif87), mimeType: 'image/gif' }));
  refused(() => assertStorableUpload({ name: 'bad.gif', fileUrl: dataUrl('image/gif', gif87.subarray(0, gif87.length - 1)), mimeType: 'image/gif' }), /incomplete/);
  // WebP size mismatch and a too-short header.
  refused(() => assertStorableUpload({ name: 'bad.webp', fileUrl: dataUrl('image/webp', WEBP.subarray(0, 12)), mimeType: 'image/webp' }), /incomplete|attached/);
  refused(() => assertStorableUpload({ name: 'bad.webp', fileUrl: dataUrl('image/webp', Buffer.concat([WEBP, Buffer.from([1])])), mimeType: 'image/webp' }), /attached/);
  // HEIC boxes: 64-bit extended size, size 0 to the end, too-small and too-large boxes, and a short tail.
  const ftyp = heicBox('ftyp', Buffer.concat([Buffer.from('heic'), Buffer.alloc(4), Buffer.from('mif1heic')]));
  const ext = Buffer.alloc(16);
  ext.writeUInt32BE(1, 0);
  ext.write('free', 4, 'latin1');
  ext.writeBigUInt64BE(16n, 8);
  assert.doesNotThrow(() => assertStorableUpload({ name: 'ext.heic', fileUrl: dataUrl('image/heic', Buffer.concat([ftyp, ext])), mimeType: 'image/heic' }));
  const extTooBig = Buffer.alloc(16);
  extTooBig.writeUInt32BE(1, 0);
  extTooBig.write('free', 4, 'latin1');
  extTooBig.writeBigUInt64BE(999n, 8);
  refused(() => assertStorableUpload({ name: 'bad.heic', fileUrl: dataUrl('image/heic', Buffer.concat([ftyp, extTooBig])), mimeType: 'image/heic' }), /incomplete/);
  const zeroBox = Buffer.alloc(8);
  zeroBox.write('free', 4, 'latin1');
  assert.doesNotThrow(() => assertStorableUpload({ name: 'zero.heic', fileUrl: dataUrl('image/heic', Buffer.concat([ftyp, zeroBox])), mimeType: 'image/heic' }));
  const tinyBox = Buffer.alloc(8);
  tinyBox.writeUInt32BE(4, 0);
  tinyBox.write('free', 4, 'latin1');
  refused(() => assertStorableUpload({ name: 'bad.heic', fileUrl: dataUrl('image/heic', Buffer.concat([ftyp, tinyBox])), mimeType: 'image/heic' }), /attached|incomplete/);
  const bigBox = Buffer.alloc(8);
  bigBox.writeUInt32BE(100, 0);
  bigBox.write('free', 4, 'latin1');
  refused(() => assertStorableUpload({ name: 'bad.heic', fileUrl: dataUrl('image/heic', Buffer.concat([ftyp, bigBox])), mimeType: 'image/heic' }), /attached|incomplete/);
  refused(() => assertStorableUpload({ name: 'bad.heic', fileUrl: dataUrl('image/heic', Buffer.concat([ftyp, Buffer.alloc(4)])), mimeType: 'image/heic' }), /incomplete/);
  refused(() => assertStorableUpload({ name: 'bad.heic', fileUrl: dataUrl('image/heic', Buffer.from('heic')), mimeType: 'image/heic' }), /HEIC/);
  // XLS accepts both version 9 and 12 and either Workbook or Book, but rejects a wrong version.
  const xlsVariant = (version: number, marker: string | null): Buffer => {
    const b = Buffer.alloc(1024, 0);
    OLE_HEADER.copy(b, 0);
    b[28] = 0xfe; b[29] = 0xff;
    b.writeUInt16LE(version, 30);
    if (marker) Buffer.from(marker, 'utf16le').copy(b, 512);
    return b;
  };
  assert.doesNotThrow(() => assertStorableUpload({ name: 'old.xls', fileUrl: dataUrl('application/vnd.ms-excel', xlsVariant(12, 'Book')), mimeType: 'application/vnd.ms-excel' }));
  refused(() => assertStorableUpload({ name: 'old.xls', fileUrl: dataUrl('application/vnd.ms-excel', xlsVariant(8, 'Workbook')), mimeType: 'application/vnd.ms-excel' }), /XLS/);
  refused(() => assertStorableFile(dataUrl('application/vnd.ms-excel', OLE_HEADER), 'application/vnd.ms-excel'), /XLS/);
  refused(() => assertStorableFile(dataUrl('application/vnd.ms-excel', OLE_HEADER), 'application/vnd.ms-excel', 'broken.xls'), /broken\.xls/);
  // Pictures and PDFs recognised only by their bytes still get their deep checks.
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/octet-stream', PNG)));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/octet-stream', JPEG)));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/octet-stream', WEBP)));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/octet-stream', GIF)));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/octet-stream', HEIC)));
  refused(() => assertStorableFile(dataUrl('application/octet-stream', pdfWithScript())), /runs a script/);
  refused(() => assertStorableFile(dataUrl('application/pdf', Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer\n'))), /incomplete|attached/);
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', Buffer.concat([PDF, Buffer.from(' \r\n\t\0')]))));
});

test('SF-47 coverage: PDF object scanning is plain and safe, with XML embedded files checked correctly', () => {
  // Many repetitions of "0" and malformed object-like text must finish quickly and change nothing.
  const longZeros = '0'.repeat(120_000);
  const weird = Buffer.from(`%PDF-1.4\n% ${longZeros}\n`
    + 'xobj\n obj\n0  obj\n011 obj\n1 obj\n0 1obj\n7 8obj\nendstream\n'
    + '9 10 11 obj /EmbeddedFile /Subtype /text#2Fxml endobjX endobj\n%%EOF\n');
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', weird), 'application/pdf'));
  // A compressed XML e-invoice is unpacked and allowed.
  const xml = Buffer.from('<?xml version="1.0"?><Invoice/>', 'utf8');
  const flate = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj << /Type /Filespec /F (factur-x.xml) /EF << /F 2 0 R >> >> endobj\n'
      + '2 0 obj << /Type /EmbeddedFile /Subtype /application#2Fxml /Filter /FlateDecode >>\nstream\r\n'),
    zlib.deflateSync(xml),
    Buffer.from('\r\nendstream\nendobj\n%%EOF\n'),
  ]);
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', flate), 'application/pdf'));
  // An XML-labelled embedded stream that is not XML, an invalid Flate stream, or an embedded object without endobj is refused.
  const notXml = pdfWithEmbeddedFile('/text#2Fxml', 'fake.xml', Buffer.from('MZ not xml'));
  refused(() => assertStorableFile(dataUrl('application/pdf', notXml), 'application/pdf'), /carries files inside/);
  const badFlate = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj << /Type /EmbeddedFile /Subtype /text#2Fxml /Filter /FlateDecode >>\nstream\n'),
    Buffer.from('not deflate bytes'),
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ]);
  refused(() => assertStorableFile(dataUrl('application/pdf', badFlate), 'application/pdf'), /carries files inside/);
  refused(() => assertStorableFile(dataUrl('application/pdf', Buffer.from('%PDF-1.4\n1 0 obj << /Type /EmbeddedFile /Subtype /text#2Fxml >>\n%%EOF\n')), 'application/pdf'), /carries files inside/);
  // An XML-labelled embedded object with no stream is allowed.
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', Buffer.from('%PDF-1.4\n1 0 obj << /Type /EmbeddedFile /Subtype /text#2Fxml >> endobj\n%%EOF\n')), 'application/pdf'));
});

test('SF-47 (10): the Vault raw link downloads the file and says why', () => {
  const vault = fs.readFileSync('src/components/forensics/Vault.tsx', 'utf8');
  assert.match(vault, /href=\{downloadUrl\}\s+download=\{selectedDoc\.name\}[\s\S]{0,700}words\('vault\.raw'\)/, 'the raw link downloads the file');
  assert.match(vault, /vault\.rawDownloadOnly/, 'the drawer says stored files are downloaded, never opened as a page');
});

// ---------------------------------------------------------------- AI #1 review of 28 Dec: points A1 and 3 to 11

function pdfWithStream(dict: string, bytes: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(`%PDF-1.4\n1 0 obj << ${dict} >>\nstream\n`),
    bytes,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ]);
}

test('SF-47 (A1): a small PDF with many large unpacked parts stays inside a small memory limit and is refused over the total limit', () => {
  const script = [
    "import zlib from 'node:zlib';",
    "import { assertStorableFile, StoredFileRefused } from './src/server/services/storedFileCheck.ts';",
    "const compressed = zlib.deflateSync(Buffer.alloc(7_000_000, 0x20));",
    "const parts = [Buffer.from('%PDF-1.4\\n')];",
    "for (let i = 0; i < 60; i++) parts.push(Buffer.from((i + 1) + ' 0 obj << /Type /ObjStm /Filter /FlateDecode >>\\nstream\\n'), compressed, Buffer.from('\\nendstream\\nendobj\\n'));",
    "parts.push(Buffer.from('%%EOF\\n'));",
    "const bytes = Buffer.concat(parts);",
    "const url = 'data:application/pdf;base64,' + bytes.toString('base64');",
    "try { assertStorableFile(url, 'application/pdf', 'many.pdf'); console.log('KEPT'); }",
    "catch (err) { console.log(err instanceof StoredFileRefused ? 'REFUSED:' + err.message : 'ERROR:' + err); }",
  ].join('\n');
  const result = runStoredFileChild(script);
  assert.equal(result.status, 0, `child failed or ran out of memory: ${result.stderr || result.stdout}`);
  assert.match(result.stdout, /REFUSED:.*too much unpacked/);
});

test('SF-47 (A2): PDF object scanning stays fast on a pathological object list', () => {
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /EmbeddedFile /Subtype /text#2Fxml >> endobj\n% ' + '0'.repeat(120_000) + '\n%%EOF\n');
  const started = process.hrtime.bigint();
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', pdf), 'application/pdf'));
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(ms < 1000, `PDF object scanning took ${ms.toFixed(1)} ms, limit 1000 ms`);
});

test('SF-47 (3): JPEG, GIF and PDF cannot hide a ZIP behind the file and add the end mark again', () => {
  const behind = makeZip([{ name: 'payload.exe', data: 'x' }]);
  refused(() => assertStorableUpload({ name: 'photo.jpg', fileUrl: dataUrl('image/jpeg', Buffer.concat([JPEG, behind, Buffer.from([0xff, 0xd9])])), mimeType: 'image/jpeg' }), /another file attached/);
  refused(() => assertStorableUpload({ name: 'anim.gif', fileUrl: dataUrl('image/gif', Buffer.concat([GIF, behind, Buffer.from([0x3b])])), mimeType: 'image/gif' }), /another file attached/);
  refused(() => assertStorableUpload({ name: 'invoice.pdf', fileUrl: dataUrl('application/pdf', Buffer.concat([PDF, behind, Buffer.from('%%EOF\n')])), mimeType: 'application/pdf' }), /another file attached/);
  const zipEndRecord = Buffer.concat([Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(18)]);
  refused(() => assertStorableFile(dataUrl('application/pdf', Buffer.concat([PDF, zipEndRecord]))), /another file attached|incomplete/);
});

test('SF-47 (4): PDF names with #xx codes are decoded before matching', () => {
  refused(() => assertStorableFile(dataUrl('application/pdf', Buffer.from('%PDF-1.4\n1 0 obj << /S /J#61vaScript >> endobj\n%%EOF\n')), 'application/pdf'), /runs a script/);
  refused(() => assertStorableFile(dataUrl('application/pdf', Buffer.from('%PDF-1.4\n1 0 obj << /OpenAction << /S /L#61unch /F (calc.exe) >> >> endobj\n%%EOF\n')), 'application/pdf'), /runs a script|starts a program/);
});

test('SF-47 (5): a script behind more than 8 MB of blanks, packed twice, or in an unreadable ObjStm is refused', () => {
  const script = Buffer.from('1 0 obj << /S /JavaScript /JS (app.alert(1)) >> endobj');
  const blanked = zlib.deflateSync(Buffer.concat([Buffer.alloc(8_500_000, 0x20), script]));
  refused(() => assertStorableFile(dataUrl('application/pdf', pdfWithStream('/Type /ObjStm /Filter /FlateDecode', blanked)), 'application/pdf'), /runs a script/);
  const hex = Buffer.from(zlib.deflateSync(script).toString('hex') + '>', 'latin1');
  refused(() => assertStorableFile(dataUrl('application/pdf', pdfWithStream('/Type /ObjStm /Filter [ /ASCIIHexDecode /FlateDecode ]', hex)), 'application/pdf'), /runs a script/);
  refused(() => assertStorableFile(dataUrl('application/pdf', pdfWithStream('/Type /ObjStm /Filter /FlateDecode', Buffer.from('not deflate bytes'))), 'application/pdf'), /object stream|unpack/);
});

test('SF-47 (6): macro-enabled Office names and vbaProject.bin in any Office file are refused', () => {
  for (const name of ['books.xlsm', 'letter.docm', 'slides.pptm']) {
    refused(() => assertStorableUpload({ name, fileUrl: dataUrl('application/octet-stream', XLSX), mimeType: 'application/octet-stream' }), /macro/i);
  }
  const xlsxWithMacro = makeZip([
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: 'xl/workbook.xml', data: '<workbook/>' },
    { name: 'xl/vbaProject.bin', data: 'macro' },
  ]);
  refused(() => assertStorableUpload({ name: 'books.xlsx', fileUrl: dataUrl('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsxWithMacro), mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), /macro/i);
  const docxWithMacro = makeZip([
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: 'word/document.xml', data: '<w:document/>' },
    { name: 'word/vbaProject.bin', data: 'macro' },
  ]);
  refused(() => assertStorableUpload({ name: 'letter.docx', fileUrl: dataUrl('application/vnd.openxmlformats-officedocument.wordprocessingml.document', docxWithMacro), mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), /macro/i);
});

test('SF-47 (7): a ZIP local file name must match its central directory name', () => {
  const mismatch = makeZip([{ name: 'a.txt', data: 'ok', localName: 'a.exe' }]);
  refused(() => assertStorableUpload({ name: 'scan.zip', fileUrl: dataUrl('application/zip', mismatch), mimeType: 'application/zip' }), /cannot be read|ZIP archive/);
  const same = makeZip([{ name: 'a.txt', data: 'ok', localName: 'a.txt' }]);
  assert.doesNotThrow(() => assertStorableUpload({ name: 'scan.zip', fileUrl: dataUrl('application/zip', same), mimeType: 'application/zip' }));
});

test('SF-47 (8): a .csv or .txt sent as application/vnd.ms-excel is text and stays allowed', () => {
  assert.doesNotThrow(() => assertStorableUpload({ name: 'statement.csv', fileUrl: dataUrl('application/vnd.ms-excel', 'Date,Amount\n2026-12-01,120.00\n'), mimeType: 'application/vnd.ms-excel' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'notes.txt', fileUrl: dataUrl('application/vnd.ms-excel', 'just notes\n'), mimeType: 'application/vnd.ms-excel' }));
  refused(() => assertStorableUpload({ name: 'old.xls', fileUrl: dataUrl('application/vnd.ms-excel', 'Date,Amount\n'), mimeType: 'application/vnd.ms-excel' }), /XLS/);
  refused(() => assertStorableUpload({ name: 'statement.csv', fileUrl: dataUrl('application/vnd.ms-excel', 'a,b\n<script>x()</script>'), mimeType: 'application/vnd.ms-excel' }), /web page or a script/);
});

test('SF-47 (9): the known Samsung SEFT and Pixel ftyp tails are allowed after a photo; other tails are refused', () => {
  const seft = samsungTail();
  assert.doesNotThrow(() => assertStorableUpload({ name: 'receipt.jpg', fileUrl: dataUrl('image/jpeg', Buffer.concat([JPEG, seft])), mimeType: 'image/jpeg' }));
  const film = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(12)]);
  assert.doesNotThrow(() => assertStorableUpload({ name: 'receipt.jpg', fileUrl: dataUrl('image/jpeg', Buffer.concat([JPEG, film])), mimeType: 'image/jpeg' }));
  refused(() => assertStorableUpload({ name: 'receipt.jpg', fileUrl: dataUrl('image/jpeg', Buffer.concat([JPEG, Buffer.from('EVIL')])), mimeType: 'image/jpeg' }), /another file attached/);
});

test('SF-47 (10): up to 1,024 bytes of plain text after a PDF end marker are allowed', () => {
  const pdfNoNewline = PDF.subarray(0, PDF.length - 1);
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', Buffer.concat([PDF, Buffer.from('\n% served by web.example\nmail footer\n')])), 'application/pdf'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', Buffer.concat([pdfNoNewline, Buffer.alloc(1024, 0x20)])), 'application/pdf'));
  refused(() => assertStorableFile(dataUrl('application/pdf', Buffer.concat([pdfNoNewline, Buffer.alloc(1025, 0x20)])), 'application/pdf'), /another file attached|incomplete/);
  refused(() => assertStorableFile(dataUrl('application/pdf', Buffer.concat([PDF, Buffer.from([0x01, 0x02])])), 'application/pdf'), /another file attached|incomplete/);
});

test('SF-47 (11): fillable forms with SubmitForm and ImportData are allowed; scripts stay refused', () => {
  const form = Buffer.from('%PDF-1.7\n1 0 obj << /AcroForm << /Fields [] /DR << >> >> >> endobj\n2 0 obj << /S /SubmitForm /F (https://example.test/submit) >> endobj\n3 0 obj << /S /ImportData >> endobj\n%%EOF\n');
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', form), 'application/pdf', 'form.pdf'));
  refused(() => assertStorableFile(dataUrl('application/pdf', pdfWithScript()), 'application/pdf'), /runs a script/);
});

test('SF-47 (6): ZIP Unicode path extra fields must match the entry name in both headers', () => {
  const name = 'invoice.txt';
  const bothSame = makeZip([{ name, data: 'ok', centralExtra: unicodePathExtra(name), localExtra: unicodePathExtra(name) }]);
  assert.doesNotThrow(() => assertStorableUpload({ name: 'scan.zip', fileUrl: dataUrl('application/zip', bothSame), mimeType: 'application/zip' }));
  const centralOnlySame = makeZip([{ name, data: 'ok', centralExtra: unicodePathExtra(name) }]);
  assert.doesNotThrow(() => assertStorableUpload({ name: 'scan.zip', fileUrl: dataUrl('application/zip', centralOnlySame), mimeType: 'application/zip' }));
  const centralBad = makeZip([{ name, data: 'ok', centralExtra: unicodePathExtra('invoice.cmd') }]);
  refused(() => assertStorableUpload({ name: 'scan.zip', fileUrl: dataUrl('application/zip', centralBad), mimeType: 'application/zip' }), /cannot be read|ZIP archive/);
  const localBad = makeZip([{ name, data: 'ok', localExtra: unicodePathExtra('invoice.cmd') }]);
  refused(() => assertStorableUpload({ name: 'scan.zip', fileUrl: dataUrl('application/zip', localBad), mimeType: 'application/zip' }), /cannot be read|ZIP archive/);
  const headersDiffer = makeZip([{ name, data: 'ok', centralExtra: unicodePathExtra(name), localExtra: unicodePathExtra('invoice.cmd') }]);
  refused(() => assertStorableUpload({ name: 'scan.zip', fileUrl: dataUrl('application/zip', headersDiffer), mimeType: 'application/zip' }), /cannot be read|ZIP archive/);
});

test('SF-47 (5): document.save checks the document workspace before reading a foreign file name', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId);
  db.seed('documents/foreign-doc', {
    id: 'foreign-doc', workspaceId: 'other-workspace', name: 'stranger.xlsx',
    fileUrl: 'https://placeholder.invalid/old', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', uid: 'other-user',
  });
  const foreignInput = { id: 'foreign-doc', fileUrl: dataUrl('text/plain', 'new bytes'), mimeType: 'text/plain' };
  const missingInput = { id: 'missing-doc', fileUrl: dataUrl('text/plain', 'new bytes'), mimeType: 'text/plain' };
  const foreign = await runRegisteredCommand(fakeRequest(owner, foreignInput), {
    definition: documentSaveCommand, workspaceId, input: foreignInput,
  }, runnerDependencies(db));
  const missing = await runRegisteredCommand(fakeRequest(owner, missingInput), {
    definition: documentSaveCommand, workspaceId, input: missingInput,
  }, runnerDependencies(db));
  assert.equal(foreign.ok, false);
  assert.equal(missing.ok, false);
  if (!foreign.ok && !missing.ok) {
    assert.equal(foreign.status, 404);
    assert.equal(foreign.status, missing.status);
    assert.equal(foreign.message, missing.message);
    assert.equal(foreign.message, 'This document is not in the selected workspace.');
    assert.doesNotMatch(foreign.message, /stranger/);
  }
  assert.equal(db.read('documents/foreign-doc')?.name, 'stranger.xlsx');
  assert.equal(db.read('documents/foreign-doc')?.fileUrl, 'https://placeholder.invalid/old');
  assert.equal(db.entries('documents').length, 1);
});

test('SF-47 (6): a ZIP with an accented Unicode name is kept, and a program behind that name is refused', () => {
  const zip = (shown: string, headerName: string) => makeZip([{
    name: headerName, data: 'ok', centralExtra: unicodePathExtra(shown, headerName), localExtra: unicodePathExtra(shown, headerName),
  }]);
  const check = (bytes: Buffer) => () => assertStorableUpload({ name: 'scan.zip', fileUrl: dataUrl('application/zip', bytes), mimeType: 'application/zip' });
  assert.doesNotThrow(check(zip('café.txt', 'cafe_.txt')));
  assert.doesNotThrow(check(zip('café.txt', 'café.txt')));
  refused(check(zip('invoice.cmd', 'invoice.txt')), /invoice\.cmd/);
  refused(check(zip('invoice.txt', 'invoice.cmd')), /invoice\.cmd/);
});

test('SF-47: a name ending in a word of the language itself, such as .constructor, does not switch the checks off', () => {
  const badZip = makeZip([{ name: 'payload.exe', data: 'x' }]);
  for (const ending of ['bin', 'constructor', '__proto__', 'toString', 'valueOf']) {
    refused(() => assertStorableUpload({ name: `invoice.${ending}`, fileUrl: dataUrl('application/octet-stream', badZip) }), /payload\.exe/);
    refused(() => assertStorableUpload({ name: `invoice.${ending}`, fileUrl: dataUrl('application/octet-stream', pdfWithScript()) }), /runs a script/);
  }
});

test('SF-47: a kept file cannot become another format by a rename, but a file kept before these rules can still be renamed', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId);
  const kept = (id: string, name: string, type: string, bytes: Buffer | string) => db.seed(`documents/${id}`, { id, workspaceId, uid: owner.uid, name, mimeType: type, fileUrl: dataUrl(type, bytes) });
  kept('note', 'invoice.txt', 'text/plain', 'hello');
  kept('old', 'old.pdf', 'application/pdf', pdfWithScript());
  const save = (input: Record<string, unknown>) => runRegisteredCommand(fakeRequest(owner, input), { definition: documentSaveCommand, workspaceId, input }, runnerDependencies(db));
  for (const change of [{ name: 'invoice.pdf' }, { mimeType: 'application/pdf' }, { name: 'invoice.pdf', mimeType: 'application/pdf' }]) {
    const answer = await save({ id: 'note', ...change });
    assert.equal(answer.ok, false, JSON.stringify(change));
  }
  assert.equal(db.read('documents/note')?.name, 'invoice.txt');
  assert.equal((await save({ id: 'note', name: 'letter.txt' })).ok, true);
  assert.equal((await save({ id: 'old', name: 'march.pdf' })).ok, true);
  assert.equal((await save({ id: 'old', name: 'march.exe' })).ok, false);
  assert.equal(db.read('documents/old')?.name, 'march.pdf');
});

test('SF-47: a zero byte in a ZIP name is refused', () => {
  const zip = (name: string) => () => assertStorableUpload({ name: 'scan.zip', fileUrl: dataUrl('application/zip', makeZip([{ name, data: 'x' }])), mimeType: 'application/zip' });
  refused(zip('payload.exe\0.txt'), /cannot be read/);
});
