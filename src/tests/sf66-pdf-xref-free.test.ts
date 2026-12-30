import test from 'node:test';
import assert from 'node:assert/strict';
import { assertStorableFile } from '../server/services/storedFileCheck';

const dataUrl = (bytes: Buffer) => `data:application/pdf;base64,${bytes.toString('base64')}`;
const SECRET = 'MZ fake program payload in a free object';

function classicEntry(offset: number, generation: number, type: 'n' | 'f'): string {
  return `${String(offset).padStart(10, '0')} ${String(generation).padStart(5, '0')} ${type} \n`;
}

/** A small incremental PDF whose newest xref marks the old hidden-file object 9 free. */
function incrementalPdf(kind: 'classic' | 'stream'): Buffer {
  const parts: Buffer[] = [];
  let offset = 0;
  const push = (value: string | Buffer): void => {
    const bytes = typeof value === 'string' ? Buffer.from(value, 'latin1') : value;
    parts.push(bytes);
    offset += bytes.length;
  };
  const offsets: Record<number, number> = {};
  const addObject = (number: number, body: string): void => {
    offsets[number] = offset;
    push(`${number} 0 obj\n${body}\nendobj\n`);
  };

  push('%PDF-1.7\n');
  addObject(1, '<< /Type /Catalog /Pages 2 0 R /Names 4 0 R /OpenAction 5 0 R >>');
  addObject(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  addObject(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 7 0 R >> >> /Contents 8 0 R >>');
  addObject(4, '<< /Names [(secret) 6 0 R] >>');
  addObject(5, '<< /S /JavaScript /JS (app.alert(1)) >>');
  addObject(6, '<< /Type /Filespec /F (secret.exe) /EF << /F 9 0 R >> >>');
  addObject(7, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const content = 'BT /F1 12 Tf 20 100 Td (Clean) Tj ET';
  addObject(8, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  addObject(9, `<< /Type /EmbeddedFile /Subtype /application#2Foctet-stream /Length ${SECRET.length} >>\nstream\n${SECRET}\nendstream`);

  const firstXref = offset;
  push('xref\n0 10\n');
  push(classicEntry(0, 65535, 'f'));
  for (let number = 1; number <= 9; number++) push(classicEntry(offsets[number], 0, 'n'));
  push(`trailer\n<< /Size 10 /Root 1 0 R >>\nstartxref\n${firstXref}\n%%EOF\n`);

  // A later revision keeps the catalog and script but marks the old hidden-file object 9 free.
  offsets[1] = offset;
  push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Names 4 0 R /OpenAction 5 0 R >>\nendobj\n');
  if (kind === 'classic') {
    const secondXref = offset;
    push('xref\n0 1\n');
    push(classicEntry(0, 65535, 'f'));
    push('1 1\n');
    push(classicEntry(offsets[1], 0, 'n'));
    push('9 1\n');
    push(classicEntry(0, 1, 'f'));
    push(`trailer\n<< /Size 10 /Root 1 0 R /Prev ${firstXref} >>\nstartxref\n${secondXref}\n%%EOF\n`);
    return Buffer.concat(parts);
  }

  const xrefAt = offset;
  const entryOne = Buffer.from([1, (offsets[1] >> 8) & 0xff, offsets[1] & 0xff, 0]);
  const entryNineFree = Buffer.from([0, 0, 0, 1]);
  const entries = Buffer.concat([entryOne, entryNineFree]);
  push('10 0 obj\n');
  push(`<< /Type /XRef /Size 11 /W [1 2 1] /Index [1 1 9 1] /Root 1 0 R /Prev ${firstXref} /Length ${entries.length} >>\nstream\n`);
  push(entries);
  push(`\nendstream\nendobj\nstartxref\n${xrefAt}\n%%EOF\n`);
  return Buffer.concat(parts);
}

for (const kind of ['classic', 'stream'] as const) {
  test(`SF-66: a free object in the newest ${kind} xref stays empty and its hidden bytes do not return`, () => {
    const input = incrementalPdf(kind);
    assert.ok(input.includes(Buffer.from(SECRET)), 'the old hidden bytes are in the input');
    const result = assertStorableFile(dataUrl(input), 'application/pdf', `free-${kind}.pdf`);
    assert.equal(result.pdfCleaned, true);
    assert.ok(result.pdfCleanedItems?.includes('script'));
    assert.equal(result.pdfCleanedItems?.includes('hidden-file'), false, 'the free hidden-file object is treated as empty');
    assert.ok(result.cleanedBytes);
    const kept = result.cleanedBytes.toString('latin1');
    assert.equal(kept.includes(SECRET), false, 'the removed hidden bytes are not in the cleaned copy');
    assert.doesNotMatch(kept, /\/Type\s*\/EmbeddedFile/, 'no hidden-file object is written again');
    const again = assertStorableFile(dataUrl(result.cleanedBytes), 'application/pdf', `free-${kind}-cleaned.pdf`);
    assert.equal(again.pdfCleaned, undefined, 'a second check finds nothing hidden');
    assert.equal(again.pdfLocked, false);
  });
}

/** A hybrid-reference PDF: a classic table with /XRefStm, where the classic table lists compressed page object 3 free. */
function hybridReferencePdf(): Buffer {
  const parts: Buffer[] = [];
  let offset = 0;
  const push = (value: string | Buffer): void => {
    const bytes = typeof value === 'string' ? Buffer.from(value, 'latin1') : value;
    parts.push(bytes);
    offset += bytes.length;
  };
  const offsets: Record<number, number> = {};
  const addObject = (number: number, body: string): void => {
    offsets[number] = offset;
    push(`${number} 0 obj\n${body}\nendobj\n`);
  };

  push('%PDF-1.7\n');
  addObject(1, '<< /Type /Catalog /Pages 2 0 R /OpenAction 8 0 R >>');
  addObject(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  const page = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>';
  const packedPage = `3 0 ${page}`;
  addObject(4, `<< /Type /ObjStm /N 1 /First 4 /Length ${packedPage.length} >>\nstream\n${packedPage}\nendstream`);
  addObject(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const content = 'BT /F1 12 Tf 20 100 Td (Hybrid kept) Tj ET';
  addObject(6, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  addObject(8, '<< /Type /Action /S /JavaScript /JS (app.alert(1)) >>');

  offsets[7] = offset;
  const entry = (type: number, field2: number, field3: number): Buffer => Buffer.from([
    type, (field2 >>> 24) & 0xff, (field2 >>> 16) & 0xff, (field2 >>> 8) & 0xff, field2 & 0xff, field3 & 0xff,
  ]);
  const entries = Buffer.concat([
    entry(0, 0, 0),
    entry(1, offsets[1], 0),
    entry(1, offsets[2], 0),
    entry(2, 4, 0),
    entry(1, offsets[4], 0),
    entry(1, offsets[5], 0),
    entry(1, offsets[6], 0),
    entry(1, offsets[7], 0),
    entry(1, offsets[8], 0),
  ]);
  push('7 0 obj\n');
  push(`<< /Type /XRef /Size 9 /W [1 4 1] /Index [0 9] /Root 1 0 R /Length ${entries.length} >>\nstream\n`);
  push(entries);
  push('\nendstream\nendobj\n');

  const classicAt = offset;
  const ordered = [
    classicEntry(0, 65535, 'f'),
    classicEntry(offsets[1], 0, 'n'),
    classicEntry(offsets[2], 0, 'n'),
    classicEntry(0, 1, 'f'),
    classicEntry(offsets[4], 0, 'n'),
    classicEntry(offsets[5], 0, 'n'),
    classicEntry(offsets[6], 0, 'n'),
    classicEntry(offsets[7], 0, 'n'),
    classicEntry(offsets[8], 0, 'n'),
  ];
  push(`xref\n0 9\n${ordered.join('')}trailer\n<< /Size 9 /Root 1 0 R /XRefStm ${offsets[7]} >>\nstartxref\n${classicAt}\n%%EOF\n`);
  return Buffer.concat(parts);
}

test('SF-66: a hybrid-reference PDF keeps page content that its classic table lists free but its xref stream keeps', () => {
  const input = hybridReferencePdf();
  const result = assertStorableFile(dataUrl(input), 'application/pdf', 'hybrid.pdf');
  assert.equal(result.pdfCleaned, true);
  assert.ok(result.pdfCleanedItems?.includes('script'));
  assert.ok(result.cleanedBytes);
  const kept = result.cleanedBytes.toString('latin1');
  assert.match(kept, /Hybrid kept/, 'page content from the compressed page stays');
  assert.doesNotMatch(kept, /app\.alert/);
  const again = assertStorableFile(dataUrl(result.cleanedBytes), 'application/pdf', 'hybrid-cleaned.pdf');
  assert.equal(again.pdfCleaned, undefined, 'a second check finds nothing to clean');
});
