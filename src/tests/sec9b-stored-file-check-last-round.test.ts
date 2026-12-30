import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import zlib from 'node:zlib';
import { assertStorableFile, assertStorableUpload, StoredFileRefused } from '../server/services/storedFileCheck';
import { documentSaveCommand, documentSaveInput } from '../server/commands/attachments';
import { receiveVendorUpload } from '../server/services/vendorUploadService';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import { z } from '../lib/validation';
import { runStoredFileChild, samsungTail } from './helpers/storedFileFixtures';

const dataUrl = (type: string, bytes: Buffer | string) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
const refused = (fn: () => void, pattern: RegExp, message?: string) => assert.throws(fn, (err: unknown) => err instanceof StoredFileRefused && pattern.test(err.message), message);

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9]);

function pdfWithStream(dict: string, bytes: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(`%PDF-1.4\n1 0 obj << ${dict} >>\nstream\n`),
    bytes,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ]);
}

/** Best of three timings in milliseconds for N and 2N, alternating in one fresh process. */
function bestOfThreeInChild(kind: 'streams' | 'unclosed'): { one: number; two: number } {
  const makePdf = (size: number): string => kind === 'streams'
    ? `Buffer.concat([Buffer.from('%PDF-1.4\\n% '), Buffer.from('stream\\nendstream\\n'.repeat(${Math.ceil(size / 17)})), Buffer.from('\\n%%EOF\\n')])`
    : `Buffer.concat([Buffer.from('%PDF-1.4\\n'), Buffer.from('5 0 obj<</Type/ObjStm/Filter/FlateDecode>>stream\\n'.repeat(${size})), Buffer.from('%%EOF\\n')])`;
  const one = kind === 'streams' ? 650_000 : 15_000;
  const script = [
    "import { assertStorableFile } from './src/server/services/storedFileCheck.ts';",
    `const one = 'data:application/pdf;base64,' + ${makePdf(one)}.toString('base64');`,
    `const two = 'data:application/pdf;base64,' + ${makePdf(one * 2)}.toString('base64');`,
    'let bestOne = Infinity;',
    'let bestTwo = Infinity;',
    'for (let i = 0; i < 3; i++) {',
    '  global.gc();',
    '  let started = process.hrtime.bigint();',
    "  assertStorableFile(one, 'application/pdf');",
    '  bestOne = Math.min(bestOne, Number(process.hrtime.bigint() - started) / 1e6);',
    '  global.gc();',
    '  started = process.hrtime.bigint();',
    "  assertStorableFile(two, 'application/pdf');",
    '  bestTwo = Math.min(bestTwo, Number(process.hrtime.bigint() - started) / 1e6);',
    '}',
    'console.log(JSON.stringify({ one: bestOne, two: bestTwo }));',
  ].join('\n');
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--expose-gc', '--max-semi-space-size=64', '--input-type=module', '-e', script], {
    cwd: process.cwd(), env: { ...process.env, NODE_ENV: 'test' }, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, `growth child failed: ${result.stderr || result.stdout}`);
  const line = result.stdout.trim().split('\n').pop() ?? '{}';
  const parsed = JSON.parse(line) as { one?: number; two?: number };
  return { one: Number(parsed.one), two: Number(parsed.two) };
}

test('SF-47 (A): PDF streams that are not object streams are left alone, even with picture bytes and many parts', () => {
  // stream/endstream without obj: the time grows evenly from N to 2N instead of restarting a search.
  const { one: oneMs, two: twoMs } = bestOfThreeInChild('streams');
  assert.ok(twoMs < oneMs * 3, `stream/endstream grew from ${oneMs.toFixed(1)} ms at N to ${twoMs.toFixed(1)} ms at 2N (must be under 3x)`);
  // Three big compressed picture streams: more than 64 MB if unpacked, still kept.
  const big = zlib.deflateSync(Buffer.alloc(25_000_000, 0x20), { level: 1 });
  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n')];
  for (let i = 0; i < 3; i++) {
    parts.push(Buffer.from(`${i + 1} 0 obj << /Type /XObject /Subtype /Image /Filter /FlateDecode >>\nstream\n`),
      big, Buffer.from('\nendstream\nendobj\n'));
  }
  parts.push(Buffer.from('trailer\n%%EOF\n'));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', Buffer.concat(parts)), 'application/pdf', 'scan.pdf'));
  // Picture bytes that spell script, embedded-file and encryption names are not searched.
  const picture = Buffer.concat([Buffer.from('/JS /JavaScript /Launch /EmbeddedFile /Encrypt'), Buffer.from([0, 1, 2, 3, 0xff, 0xd9])]);
  const picturePdf = pdfWithStream('/Type /XObject /Subtype /Image /Filter /FlateDecode', picture);
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', picturePdf), 'application/pdf', 'photo.pdf'));
});

