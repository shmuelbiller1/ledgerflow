import test from 'node:test';
import assert from 'node:assert/strict';
import { assertStorableFile, assertStorableName, StoredFileRefused } from '../server/services/storedFileCheck';

const dataUrl = (type: string, bytes: Buffer | string) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\n%%EOF');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0]); // xlsx / docx
const refused = (fn: () => void, pattern: RegExp) => assert.throws(fn, (err: unknown) => err instanceof StoredFileRefused && pattern.test(err.message));

test('real PDFs, images, Office files, CSV and https links are kept', () => {
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', PDF), 'application/pdf'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('image/png', PNG)));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('image/jpeg', JPEG), 'image/jpeg'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('image/webp', WEBP)));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ZIP)));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('text/csv', 'date,amount\n2026-12-01,120.00\n')));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/octet-stream', Buffer.from([1, 2, 3, 4]))));
  assert.doesNotThrow(() => assertStorableFile('https://files.example.com/receipt.pdf', 'application/pdf'));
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
  refused(() => assertStorableFile(dataUrl('application/pdf', PDF), 'text/html'), /Web pages, SVG/, );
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
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/vnd.ms-excel', Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.from('<a')]))));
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
  for (const name of ['invoice.html', 'receipt.pdf.htm', 'logo.SVG', 'data.xml', 'pay.js', 'setup.exe', 'run.bat', 'go.ps1', 'x.hta', 'trailing.html. ']) {
    assert.throws(() => assertStorableName(name), StoredFileRefused, name);
  }
  for (const name of ['receipt.pdf', 'scan.jpeg', 'books.xlsx', 'statement.csv', 'notes.txt', 'no extension', 'html']) {
    assert.doesNotThrow(() => assertStorableName(name), name);
  }
});
