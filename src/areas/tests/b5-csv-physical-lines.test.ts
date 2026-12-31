import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, parseCsvChecked, parseCsvCheckedWithLines } from '../lib/csv';

test('B-5: physical start lines include skipped blanks and newlines within quoted cells', () => {
  const csv = '\uFEFFDate,Description,Amount\r\n\r\n2026-10-01,"First\r\ncontinued",-1.00\r\n  ,, \r\n2026-10-02,"Second\rline",-2.00\r2026-10-03,"Third\nline",-3.00';
  const result = parseCsvCheckedWithLines(csv);
  assert.deepEqual(result.lines, [1, 3, 6, 8]);
  assert.deepEqual(result.rows, parseCsvChecked(csv));
  assert.deepEqual(result.rows, parseCsv(csv));
  assert.equal(result.rows[1][1], 'First\r\ncontinued');
  assert.equal(result.rows[2][1], 'Second\rline');
});

test('B-5: lines follow the existing CSV reader for delimiters, escaped quotes, empty input and rejected quotes', () => {
  const csv = 'Date;Description;Amount\n2026-10-01;"a ""quote""\nand more";-1.00\n2026-10-02;end;-2.00\n';
  const result = parseCsvCheckedWithLines(csv);
  assert.deepEqual(result.lines, [1, 2, 4]);
  assert.deepEqual(result.rows, parseCsvChecked(csv));
  assert.deepEqual(parseCsvCheckedWithLines('\n  ,, \n'), { rows: [], lines: [] });
  assert.throws(() => parseCsvCheckedWithLines('a,"unterminated\n'), /never closed/);
});
