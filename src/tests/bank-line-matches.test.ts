/**
 * PLAN §20: which open invoice or bill a waiting bank line pays. `clear` is the answer that may one day be recorded without
 * asking, so nearly every test here is a case that must NOT be clear.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchBankLines, type MatchInput, type OpenDocument, type WaitingBankLine } from '../areas/banking/domain/bankLineMatches';

const line = (over: Partial<WaitingBankLine> = {}): WaitingBankLine => ({ id: 'l1', date: '2026-12-10', description: 'ACH BLUE HERON CATERING', amountCents: 45000, currency: 'USD', accountId: 'bank', ...over });
const invoice = (over: Partial<OpenDocument> = {}): OpenDocument => ({ id: 'i1', kind: 'invoice', number: 'INV-1042', partyId: 'c1', partyName: 'Blue Heron Catering LLC', currency: 'USD', dueCents: 45000, date: '2026-12-01', ...over });
const run = (over: Partial<MatchInput> = {}) => matchBankLines({ home: 'USD', lines: [line()], documents: [invoice()], movements: [], parties: [{ id: 'c1', kind: 'customer', name: 'Blue Heron Catering LLC' }], ...over });
const only = (over: Partial<MatchInput>) => { const found = run(over); assert.equal(found.length, 1); return { verdict: found[0].verdict, reasons: found[0].reasons }; };
const CLEAR = { verdict: 'clear', reasons: [] };
const ask = (...reasons: string[]) => ({ verdict: 'ask', reasons });

test('one open invoice with the same amount, and the bank names the customer: clear', () => {
  assert.deepEqual(only({}), CLEAR);
  assert.deepEqual(only({ lines: [line({ description: 'Deposit ref BLUEHERONCATERING 88' })] }), CLEAR, 'written as one word');
  assert.deepEqual(only({ lines: [line({ description: 'Deposit INV 1042' })] }), CLEAR, 'by the invoice number');
  assert.deepEqual(only({ lines: [line({ description: 'Deposit 7731', suggestion: { contactId: 'c1', contactKind: 'customer', tags: [], dimensions: {}, ruleIds: ['r'] } })] }), CLEAR, 'by a bank rule a person made');
});

test('money out is matched to bills only, money in to invoices only', () => {
  const bill = invoice({ id: 'b1', kind: 'bill', number: 'B-778', partyId: 'v1', partyName: 'Orchid Print Shop' });
  const out = line({ amountCents: -45000, description: 'ORCHID PRINT SHOP' });
  assert.deepEqual(only({ lines: [out], documents: [bill, invoice()] }), CLEAR);
  assert.deepEqual(run({ lines: [out], documents: [invoice()] }), []);
  assert.deepEqual(run({ lines: [line()], documents: [bill] }), []);
});

test('another amount is no match at all, so a part payment is never offered as one', () => {
  assert.deepEqual(run({ lines: [line({ amountCents: 44999 })] }), []);
  assert.deepEqual(run({ lines: [line({ amountCents: 0 })] }), []);
});

test('anything else that could be right means a person decides', () => {
  assert.deepEqual(only({ documents: [invoice(), invoice({ id: 'i2', number: 'INV-1050' })] }), ask('severalDocuments'));
  assert.deepEqual(only({ lines: [line({ description: 'ONLINE TRANSFER 7731' })] }), ask('notNamed'));
  assert.deepEqual(only({ documents: [invoice({ partyId: undefined })], parties: [] }), ask('notNamed'));
  assert.deepEqual(only({ parties: [{ id: 'c9', kind: 'customer', name: 'Heron Catering' }] }), ask('namesAnother'));
  assert.deepEqual(only({ lines: [line({ suggestion: { contactId: 'c9', tags: [], dimensions: {}, ruleIds: ['r'] } })] }), ask('namesAnother'));
  assert.deepEqual(only({ lines: [line({ suggestion: { accountId: 'fees', tags: [], dimensions: {}, ruleIds: ['r'] } })] }), ask('ruleSaysOther'));
  assert.deepEqual(only({ lines: [line({ date: '2026-11-30' })] }), ask('beforeDocument'));
  assert.deepEqual(only({ lines: [line({ date: '' })] }), ask('beforeDocument'));
  assert.deepEqual(only({ lines: [line({ bankChange: 'modified' })] }), ask('bankChanged'));
  assert.deepEqual(only({ lines: [line({ stillReading: true })] }), ask('stillReading'));
  assert.deepEqual(only({ lines: [line({ undone: true })] }), ask('undone'));
  const bill = invoice({ id: 'b1', kind: 'bill', number: 'B-778', partyId: 'v1', partyName: 'Orchid Print Shop', waitsForApproval: true });
  assert.deepEqual(only({ lines: [line({ amountCents: -45000, description: 'ORCHID PRINT SHOP' })], documents: [bill] }), ask('notApproved'));
  assert.deepEqual(only({ incomplete: true }), ask('tooMany'));
});

test('the same money could be half of another invoice, or two of them together: a person decides, unless the bank names the number', () => {
  const half = invoice({ id: 'i2', number: 'INV-1050', dueCents: 90000 });
  const pair = [invoice({ id: 'i3', number: 'INV-1051', dueCents: 20000 }), invoice({ id: 'i4', number: 'INV-1052', dueCents: 25000 })];
  assert.deepEqual(only({ documents: [invoice(), half] }), ask('otherSplit'));
  assert.deepEqual(only({ documents: [invoice(), ...pair] }), ask('otherSplit'));
  assert.deepEqual(only({ documents: [invoice(), half, ...pair], lines: [line({ description: 'BLUE HERON CATERING INV-1042' })] }), CLEAR);
  assert.deepEqual(only({ documents: [invoice(), { ...half, partyId: 'c2', partyName: 'Kestrel Coffee' }] }), CLEAR, 'somebody else');
  assert.deepEqual(only({ documents: [invoice(), { ...half, dueCents: 70000 }] }), CLEAR, 'another open invoice alone is no doubt');
});

test('two bank lines of one amount: neither is clear, because one invoice cannot take both', () => {
  const found = run({ lines: [line(), line({ id: 'l2', date: '2026-12-11' })] });
  assert.deepEqual(found.map(match => [match.line.id, match.verdict, match.reasons]), [['l1', 'ask', ['severalLines']], ['l2', 'ask', ['severalLines']]]);
});

test('a payment somebody already entered by hand is not entered again', () => {
  const move = { entryId: 'e1', date: '2026-12-08', accountId: 'bank', amountCents: 45000 };
  assert.deepEqual(only({ movements: [move] }), ask('alreadyRecorded'));
  assert.deepEqual(only({ movements: [move], lines: [line({ accountId: undefined })] }), ask('alreadyRecorded'), 'a line of an unknown account');
  assert.deepEqual(only({ movements: [{ ...move, date: 'unknown' }] }), ask('alreadyRecorded'), 'a date that cannot be read counts');
  assert.deepEqual(only({ movements: [{ ...move, date: '2026-11-20' }] }), CLEAR, 'three weeks earlier is other money');
  assert.deepEqual(only({ movements: [{ ...move, accountId: 'savings' }] }), CLEAR, 'another bank account');
  assert.deepEqual(only({ movements: [{ ...move, amountCents: -45000 }] }), CLEAR, 'money that went out');
});

test('yen and dinar books match in their own units; one currency never pays another', () => {
  for (const home of ['JPY', 'KWD']) assert.deepEqual(only({ home, lines: [line({ currency: home })], documents: [invoice({ currency: home })] }), CLEAR);
  assert.deepEqual(run({ lines: [line({ currency: 'EUR' })] }), [], '450 euros do not pay a 450 dollar invoice');
});

test('a line and a document in the same other currency are as certain as at home, once the rates are there and sound', () => {
  const euro = { lines: [line({ currency: 'EUR' })], documents: [invoice({ currency: 'EUR', exchangeRate: 1.1 })] };
  const rates = (onInvoiceDay?: number, onPayDay?: number) => (currency: string, date: string) => (currency !== 'EUR' ? undefined : date === '2026-12-01' ? onInvoiceDay : date === '2026-12-10' ? onPayDay : undefined);
  assert.deepEqual(only({ ...euro, rateOf: rates(1.1, 1.12) }), CLEAR);
  assert.equal(run({ ...euro, rateOf: rates(1.1, 1.12) })[0].homeCents, 50400, 'the limit is compared at the higher rate');
  assert.equal(run({ ...euro, rateOf: rates(1.1, 1.05) })[0].homeCents, 49500);
  assert.deepEqual(only(euro), ask('noRate'));
  assert.deepEqual(only({ ...euro, rateOf: rates(1.1) }), ask('noRate'), 'the day the money moved');
  assert.deepEqual(only({ ...euro, rateOf: rates(undefined, 1.12) }), ask('noRate'), 'the day of the invoice');
  assert.deepEqual(only({ ...euro, documents: [invoice({ currency: 'EUR' })], rateOf: rates(1.1, 1.12) }), ask('noRate'), 'an invoice without a rate is never read as 1');
  assert.deepEqual(only({ ...euro, documents: [invoice({ currency: 'EUR', exchangeRate: 1 })], rateOf: rates(1.1, 1.12) }), ask('rateApart'));
  assert.deepEqual(only({ ...euro, documents: [invoice({ currency: 'EUR', exchangeRate: 1.15 })], rateOf: rates(1.1, 1.12) }), CLEAR, 'within five in a hundred');
});

test('a payment in another currency that is in the books already, in the books\' money, is not entered again', () => {
  const euro = { lines: [line({ currency: 'EUR' })], documents: [invoice({ currency: 'EUR', exchangeRate: 1.1 })], rateOf: () => 1.1 };
  const move = { entryId: 'e1', date: '2026-12-08', accountId: 'bank', amountCents: 50000 };
  assert.deepEqual(only({ ...euro, movements: [move] }), ask('alreadyRecorded'), 'at a rate somebody typed');
  assert.deepEqual(only({ ...euro, movements: [{ ...move, amountCents: -50000 }] }), CLEAR);
  assert.deepEqual(only({ ...euro, movements: [{ ...move, amountCents: 90000 }] }), CLEAR);
  assert.deepEqual(only({ ...euro, movements: [{ ...move, accountId: 'savings' }] }), CLEAR);
  assert.deepEqual(only({ ...euro, rateOf: undefined, movements: [move] }), ask('noRate', 'alreadyRecorded'), 'a missing rate still warns that this money may be in the books already');
});

test('yen and dinars convert in their own smallest units', () => {
  const yen = run({ lines: [line({ currency: 'JPY' })], documents: [invoice({ currency: 'JPY', exchangeRate: 0.0065 })], rateOf: () => 0.0065 });
  assert.equal(yen[0].homeCents, 29250, '45,000 yen are 292.50 dollars');
  const dinar = run({ lines: [line({ currency: 'KWD' })], documents: [invoice({ currency: 'KWD', exchangeRate: 3.25 })], rateOf: () => 3.25 });
  assert.equal(dinar[0].homeCents, 14625, '45.000 dinars are 146.25 dollars');
});

test('names: a short number, a very short name or half a name says nothing; Hebrew names work', () => {
  assert.deepEqual(only({ documents: [invoice({ number: '12' })], lines: [line({ description: 'TRANSFER 12' })] }), ask('notNamed'));
  assert.deepEqual(only({ documents: [invoice({ number: undefined, partyName: 'AB Ltd' })], lines: [line({ description: 'AB 7731' })] }), ask('notNamed'));
  assert.deepEqual(only({ lines: [line({ description: 'BLUE 7731' })] }), ask('notNamed'));
  assert.deepEqual(only({ documents: [invoice({ partyName: 'מאפיית השקד בע"מ' })], parties: [], lines: [line({ description: 'העברה מאפיית השקד' })] }), CLEAR);
});

test('clear ones come first, then the oldest', () => {
  const found = run({
    lines: [line({ id: 'late', date: '2026-12-20', description: 'X', amountCents: 100 }), line({ id: 'early', date: '2026-12-05', description: 'X', amountCents: 200 }), line({ id: 'sure', date: '2026-12-22' })],
    documents: [invoice(), invoice({ id: 'i2', dueCents: 100 }), invoice({ id: 'i3', dueCents: 200 })],
  });
  assert.deepEqual(found.map(match => match.line.id), ['sure', 'early', 'late']);
});