test('SF-47 (A keys): encoded Type and Filter keys and predictors cannot hide an object stream script', () => {
  const script = Buffer.from('1 0 obj << /S /JavaScript /JS (app.alert(1)) >> endobj');
  const flate = zlib.deflateSync(script);
  const wrap = (dict: string, data: Buffer): Buffer => Buffer.concat([
    Buffer.from(`%PDF-1.7\n1 0 obj << ${dict} >>\nstream\n`), data, Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ]);
  refused(() => assertStorableFile(dataUrl('application/pdf', wrap('/Typ#65 /ObjStm /F#69lter /FlateDecode', flate)), 'application/pdf'), /runs a script/);
  refused(() => assertStorableFile(dataUrl('application/pdf', wrap('/Typ#65 /ObjStm /F#69lter /LZWDecode', flate)), 'application/pdf'), /object stream|unpack/);
  refused(() => assertStorableFile(dataUrl('application/pdf', wrap('/Type /ObjStm /Filter /FlateDecode /DecodeParms << /Predict#6fr 12 >>', flate)), 'application/pdf'), /object stream|unpack/);
  refused(() => assertStorableFile(dataUrl('application/pdf', wrap('/Type /ObjStm /Filter /FlateDecode /DecodeParms << /Predict#6fr 1 >>', flate)), 'application/pdf'), /runs a script/);
});

test('SF-47 (A random): 200 PDFs with random picture bytes are all kept', () => {
  let state = 0x12345678;
  const nextByte = (): number => {
    state = (state ^ (state << 13)) >>> 0;
    state = (state ^ (state >>> 17)) >>> 0;
    state = (state ^ (state << 5)) >>> 0;
    return state & 0xff;
  };
  for (let i = 0; i < 200; i++) {
    const picture = Buffer.alloc(2048 + (i % 7) * 17);
    for (let j = 0; j < picture.length; j++) picture[j] = nextByte();
    const pdf = pdfWithStream('/Type /XObject /Subtype /Image /Filter /FlateDecode', picture);
    assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', pdf), 'application/pdf'), `random picture PDF ${i}`);
  }
});

test('SF-47 (A 3 MB): a 3 MB PDF with big pictures stays under 1 second and 100 MB', () => {
  const script = [
    "import { assertStorableFile } from './src/server/services/storedFileCheck.ts';",
    "const bytes = Buffer.alloc(3_000_000);",
    "let state = 0x9e3779b9;",
    "for (let i = 0; i < bytes.length; i++) { state = (state ^ (state << 13)) >>> 0; state = (state ^ (state >>> 17)) >>> 0; state = (state ^ (state << 5)) >>> 0; bytes[i] = state & 0xff; }",
    "for (let i = 0; i + 16 < bytes.length; i += 997) bytes.write('/JS /JavaScript ', i, 'latin1');",
    "const header = Buffer.from('%PDF-1.7\\n1 0 obj << /Type /XObject /Subtype /Image /Filter /FlateDecode /Length ' + bytes.length + ' >>\\nstream\\n');",
    "const trailer = Buffer.from('\\nendstream\\nendobj\\ntrailer\\n%%EOF\\n');",
    "const pdf = Buffer.concat([header, bytes, trailer]);",
    "const url = 'data:application/pdf;base64,' + pdf.toString('base64');",
    "const rssBefore = process.memoryUsage().rss;",
    "const started = process.hrtime.bigint();",
    "assertStorableFile(url, 'application/pdf', 'big-scan.pdf');",
    "const ms = Number(process.hrtime.bigint() - started) / 1e6;",
    "const rssGrowth = process.memoryUsage().rss - rssBefore;",
    "console.log(JSON.stringify({ bytes: pdf.length, ms, rssGrowth }));",
  ].join('\n');
  const result = runStoredFileChild(script);
  assert.equal(result.status, 0, `child failed: ${result.stderr || result.stdout}`);
  const measured = JSON.parse(result.stdout.trim().split('\n').pop() ?? '{}') as { bytes?: number; ms?: number; rssGrowth?: number };
  assert.ok((measured.bytes ?? 0) >= 3_000_000, `PDF was smaller than 3 MB: ${measured.bytes}`);
  assert.ok((measured.ms ?? Infinity) < 1000, `3 MB PDF took ${measured.ms} ms, limit 1000 ms`);
  assert.ok((measured.rssGrowth ?? Infinity) < 100 * 1024 * 1024, `3 MB PDF grew RSS by ${measured.rssGrowth} bytes, limit 100 MB`);
});

