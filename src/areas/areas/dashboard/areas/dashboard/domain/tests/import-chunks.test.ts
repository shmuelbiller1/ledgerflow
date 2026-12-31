/**
 * Q6 (#1477): the import chunker — the whole file is covered, in file order, one chunk per
 * MAX_IMPORT_ROWS rows, and a chunk's issues are reported against the file's row numbers.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { importChunks, chunkIssues } from '../lib/importChunks';

test('Q6: every row of the file is in exactly one chunk, in file order, no silent skip', () => {
  const rows = Array.from({ length: 10_001 }, (_, i) => ({ row: i + 1 }));
  const chunks = importChunks(rows, 2, 2000);
  assert.equal(chunks.length, 6, '10,001 data rows at 2000 per chunk = 6 chunks');
  assert.deepEqual(chunks.map(c => c.rows.length), [2000, 2000, 2000, 2000, 2000, 1]);
  assert.equal(chunks[0].firstRowNumber, 2, 'first data row is file row 2');
  assert.equal(chunks[5].firstRowNumber, 2 + 10000);
  const covered = chunks.flatMap(c => c.rows.map(r => r.row));
  assert.equal(covered.length, 10_001);
  assert.deepEqual(covered, rows.map((_, i) => ({ row: i + 1 })).map(r => r.row));
});

test('Q6: a single-row file is one chunk, and rows stay in order', () => {
  const chunks = importChunks([{ row: 1 }], 2, 2000);
  assert.deepEqual(chunks, [{ index: 0, firstRowNumber: 2, rows: [{ row: 1 }] }]);
});

test('Q6: issues are reported against the file row, not the chunk row', () => {
  const chunks = importChunks(Array.from({ length: 5000 }, (_, i) => ({ row: i + 1 })), 2, 2000);
  const chunk = chunks[2]; // file rows 4002..6001, index 2
  assert.equal(chunk.firstRowNumber, 4002);
  const issues = chunkIssues([{ row: 2, message: 'bad' }, { row: 5, message: 'worse' }], chunk);
  assert.deepEqual(issues.map(i => i.row), [4002, 4005]);
});

test('Q6: a chunk reports its first file row even when row numbers start at the file header', () => {
  const chunks = importChunks(Array.from({ length: 2500 }, (_, i) => i), 1, 2000);
  assert.equal(chunks[1].firstRowNumber, 2001);
  assert.deepEqual(chunks[1].rows, Array.from({ length: 500 }, (_, i) => 2000 + i));
});
