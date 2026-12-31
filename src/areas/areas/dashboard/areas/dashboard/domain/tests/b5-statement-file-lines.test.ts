/**
 * B-5: QIF, OFX/QFX, CAMT.053 and BAI2 report the physical line (1-based, header counted) on which each
 * transaction starts. The line numbers in b5-statement-file-fixtures.ts were counted by hand.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQIFStatement, parseQIFStatementWithLines } from '../lib/qifParser';
import { parseOFXStatement, parseOFXStatementWithLines } from '../lib/ofxParser';
import { parseCamt053Import, parseCamt053ImportWithLines } from '../lib/camt053Import';
import { parseBAI2Statement, parseBAI2StatementWithLines } from '../lib/bai2Parser';
import { matchOffsets, physicalLinesAt } from '../lib/statementLineNumbers';
import { BAI2_FILE, CAMT_FILE, OFX_FILE, QIF_FILE, withEndings } from './b5-statement-file-fixtures';

const amounts = (lines: Array<{ description: string; amountCents: number }>) => lines.map(line => [line.description, line.amountCents]);

test('B-5: physicalLinesAt counts \\n, \\r\\n and a lone \\r as one break each', () => {
  const text = 'a\nb\r\nc\rd\n\ne';
  //            1  2   3  4  5 6
  assert.deepEqual(physicalLinesAt(text, [0, 2, 5, 7, 9, 10]), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(physicalLinesAt(text, [4]), [2], 'the \\n of a \\r\\n pair is still line 2');
  assert.deepEqual(physicalLinesAt('', []), []);
  assert.deepEqual(matchOffsets('x<A>y<A b="1">', /<A(?:\s[^<>]*)?>/g), [1, 5]);
});

test('B-5: QIF records start on lines 3 and 9, whatever the line endings', () => {
  for (const text of [QIF_FILE, withEndings(QIF_FILE, '\r\n'), withEndings(QIF_FILE, '\r'), '\uFEFF' + QIF_FILE]) {
    const read = parseQIFStatementWithLines(text, 'mdy');
    assert.deepEqual(read.physicalLines, [3, 9]);
    assert.deepEqual(amounts(read.lines), [['Books', -1230], ['Deposit', 10005]]);
    assert.deepEqual(read.lines, parseQIFStatement(text, 'mdy'), 'the existing API keeps its exact output');
  }
});

test('B-5: a QIF record that opens with an ignored field (C, L) starts on that field\'s line', () => {
  // The review's example: the cleared flag CX on line 2 opens the record, so it reports 2, not the D on 3.
  const reviewExample = parseQIFStatementWithLines('!Type:Bank\nCX\nD10/05/2026\nT-12.30\nPBooks\n^', 'mdy');
  assert.deepEqual(reviewExample.physicalLines, [2]);
  assert.deepEqual(amounts(reviewExample.lines), [['Books', -1230]]);
  const text = [
    '!Type:Bank', //   1
    'CX', //           2  first record opens on an ignored field
    'D10/05/2026', //  3
    'T-12.30', //      4
    'PBooks', //       5
    '^', //            6
    'D10/06/2026', //  7  second record opens on D (unchanged by the fix)
    'LSales', //       8  ignored field inside the record moves nothing
    'T100.05', //      9
    'PDeposit', //    10
    '^', //           11
    'LRent', //       12  third record opens on an ignored L
    'D10/07/2026', // 13
    'T-500.00', //    14
    'PLandlord', //   15
    '^', //           16
  ].join('\n');
  for (const variant of [text, withEndings(text, '\r\n')]) {
    const read = parseQIFStatementWithLines(variant, 'mdy');
    assert.deepEqual(read.physicalLines, [2, 7, 12]);
    assert.deepEqual(amounts(read.lines), [['Books', -1230], ['Deposit', 10005], ['Landlord', -50000]]);
  }
});

test('B-5: OFX <STMTTRN> lines 8 and 15; a one-line QFX puts both on line 1', () => {
  for (const text of [OFX_FILE, withEndings(OFX_FILE, '\r\n'), withEndings(OFX_FILE, '\r')]) {
    const read = parseOFXStatementWithLines(text, 'USD');
    assert.deepEqual(read.physicalLines, [8, 15]);
    assert.deepEqual(amounts(read.lines), [['Books', -1230], ['Deposit', 10005]]);
    assert.deepEqual(read.lines, parseOFXStatement(text, 'USD'));
  }
  const oneLine = OFX_FILE.split('\n').slice(4).join('');
  assert.deepEqual(parseOFXStatementWithLines(oneLine, 'USD').physicalLines, [1, 1]);
  assert.deepEqual(parseOFXStatementWithLines('\uFEFF' + OFX_FILE, 'USD').physicalLines, [8, 15], 'a byte-order mark is not a line');
});

test('B-5: CAMT.053 <Ntry> lines 4 and 8, also with namespace prefixes and Windows endings', () => {
  const prefixed = CAMT_FILE.replace('<Document ', '<ns:Document ').replace('</Document>', '</ns:Document>')
    .replaceAll('<Ntry>', '<ns:Ntry>').replaceAll('</Ntry>', '</ns:Ntry>');
  for (const text of [CAMT_FILE, prefixed, withEndings(CAMT_FILE, '\r\n'), withEndings(prefixed, '\r')]) {
    const read = parseCamt053ImportWithLines(text, 'USD');
    assert.deepEqual(read.physicalLines, [4, 8]);
    assert.deepEqual(amounts(read.lines), [['Books', -1230], ['Deposit', 10005]]);
    assert.deepEqual(read.lines, parseCamt053Import(text, 'USD'));
  }
});

test('B-5: BAI2 reports the line of each 16 record, including one that shares a line with an 88', () => {
  for (const text of [BAI2_FILE, withEndings(BAI2_FILE, '\r\n'), withEndings(BAI2_FILE, '\r')]) {
    const read = parseBAI2StatementWithLines(text, 'USD');
    assert.deepEqual(read.physicalLines, [5, 6]);
    assert.deepEqual(amounts(read.lines), [['Books and paper', -1230], ['Deposit', 10005]]);
    assert.deepEqual(read.lines, parseBAI2Statement(text, 'USD'));
  }
});

test('B-5: a refused file reports no lines at all (no partial provenance)', () => {
  assert.throws(() => parseOFXStatementWithLines(OFX_FILE.replace('<FITID>statement-2', '<FITID>statement-1'), 'USD'), /Duplicate FITID/);
  assert.throws(() => parseCamt053ImportWithLines(CAMT_FILE.replace('</Stmt>', '</Stmt><Ntry></Ntry>'), 'USD'), /outside the statement/);
  assert.throws(() => parseQIFStatementWithLines(QIF_FILE.slice(0, -1), 'mdy'), /QIF line 9: Missing \^/);
  assert.throws(() => parseBAI2StatementWithLines(BAI2_FILE.replace('49,12235,5/', '49,12235,6/'), 'USD'), /BAI2 line 7/);
});