test('SF-47 (B): Samsung SEFH/SEFT trailer and several complete JPEGs are allowed', () => {
  assert.doesNotThrow(() => assertStorableUpload({ name: 'receipt.jpg', fileUrl: dataUrl('image/jpeg', Buffer.concat([JPEG, samsungTail()])), mimeType: 'image/jpeg' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'receipt.jpg', fileUrl: dataUrl('image/jpeg', Buffer.concat([JPEG, JPEG])), mimeType: 'image/jpeg' }));
  assert.doesNotThrow(() => assertStorableUpload({ name: 'receipt.jpg', fileUrl: dataUrl('image/jpeg', Buffer.concat([JPEG, JPEG, samsungTail()])), mimeType: 'image/jpeg' }));
  refused(() => assertStorableUpload({ name: 'receipt.jpg', fileUrl: dataUrl('image/jpeg', Buffer.concat([JPEG, JPEG.subarray(0, JPEG.length - 2)])), mimeType: 'image/jpeg' }), /another file attached|incomplete/);
  refused(() => assertStorableUpload({ name: 'receipt.jpg', fileUrl: dataUrl('image/jpeg', Buffer.concat([JPEG, Buffer.from('SEFT\0\0\0\x10SEFH')])), mimeType: 'image/jpeg' }), /another file attached/);
  refused(() => assertStorableUpload({ name: 'receipt.jpg', fileUrl: dataUrl('image/jpeg', Buffer.concat([JPEG, Buffer.from('SEFH....SEFT')])), mimeType: 'image/jpeg' }), /another file attached/);
});

function lockedBankPdf(extra = Buffer.alloc(0)): Buffer {
  return Buffer.concat([
    Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n'),
    extra,
    Buffer.from('trailer\n<< /Root 1 0 R /Encrypt << /Filter /Standard /V 2 /R 3 /Length 128 >> >>\n%%EOF\n'),
  ]);
}

function unlockedPdf(extra = Buffer.alloc(0)): Buffer {
  return Buffer.concat([
    Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n'),
    extra,
    Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n'),
  ]);
}

test('SF-47 (C1): a locked bank PDF is kept with the server mark', async () => {
  const locked = lockedBankPdf();
  assert.equal(assertStorableUpload({ name: 'bank-statement.pdf', fileUrl: dataUrl('application/pdf', locked), mimeType: 'application/pdf' }).pdfLocked, true);
  assert.equal(assertStorableFile(dataUrl('application/pdf', locked), 'application/pdf').pdfLocked, true);
  const xrefLocked = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /XRef /Encrypt << /Filter /Standard >> /W [1 1 1] /Root 1 0 R /Length 0 >>\nstream\n\nendstream\nendobj\nstartxref\n0\n%%EOF\n');
  assert.equal(assertStorableUpload({ name: 'xref-bank.pdf', fileUrl: dataUrl('application/pdf', xrefLocked), mimeType: 'application/pdf' }).pdfLocked, true, 'the cross-reference stream dictionary also marks a locked PDF');
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId);
  const input = { name: 'bank-statement.pdf', fileUrl: dataUrl('application/pdf', locked), mimeType: 'application/pdf' };
  const saved = await runRegisteredCommand(fakeRequest(owner, input), {
    definition: documentSaveCommand, workspaceId, input,
  }, runnerDependencies(db));
  assert.equal(saved.ok, true, saved.ok ? '' : saved.message);
  const rows = db.entries('documents');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].data.pdfLocked, true, 'the document row keeps the locked mark');
});

