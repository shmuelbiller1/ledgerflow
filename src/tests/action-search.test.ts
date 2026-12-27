/**
 * A real assistant connected to the live site asked for "add a supplier bill" and was offered to lock time to an invoice.
 * What people call things finds the action that does it, first.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { findActions } from '../server/services/actionSearch';
import { stepCommand, stepCommandNames } from '../server/services/agentOperations';

const FIRST: Record<string, string> = {
  'add a customer': 'customer.create', 'new client': 'customer.create', 'add a supplier': 'vendor.create',
  'add a supplier bill': 'bill.create', 'record a bill from a vendor': 'bill.create', 'record an expense': 'bill.create',
  'enter an expense I paid by card': 'bill.create', 'make an invoice': 'invoice.create', 'bill a customer': 'invoice.create',
  'record a sale': 'invoice.create', 'write a quote': 'estimate.save', 'receive money from a customer': 'payment.receive',
  'customer paid an invoice': 'payment.receive', 'pay a supplier': 'payment.receive', 'refund a customer': 'payment.creditrefund',
  'give a customer credit': 'creditnote.create', 'make a manual entry': 'journal.create', 'undo an entry': 'journal.reverse',
  'correct an entry': 'journal.edit', 'fix a wrong account': 'journal.recategorize', 'move an entry to another account': 'journal.recategorize',
  'add an account': 'chartaccount.create', 'add a bank account': 'chartaccount.create', 'add a product': 'inventoryitem.save',
  'count stock': 'inventory.count', 'add an employee': 'employee.create', 'record hours': 'time.log', 'start a project': 'project.create',
  'customer payment': 'payment.receive', 'supplier credit': 'vendorcredit.create', 'supplier refund': 'vendorcredit.create', 'debit note': 'vendorcredit.create',
  'credit memo': 'creditnote.create', 'invoice a client': 'invoice.create', 'log hours': 'time.log', timesheet: 'time.log', 'new job': 'project.create',
  reminder: 'tasks.create', 'send invoice reminder': 'invoice.email', 'email an invoice to the customer': 'invoice.email', 'send invoice email': 'invoice.email', 'send an invoice': 'invoice.email', 'remind a late customer': 'invoice.email', 'rename an account': 'chartaccount.update', 'buy equipment': 'asset.placeservice', 'prepaid expense': 'bill.spread',
  'owner contribution': 'journal.create', 'petty cash': 'journal.create', 'recurring invoice': 'record.save', 'split a transaction': 'reconciliations.banklinesplit',
  'stripe payout': 'reconciliations.banklinedeposit', 'one deposit for several customers': 'reconciliations.banklinedeposit',
  'record depreciation': 'period.depreciation', 'match a bank line': 'reconciliations.bankline', 'write off a bad debt': 'invoice.writeoff',
};

test('everyday words find the action, first', () => {
  const commands = stepCommandNames().map(stepCommand);
  assert.deepEqual(Object.fromEntries(Object.keys(FIRST).map(words => [words, findActions(commands, words)[0]?.name])), FIRST);
});

test('what people keep apart in their books is a label, whatever they call it', () => {
  const commands = stepCommandNames().map(stepCommand);
  for (const words of ['axis', 'company world entity', 'new company', 'add a branch', 'add a vehicle', 'property', 'department', 'cost center', 'track expenses by property and by project']) {
    assert.match(findActions(commands, words)[0]?.name ?? '', /^workspace\.dimension/, words);
  }
});

test('a word such as company beside another thing does not turn the question into one about labels', () => {
  const commands = stepCommandNames().map(stepCommand);
  const first = (words: string) => findActions(commands, words)[0]?.name;
  assert.equal(first('company card expense'), 'bill.create');
  assert.equal(first('track fixed assets')?.startsWith('asset.'), true);
  assert.equal(first('fund petty cash'), 'journal.create');
  for (const words of ['track a customer payment', 'track vendor payments', 'track inventory', 'track time', 'record vehicle expense', 'company settings', 'cost of goods']) {
    assert.doesNotMatch(first(words) ?? '', /^workspace\.dimension/, words);
  }
});

test('words that name nothing here find nothing', () => {
  const commands = stepCommandNames().map(stepCommand);
  assert.deepEqual(findActions(commands, 'please and the'), []);
  for (const words of ['xylophone', 'constructor', '__proto__ toString']) assert.deepEqual(findActions(commands, words), []);
});
