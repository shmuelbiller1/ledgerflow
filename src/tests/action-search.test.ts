/**
 * A real assistant connected to the live site asked for "add a supplier bill" and was offered to lock time to an invoice.
 * What people call things finds the action that does it, first.
 */
import { personOnlyFor } from '../areas/assistant/domain/personOnly';
import test from 'node:test';
import assert from 'node:assert/strict';
import { inSearchWords } from '../areas/assistant/server/actionWords';
import registeredAsks from './fixtures/action-asks.json';
import takingBack from './fixtures/action-asks-back.json';
import { findActions } from '../server/services/actionSearch';
import { stepCommand, stepCommandNames } from '../server/services/agentOperations';

const FIRST: Record<string, string> = {
  'add a customer': 'customer.create', 'new client': 'customer.create', 'add a supplier': 'vendor.create',
  'add a supplier bill': 'bill.create', 'record a bill from a vendor': 'bill.create', 'record an expense': 'bill.create',
  'enter an expense I paid by card': 'bill.create', 'make an invoice': 'invoice.create', 'bill a customer': 'invoice.create',
  'record a sale': 'invoice.create', 'write a quote': 'estimate.save', 'make a quote for a customer': 'estimate.save', 'receive money from a customer': 'payment.receive',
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

test('Hebrew and Spanish find the same actions as English', () => {
  const commands = stepCommandNames().map(stepCommand);
  const first = (words: string) => findActions(commands, words)[0]?.name;
  const spoken = Object.entries(registeredAsks as Record<string, { he: string; es: string }>).flatMap(([action, { he, es }]) => [...he.split('; '), ...es.split('; ')].map(words => [words, action]));
  assert.deepEqual(Object.fromEntries(spoken.map(([words]) => [words, first(words)])), Object.fromEntries(spoken));
});

test('a plain-word spelling slip finds the action, while a negative request and a non-Latin slip stay refused', () => {
  const commands = stepCommandNames().map(stepCommand);
  const first = (words: string) => findActions(commands, words)[0]?.name;
  assert.equal(first('invoce a client'), 'invoice.create', 'one letter missing');
  assert.equal(first('recieve payment'), 'payment.receive', 'two letters swapped');
  assert.equal(first('custmer payment'), 'payment.receive', 'one letter changed');
  assert.equal(first('delete recieve payment'), undefined, 'a request to take back still finds nothing that creates or receives');
  assert.equal(first('חשבוניתת'), undefined, 'non-Latin words are not guessed by letter distance');
  assert.equal(first('הצעת מחיר'), 'estimate.save', 'exact non-Latin words still work');
});

test('an English request is searched as it is written', () => {
  const isEnglish = (word: string) => stepCommandNames().some(name => name.split('.').includes(word));
  for (const words of Object.keys(FIRST)) if (words.split(' ').some(isEnglish)) assert.equal(inSearchWords(words, isEnglish), words);
});

test('sharing a bill over branches is a bill with a label on each line, not a bill spread over months', () => {
  const commands = stepCommandNames().map(stepCommand);
  for (const words of ['allocate a bill across properties', 'allocate the electricity bill across my houses', 'split supplier bill between branches']) assert.equal(findActions(commands, words)[0]?.name, 'bill.create', words);
});

test('a request to take something back never finds an action that makes or pays one', () => {
  const commands = stepCommandNames().map(stepCommand);
  const { asked, mixed } = takingBack as { asked: string[]; mixed: Record<string, string> };
  for (const words of [...asked, 'undo customer payment', 'undo supplier bill', 'delete payment of a customer', 'cancel an expense of a supplier']) {
    for (const { name } of findActions(commands, words).slice(0, 5)) assert.match(name, /void|undo|reverse|delete|remove|reopen|\.clear$|\.reconcile$|document\.post|restore|\.status$/, `${words}: ${name}`);
  }
  assert.deepEqual(Object.fromEntries(Object.keys(mixed).map(words => [words, findActions(commands, words)[0]?.name])), mixed, 'an English request around a name in another language');
});

test('undoing a reconciliation finds what takes a match or a mark back', () => {
  const commands = stepCommandNames().map(stepCommand);
  for (const words of ['undo reconciliation', 'undoing reconciliation', 'unmatch a bank line']) assert.match(findActions(commands, words)[0]?.name ?? '', /^reconciliations\.(reconcile|clear)$/, words);
});

test('sharing over labels makes a bill or an invoice, and never the opposite or another kind of record', () => {
  const commands = stepCommandNames().map(stepCommand);
  const first = (words: string) => findActions(commands, words)[0]?.name ?? '';
  assert.deepEqual(['split the rent between my houses', 'allocate the electricity bill across my houses', 'split an invoice between departments'].map(first), ['bill.create', 'bill.create', 'invoice.create']);
  for (const words of ['undo split bill between branches', 'cancel split invoice across departments', 'delete split bill between branches']) assert.doesNotMatch(first(words), /create|save/, words);
  assert.equal(first('split payment between branches'), 'reconciliations.banklinesplit');
  assert.match(first('split inventory between branches'), /^inventory/);
  assert.equal(first('allocate a bill across months'), 'bill.spread');
  for (const words of ['remove cliente', 'rename cuenta bancaria']) assert.doesNotMatch(first(words), /create|save/, words);
});

test('an app asked to send an invoice is told how to write the email, and those words find it', () => {
  const commands = stepCommandNames().map(stepCommand);
  for (const words of ['send invoice reminder', 'email an invoice to the customer', 'chase late customers']) assert.match(personOnlyFor(words)?.instead ?? '', /"draft invoice email".*approves/, words);
  assert.equal(findActions(commands, 'draft invoice email')[0]?.name, 'invoice.email');
  assert.doesNotMatch(personOnlyFor('please email the statement')?.instead ?? '', /draft invoice email/, 'only emails about an invoice can be written');
});

test('words that name nothing here find nothing', () => {
  const commands = stepCommandNames().map(stepCommand);
  assert.deepEqual(findActions(commands, 'please and the'), []);
  for (const words of ['xylophone', 'constructor', '__proto__ toString']) assert.deepEqual(findActions(commands, words), []);
});