test('SF-47 (C2): the word /Encrypt in text or a comment does not count', () => {
  const fake = unlockedPdf(Buffer.from(
    '% /Encrypt << /Filter /Standard >>\n3 0 obj << /Note (/Encrypt is only text) /Encrypt /NotATrailerKey >> endobj\n',
  ));
  assert.equal(assertStorableUpload({ name: 'plain.pdf', fileUrl: dataUrl('application/pdf', fake), mimeType: 'application/pdf' }).pdfLocked, false);
  assert.equal(assertStorableFile(dataUrl('application/pdf', fake), 'application/pdf').pdfLocked, false);
  const fakeWithScript = Buffer.concat([
    Buffer.from('%PDF-1.7\n% /Encrypt\n1 0 obj << /S /JavaScript /JS (app.alert(1)) >> endobj\n'),
    Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n'),
  ]);
  refused(() => assertStorableUpload({ name: 'script.pdf', fileUrl: dataUrl('application/pdf', fakeWithScript), mimeType: 'application/pdf' }), /runs a script/);
});

test('SF-47 (C3): a locked PDF with a zip behind it is refused', () => {
  const zipEnd = Buffer.from([0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const hiddenZip = Buffer.concat([lockedBankPdf(), zipEnd]);
  refused(() => assertStorableUpload({ name: 'bank-statement.pdf', fileUrl: dataUrl('application/pdf', hiddenZip), mimeType: 'application/pdf' }), /another file attached|incomplete/);
});

test('SF-47 (D1): a false stream word cannot hide a script', () => {
  const script = '6 0 obj <</Type/Catalog/OpenAction<</S/JavaScript/JS(x)>>>> endobj\n';
  const make = (body: string) => Buffer.from(`%PDF-1.4\n${body}\n%%EOF\n`);
  const files: Array<[string, Buffer]> = [
    ['stream in a literal string', make(`4 0 obj <</T(stream\n)>> endobj\n${script}7 0 obj (endstream) endobj`)],
    ['stream in a comment', make(`%stream\n${script}%endstream`)],
    ['stream with a wrong length and no endstream', make(`4 0 obj << /Length 3 >>\nstream\nabc\n${script}7 0 obj << /Length 0 >>\nstream\nendstream\nendobj`)],
    ['image stream with a wrong length and no endstream', make(`4 0 obj << /Length 3 /Subtype /Image >>\nstream\nabc\n${script}7 0 obj << /Length 0 /Subtype /Image >>\nstream\nendstream\nendobj`)],
  ];
  for (const [label, pdf] of files) {
    refused(() => assertStorableFile(dataUrl('application/pdf', pdf), 'application/pdf'), /runs a script/, label);
  }
});

test('SF-47 (D2): unclosed object-stream starts grow evenly from N to 2N', () => {
  const { one: oneMs, two: twoMs } = bestOfThreeInChild('unclosed');
  assert.ok(twoMs < oneMs * 3, `unclosed streams grew from ${oneMs.toFixed(1)} ms at N to ${twoMs.toFixed(1)} ms at 2N (must be under 3x)`);
});

test('SF-47 (D3): a real small JPEG is kept; a malformed, cut-short or trailing-data JPEG is refused', () => {
  assert.doesNotThrow(() => assertStorableUpload({ name: 'scan.jpeg', fileUrl: dataUrl('image/jpeg', JPEG), mimeType: 'image/jpeg' }));
  const malformed = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 7), Buffer.from([0xff, 0xd9])]);
  refused(() => assertStorableUpload({ name: 'scan.jpeg', fileUrl: dataUrl('image/jpeg', malformed), mimeType: 'image/jpeg' }), /another file attached|incomplete/);
  refused(() => assertStorableUpload({ name: 'scan.jpeg', fileUrl: dataUrl('image/jpeg', malformed.subarray(0, malformed.length - 2)), mimeType: 'image/jpeg' }), /incomplete|another file/);
  const behind = Buffer.from('PK\x05\x06' + '\0'.repeat(18), 'latin1');
  refused(() => assertStorableUpload({ name: 'scan.jpeg', fileUrl: dataUrl('image/jpeg', Buffer.concat([malformed, behind])), mimeType: 'image/jpeg' }), /another file attached|incomplete/);
});

