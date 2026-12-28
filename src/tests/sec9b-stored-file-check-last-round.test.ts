import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import zlib from 'node:zlib';
import { assertStorableFile, assertStorableUpload, StoredFileRefused } from '../server/services/storedFileCheck';

const dataUrl = (type: string, bytes: Buffer | string) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
const refused = (fn: () => void, pattern: RegExp) => assert.throws(fn, (err: unknown) => err instanceof StoredFileRefused && pattern.test(err.message));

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

test('SF-47 (C): a locked PDF is refused with a plain locked message', () => {
  const locked = Buffer.concat([
    Buffer.from('%PDF-1.7\n1 0 obj << /Type /ObjStm /Filter /FlateDecode >>\nstream\nnot deflate bytes\nendstream\nendobj\n'),
    Buffer.from('trailer\n<< /Encrypt << /Filter /Standard /V 2 /R 3 >> >>\n%%EOF\n'),
  ]);
  refused(() => assertStorableFile(dataUrl('application/pdf', locked), 'application/pdf'), /^This PDF is locked, so it cannot be checked\. Open it, print it to a new PDF and upload that\.$/);
  const lockedPlain = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer\n<< /E#6Ecrypt << /Filter /Standard >> >>\n%%EOF\n');
  refused(() => assertStorableFile(dataUrl('application/pdf', lockedPlain), 'application/pdf'), /^This PDF is locked, so it cannot be checked\. Open it, print it to a new PDF and upload that\.$/);
});
