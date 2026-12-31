/**
 * D-36 (il-books): what the Uniform Structure writer does with a value that is absent (undefined, null, blank),
 * field kind by field kind — a required field says "<label> is missing." and is written as zeros (or "+" and
 * zeros), an optional one is written as spaces with no problem — and that an optional number that is not digits
 * is written as spaces while a required one is written as zeros. Offsets: A000 1010 at 113 (20), 1016 at 195 (9),
 * 1032 at 416 (3); B100 1366 at 202 (1); B110 1414/1415/1416 at 277/292/307 (15); C100 1215 at 252 (9); D110 1264 at 223 (17),
 * 1265 at 240 (15), 1268 at 285 (4).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { UNIFORM_FIXTURE, type UniformFixtureInput } from '../areas/tax/domain/tax/uniformStructure';
import { writeUniformFiles, type UniformWriteOptions } from '../areas/tax/domain/tax/uniformStructureWriter';

const OPTIONS: UniformWriteOptions = {
  processDate: '20260115',
  processTime: '0930',
  primaryIdentifier: '42',
  software: { name: 'Ledgerflow', version: 'draft', registrationNo: '1', vendorTaxId: '1', vendorName: 'Ledgerflow' },
};
const clone = (): UniformFixtureInput => JSON.parse(JSON.stringify(UNIFORM_FIXTURE)) as UniformFixtureInput;
const records = (text: string, code: string): string[] => text.split('\r\n').filter(line => line.startsWith(code));
const sp = (n: number): string => ' '.repeat(n);
const a000 = (out: ReturnType<typeof writeUniformFiles>) => out.iniText.split('\r\n')[0];
/** a null where the type says number or string: what a loose import can hand the writer */
const nothing = null as unknown as never;

test('D-36 il-books: the fixture writes with no problem (the base the cases below change)', () => {
  assert.deepEqual(writeUniformFiles(clone(), OPTIONS).problems, []);
});

test('D-36 il-books: an absent required number, amount, quantity or date is "missing", null and blank alike', () => {
  for (const taxId of [undefined, nothing, '   ']) {
    const input = clone();
    input.business.taxId = taxId as string;
    const out = writeUniformFiles(input, OPTIONS);
    assert.equal(out.problems[0], 'Business tax ID (field 1003) is missing.', String(taxId));
    assert.equal(a000(out).slice(24, 33), '000000000');
  }
  const input = clone();
  input.journalEntries[0].amountCents = nothing;
  input.journalEntries[1].date = undefined as unknown as string;
  input.documents[0].lines[0].quantity = nothing;
  input.inventory[0].openingStockQty = nothing;
  const out = writeUniformFiles(input, OPTIONS);
  assert.deepEqual(out.problems.filter(p => /missing/.test(p)), [
    'Journal amount (field 1368) is missing.',
    'Journal date (field 1362) is missing.',
    'Journal entry date (field 1375) is missing.',
    'Quantity of document 1001 line 1 is missing.',
    'Opening stock (field 1460) is missing.',
  ]);
  assert.equal(records(out.bkmvdataText, 'B100')[0].slice(206, 221), '+00000000000000');
  assert.equal(records(out.bkmvdataText, 'B100')[1].slice(156, 164), '00000000');
  assert.equal(records(out.bkmvdataText, 'D110')[0].slice(223, 240), '+0000000000000000');
  assert.equal(records(out.bkmvdataText, 'M100')[0].slice(192, 204), '+00000000000');
});

