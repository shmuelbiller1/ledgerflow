/**
 * Dependabot #4 / code scanning #223 (PR #1265): glob is overridden to 14 under both copies of archiver-utils
 * (2.1.0 under archiver, 3.0.4 under zip-stream), whose own ranges ask for glob 7. These tests keep that override
 * honest (owner review on #1265):
 *
 * - each archiver-utils copy resolves glob 14 and its `file.expand` (the one place it calls `glob.sync`) still
 *   lists files;
 * - ExcelJS in Node still writes and reads .xlsx through both of its writers: the in-memory one and the
 *   streaming WorkbookWriter, which zips through archiver → zip-stream → archiver-utils;
 * - CSV still round-trips.
 *
 * The browser side (the polyfill-free build, all three engines, the production build) is
 * e2e/cross-engine-excel.spec.ts.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import ExcelJS from 'exceljs';

const req = createRequire(import.meta.url);
const archiverDir = path.dirname(req.resolve('archiver/package.json'));
const zipStreamDir = path.dirname(createRequire(path.join(archiverDir, 'index.js')).resolve('zip-stream/package.json'));
const copies = [
  { via: 'archiver', from: archiverDir },
  { via: 'zip-stream', from: zipStreamDir },
];

describe('archiver-utils with glob 14 (both copies)', () => {
  for (const { via, from } of copies) {
    test(`the copy under ${via} resolves glob 14 and its file.expand still lists files`, () => {
      const local = createRequire(path.join(from, 'index.js'));
      const utilsDir = path.dirname(local.resolve('archiver-utils/package.json'));
      const utilsReq = createRequire(path.join(utilsDir, 'index.js'));
      const globVersion = (utilsReq('glob/package.json') as { version: string }).version;
      assert.equal(globVersion.split('.')[0], '14', `glob under archiver-utils (${via}) is ${globVersion}`);
      const utils = utilsReq('./index.js') as { file: { expand: (opts: { cwd: string }, patterns: string[]) => string[] } };
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-glob14-'));
      try {
        for (const name of ['a.txt', 'b.txt', 'c.csv']) fs.writeFileSync(path.join(dir, name), name);
        fs.mkdirSync(path.join(dir, 'sub'));
        fs.writeFileSync(path.join(dir, 'sub', 'd.txt'), 'd');
        assert.deepEqual(utils.file.expand({ cwd: dir }, ['*.txt']).sort(), ['a.txt', 'b.txt']);
        assert.deepEqual(utils.file.expand({ cwd: dir }, ['**/*.txt', '!b.txt']).sort(), ['a.txt', 'sub/d.txt']);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

function fill(sheet: ExcelJS.Worksheet) {
  sheet.addRow(['Account', 'Amount']);
  sheet.addRow(['הכנסות Revenue', 1234.5]);
  sheet.addRow(['Rent', -800]);
  sheet.getRow(1).font = { bold: true };
}

function check(sheet: ExcelJS.Worksheet | undefined) {
  assert.ok(sheet);
  assert.equal(sheet.getCell('A2').value, 'הכנסות Revenue');
  assert.equal(sheet.getCell('B2').value, 1234.5);
  assert.equal(sheet.getCell('B3').value, -800);
  assert.equal(sheet.getCell('A1').font?.bold, true);
}

describe('ExcelJS in Node with the overridden dependency tree', () => {
  test('the in-memory writer: write, read back', async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Report');
    fill(sheet);
    sheet.mergeCells('C1:D1');
    const buf = await wb.xlsx.writeBuffer();
    const back = new ExcelJS.Workbook();
    await back.xlsx.load(buf as ArrayBuffer);
    check(back.getWorksheet('Report'));
    assert.equal(back.getWorksheet('Report')?.getCell('D1').isMerged, true);
  });

  test('the streaming writer (archiver → zip-stream → archiver-utils): write, read back', async () => {
    const out = new PassThrough();
    const chunks: Buffer[] = [];
    out.on('data', c => chunks.push(Buffer.from(c)));
    const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: true, useSharedStrings: true });
    const sheet = wb.addWorksheet('Report');
    fill(sheet);
    sheet.getRow(1).commit();
    sheet.commit();
    await wb.commit();
    const back = new ExcelJS.Workbook();
    const zipped = Buffer.concat(chunks);
    await back.xlsx.load(zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength) as ArrayBuffer);
    check(back.getWorksheet('Report'));
  });

  test('CSV still round-trips', async () => {
    const wb = new ExcelJS.Workbook();
    fill(wb.addWorksheet('Report'));
    const csv = await wb.csv.writeBuffer();
    assert.match(csv.toString(), /הכנסות Revenue,1234\.5/);
    const back = new ExcelJS.Workbook();
    const sheet = await back.csv.read(fs.createReadStream(writeTemp(Buffer.from(csv as unknown as Uint8Array))));
    assert.equal(sheet.getCell('A2').value, 'הכנסות Revenue');
    assert.equal(sheet.getCell('B2').value, 1234.5);
  });
});

function writeTemp(buf: Buffer): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lf-csv-')), 'r.csv');
  fs.writeFileSync(file, buf);
  return file;
}
