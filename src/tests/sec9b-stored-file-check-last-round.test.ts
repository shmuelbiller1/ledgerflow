import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import zlib from 'node:zlib';
import { assertStorableFile, assertStorableUpload, StoredFileRefused } from '../server/services/storedFileCheck';
import { documentSaveCommand, documentSaveInput } from '../server/commands/attachments';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import { z } from '../lib/validation';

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

function samsungTail(): Buffer {
  const blocks = [
    { kind: 0x0a01, name: 'Image_UTC_Data', value: Buffer.from('1700000000000') },
    { kind: 0x0aa1, name: 'MCC_Data', value: Buffer.from('440') },
  ];
  const parts = blocks.map(block => {
    const name = Buffer.from(block.name, 'latin1');
    const head = Buffer.alloc(8);
    head.writeUInt16LE(block.kind, 2);
    head.writeUInt32LE(name.length, 4);
    return Buffer.concat([head, name, block.value]);
  });
  const data = Buffer.concat(parts);
  const directory = Buffer.alloc(12 + blocks.length * 12);
  directory.write('SEFH', 0, 'latin1');
  directory.writeUInt32LE(107, 4);
  directory.writeUInt32LE(blocks.length, 8);
  let offset = data.length;
  for (let i = 0; i < blocks.length; i++) {
    const at = 12 + i * 12;
    directory.writeUInt16LE(blocks[i].kind, at + 2);
    directory.writeUInt32LE(offset, at + 4);
    directory.writeUInt32LE(parts[i].length, at + 8);
    offset -= parts[i].length;
  }
  const size = Buffer.alloc(4);
  size.writeUInt32LE(directory.length, 0);
  return Buffer.concat([data, directory, size, Buffer.from('SEFT')]);
}

test('SF-47 (A): PDF streams that are not object streams are left alone, even with picture bytes and many parts', () => {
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
  // 1.3 MB of stream/endstream without obj finishes quickly instead of restarting a search for every part.
  const noObjects = Buffer.concat([
    Buffer.from('%PDF-1.4\n% '),
    Buffer.from('stream\nendstream\n'.repeat(Math.ceil(1_300_000 / 17))),
    Buffer.from('\n%%EOF\n'),
  ]);
  const started = process.hrtime.bigint();
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', noObjects), 'application/pdf'));
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(ms < 1000, `1.3 MB of stream/endstream took ${ms.toFixed(1)} ms, limit 1000 ms`);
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
  const result = spawnSync(process.execPath, [
    '--max-old-space-size=256', '--no-concurrent-sparkplug', '--no-concurrent-recompilation',
    '--import', 'tsx', '--input-type=module', '-e', script,
  ], { cwd: process.cwd(), env: { ...process.env, NODE_ENV: 'test' }, encoding: 'utf8', timeout: 30_000 });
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

test('SF-47 (D2): 30,000 unclosed object-stream starts stay under 1.5 seconds', () => {
  const repeated = Buffer.concat([
    Buffer.from('%PDF-1.4\n'),
    Buffer.from('5 0 obj<</Type/ObjStm/Filter/FlateDecode>>stream\n'.repeat(30_000)),
    Buffer.from('%%EOF\n'),
  ]);
  const started = process.hrtime.bigint();
  assert.doesNotThrow(() => assertStorableFile(dataUrl('application/pdf', repeated), 'application/pdf'));
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(ms < 1500, `30,000 unclosed streams took ${ms.toFixed(1)} ms, limit 1500 ms`);
});

test('SF-47 (D3): the small complete JPEG fixture from the vendor route is kept', () => {
  for (let i = 0; i < 100; i++) {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, i), Buffer.from([0xff, 0xd9])]);
    assert.doesNotThrow(() => assertStorableUpload({ name: 'scan.jpeg', fileUrl: dataUrl('image/jpeg', jpeg), mimeType: 'image/jpeg' }), `jpeg ${i}`);
  }
  refused(() => assertStorableUpload({ name: 'scan.jpeg', fileUrl: dataUrl('image/jpeg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 7)])), mimeType: 'image/jpeg' }), /incomplete|another file/);
  const behind = Buffer.from('PK\x05\x06' + '\0'.repeat(18), 'latin1');
  refused(() => assertStorableUpload({ name: 'scan.jpeg', fileUrl: dataUrl('image/jpeg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 7), Buffer.from([0xff, 0xd9]), behind])), mimeType: 'image/jpeg' }), /another file attached|incomplete/);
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