test('SF-47 (D5): hidden object streams are found by the extra raw sweep', () => {
  const L = (s: string) => Buffer.from(s, 'latin1');
  const P = 'application/pdf';
  const D = (...parts: Array<Buffer | string>) => Buffer.concat(parts.map(part => Buffer.isBuffer(part) ? part : L(part)));
  const st = (dict: string, bytes: Buffer) => D(`5 0 obj<<${dict}/Length ${bytes.length}>>stream\n`, bytes, '\nendstream endobj\n');
  const z = zlib.deflateSync(L('1 0 <</S/JavaScript/JS(x)>>'));
  const O = st('/Type/ObjStm/N 1/First 4/Filter/FlateDecode', z);
  const cases: Array<[string, ...Array<Buffer | string>]> = [
    ['control', O],
    ['after an open bracket', '4 0 obj\n(open\nendobj\n', O],
    ['in a comment', '%', O],
    ['inside a skipped stream', '4 0 obj<</Length 3>>stream\nabc\nendobj\n', O],
    ['inside an image', '4 0 obj<</Subtype/Image>>stream\nabc\n', O],
    ['after open <<', '4 0 obj<</A 1\nendobj\n', O],
    ['after open hex <', '4 0 obj<41\nendobj\n', O],
    ['no obj word', O.subarray(7)],
    ['no Type, but N and First', st('/N 1/First 4/Filter/FlateDecode', z)],
    ['indirect Type', st('/Type 8 0 R/N 1/First 4/Filter/FlateDecode', z), '8 0 obj/ObjStm endobj\n'],
  ];
  for (const [label, ...parts] of cases) {
    const pdf = D('%PDF-1.7\n', ...parts, 'trailer<</Root 1 0 R>>\n%%EOF\n');
    refused(() => assertStorableUpload({ name: 'a.pdf', mimeType: P, fileUrl: `data:${P};base64,${pdf.toString('base64')}` }), /runs a script/, label);
  }
});

test('SF-47 (D4): a locked vendor upload writes the locked mark in the upload row too', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId);
  await receiveVendorUpload(db as never, { id: 'link_d4', workspaceId, vendorId: 'vendor_d4' } as never, {
    fileName: 'bank.pdf', fileUrl: dataUrl('application/pdf', lockedBankPdf()),
  }, new Date('2026-12-28T00:00:00Z'));
  const uploads = db.entries('vendorUploads');
  const documents = db.entries('documents');
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].data.pdfLocked, true, 'the upload row carries the locked mark');
  assert.equal(documents[0].data.pdfLocked, true, 'the document row keeps the locked mark');
});

test('SF-47 (A ends): 3,000 random object streams are all kept, including ones whose packed data ends in 0x0a or 0x0d', () => {
  let state = 0x5f3759df;
  const next = (): number => {
    state = (state ^ (state << 13)) >>> 0;
    state = (state ^ (state >>> 17)) >>> 0;
    state = (state ^ (state << 5)) >>> 0;
    return state & 0xff;
  };
  let newlineEnds = 0;
  for (let i = 0; i < 3_000; i++) {
    const length = 8 + (i % 43);
    let text = `1 0 << /Type /Page /Tag (`;
    for (let j = 0; j < length; j++) text += String.fromCharCode(0x41 + (next() % 26));
    text += ') >>';
    const packed = zlib.deflateSync(Buffer.from(text, 'latin1'));
    if (packed[packed.length - 1] === 0x0a || packed[packed.length - 1] === 0x0d) newlineEnds++;
    const pdf = pdfWithStream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', packed);
    assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', pdf), 'application/pdf'), `random object stream ${i}`);
  }
  assert.ok(newlineEnds > 0, 'the random streams include packed data ending in 0x0a or 0x0d');
});

test('SF-47 (BOM): e-invoice XML with a UTF-8 or UTF-16 byte-order mark is kept in both embedded checks', () => {
  const xml = '<?xml version="1.0"?><Invoice/>';
  const utf16be = (text: string) => Buffer.from(Buffer.from(text, 'utf16le')).swap16();
  const cases: Array<[string, Buffer]> = [
    ['utf8', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(xml, 'utf8')])],
    ['utf16le', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')])],
    ['utf16be', Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be(xml)])],
  ];
  for (const [label, bytes] of cases) {
    const plain = Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj << /Type /EmbeddedFile /Subtype /text#2Fxml >>\nstream\n'),
      bytes,
      Buffer.from('\nendstream\nendobj\n%%EOF\n'),
    ]);
    assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', plain), 'application/pdf'), `${label} plain`);
    const compressed = Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj << /Type /EmbeddedFile /Subtype /text#2Fxml /Filter /FlateDecode >>\nstream\n'),
      zlib.deflateSync(bytes),
      Buffer.from('\nendstream\nendobj\n%%EOF\n'),
    ]);
    assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', compressed), 'application/pdf'), `${label} compressed`);
    const inner = Buffer.concat([
      Buffer.from('1 0 obj << /Type /EmbeddedFile /Subtype /text#2Fxml /Filter /FlateDecode >>\nstream\n'),
      zlib.deflateSync(bytes),
      Buffer.from('\nendstream\nendobj\n'),
    ]);
    const outer = pdfWithStream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', zlib.deflateSync(inner));
    assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', outer), 'application/pdf'), `${label} object body`);
  }
});

