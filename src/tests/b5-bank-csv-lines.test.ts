import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUsBankCsv, parseUsBankCsvWithLines } from '../areas/banking/domain/usBankCsv';
import { readIsraeliBankCsv, readIsraeliBankCsvWithLines } from '../areas/banking/domain/israeliBankCsv';

import { US_CSV, IL_CSV } from './b5-bank-csv-fixtures';

test('B-5: US bank row starts survive preambles, blanks, multiline text and skipped balances', () => {
  const read = parseUsBankCsvWithLines(US_CSV, 'boa-checking');
  assert.deepEqual(read.physicalLines, [4, 7]);
  assert.deepEqual(read.lines.map(row => [row.description, row.amountCents]), [['First\r\ncontinued', -200], ['Second', 300]]);
  assert.deepEqual(read.lines, parseUsBankCsv(US_CSV, 'boa-checking'), 'existing API keeps its exact output');
});

test('B-5: Israeli bank row starts skip summaries and count quoted newlines', () => {
  const read = readIsraeliBankCsvWithLines(IL_CSV, 'dmy');
  assert.deepEqual(read.physicalLines, [3, 6]);
  assert.deepEqual(read.lines.map(row => [row.description, row.amountCents]), [['First\ncontinued', -200], ['Second', 300]]);
  assert.deepEqual({ lines: read.lines, columns: read.columns }, readIsraeliBankCsv(IL_CSV, 'dmy'));
});

test('B-5: headerless Wells Fargo first row retains its actual physical line', () => {
  const read = parseUsBankCsvWithLines('\n10/02/2026,-2.00,*,123,First\n\n10/03/2026,3.00,*,456,Second', 'wells-fargo-checking');
  assert.deepEqual(read.physicalLines, [2, 4]);
  assert.equal(read.lines.length, 2);
});
