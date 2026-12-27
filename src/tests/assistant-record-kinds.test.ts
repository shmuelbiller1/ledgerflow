import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { personOnlyFor } from '../areas/assistant/domain/personOnly';
import { fieldsOfKind, kindIn, neededByKind, recordProblem } from '../areas/assistant/domain/recordKinds';

const invoice = {
  description: 'Monthly care plan', amountCents: 12000, frequency: 'monthly', nextOccurrence: '2026-04-01', isActive: true, type: 'invoice',
  invoiceTemplate: { customerId: 'c1', customerName: 'Alder Studio', amountCents: 12000, dueDays: 14, items: [{ description: 'Care plan', quantity: 1, unitPriceCents: 12000 }] },
};
const save = (collection: string, data: Record<string, unknown>, more: object = {}) => recordProblem({ collection, data, ...more });

describe('a record an assistant prepares', () => {
  test('a schedule that would never run is refused with the reason', () => {
    assert.equal(save('recurring', invoice), undefined);
    assert.match(save('recurring', { ...invoice, frequency: 'montly' })!, /^frequency: /);
    assert.match(save('recurring', { ...invoice, startDate: '2026-04-01' })!, /startDate: not a field of it \(its fields: .*nextOccurrence/);
    const { isActive: _a, ...without } = invoice;
    assert.match(save('recurring', without)!, /isActive: is missing/);
    assert.match(save('recurring', { ...invoice, invoiceTemplate: undefined })!, /invoiceTemplate/);
    const entry = { description: 'Rent', amountCents: 5000, frequency: 'monthly', nextOccurrence: '2026-04-01', isActive: true };
    assert.match(save('recurring', entry)!, /at least two lines/);
    const lines = (last: number) => ({ ...entry, template: { lines: [{ accountId: 'a', amountCents: 5000 }, { accountId: 'b', amountCents: last }] } });
    assert.match(save('recurring', lines(-4000))!, /add up to zero/);
    assert.equal(save('recurring', lines(-5000)), undefined);
  });

  test('a change is checked only in what it sends', () => {
    assert.equal(save('recurring', { isActive: false }, { id: 'r1' }), undefined);
    assert.equal(save('recurring', { 'invoiceTemplate.notes': 'New rate' }, { id: 'r1' }), undefined);
    assert.equal(save('recurring', { endDate: '2026-12-31', id: 'r1', updatedAt: 'x', workspaceId: 'w' }, { id: 'r1' }), undefined);
    assert.match(save('recurring', { frequency: 'fortnightly' }, { id: 'r1' })!, /frequency/);
    assert.match(save('recurring', { payee: 'Alder' }, { id: 'r1', unset: ['frequency'] })!, /cannot be without/);
    assert.match(save('recurring', { frequency: 'monthly' }, { id: 'r1', create: true })!, /is missing/);
  });

  test('rates are fractions, and a kind with its own action is sent there', () => {
    assert.equal(save('taxRates', { name: 'State', rate: 0.07, type: 'Sales' }), undefined);
    assert.match(save('taxRates', { name: 'State', rate: 7, type: 'Sales' })!, /fraction/);
    assert.match(save('projects', { name: 'Harbor' })!, /project\.create/);
    assert.equal(save('projects', { name: 'Harbor' }, { id: 'p1' }), undefined);
    assert.deepEqual(neededByKind().taxRates, ['name', 'rate', 'type']);
    assert.ok((fieldsOfKind('loans').properties as object));
  });

  test('the words say the kind', () => {
    for (const [words, kind] of [['recurring invoice every month', 'recurring'], ['new purchase order', 'purchaseOrders'], ['add a sales tax rate', 'taxRates'], ['register a loan', 'loans'], ['new fixed asset', 'assets'], ['invoice', undefined]] as const) assert.equal(kindIn(words), kind, words);
  });
});

describe('what only a person does', () => {
  test('it is said, with the page', () => {
    const registry = fs.readFileSync('src/config/registry.tsx', 'utf8');
    for (const [words, page] of [
      ['send invoice reminder', 'sales'], ['email an invoice to the customer', 'sales'], ['send the quote to Alder', 'sales'], ['remind customers who are late', 'sales'],
      ['run payroll', 'payroll'], ['pay my employees', 'payroll'], ['close the month', 'month-end-close'], ['close last month', 'month-end-close'], ['reopen the period', 'month-end-close'],
      ['file the sales tax return', 'taxes'], ['invite a user', 'settings'], ['connect a bank', 'banking'], ['send money to a supplier', 'purchases'], ['wire money to Harbor', 'purchases'], ['please email the statement', 'sales'], ['submit 1099 forms', 'taxes'],
    ] as const) {
      assert.equal(personOnlyFor(words)?.page, page, words);
      assert.ok(registry.includes(`  '${page}': lazy(`), `the app has no page ${page}`);
    }
  });

  test('work an app may prepare is not taken for it', () => {
    for (const words of [
      'reminder to call Alder', 'create invoice', 'invoice', 'record payment', 'pay bill', 'create quote', 'mark invoice as sent', 'mark the estimate sent', 'recurring invoice every month', 'transfer between accounts',
      'move money between our accounts', 'close a project', 'close purchase order', 'sales tax rate', 'payroll journal entry', 'record payroll', 'vendor bank details', 'bank fee', 'match a bank line', 'remove a customer', 'send stock to another warehouse',
      'bill payment by ach', 'remind me to call the customer', 'change the email of a customer', 'customer email address', 'move money to the savings account', 'submit tax rate change', 'customer paid by wire',
    ]) assert.equal(personOnlyFor(words), undefined, words);
  });
});