test('D-36 il-books: an absent optional value is spaces, with no problem', () => {
  const input = clone();
  input.accounts[0].openingBalanceCents = nothing;
  input.accounts[0].totalDebitsCents = nothing;
  input.accounts[0].totalCreditsCents = nothing;
  input.documents[0].customerName = undefined;
  input.documents[0].amountAfterDiscountExclVatCents = nothing;
  input.documents[0].vatAmountCents = nothing;
  input.documents[0].amountInclVatCents = nothing;
  input.documents[0].lines[0].unitPriceExclVatCents = nothing;
  const out = writeUniformFiles(input, { ...OPTIONS, baseCurrency: '', software: { ...OPTIONS.software, vendorName: undefined } });
  assert.deepEqual(out.problems, []);
  const [cash] = records(out.bkmvdataText, 'B110');
  assert.deepEqual([cash.slice(277, 292), cash.slice(292, 307), cash.slice(307, 322)], [sp(15), sp(15), sp(15)]);
  const [c100] = records(out.bkmvdataText, 'C100');
  assert.deepEqual([c100.slice(317, 332), c100.slice(332, 347), c100.slice(347, 362)], [sp(15), sp(15), sp(15)]);
  assert.equal(records(out.bkmvdataText, 'D110')[0].slice(240, 255), sp(15));
  assert.deepEqual([a000(out).slice(113, 133), a000(out).slice(416, 419)], [sp(20), sp(3)]);
  // the document totals still count the document, with nothing added for the amounts it does not carry
  assert.deepEqual(out.documentTypeTotals, [{ documentType: '305', count: 1, totalInclVatCents: 0, vatAmountCents: 0 }]);
});

test('D-36 il-books: an optional number that is not digits is spaces; a required one is zeros', () => {
  const input = clone();
  input.documents[0].customerTaxId = 'ABC';
  input.documents[0].lines[0].vatRatePercent = -18;
  input.journalEntries[0].debitCredit = 'x' as '1';
  input.accounts[0].accountKey = 'K'.repeat(16);
  const out = writeUniformFiles(input, { ...OPTIONS, withholdingFileNo: 'W-1' });
  assert.deepEqual(out.problems, [
    // the "x" line counts as a credit: 11,800.00 + 11,800.00 of credits and no debits (checked before the records)
    'Journal lines do not balance: debits 0 vs credits 2360000 minor units.',
    'Journal transaction 1 line 1: debit/credit must be 1 or 2.',
    'Journal debit/credit indicator (field 1366) must be digits, got "x".',
    'Account key (field 1403) is 16 characters; the field holds 15.',
    'Journal account "1000" has no B110 account record.',
    'Counterparty tax ID of document 1001 must be digits, got "ABC".',
    'VAT rate of document 1001 line 1 must be digits, got "-1800".',
    'Withholding file number (field 1016) must be digits, got "W-1".',
  ]);
  assert.equal(records(out.bkmvdataText, 'C100')[0].slice(252, 261), sp(9));
  assert.equal(records(out.bkmvdataText, 'D110')[0].slice(285, 289), sp(4));
  assert.equal(a000(out).slice(195, 204), sp(9));
  // the required one-digit indicator is written as a zero
  assert.equal(records(out.bkmvdataText, 'B100')[0].slice(202, 203), '0');
});

test('D-36 il-books: a zero quantity is "+", at four decimals and at two', () => {
  const input = clone();
  input.documents[0].lines[0].quantity = 0;
  input.inventory[0].totalStockIn = 0;
  const out = writeUniformFiles(input, OPTIONS);
  assert.equal(records(out.bkmvdataText, 'D110')[0].slice(223, 240), '+0000000000000000');
  assert.equal(records(out.bkmvdataText, 'M100')[0].slice(204, 216), '+00000000000');
});

test('D-36 il-books: a blank optional number and a missing street are spaces, with no problem', () => {
  const input = clone();
  input.business.street = undefined;
  input.documents[0].customerTaxId = '   ';
  const out = writeUniformFiles(input, { ...OPTIONS, withholdingFileNo: '  ' });
  assert.deepEqual(out.problems, []);
  assert.equal(records(out.bkmvdataText, 'C100')[0].slice(252, 261), sp(9));
  assert.equal(a000(out).slice(195, 204), sp(9));
});

test('D-36 il-books: line and payment numbers hold four digits; the 10,000th of either is a problem', () => {
  const input = clone();
  const [first] = input.documents;
  first.lines = Array.from({ length: 10000 }, () => ({ description: 'Item', quantity: 1 }));
  first.payments = Array.from({ length: 10000 }, () => ({ paymentMethod: '1' as const, amountCents: 1 }));
  const out = writeUniformFiles(input, OPTIONS);
  assert.deepEqual(out.problems, [
    'Line number of document 1001 has 5 digits; the field holds 4.',
    'Payment line of document 1001 has 5 digits; the field holds 4.',
  ]);
  // the 9,999th still fits
  assert.equal(records(out.bkmvdataText, 'D110')[9998].slice(45, 49), '9999');
});