test('SF-47 (C5): a locked PDF with an XML inside keeps the locked warning instead of being refused', () => {
  const makeLocked = (stream: Buffer) => Buffer.concat([
    Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n'),
    Buffer.from('3 0 obj << /Type /EmbeddedFile /Subtype /text#2Fxml /Filter /FlateDecode >>\nstream\n'),
    stream,
    Buffer.from('\nendstream\nendobj\n'),
    Buffer.from('trailer\n<< /Root 1 0 R /Encrypt << /Filter /Standard /V 2 /R 3 /Length 128 >> >>\n%%EOF\n'),
  ]);
  for (const stream of [Buffer.from('locked bytes cannot be inflated'), zlib.deflateSync(Buffer.from('<?xml version="1.0"?><Invoice/>'))]) {
    const pdf = makeLocked(stream);
    assert.equal(assertStorableFile(dataUrl('application/pdf', pdf), 'application/pdf').pdfLocked, true);
    assert.equal(assertStorableUpload({ name: 'bank.pdf', fileUrl: dataUrl('application/pdf', pdf), mimeType: 'application/pdf' }).pdfLocked, true);
  }
});

test('SF-47 (names): names count only outside strings and comments, also inside packed object streams', () => {
  const plain = Buffer.from('%PDF-1.7\n% /JavaScript in a comment\n1 0 obj << /Title (Quarterly /Launch schedule) /Note (/JavaScript and (nested /Launch)) /Hex <2F4A617661536372697074> >> endobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', plain), 'application/pdf'));
  const escaped = Buffer.from('%PDF-1.7\n1 0 obj << /Title (Quarterly \\( /Launch \\) schedule) /OpenAction << /S /JavaScript /JS (x) >> >> endobj\n%%EOF\n');
  refused(() => assertStorableFile(dataUrl('application/pdf', escaped), 'application/pdf'), /runs a script/);
  const packedText = pdfWithStream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', zlib.deflateSync(Buffer.from('1 0 << /Title (Quarterly /Launch schedule) /Note (/JavaScript) >>')));
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', packedText), 'application/pdf'));
  const packedScript = pdfWithStream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', zlib.deflateSync(Buffer.from('1 0 << /Title (Quarterly /Launch schedule) /S /JavaScript >>')));
  refused(() => assertStorableFile(dataUrl('application/pdf', packedScript), 'application/pdf'), /runs a script/);
});

test('SF-47 (C4): a client that sends the mark itself changes nothing', async () => {
  // Same handler, but a permissive schema, as if a route skipped the strict check.
  const permissive = { ...documentSaveCommand, input: z.object({}).passthrough() } as typeof documentSaveCommand;
  const normal = unlockedPdf();
  const forged = { name: 'normal.pdf', fileUrl: dataUrl('application/pdf', normal), mimeType: 'application/pdf', pdfLocked: true };
  assert.equal(documentSaveInput.safeParse(forged).success, false, 'the client command input refuses a mark');
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId);
  const saved = await runRegisteredCommand(fakeRequest(owner, forged), {
    definition: permissive, workspaceId, input: forged,
  }, runnerDependencies(db));
  assert.equal(saved.ok, true, saved.ok ? '' : saved.message);
  let rows = db.entries('documents');
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].data.pdfLocked, true, 'a client cannot mark an unlocked PDF');
  const lockedForged = { name: 'bank.pdf', fileUrl: dataUrl('application/pdf', lockedBankPdf()), mimeType: 'application/pdf', pdfLocked: false };
  const kept = await runRegisteredCommand(fakeRequest(owner, lockedForged), {
    definition: permissive, workspaceId, input: lockedForged,
  }, runnerDependencies(db));
  assert.equal(kept.ok, true, kept.ok ? '' : kept.message);
  rows = db.entries('documents');
  const lockedRow = rows.find(row => row.data.name === 'bank.pdf');
  assert.equal(lockedRow?.data.pdfLocked, true, 'a client cannot clear the server mark of a locked PDF');
});

