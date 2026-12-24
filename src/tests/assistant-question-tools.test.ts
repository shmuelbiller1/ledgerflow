/** HARD-7: what one question to the assistant sends. The command descriptions were most of it, on every call to the model. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { stepCommand, stepCommandNames } from '../server/commands/sandboxStepCommands';
import { assistantToolsFor, readToolsFor } from '../server/services/assistantCatalog';

const owners = stepCommandNames().map(stepCommand).filter(c => c.roles.some(r => r === 'owner'));
const names = (tools: ReturnType<typeof assistantToolsFor>) => tools[0].functionDeclarations.map(t => t.name);

test('a question that only asks is not sent the commands of its subject; a request for work still is', () => {
  for (const q of ['How many invoices are overdue?', 'Which bills are due in the next 7 days?', 'When did I last receive a payment, and from whom?', 'Compare my three customers by how much they owe.']) {
    assert.deepEqual(names(assistantToolsFor(owners, q)), readToolsFor(q).map(t => t.name), q);
  }
  for (const q of [
    'What does Acme owe? Record a payment of 500 from them.', 'How much is INV-7, and mark it as paid', 'Which invoices are overdue? Please send a reminder', 'What is open for Acme, then write off the invoice',
    'What do I need you to change on the invoice', 'Pay the bill.', 'Invoice Acme.', 'Do the invoice for Acme', 'Can you void invoice 7?', 'I want to know what Acme owes and to invoice them',
  ]) assert.ok(assistantToolsFor(owners, q)[0].functionDeclarations.some(t => String(t.name).startsWith('propose_')), q);
});
