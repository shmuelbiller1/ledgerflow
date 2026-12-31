/** #1470 B09 and B15: the typed edits of a drafted step change what was edited and nothing else. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { billFieldsOf, editableKind, matchFieldsOf, paymentFieldsOf, withBillFields, withMatchFields, withPaymentFields } from '../lib/sandboxReviewContract';

const line = { id: 'line-1', type: 'updateBankLine', data: { status: 'matched', matchedTransactionId: 'entry-1' } };
const cleared = { id: 'entry-1', type: 'updateTransaction', data: { isCleared: true } };

test('a plain match has an editor; any other reconciliation batch does not', () => {
  const kind = (operations: unknown[]) => editableKind('reconciliations.reconcile', { operations });
  assert.equal(kind([line]), 'match');
  assert.equal(kind([cleared, line]), 'match');
  assert.equal(kind([{ ...line, data: { status: 'pending', matchedTransactionId: null } }]), null, 'undoing a match');
  assert.equal(kind([line, { ...line, id: 'line-2' }]), null, 'two bank lines');
  assert.equal(kind([line, { ...cleared, id: 'entry-2' }]), null, 'another entry');
  assert.equal(kind([line, { ...cleared, data: { isCleared: true, lines: [] } }]), null, 'the entry itself changes too');
  assert.equal(kind([line, { ...cleared, type: 'createTransaction' }]), null, 'a new entry');
  assert.equal(editableKind('reconciliations.reconcile'), null);
  assert.equal(editableKind('period.close', {}), null);
});

test('another entry replaces the old one in both places; the bank line stays', () => {
  const input = { operations: [line, cleared], note: 'kept' };
  assert.deepEqual(withMatchFields(input, { bankLineId: 'ignored', transactionId: 'entry-2' }), {
    note: 'kept',
    operations: [{ ...line, data: { status: 'matched', matchedTransactionId: 'entry-2' } }, { ...cleared, id: 'entry-2' }],
  });
  assert.deepEqual(matchFieldsOf(input), { bankLineId: 'line-1', transactionId: 'entry-1' });
});

test('a payment edit changes amounts and the date; a document set to zero is left out', () => {
  const input = { amountCents: 900, paymentDate: '2026-12-01', cashAccountId: 'bank', allocations: [
    { documentId: 'inv-1', documentType: 'invoice', amountCents: 500 }, { documentId: 'inv-2', documentType: 'invoice', amountCents: 400 }] };
  const fields = paymentFieldsOf(input)!;
  assert.deepEqual(withPaymentFields(input, fields), input, 'nothing edited, nothing changed');
  const [first, second] = fields.allocations;
  assert.deepEqual(withPaymentFields(input, { amountCents: 500, date: '2026-12-02', allocations: [first, { ...second, amountCents: 0 }] }),
    { ...input, amountCents: 500, paymentDate: '2026-12-02', allocations: [input.allocations[0]] });
  const applied = { paymentId: 'pay-1', allocations: input.allocations.slice(0, 1) };
  assert.equal(editableKind('payment.apply', applied), 'payment');
  assert.deepEqual(withPaymentFields(applied, { ...paymentFieldsOf(applied)!, allocations: [{ ...first, amountCents: 250 }] }),
    { paymentId: 'pay-1', allocations: [{ ...input.allocations[0], amountCents: 250 }] }, 'no amount or date is added to an application');
});

test('labels: shared values are shown, a change goes on every line, and untouched lines keep their shape', () => {
  const bill = (...rows: Array<Record<string, string> | undefined>) => ({ bill: { amountCents: rows.length * 100, splits: rows.map(row => ({ accountId: 'exp', amountCents: 100, ...(row ? { dimensions: row } : {}) })) } });
  const shown = (input: unknown) => billFieldsOf(input)!.dimensions;
  assert.deepEqual(shown(bill({ vehicle: 'van-1', crew: 'day' }, { vehicle: 'van-1', crew: 'night' })), { vehicle: 'van-1' });
  assert.deepEqual(shown(bill({ vehicle: 'van-1' }, undefined)), {}, 'one line lacks it');
  const mixed = bill({ crew: 'day' }, undefined);
  assert.deepEqual(withBillFields(mixed, { dimensions: shown(mixed) }), mixed);
  assert.deepEqual(withBillFields(mixed, { dimensions: { vehicle: 'van-1' } }), bill({ crew: 'day', vehicle: 'van-1' }, { vehicle: 'van-1' }));
  assert.deepEqual(withBillFields(bill({ vehicle: 'van-1' }), { dimensions: { vehicle: '' } }), bill(undefined), 'clearing it leaves no trace');
  const plain = { bill: { vendorName: 'Northwind Supplies', amountCents: 1_180, taxAmountCents: 180 } };
  assert.deepEqual(withBillFields(plain, { dimensions: {} }), plain);
  assert.deepEqual(withBillFields(plain, { dimensions: { vehicle: 'van-1' } }),
    { bill: { ...plain.bill, splits: [{ description: 'Northwind Supplies', amountCents: 1_000, dimensions: { vehicle: 'van-1' } }] } }, 'a bill without lines gets one to carry the label');
});