test('SF-47 (names): a script is found also where it is written inside a string or a comment, because a reader jumps to it by its place', () => {
  const script = '6 0 obj <</OpenAction <</S /JavaScript /JS (x)>>>> endobj';
  const pdf = (body: string) => dataUrl('application/pdf', Buffer.from(`%PDF-1.7\n1 0 obj <</Type /Catalog>> endobj\n${body}\ntrailer\n<</Root 1 0 R>>\n%%EOF\n`));
  const hiding: Array<[string, string]> = [
    ['in a string that never closes', `2 0 obj <</Title (open ${script.replace('(x)', '7 0 R')}`],
    ['in a hex string that never closes', `2 0 obj <</Title <41 ${script.replaceAll('>', '')}`],
    ['in a closed string', `2 0 obj <</Title (${script})>> endobj`],
    ['deep in brackets', `2 0 obj <</Title ${'('.repeat(50)}${script}${')'.repeat(50)}>> endobj`],
    ['in a comment', `% ${script}`],
    ['with the kind of the action kept elsewhere', '2 0 obj <</A <</S 7 0 R /F (x)>>>> endobj\n7 0 obj % /Launch\nendobj'],
    ['with the kind kept elsewhere and a comment in the middle', '2 0 obj <</A <</S 7 % a\n0 R /F (x)>>>> endobj'],
  ];
  for (const [label, body] of hiding) refused(() => assertStorableFile(pdf(body), 'application/pdf'), /runs a script/, label);
  const packed = pdfWithStream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', zlib.deflateSync(Buffer.from(`6 0 <</Title (<</S /JavaScript /JS 7 0 R>>)>>`)));
  refused(() => assertStorableFile(dataUrl('application/pdf', packed), 'application/pdf'), /runs a script/, 'packed in a string');
  for (const title of ['(a << b)', '(smile :\\( and /Launch day)', '(100% /JS free)', '(Reference /S 7 0 R shown in the manual)']) {
    assert.doesNotThrow(() => assertStorableFile(pdf(`2 0 obj <</Title ${title}>> endobj`), 'application/pdf'), title);
  }
});

test('SF-47 (names): half a million short comments are read once, not again to the end for each one', () => {
  const text = `%PDF-1.7\n1 0 obj <</Note (/JavaScript)>>\n${'%a\n'.repeat(500_000)}endobj\n%%EOF\n`;
  const url = dataUrl('application/pdf', Buffer.from(text));
  const started = performance.now();
  assert.doesNotThrow(() => assertStorableFile(url, 'application/pdf'));
  // reading to the end for each comment took over 40 seconds here, reading once takes about one
  assert.ok(performance.now() - started < 15_000);
});

test('SF-47: a program behind a motion photo and a web page called XML are refused', () => {
  const box = (type: string, body: Buffer) => { const size = Buffer.alloc(4); size.writeUInt32BE(8 + body.length); return Buffer.concat([size, Buffer.from(type), body]); };
  const film = Buffer.concat([box('ftyp', Buffer.from('mp42\0\0\0\0isom')), box('moov', Buffer.alloc(40)), box('mdat', Buffer.from('film'))]);
  const photo = (tail: Buffer) => () => assertStorableFile(dataUrl('image/jpeg', Buffer.concat([JPEG, tail])), 'image/jpeg', 'photo.jpg');
  assert.doesNotThrow(photo(film));
  assert.doesNotThrow(photo(Buffer.concat([film, Buffer.alloc(16)])));
  refused(photo(Buffer.concat([film, Buffer.from('MZ harmless program fixture')])), /another file attached/);
  const einvoice = (body: string | Buffer) => () => assertStorableFile(dataUrl('application/pdf', Buffer.concat([
    Buffer.from('%PDF-1.7\n1 0 obj << /Type /EmbeddedFile /Subtype /text#2Fxml >>\nstream\n'), Buffer.from(body as string), Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ])), 'application/pdf');
  assert.doesNotThrow(einvoice('<?xml version="1.0"?><rsm:Invoice xmlns:rsm="urn:x"><Note>a &lt;script&gt; in words</Note></rsm:Invoice>'));
  refused(einvoice('<!doctype html><script>alert(1)</script>'), /carries files/);
  refused(einvoice('<?xml version="1.0"?><x:html xmlns:x="http://www.w3.org/1999/xhtml"><x:script>1</x:script></x:html>'), /carries files/);
  refused(einvoice(Buffer.from('\ufeff<Invoice><script>1</script></Invoice>', 'utf16le')), /carries files/);
});

