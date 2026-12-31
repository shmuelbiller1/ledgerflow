import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { personOnlyFor } from '../areas/assistant/domain/personOnly';
import { orderDecision } from '../lib/purchaseOrders';
import { recurringEstimateSchedule } from '../lib/recurringEstimates';
import { recurringInvoiceSchedule } from '../lib/recurringInvoices';
import { fieldsOfKind, kindIn, neededByKind, recordProblem } from '../areas/assistant/domain/recordKinds';

const invoice = {
  description: 'Monthly care plan', amountCents: 12000, frequency: 'monthly', nextOccurrence: '2026-04-01', isActive: true, type: 'invoice',
  invoiceTemplate: { customerId: 'c1', customerName: 'Alder Studio', amountCents: 12000, dueDays: 14, items: [{ description: 'Care plan', quantity: 1, rateCents: 12000, amountCents: 12000 }] },
};
const save = (collection: string, data: Record<string, unknown>, more: object = {}) => recordProblem({ collection, data, ...more });

describe('a record an assistant prepares', () => {
  test('a schedule that would never run is refused with the reason', () => {
    assert.equal(save('recurring', invoice), undefined);
    assert.match(save('recurring', { ...invoice, frequency: 'montly' })!, /^frequency: /);
    assert.match(save('recurring', { ...invoice, startDate: '2026-04-01' })!, /startDate: not a field to send \(its fields: .*nextOccurrence/);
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
    assert.equal(fieldsOfKind('loans').required, undefined, 'a change sends only what changes');
    assert.match(String(fieldsOfKind('loans').description), /A new one needs lender/);
  });

  test('what the screens save and the books keep is let through', () => {
    const estimate = recurringEstimateSchedule({ id: 'e1', customerId: 'c1', customerName: 'Alder', amountCents: 500, date: '2026-01-05', expiryDate: '2026-02-04', lines: [{ id: 'l', description: 'Plan', quantity: 1, amountCents: 500 }] } as never, 'monthly', '2026-02-05');
    assert.equal(save('recurring', JSON.parse(JSON.stringify(estimate)) as Record<string, unknown>), undefined);
    const own = JSON.parse(JSON.stringify(recurringInvoiceSchedule({ id: 'i1', customerId: 'c1', customerName: 'Alder', number: '7', date: '2026-01-05', dueDate: '2026-02-04', amountCents: 500, items: [{ id: 'l', description: 'Plan', quantity: 1, rateCents: 500, amountCents: 500, accountId: 'a' }], recurringInterval: 'monthly' }))) as Record<string, unknown>;
    assert.equal(save('recurring', own), undefined);
    assert.equal(save('recurring', { ...own, id: 'r1', lastOccurrence: '2026-02-05', generatedCount: 1, endDate: null }, { id: 'r1' }), undefined, 'a record sent back whole');
    assert.match(save('recurring', { ...own, generatedCount: 1 })!, /generatedCount: not a field to send/);
    for (const change of [orderDecision(true, 'u1', '2026-01-05T00:00:00Z'), { status: 'billed', billId: 'b1' }, { blanket: null }, { expectedDeliveryDate: '' }]) assert.equal(save('purchaseOrders', change, { id: 'p1' }), undefined, JSON.stringify(change));
    assert.equal(save('assets', { warrantyExpires: null, depreciatedThrough: '2026-01', costAdditions: [] }, { id: 'a1' }), undefined);
    assert.equal(save('loans', { note: 'New bank', payments: [{ period: 1 }] }, { id: 'l1' }), undefined);
  });

  test('figures that disagree, days that do not exist and a pause that does not stop it are refused', () => {
    assert.match(save('recurring', { ...invoice, invoiceTemplate: { ...invoice.invoiceTemplate, items: [{ description: 'Care plan', quantity: 1, unitPriceCents: 12000 }] } })!, /rateCents/);
    assert.match(save('recurring', { ...invoice, amountCents: 1 })!, /invoiceTemplate says 12000/);
    assert.match(save('recurring', { ...invoice, amountCents: 1, invoiceTemplate: { ...invoice.invoiceTemplate, amountCents: 1 } })!, /items add up to 12000/);
    assert.equal(save('recurring', { ...invoice, amountCents: 14400, invoiceTemplate: { ...invoice.invoiceTemplate, amountCents: 14400, taxAmountCents: 2400 } }), undefined);
    assert.match(save('recurring', { ...invoice, invoiceTemplate: { ...invoice.invoiceTemplate, items: [{ description: 'Care plan', quantity: 0, rateCents: 12000, amountCents: 12000 }] } })!, /quantity: each invoice line needs a quantity greater than zero/);
    assert.match(save('recurring', { ...invoice, invoiceTemplate: { ...invoice.invoiceTemplate, items: [{ description: 'Care plan', quantity: -1, rateCents: 12000, amountCents: 12000 }] } })!, /quantity: an invoice line cannot have a negative quantity; a negative quantity goes to a credit note/);
    assert.match(save('recurring', { ...invoice, nextOccurrence: '2026-02-31' })!, /no such day/);
    assert.match(save('recurring', { ...invoice, endDate: '2026-03-01' })!, /before the first day/);
    assert.match(save('recurring', { status: 'paused' }, { id: 'r1' })!, /isActive false/);
    assert.match(save('recurring', { ...invoice, type: 'estimate', invoiceTemplate: undefined })!, /estimateTemplate/);
    const order = { poNumber: 'PO-1', vendorId: 'v', vendorName: 'Fern', issueDate: '2026-01-05', status: 'draft', currency: 'USD', totalAmountCents: 250, items: [{ id: '1', description: 'Pipe', quantity: 2.5, unitPriceCents: 100, totalCents: 250 }] };
    assert.equal(save('purchaseOrders', order), undefined);
    assert.match(save('purchaseOrders', { ...order, totalAmountCents: 1 })!, /add up to 250/);
    const vat = { name: 'VAT', rate: 0.2, type: 'Sales' };
    assert.equal(save('taxRates', { ...vat, components: [{ name: 'VAT', rate: 20 }] }), undefined);
    assert.match(save('taxRates', { ...vat, components: [{ name: 'VAT', rate: 0.2 }] })!, /a percent: 20 is 20%/);
    assert.equal(save('taxRates', { name: 'Income tax', type: 'Income', rate: 0.25 }, { id: 't1' }), undefined, 'a rate without parts');
    assert.equal(save('recurring', { endDate: '2026-03-01', nextOccurrence: '2026-04-01', status: 'completed', isActive: false }, { id: 'r1' }), undefined, 'a finished schedule');
    assert.match(save('taxRates', { rate: 0.25 }, { id: 't1' })!, /send them with the new rate/);
    const loan = { lender: 'Mill Bank', principalCents: 100, annualRate: 0.05, termMonths: 12, startDate: '2026-01-05', firstPaymentDate: '2026-02-05', liabilityAccountId: 'a', interestAccountId: 'b', bankAccountId: 'c', currency: 'USD', reference: 'LOAN-1' };
    assert.equal(save('loans', loan), undefined);
    assert.match(save('loans', { ...loan, firstPaymentDate: '2026-01-05' })!, /after startDate/);
    assert.match(save('loans', { ...loan, bankAccountId: 'a' })!, /three different accounts/);
  });

  test('the words say the kind', () => {
    for (const [words, kind] of [['recurring invoice every month', 'recurring'], ['new purchase order', 'purchaseOrders'], ['add a sales tax rate', 'taxRates'], ['register a loan', 'loans'], ['new fixed asset', 'assets'], ['invoice', undefined], ['recurring bill for the mortgage', 'recurring'], ['edit estimate for equipment', undefined], ['monthly project record', undefined]] as const) assert.equal(kindIn(words), kind, words);
  });
});

describe('what only a person does', () => {
  test('it is said, with the page', () => {
    const registry = fs.readFileSync('src/config/registry.tsx', 'utf8');
    for (const [words, page] of [
      ['send invoice reminder', 'sales'], ['email an invoice to the customer', 'sales'], ['send the quote to Alder', 'sales'], ['remind customers who are late', 'sales'],
      ['run payroll', 'payroll'], ['pay my employees', 'payroll'], ['close the month', 'month-end-close'], ['close last month', 'month-end-close'], ['reopen the period', 'month-end-close'],
      ['file the sales tax return', 'taxes'], ['invite a user', 'settings'], ['connect a bank', 'banking'], ['send money to a supplier', 'purchases'], ['wire money to Harbor', 'purchases'], ['please email the statement', 'sales'], ['create invoice payment link', 'sales'], ['pay vendor bill by ACH', 'purchases'], ['send invoice email', 'sales'], ['submit 1099 forms', 'taxes'],
    ] as const) {
      assert.equal(personOnlyFor(words)?.page, page, words);
      assert.ok(registry.includes(`  '${page}': lazy(`), `the app has no page ${page}`);
    }
  });

  test('work an app may prepare is not taken for it', () => {
    for (const words of [
      'reminder to call Alder', 'create invoice', 'invoice', 'record payment', 'pay bill', 'create quote', 'mark invoice as sent', 'mark the estimate sent', 'recurring invoice every month', 'transfer between accounts',
      'move money between our accounts', 'close a project', 'close purchase order', 'sales tax rate', 'payroll journal entry', 'record payroll', 'vendor bank details', 'bank fee', 'match a bank line', 'remove a customer', 'send stock to another warehouse',
      'recurring invoice to send to customer every month', 'create an invoice and send it to the customer', 'send back goods to supplier', 'send stock to customer', 'send a refund to a customer',
      'record the payment we send to suppliers', 'send a vendor payment by check', 'add a task to send the invoice on Friday', 'add a task to chase overdue invoices', 'post the payroll journal', 'journal entry for pay wages',
      'record bill to pay the staff agency', 'link bank transaction to an invoice', 'connect bank deposit with invoice', 'prepare month-end close entries', 'add task close the month', 'record transfer: send money to savings account',
      'remove user from project', 'remove the member discount item', 'supplier lead time', 'bill payment by ach', 'remind me to call the customer', 'change the email of a customer', 'customer email address', 'move money to the savings account', 'submit tax rate change', 'customer paid by wire', 'create sales lead',
    ]) assert.equal(personOnlyFor(words), undefined, words);
  });
});
