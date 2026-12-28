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
  entries: Array<{ name: string; data?: Buffer | string; encrypted?: boolean }>,
  options: { trailing?: Buffer } = {},
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '', 'utf8');
    const name = Buffer.from(entry.name, 'utf8');
    const flags = entry.encrypted ? 0x0001 : 0;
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
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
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
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    localParts.push(local, name, data);
    centralParts.push(central, name);
    offset += 30 + name.length + data.length;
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
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0, 0, 0, 0, 0, 0, 0x3b])]);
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
    Buffer.from('%PDF-1.4\n2 0 obj << /Filter /FlateDecode >>\nstream\n'),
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

test('SF-47 (10): the Vault raw link downloads the file and says why', () => {
  const vault = fs.readFileSync('src/components/forensics/Vault.tsx', 'utf8');
  assert.match(vault, /href=\{downloadUrl\}\s+download=\{selectedDoc\.name\}[\s\S]{0,700}words\('vault\.raw'\)/, 'the raw link downloads the file');
  assert.match(vault, /vault\.rawDownloadOnly/, 'the drawer says stored files are downloaded, never opened as a page');
});