test('SF-47: a stream the scan did not reach is looked into, also behind a very long dictionary or a false object in a string', () => {
  const z = zlib.deflateSync(Buffer.from('1 0 <</S/JavaScript/JS(x)>>'));
  const pdf = (dict: string) => dataUrl('application/pdf', Buffer.concat([
    Buffer.from(`%PDF-1.7\n4 0 obj\n(open\nendobj\n5 0 obj<<${dict}>>stream\n`), z, Buffer.from('\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'),
  ]));
  const kind = '/Type/ObjStm/N 1/First 4/Filter/FlateDecode';
  refused(() => assertStorableFile(pdf(kind), 'application/pdf'), /runs a script/);
  refused(() => assertStorableFile(pdf(kind + ' '.repeat(4500)), 'application/pdf'), /object stream/);
  refused(() => assertStorableFile(pdf(`${kind}/X(${' '.repeat(50)}1 0 obj <<)`), 'application/pdf'), /runs a script/);
});

test('SF-47: only a real lock keeps a PDF with the locked warning: /Encrypt null locks nothing', () => {
  const pdf = (lock: string) => dataUrl('application/pdf', `%PDF-1.7\n1 0 obj << /Type /EmbeddedFile /Subtype /application#2Foctet-stream >>\nstream\nMZ\nendstream\nendobj\ntrailer\n<< /Root 1 0 R ${lock} >>\n%%EOF\n`);
  for (const lock of ['', '/Encrypt null', '/Encrypt false', '/Encrypt 5', '/Encrypt (x)', '/Encrypt %c\n null']) {
    refused(() => assertStorableFile(pdf(lock), 'application/pdf'), /carries files/, lock);
  }
  for (const lock of ['/Encrypt 9 0 R', '/Encrypt << /Filter /Standard >>', '/Encrypt %c\n 9 0 R']) {
    assert.equal(assertStorableFile(pdf(lock), 'application/pdf').pdfLocked, true, lock);
  }
});

test('SF-47: a web page does not get through by calling itself a bank statement', () => {
  const statement = 'OFXHEADER:100\nDATA:OFXSGML\n<OFX><BANKMSGSRSV1><STMTTRN><TRNTYPE>DEBIT<TRNAMT>-5.00<NAME>A & B <MEMO>once = twice</STMTTRN></OFX>';
  const check = (name: string, text: string) => () => assertStorableUpload({ name, fileUrl: dataUrl('text/plain', text), mimeType: 'text/plain' });
  for (const name of ['invoice.ofx', 'invoice.qif', 'invoice.mt940']) {
    assert.doesNotThrow(check(name, statement), name);
    for (const page of ['<body onload="alert(1)"><p>Invoice</p></body>', '<img src=x onerror=alert(1)>', '<p onclick="x()">a</p>', '<a href="x">y</a>']) {
      refused(check(name, page), /web page or a script/, `${name} ${page}`);
    }
  }
  assert.doesNotThrow(check('new.ofx', '<?xml version="1.0"?><?OFX OFXHEADER="200"?><OFX><SIGNONMSGSRSV1/></OFX>'));
});

test('SF-50: a PDF with very deeply nested dictionaries is refused with a plain sentence', () => {
  const nested = `${'/A<<'.repeat(400_000)}${'>>'.repeat(400_000)}`;
  const pdf = Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Catalog ${nested} >>\nstream\n\nendstream\nendobj\n%%EOF\n`, 'latin1');
  refused(() => assertStorableFile(dataUrl('application/pdf', pdf), 'application/pdf', 'nested.pdf'), /too many nested dictionaries/);
});

test('SF-51: page text that names endstream and /JavaScript is read to the stream length', () => {
  const content = 'BT (before endstream /JavaScript after) Tj ET';
  const pdf = Buffer.concat([
    Buffer.from(`%PDF-1.7\n1 0 obj << /Length ${content.length} >>\nstream\n`, 'latin1'),
    Buffer.from(content, 'latin1'),
    Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]);
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', pdf), 'application/pdf', 'page.pdf'));
});

test('SF-52: a real PDF in a data:image/png address with PDF name and type is refused', () => {
  const pdf = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n', 'latin1');
  refused(() => assertStorableFile(dataUrl('image/png', pdf), 'application/pdf', 'scan.pdf'), /says it is PNG/);
});
