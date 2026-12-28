/**
 * D-36 (il-books): the Uniform Structure writer's field formatters at their edges, worked by
 * hand: sign and zero of X9(12)V99 amounts, the exact-fit vs one-digit-over boundary of every
 * numeric kind, the calendar and leap-year rules of 8-digit dates, regex anchors, trimming,
 * the full ISO-8859-8 substitution list, and the OPENFRMT folder name.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { UNIFORM_FIXTURE, type UniformFixtureInput } from '../areas/tax/domain/tax/uniformStructure';
import {
  writeUniformFiles,
  encodeUniformIso88598,
  normalizeUniformText,
  countUniformSubstitutions,
  uniformCharByte,
  uniformOutputPath,
  type UniformWriteOptions,
} from '../areas/tax/domain/tax/uniformStructureWriter';

const OPTIONS: UniformWriteOptions = {
  processDate: '20260115',
  processTime: '0930',
  primaryIdentifier: '42',
  software: { name: 'Ledgerflow', version: 'draft', registrationNo: '1', vendorTaxId: '1' },
};
const READY_NOTE = 'This file has not been checked by the Tax Authority simulator; no acceptance is claimed (readyForFiling: false).';
const clone = (): UniformFixtureInput => JSON.parse(JSON.stringify(UNIFORM_FIXTURE)) as UniformFixtureInput;
const records = (text: string, code: string): string[] =>
  text.split('\r\n').filter(line => line.startsWith(code));
const sp = (n: number): string => ' '.repeat(n);

// Field offsets (from the transcribed layout): B110 1414/1415/1416 at 277/292/307 (15 each);
// D110 1255 at 45 (4), 1264 at 223 (17), 1265 at 240 (15), 1267 at 270 (15), 1268 at 285 (4);
// C100 1215 at 252 (9), 1221/1222/1223 at 317/332/347 (15); B100 1363 at 164 (8);
// M100 1460/1461/1462 at 192/204/216 (12); A000 1004 at 33 (15), 1027 at 390 (4).

test('D-36 il-books: amounts carry their sign, zero is "+", 14 digits fit and 15 do not', () => {
  const input = clone();
  input.accounts[0].openingBalanceCents = -250000; // −2,500.00
  input.accounts[0].totalDebitsCents = 99999999999999; // 14 digits, the most the field holds
  input.accounts[0].totalCreditsCents = 0;
  input.accounts[1].openingBalanceCents = 1; // 0.01
  const out = writeUniformFiles(input, OPTIONS);
  assert.deepEqual(out.problems, []);
  const [cash, sales] = records(out.bkmvdataText, 'B110');
  assert.equal(cash.slice(277, 292), '-00000000250000');
  assert.equal(cash.slice(292, 307), '+99999999999999');
  assert.equal(cash.slice(307, 322), '+00000000000000');
  assert.equal(sales.slice(277, 292), '+00000000000001');
});

test('D-36 il-books: quantities at four and two decimals, signed, rounded, exact fit vs overflow', () => {
  const input = clone();
  input.documents[0].lines = [
    { description: 'Half day', quantity: 2.5, unitPriceExclVatCents: 40000, vatRatePercent: 17.5 },
    { description: 'Refund', quantity: -1, unitPriceExclVatCents: 33333 },
    { description: 'Tiny', quantity: 0.00005 }, // rounds half up to 0.0001
    { description: 'Huge', quantity: 1e11 }, // 1e15 at four decimals: 16 digits, exact fit
  ];
  input.inventory[0].openingStockQty = -2.5;
  input.inventory[0].totalStockIn = 1e8; // 1e10 at two decimals: 11 digits, exact fit
  input.inventory[0].totalStockOut = 0;
  const out = writeUniformFiles(input, OPTIONS);
  const d110 = records(out.bkmvdataText, 'D110');
  assert.deepEqual(d110.map(line => line.slice(223, 240)), [
    '+0000000000025000', '-0000000000010000', '+0000000000000001', '+1000000000000000',
  ]);
  // unit price, line total = round(unit × quantity) (40000 × 2.5 = 100000; 33333 × −1), VAT rate × 100
  assert.deepEqual(d110.map(line => [line.slice(240, 255), line.slice(270, 285), line.slice(285, 289)]), [
    ['+00000000040000', '+00000000100000', '1750'],
    ['+00000000033333', '-00000000033333', sp(4)],
    [sp(15), sp(15), sp(4)],
    [sp(15), sp(15), sp(4)],
  ]);
  assert.deepEqual(d110.map(line => line.slice(45, 49)), ['0001', '0002', '0003', '0004']);
  const [m100] = records(out.bkmvdataText, 'M100');
  assert.deepEqual([m100.slice(192, 204), m100.slice(204, 216), m100.slice(216, 228)], ['-00000000250', '+10000000000', '+00000000000']);
  assert.deepEqual(out.problems, []);

  input.documents[0].lines = [{ description: 'Too many', quantity: 1e12 }];
  input.inventory[0].totalStockIn = 1e9;
  assert.deepEqual(writeUniformFiles(input, OPTIONS).problems, [
    'Quantity of document 1001 line 1 (1000000000000) does not fit the 17-character quantity field.',
    'Total stock in (field 1461) (1000000000) does not fit the 12-character quantity field.',
  ]);
});

test('D-36 il-books: absent optional amounts are blank; absent required ones are zero plus a problem', () => {
  const input = clone();
  delete input.accounts[0].openingBalanceCents;
  delete input.accounts[0].totalDebitsCents;
  delete input.accounts[0].totalCreditsCents;
  delete input.documents[0].customerTaxId;
  delete input.documents[0].amountAfterDiscountExclVatCents;
  delete input.documents[0].vatAmountCents;
  delete input.documents[0].amountInclVatCents;
  const out = writeUniformFiles(input, OPTIONS);
  assert.deepEqual(out.problems, []);
  const [cash] = records(out.bkmvdataText, 'B110');
  assert.equal(cash.slice(277, 322), sp(45));
  const [c100] = records(out.bkmvdataText, 'C100');
  assert.equal(c100.slice(252, 261), sp(9));
  assert.equal(c100.slice(317, 362), sp(45));
  assert.deepEqual(out.documentTypeTotals, [{ documentType: '305', count: 1, totalInclVatCents: 0, vatAmountCents: 0 }]);

  const missing = clone();
  missing.business.name = 'Cohen – Levi “Ltd” ״א״';
  (missing.journalEntries[0] as { amountCents?: number }).amountCents = undefined;
  (missing.documents[0].lines[0] as { quantity?: number }).quantity = undefined;
  (missing.inventory[0] as { openingStockQty?: number }).openingStockQty = undefined;
  missing.journalEntries[1].valueDate = ' 20250115 ';
  const out2 = writeUniformFiles(missing, { processDate: '20260115', processTime: '', primaryIdentifier: ' 42 ' });
  assert.deepEqual(out2.problems, [
    'Process start time (field 1027) must be HHMM, got "".',
    'Software name (field 1007) is missing.',
    'Software version (field 1008) is missing.',
    'Journal lines do not balance: debits NaN vs credits 1180000 minor units.',
    'Journal amount (field 1368) is missing.',
    'Quantity of document 1001 line 1 is missing.',
    'Line total of document 1001 line 1 is not a whole number of minor units (NaN).',
    'Opening stock (field 1460) is missing.',
  ]);
  // 5 substitutions: the en dash, both curly quotes and both gershayim
  assert.deepEqual(out2.notes, [
    'The software registration number (field 1006) is not recorded; it is written as zeros.',
    "The software vendor's tax ID (field 1009) is not recorded; it is written as zeros.",
    '5 character(s) were written with the ISO-8859-8 substitution list (gershayim, dashes, curly quotes, ellipsis, non-breaking space).',
    READY_NOTE,
  ]);
  const a000 = out2.iniText.split('\r\n')[0];
  assert.equal(a000.slice(33, 48), '000000000000042'); // " 42 " trimmed
  assert.equal(a000.slice(390, 394), '0000');
  assert.equal(a000.slice(214, 264), 'Cohen - Levi "Ltd" "א"' + sp(28));
  const b100 = records(out2.bkmvdataText, 'B100');
  assert.equal(b100[0].slice(206, 221), '+00000000000000');
  assert.equal(b100[1].slice(164, 172), '20250115'); // the value date, trimmed
  assert.equal(records(out2.bkmvdataText, 'D110')[0].slice(223, 240), '+0000000000000000');
  assert.equal(records(out2.bkmvdataText, 'M100')[0].slice(192, 204), '+00000000000');
});

test('D-36 il-books: every field label in the problems list', () => {
  const b = clone();
  b.business.street = 'S'.repeat(51);
  b.business.houseNo = 'H'.repeat(11);
  b.business.zip = 'Z'.repeat(9);
  Object.assign(b.journalEntries[0], { transactionNo: 'T1', valueDate: '2025011', accountKey: 'K'.repeat(16), details: 'D'.repeat(51) });
  Object.assign(b.accounts[1], {
    accountName: 'N'.repeat(51), trialBalanceCode: 'C'.repeat(16), trialBalanceCodeDescription: 'E'.repeat(31),
    openingBalanceCents: 0.5, totalDebitsCents: 0.5, totalCreditsCents: 0.5,
  });
  const n = 'N'.repeat(21);
  Object.assign(b.documents[0], {
    documentNo: n, customerName: 'C'.repeat(51), customerTaxId: 'abc', issueDate: '20250132',
    amountAfterDiscountExclVatCents: 0.5, vatAmountCents: 0.5, amountInclVatCents: 0.5,
    lines: [{ description: 'L'.repeat(31), quantity: 1, unitPriceExclVatCents: 0.5, vatRatePercent: 100 }],
    payments: [{ paymentMethod: 'X', amountCents: 0.5, date: '20250431' }],
  });
  Object.assign(b.inventory[0], { internalItemCode: 'I'.repeat(21), itemName: 'M'.repeat(51), totalStockOut: Number.NaN });
  const out = writeUniformFiles(b, {
    ...OPTIONS, withholdingFileNo: 'abc', baseCurrency: 'ILSX',
    software: { name: 'W'.repeat(21), version: 'V'.repeat(21), vendorName: 'R'.repeat(21), registrationNo: '1', vendorTaxId: '1' },
  });
  assert.deepEqual(out.problems, [
    'Software name (field 1007) is 21 characters; the field holds 20.',
    'Software version (field 1008) is 21 characters; the field holds 20.',
    'Software vendor name (field 1010) is 21 characters; the field holds 20.',
    'Business street (field 1019) is 51 characters; the field holds 50.',
    'Business house number (field 1020) is 11 characters; the field holds 10.',
    'Business ZIP (field 1022) is 9 characters; the field holds 8.',
    'Journal transaction number must be digits, got "T1".',
    'Journal details (field 1361) is 51 characters; the field holds 50.',
    'Journal value date (field 1363) must be YYYYMMDD, got "2025011".',
    'Journal account key (field 1364) is 16 characters; the field holds 15.',
    'Account name (field 1404) is 51 characters; the field holds 50.',
    'Trial balance code (field 1405) is 16 characters; the field holds 15.',
    'Trial balance description (field 1406) is 31 characters; the field holds 30.',
    'Account opening balance (field 1414) is not a whole number of minor units (0.5).',
    'Account total debits (field 1415) is not a whole number of minor units (0.5).',
    'Account total credits (field 1416) is not a whole number of minor units (0.5).',
    'Journal account "KKKKKKKKKKKKKKKK" has no B110 account record.',
    `Document number ${n} is 21 characters; the field holds 20.`,
    `Issue date of document ${n} is not a real calendar day (20250132).`,
    `Counterparty of document ${n} is 51 characters; the field holds 50.`,
    `Counterparty tax ID of document ${n} must be digits, got "abc".`,
    `Amount excl. VAT of document ${n} is not a whole number of minor units (0.5).`,
    `VAT of document ${n} is not a whole number of minor units (0.5).`,
    `Amount incl. VAT of document ${n} is not a whole number of minor units (0.5).`,
    `Line description of document ${n} line 1 is 31 characters; the field holds 30.`,
    `Unit price of document ${n} line 1 is not a whole number of minor units (0.5).`,
    `VAT rate of document ${n} line 1 has 5 digits; the field holds 4.`,
    `Line date of document ${n} is not a real calendar day (20250132).`,
    `Payment method of document ${n} must be digits, got "X".`,
    `Payment amount of document ${n} is not a whole number of minor units (0.5).`,
    `Payment date of document ${n} is not a real calendar day (20250431).`,
    'Item code (field 1455) is 21 characters; the field holds 20.',
    'Item name (field 1456) is 51 characters; the field holds 50.',
    'Total stock out (field 1462) is not a number (NaN).',
    'Withholding file number (field 1016) must be digits, got "abc".',
    'Base currency (field 1032) is 4 characters; the field holds 3.',
  ]);
});

test('D-36 il-books: 8-digit dates are real calendar days under the Gregorian leap rule', () => {
  const verdict = (date: string): string => {
    const input = clone();
    input.documents[0].issueDate = date;
    input.documents[0].payments[0].date = '20250115';
    const problems = writeUniformFiles(input, OPTIONS).problems;
    return problems.length === 0 ? 'ok' : problems[0];
  };
  const notReal = (date: string): string => `Issue date of document 1001 is not a real calendar day (${date}).`;
  const notShape = (date: string): string => `Issue date of document 1001 must be YYYYMMDD, got ${JSON.stringify(date)}.`;
  assert.equal(verdict('20240229'), 'ok'); // divisible by 4
  assert.equal(verdict('20000229'), 'ok'); // divisible by 400
  assert.equal(verdict('21000229'), notReal('21000229')); // by 100, not 400
  assert.equal(verdict('20230229'), notReal('20230229'));
  assert.equal(verdict('20250228'), 'ok');
  assert.equal(verdict('20250131'), 'ok');
  assert.equal(verdict('20250132'), notReal('20250132'));
  assert.equal(verdict('20251130'), 'ok');
  assert.equal(verdict('20251131'), notReal('20251131'));
  assert.equal(verdict('20251231'), 'ok');
  assert.equal(verdict('20250100'), notReal('20250100'));
  assert.equal(verdict('20250001'), notReal('20250001'));
  assert.equal(verdict('20251301'), notReal('20251301'));
  assert.equal(verdict('x2025011'), notShape('x2025011'));
  assert.equal(verdict('2025011x'), notShape('2025011x'));
  assert.equal(verdict('20250115x'), notShape('20250115x'));
  assert.equal(verdict('x20250115'), notShape('x20250115'));
});

test('D-36 il-books: digit fields are anchored at both ends; HHMM too', () => {
  const problemsFor = (primaryIdentifier: string, processTime: string): string[] =>
    writeUniformFiles(UNIFORM_FIXTURE, { ...OPTIONS, primaryIdentifier, processTime }).problems;
  assert.deepEqual(problemsFor('x42', '0930x'), [
    'Primary identifier (field 1004) must be digits, got "x42".',
    'Process start time (field 1027) must be HHMM, got "0930x".',
  ]);
  assert.deepEqual(problemsFor('42x', 'x0930'), [
    'Primary identifier (field 1004) must be digits, got "42x".',
    'Process start time (field 1027) must be HHMM, got "x0930".',
  ]);
  assert.deepEqual(problemsFor('1'.repeat(15), '2359'), []);
  assert.deepEqual(problemsFor('1'.repeat(16), '2359'), ['Primary identifier (field 1004) has 16 digits; the field holds 15.']);
});

test('D-36 il-books: every ISO-8859-8 substitution, counted one by one', () => {
  const all = '״׳–—‘’“”…\u00a0‗';
  assert.equal(normalizeUniformText(all), '"\'--\'\'""... _');
  assert.equal(countUniformSubstitutions(all), 11);
  assert.equal(countUniformSubstitutions('……x…'), 3);
  assert.equal(countUniformSubstitutions('plain'), 0);
  assert.deepEqual([...encodeUniformIso88598('א״ת…')], [0xe0, 0x22, 0xfa, 0x2e, 0x2e, 0x2e]);
  assert.throws(() => encodeUniformIso88598('a😀'), /is not in ISO-8859-8/);
  assert.equal(uniformCharByte('\u007f'), 0x7f);
  assert.equal(uniformCharByte('\u0080'), undefined);
  assert.equal(uniformCharByte('×'), 0xaa);
});

test('D-36 il-books: the OPENFRMT folder keeps the dealer number as written', () => {
  assert.equal(uniformOutputPath('512345678', '2025', '20260115', '0930'), 'OPENFRMT/512345678.2025/01150930');
  assert.equal(uniformOutputPath('012345678', '2025', '20261231', '2359'), 'OPENFRMT/012345678.2025/12312359');
  assert.equal(uniformOutputPath('000000001', '2025', '20260101', '0000'), 'OPENFRMT/000000001.2025/01010000');
  assert.equal(uniformOutputPath('0123456789', '2025', '20260101', '0000'), 'OPENFRMT/0123456789.2025/01010000');
});
